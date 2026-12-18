import { createServer } from 'node:http';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { startServerSpan, startTracing } from '@garage/subgraph-kit';
import { createLimiter } from './limit.js';
import { createNarrow } from './narrow.js';
import { routerGateway } from './router.js';
import { say } from './say.js';
import { createSchemaSource } from './schema-file.js';

// The edge: what every request passes before Apollo Router, which joins the subgraphs behind it.
const port = Number(process.env.PORT ?? 5400);
const supergraphUrl = process.env.SUPERGRAPH_URL ?? 'http://subgraphs:5405/supergraph.graphql';
const jwksUri = process.env.IDENTITY_JWKS_URL ?? 'http://identity:5430/jwks.json';
const lastGood = process.env.SUPERGRAPH_FILE ?? '/data/supergraph.graphql';
const origins = (process.env.CORS_ORIGINS ?? '').split(',').filter(Boolean);
const identityUrl = process.env.IDENTITY_URL ?? new URL(jwksUri).origin;
const routerUrl = process.env.ROUTER_URL ?? 'http://router:4000/graphql';
const healthUrl = process.env.ROUTER_HEALTH_URL ?? 'http://router:8088/health';

startTracing('gateway');

const source = createSchemaSource({ url: supergraphUrl, file: lastGood });
const narrow = createNarrow(identityUrl);

const router = routerGateway({ source, narrow, routerUrl, healthUrl, origins });

const keys = createRemoteJWKSet(new URL(jwksUri), { cooldownDuration: 2000 });
const good = new Map<string, { sub: string; until: number }>();
/** Who a good token belongs to, or nothing for one that is wrong or has run out. Good ones are remembered for up to 30 seconds, never past their end. */
async function whoIs(header: string): Promise<string | undefined> {
  const hit = good.get(header);
  if (hit && hit.until > Date.now()) return hit.sub;
  try {
    const { payload } = await jwtVerify(header.replace(/^Bearer /, ''), keys, { issuer: 'garage-identity', audience: 'garage' });
    const sub = String(payload.sub ?? '');
    good.set(header, { sub, until: Math.min(Date.now() + 30_000, Number(payload.exp ?? 0) * 1000) });
    if (good.size > 5000) good.clear();
    return sub || undefined;
  } catch {
    return undefined;
  }
}

const perPerson = createLimiter(Number(process.env.RATE_LIMIT ?? 240));
const perAddress = createLimiter(Number(process.env.RATE_LIMIT_ADDRESS ?? 120));
const MAX_BODY = 1_000_000;
const hops = Number(process.env.TRUST_PROXY_HOPS ?? 0);

/** The caller's address. Behind a load balancer it is the Nth address from the right of X-Forwarded-For, never the first (that one is the caller's to write). */
function addressOf(req: import('node:http').IncomingMessage): string {
  if (hops > 0) {
    const parts = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const pick = parts[parts.length - hops];
    if (pick) return pick;
  }
  return req.socket.remoteAddress ?? '?';
}

const refuse = (res: import('node:http').ServerResponse, status: number, message: string, code: string, extra: Record<string, string> = {}) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(JSON.stringify({ errors: [{ message, extensions: { code } }] }));
};

createServer(async (req, res) => {
  router.decorate(req, res);
  if (req.url === '/health') {
    res.setHeader('content-type', 'application/json');
    const ok = router.hasGraph();
    res.statusCode = ok ? 200 : 503;
    return void res.end(JSON.stringify({ ok, service: 'gateway', graph: ok }));
  }
  if (req.method === 'OPTIONS' || req.url === '/ready' || req.url === '/healthcheck') return void router.handle(req, res);
  // One span for this call. Its header replaces the caller's, so the router passes the gateway's own span on to the subgraphs.
  const traced = startServerSpan(`${req.method} ${req.url}`, typeof req.headers.traceparent === 'string' ? req.headers.traceparent : undefined, { 'http.method': req.method ?? '' });
  req.headers['traceparent'] = traced.traceparent;
  res.setHeader('x-trace-id', traced.traceId);
  res.on('finish', () => traced.end(res.statusCode >= 500 ? new Error(`HTTP ${res.statusCode}`) : undefined, { 'http.status_code': res.statusCode }));
  // A body must say how long it is, and the length is the one the server itself enforces. A body sent in
  // chunks has no length to trust, so it is refused.
  if (req.method === 'POST') {
    const length = req.headers['content-length'];
    if (length === undefined || !/^\d+$/.test(length)) return void refuse(res, 411, 'Say how long the request is.', 'LENGTH_REQUIRED');
    if (Number(length) > MAX_BODY) return void refuse(res, 413, 'That request is too large.', 'TOO_LARGE');
  }
  const address = addressOf(req);
  if (!req.headers.authorization) {
    if (!perAddress.allow(undefined, address)) return void refuse(res, 429, 'Too many requests. Try again in a moment.', 'RATE_LIMITED', { 'retry-after': '30' });
    return void router.handle(req, res);
  }
  const sub = await whoIs(req.headers.authorization);
  if (!sub) {
    // A wrong token costs a check. Many of them from one address are limited, so changing the token does not help.
    if (!perAddress.allow(undefined, address)) return void refuse(res, 429, 'Too many requests. Try again in a moment.', 'RATE_LIMITED', { 'retry-after': '30' });
    return void refuse(res, 401, 'Sign in first.', 'SIGN_IN_REQUIRED');
  }
  // A good token is limited by the person it names. Anyone can send any header; only a signed token says who.
  if (!perPerson.allow(`sub:${sub}`, undefined)) return void refuse(res, 429, 'Too many requests. Try again in a moment.', 'RATE_LIMITED', { 'retry-after': '30' });
  return void router.handle(req, res);
}).listen(port, '0.0.0.0', () => say('listening', { port }));
