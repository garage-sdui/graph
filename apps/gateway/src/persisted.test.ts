import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPersistedStore, resolvePersisted } from './persisted.js';
import { routerGateway } from './router.js';

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
const QUERY = 'query Me { me }';
const ext = (hash = hashOf(QUERY)) => ({ persistedQuery: { version: 1, sha256Hash: hash } });

describe('what a request that names a persisted query means', () => {
  it('is nothing special without the extension', () => {
    expect(resolvePersisted({ query: QUERY }, createPersistedStore())).toEqual({ kind: 'plain' });
    expect(resolvePersisted({ query: QUERY, extensions: { other: 1 } }, createPersistedStore())).toEqual({ kind: 'plain' });
  });

  it('with only a hash the gateway has not seen: not found, with the code an app resends on', () => {
    const out = resolvePersisted({ extensions: ext() }, createPersistedStore());
    expect(out).toMatchObject({ kind: 'reply', status: 200 });
    expect(JSON.stringify((out as { body: unknown }).body)).toContain('PERSISTED_QUERY_NOT_FOUND');
  });

  it('with the query and its hash: use the query, and remember it', () => {
    expect(resolvePersisted({ query: QUERY, extensions: ext() }, createPersistedStore())).toEqual({ kind: 'query', query: QUERY, hash: hashOf(QUERY), register: true });
  });

  it('with only a hash it has seen: the stored query', () => {
    const store = createPersistedStore();
    store.set(hashOf(QUERY), QUERY);
    expect(resolvePersisted({ extensions: ext() }, store)).toEqual({ kind: 'query', query: QUERY, hash: hashOf(QUERY), register: false });
  });

  it('refuses a query that is not the one the hash names, so nothing can be filed under another query\'s hash', () => {
    const out = resolvePersisted({ query: '{ other }', extensions: ext() }, createPersistedStore());
    expect(out).toMatchObject({ kind: 'reply', status: 400 });
    expect(JSON.stringify((out as { body: unknown }).body)).toContain('PERSISTED_QUERY_HASH_MISMATCH');
  });

  it('refuses a version it does not speak and a hash that is not a SHA-256', () => {
    expect(resolvePersisted({ extensions: { persistedQuery: { version: 2, sha256Hash: hashOf(QUERY) } } }, createPersistedStore())).toMatchObject({ kind: 'reply', status: 400 });
    expect(resolvePersisted({ extensions: ext('abc') }, createPersistedStore())).toMatchObject({ kind: 'reply', status: 400 });
    expect(resolvePersisted({ extensions: ext(hashOf(QUERY).toUpperCase()) }, createPersistedStore())).toMatchObject({ kind: 'reply', status: 400 });
  });

  it('reads the extension from a GET, where it arrives as text', () => {
    expect(resolvePersisted({ extensions: JSON.stringify(ext()) }, createPersistedStore())).toMatchObject({ kind: 'reply', status: 200 });
    expect(resolvePersisted({ extensions: '{not json' }, createPersistedStore())).toMatchObject({ kind: 'reply', status: 400 });
  });
});

describe('the store of persisted queries', () => {
  it('forgets the one used longest ago when it is full, never growing past its limit', () => {
    const store = createPersistedStore({ maxBytes: 100 });
    store.set('a', 'x'.repeat(40));
    store.set('b', 'y'.repeat(40));
    store.get('a');
    store.set('c', 'z'.repeat(40));
    expect(store.get('a')).toBeDefined();
    expect(store.get('b')).toBeUndefined();
    expect(store.get('c')).toBeDefined();
  });
  it('does not keep a query bigger than it could ever hold', () => {
    const store = createPersistedStore({ maxBytes: 100 });
    store.set('big', 'x'.repeat(500));
    expect(store.get('big')).toBeUndefined();
    expect(store.size).toBe(0);
  });
});

