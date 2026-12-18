import express, { type Request, type Response } from 'express';
import { backendFromEnv, Registry, RegistryError } from '@garage/registry';
import { createLogger, tokenVerifier, type Principal } from '@garage/subgraph-kit';
import { checkSubgraph, type ScreenImpact, type Who } from './checks.js';
import { createGraphCache } from './graph.js';

const log = createLogger('subgraphs');
const port = Number(process.env.PORT ?? 5405);
const jwksUrl = process.env.IDENTITY_JWKS_URL ?? 'http://identity:5430/jwks.json';
const identityUrl = process.env.IDENTITY_URL ?? 'http://identity:5430';
const impactUrl = process.env.SCREEN_IMPACT_URL ?? 'http://screens:5410/internal/graph-impact';

const registry = new Registry(await backendFromEnv(), async () => ({ knownFlags: new Set<string>(), teamComponents: [] }));
const graphs = createGraphCache(registry);
const verify = tokenVerifier(jwksUrl);

// This service asks the screen service one question, as the platform team: would a screen break?
let serviceToken: { token: string; until: number } | undefined;
async function platformToken(): Promise<string> {
  if (serviceToken && serviceToken.until > Date.now()) return serviceToken.token;
  const response = await fetch(`${identityUrl}/service-token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client: 'team-platform', secret: process.env.TEAM_SECRET ?? 'local-team-secret' }) });
  if (!response.ok) throw new Error(`The identity service answered ${response.status}.`);
  const { token } = (await response.json()) as { token: string };
  serviceToken = { token, until: Date.now() + 20 * 60_000 };
  return token;
}
const screenImpact: ScreenImpact = async (publicSdl) => {
  let response: globalThis.Response;
  try {
    response = await fetch(impactUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await platformToken()}` }, body: JSON.stringify({ sdl: publicSdl }), signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    // Say no rather than guess: a schema that might break a live screen waits until the screen service can say.
    throw new RegistryError('INVALID', 'The screen service could not say whether a screen would break, so nothing was published. Try again in a moment.', [error instanceof Error ? error.message : String(error)]);
  }
  if (!response.ok) throw new RegistryError('INVALID', `The screen service answered ${response.status} when asked whether a screen would break, so nothing was published.`);
  return ((await response.json()) as { problems: string[] }).problems;
};

const app = express();
app.disable('x-powered-by');
app.get('/health', (_req, res) => void res.json({ ok: true }));
app.get('/ready', async (_req, res) => {
  try {
    await registry.docs('graph');
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

// What the gateway and the screen service read. Open inside the network, like the screen service's own copy was.
app.get('/supergraph.graphql', async (_req, res) => {
  const composed = await graphs.current();
  if (!composed.supergraph) return void res.status(503).json({ message: 'The graph does not compose.', errors: composed.errors });
  res.type('text/plain').send(composed.supergraph);
});
app.get('/public.graphql', async (_req, res) => {
  const composed = await graphs.current();
  if (!composed.publicSdl) return void res.status(503).json({ message: 'The graph does not compose.', errors: composed.errors });
  res.type('text/plain').send(composed.publicSdl);
});
app.get('/graph-version', async (_req, res) => {
  const docs = await registry.docs<{ url: string }>('graph');
  res.json({ ok: (await graphs.current()).ok, version: docs.map((d) => `${d.id}@${d.version}`).join(',') });
});

type Authed = Request & { who: Who; principal: Principal };
const registryApi = express.Router();
registryApi.use(express.json({ limit: '1mb' }));
registryApi.use(async (req, res, next) => {
  const header = req.header('authorization') ?? '';
  try {
    const principal = await verify(header.startsWith('Bearer ') ? header.slice(7) : '');
    if (!principal.permissions.includes('studio:view') && !principal.permissions.includes('studio:publish')) return void res.status(403).json({ message: 'This needs studio access.' });
    if (req.method !== 'GET' && !(req.method === 'POST' && req.path.endsWith('/check')) && !principal.permissions.includes('studio:publish')) return void res.status(403).json({ message: 'Changing the graph needs the permission to publish.' });
    (req as Authed).principal = principal;
    (req as Authed).who = { name: principal.name || principal.sub, ns: principal.ns };
    next();
  } catch {
    res.status(401).json({ message: 'Sign in first.' });
  }
});
const handle = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    res.json((await fn(req)) ?? { ok: true });
  } catch (error) {
    if (error instanceof RegistryError) {
      const status = { CONFLICT: 409, NOT_FOUND: 404, INVALID: 422, FORBIDDEN: 403 }[error.code];
      return void res.status(status).json({ code: error.code, message: error.message, problems: error.problems });
    }
    log.error({ error: error instanceof Error ? error.message : String(error) }, 'graph call failed');
    res.status(500).json({ message: 'Something went wrong.' });
  }
};
const docOf = (req: Request) => ({ sdl: String(req.body?.sdl ?? ''), url: String(req.body?.url ?? '') });

registryApi.get('/graph', handle(async () => {
  const docs = await registry.docs<{ sdl: string; url: string }>('graph');
  const composed = await graphs.current();
  return { subgraphs: docs.map((d) => ({ name: d.id, version: d.version, url: d.body.url, sdl: d.body.sdl })), publicSdl: composed.publicSdl ?? '', errors: composed.errors };
}));
registryApi.get('/graph/:name/history', handle(async (req) => registry.docHistory('graph', String(req.params.name))));

/**
 * A team asks before it publishes: the same checks, and nothing is written. The answer carries the public graph
 * as it would be, so the team's new screens can be checked against the fields its schema adds.
 */
registryApi.post('/graph/:name/check', handle(async (req) => {
  const publicSdl = await checkSubgraph(graphs, screenImpact, (req as Authed).who, String(req.params.name), docOf(req));
  return { ok: true, problems: [], publicSdl };
}));

/** A team publishes its schema: it must join the others and add only, and every screen version still in use must still work. */
registryApi.put('/graph/:name', handle(async (req) => {
  const name = String(req.params.name);
  const who = (req as Authed).who;
  const doc = docOf(req);
  await checkSubgraph(graphs, screenImpact, who, name, doc);
  const version = await registry.putDoc('graph', name, doc, { by: who.name, namespace: who.ns, correlationId: String(req.header('x-request-id') ?? '') });
  graphs.forget();
  log.info({ subgraph: name, version, by: who.name }, 'subgraph published');
  return { version };
}));
app.use('/registry', registryApi);

app.listen(port, '0.0.0.0', () => log.info({ port }, 'subgraphs ready'));
