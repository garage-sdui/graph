import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildSchema, GraphQLError, parse, validate, type DocumentNode } from 'graphql';
import { adapt, missedSubgraph, ownershipOf, UNAVAILABLE, type Answer, type Ownership } from './errors.js';
import { limitsRule } from './limits.js';
import { createPersistedStore, resolvePersisted, type Resolved } from './persisted.js';
import type { Narrow } from './narrow.js';
import { say } from './say.js';
import type { SchemaSource } from './schema-file.js';

interface Params { query?: unknown; variables?: unknown; operationName?: unknown; extensions?: unknown }

/**
 * The edge's side of Apollo Router. The router only plans queries and calls subgraphs; what needs a license
 * there, or does not exist there, is done here: the sign-in check, the size of a query, and a token for each
 * team's subgraph, which a small script in the router puts on the call to that subgraph.
 */
export function routerGateway({ source, narrow, routerUrl, healthUrl, origins }: { source: SchemaSource; narrow: Narrow; routerUrl: string; healthUrl: string; origins: string[] }) {
  const refresh = () => source.refresh().catch((error: unknown) => say('no graph yet', { reason: error instanceof Error ? error.message : String(error) }));
  void refresh();
  setInterval(refresh, Number(process.env.GRAPH_POLL_MS ?? 10_000)).unref();

  let read: { text: string; ownership: Ownership } | undefined;
  const ownership = () => {
    const text = source.current();
    if (!text) return undefined;
    if (read?.text !== text) read = { text, ownership: ownershipOf(text) };
    return read.ownership;
  };

  const persistedQueries = createPersistedStore();

  // Only the limit rule runs here, so any schema will do; the router checks the query against the real one.
  const anySchema = buildSchema('type Query { any: Boolean }');

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  };
  const failed = (res: ServerResponse, status: number, message: string, code: string) => send(res, status, { errors: [{ message, extensions: { code } }] });

  async function bodyOf(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 1_000_000) throw new Error('too large');
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function graphql(req: IncomingMessage, res: ServerResponse, url: URL) {
    const authorization = req.headers.authorization;
    // A bad token was refused before this; no token at all is refused here.
    if (!authorization) return send(res, 401, { errors: [{ message: 'Unauthenticated' }] });
    let params: Params;
    let body: string | undefined;
    try {
      if (req.method === 'POST') {
        body = await bodyOf(req);
        params = JSON.parse(body) as Params;
        if (!params || typeof params !== 'object' || Array.isArray(params)) return failed(res, 400, 'Send one GraphQL request.', 'BAD_REQUEST');
      } else params = Object.fromEntries(url.searchParams);
    } catch {
      return failed(res, 400, 'POST body sent invalid JSON.', 'BAD_REQUEST');
    }

    // A query sent by its hash is looked up (or asked for) first; from here on it is handled like any other.
    const persisted: Resolved = resolvePersisted(params, persistedQueries);
    if (persisted.kind === 'reply') return send(res, persisted.status, persisted.body);
    if (persisted.kind === 'query') params.query = persisted.query;

    let document: DocumentNode | undefined;
    if (typeof params.query === 'string') {
      try {
        document = parse(params.query);
      } catch (error) {
        return send(res, 200, { errors: [{ ...(error as GraphQLError).toJSON(), extensions: { code: 'GRAPHQL_PARSE_FAILED' } }] });
      }
      const tooBig = validate(anySchema, document, [limitsRule()]);
      if (tooBig.length > 0) return send(res, 200, { errors: tooBig.map((e) => e.toJSON()) });
      // Only a query that parsed and passed the size limits is kept.
      if (persisted.kind === 'query' && persisted.register) persistedQueries.set(persisted.hash, persisted.query);
    }

    // The router knows nothing of hashes: it is sent the plain query, as a POST, whichever way it came in.
    let method = req.method!;
    let search = url.search;
    if (persisted.kind === 'query') {
      let variables: unknown = params.variables;
      try {
        if (typeof variables === 'string') variables = JSON.parse(variables) as unknown;
      } catch {
        return failed(res, 400, 'The variables are not valid JSON.', 'BAD_REQUEST');
      }
      method = 'POST';
      search = '';
      body = JSON.stringify({ query: persisted.query, ...(variables !== undefined && { variables }), ...(typeof params.operationName === 'string' && { operationName: params.operationName }) });
    }

    const owners = ownership();
    if (!owners) return failed(res, 200, UNAVAILABLE, 'UNAVAILABLE');
    // Only what is listed here goes on to the router. A caller's own x-garage-token-… never does.
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json', authorization };
    for (const name of ['idempotency-key', 'x-garage-inner', 'traceparent']) {
      const value = req.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    // The platform subgraph gets the person's own token. A team's gets one made for it alone; when none can be
    // had, only the parts that need that team fail.
    await Promise.all(owners.subgraphs.filter((name) => name !== 'platform').map(async (name) => {
      const token = await narrow(authorization, name);
      if (token) headers[`x-garage-token-${name}`] = token;
    }));

    let status: number;
    let answer: Answer;
    try {
      const response = await fetch(`${routerUrl}${search}`, { method, headers, ...(body !== undefined && { body }), signal: AbortSignal.timeout(10_000) });
      status = response.status;
      answer = (await response.json()) as Answer;
    } catch (error) {
      say('the router did not answer', { reason: error instanceof Error ? error.message : String(error) });
      return failed(res, 200, UNAVAILABLE, 'UNAVAILABLE');
    }
    // A query that does not fit the schema, or ran out of time, is an answer with errors, not a failed request.
    if ((status === 400 || status === 504) && Array.isArray(answer.errors)) status = 200;
    if (missedSubgraph(answer)) source.reload();
    return send(res, status, adapt(answer, owners, document, typeof params.operationName === 'string' ? params.operationName : undefined));
  }

  const routerIsUp = async () => {
    try {
      return (await fetch(healthUrl, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      return false;
    }
  };

  return {
    /** The router starts only once the edge is healthy, so this means: the schema is there for it to read. */
    hasGraph: () => Boolean(source.current()),
    /** Headers needed on every answer, the edge's own refusals included. */
    decorate(req: IncomingMessage, res: ServerResponse) {
      const origin = req.headers.origin;
      if (typeof origin === 'string' && origins.includes(origin)) {
        res.setHeader('access-control-allow-origin', origin);
        res.setHeader('access-control-allow-headers', 'content-type, authorization, idempotency-key');
        res.setHeader('access-control-allow-credentials', 'true');
        res.setHeader('vary', 'Origin');
      }
    },
    async handle(req: IncomingMessage, res: ServerResponse) {
      const url = new URL(req.url ?? '/', 'http://edge');
      if (req.method === 'OPTIONS') {
        if (res.hasHeader('access-control-allow-origin')) res.setHeader('access-control-allow-methods', 'POST');
        res.statusCode = 204;
        return res.end();
      }
      if (url.pathname === '/healthcheck') return send(res, 200, { ok: true });
      if (url.pathname === '/ready') {
        const up = await routerIsUp();
        return send(res, up ? 200 : 503, { ok: up });
      }
      if (url.pathname !== '/graphql') return failed(res, 404, 'There is nothing here.', 'NOT_FOUND');
      if (req.method !== 'POST' && req.method !== 'GET') return failed(res, 405, 'Use GET or POST.', 'BAD_REQUEST');
      return graphql(req, res, url).catch((error: unknown) => {
        say('a request failed', { reason: error instanceof Error ? error.message : String(error) });
        if (!res.headersSent) failed(res, 500, 'Something went wrong.', 'INTERNAL_SERVER_ERROR');
      });
    },
  };
}