// The edge with a stand-in for the router, to see what the router is sent.
describe('the edge with persisted queries', () => {
  let fakeRouter: Server;
  let edge: Server;
  let base = '';
  const sent: { method: string; url: string; body: Record<string, unknown> }[] = [];
  const bodyOf = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  };

  beforeAll(async () => {
    fakeRouter = createServer(async (req, res) => {
      const text = await bodyOf(req);
      sent.push({ method: req.method!, url: req.url!, body: text ? JSON.parse(text) : {} });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: { me: 'Uma' } }));
    });
    await new Promise<void>((r) => fakeRouter.listen(0, '127.0.0.1', r));
    const routerUrl = `http://127.0.0.1:${(fakeRouter.address() as AddressInfo).port}/graphql`;
    const gateway = routerGateway({ source: { current: () => 'type Query { me: String }', refresh: async () => undefined, reload: () => undefined } as never, narrow: (async () => undefined) as never, routerUrl, healthUrl: routerUrl, origins: [] });
    edge = createServer((req, res) => void gateway.handle(req, res));
    await new Promise<void>((r) => edge.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(edge.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => edge.close(r));
    await new Promise((r) => fakeRouter.close(r));
  });

  const post = (body: unknown) => fetch(`${base}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as { data?: unknown; errors?: { extensions?: { code?: string } }[] } }));

  it('asks for the query once, then answers from the hash alone, sending the router the plain query', async () => {
    sent.length = 0;
    const first = await post({ variables: { a: 1 }, extensions: ext() });
    expect(first.body.errors?.[0]?.extensions?.code).toBe('PERSISTED_QUERY_NOT_FOUND');
    expect(sent).toHaveLength(0);

    const second = await post({ query: QUERY, variables: { a: 1 }, extensions: ext() });
    expect(second.body.data).toEqual({ me: 'Uma' });

    const third = await post({ variables: { a: 2 }, extensions: ext() });
    expect(third.body.data).toEqual({ me: 'Uma' });
    expect(sent).toHaveLength(2);
    for (const call of sent) {
      expect(call.method).toBe('POST');
      expect(call.body.query).toBe(QUERY);
      expect(call.body.extensions).toBeUndefined();
    }
    expect(sent[1]!.body.variables).toEqual({ a: 2 });
  });

  it('does not remember a query that is too big or does not parse', async () => {
    sent.length = 0;
    const bad = 'query { me { ';
    const refused = await post({ query: bad, extensions: ext(hashOf(bad)) });
    expect(refused.body.errors).toBeDefined();
    const again = await post({ extensions: ext(hashOf(bad)) });
    expect(again.body.errors?.[0]?.extensions?.code).toBe('PERSISTED_QUERY_NOT_FOUND');
    expect(sent).toHaveLength(0);
  });

  it('still limits the size of a query that arrives by its hash', async () => {
    const deep = `query { ${'a { '.repeat(14)}${'}'.repeat(14)} }`;
    const filed = await post({ query: deep, extensions: ext(hashOf(deep)) });
    expect(JSON.stringify(filed.body)).toContain('QUERY_TOO_BIG');
    const byHash = await post({ extensions: ext(hashOf(deep)) });
    expect(byHash.body.errors?.[0]?.extensions?.code).toBe('PERSISTED_QUERY_NOT_FOUND');
  });

  it('turns a GET by hash into a POST for the router', async () => {
    sent.length = 0;
    await post({ query: QUERY, extensions: ext() });
    const url = `${base}/graphql?variables=${encodeURIComponent('{"b":3}')}&extensions=${encodeURIComponent(JSON.stringify(ext()))}`;
    const answer = await fetch(url, { headers: { authorization: 'Bearer t' } }).then((r) => r.json() as Promise<{ data?: unknown }>);
    expect(answer.data).toEqual({ me: 'Uma' });
    expect(sent.at(-1)).toMatchObject({ method: 'POST', body: { query: QUERY, variables: { b: 3 } } });
  });

  it('leaves a plain request exactly as it was', async () => {
    sent.length = 0;
    await post({ query: '{ me }', variables: {} });
    expect(sent[0]!.body).toEqual({ query: '{ me }', variables: {} });
  });
});
