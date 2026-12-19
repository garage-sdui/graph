import { createHash } from 'node:crypto';

// Persisted queries, in the form Apollo's clients speak ("automatic persisted queries"): an app sends the
// SHA-256 of a query instead of its text. A gateway that has not seen the query says so, and the app sends
// the text once more with the hash; from then on the hash alone is enough. It saves bytes on every call,
// mostly on a phone's network. It is not a safelist: any query that passes the checks can be filed.
//
// This runs at the edge, not in Apollo Router: the router's safelist needs a paid plan, and the router's own
// cache of these is per replica and invisible to the edge's size limits.

export interface PersistedStore {
  get(hash: string): string | undefined;
  set(hash: string, query: string): void;
  readonly size: number;
}

/** Queries by hash, kept up to a total size; the one used longest ago goes first. */
export function createPersistedStore({ maxBytes = Number(process.env.PERSISTED_QUERY_CACHE_BYTES ?? 8_000_000) } = {}): PersistedStore {
  const entries = new Map<string, { query: string; bytes: number }>();
  let total = 0;
  return {
    get(hash) {
      const hit = entries.get(hash);
      if (!hit) return undefined;
      entries.delete(hash);
      entries.set(hash, hit);
      return hit.query;
    },
    set(hash, query) {
      const bytes = Buffer.byteLength(query);
      if (bytes > maxBytes) return;
      const old = entries.get(hash);
      if (old) {
        total -= old.bytes;
        entries.delete(hash);
      }
      entries.set(hash, { query, bytes });
      total += bytes;
      for (const [key, value] of entries) {
        if (total <= maxBytes) break;
        entries.delete(key);
        total -= value.bytes;
      }
    },
    get size() {
      return entries.size;
    },
  };
}

export type Resolved =
  /** Not a persisted-query request: nothing to do. */
  | { kind: 'plain' }
  /** Run this query. File it under `hash` once it has passed the edge's checks, when `register` says so. */
  | { kind: 'query'; query: string; hash: string; register: boolean }
  /** Answer the caller with this, and go no further. */
  | { kind: 'reply'; status: number; body: { errors: { message: string; extensions: { code: string } }[] } };

const refusal = (status: number, code: string, message: string): Resolved => ({ kind: 'reply', status, body: { errors: [{ message, extensions: { code } }] } });

/** What a request that names a persisted query asks for, given what the store holds. */
export function resolvePersisted(params: { query?: unknown; extensions?: unknown }, store: PersistedStore): Resolved {
  let extensions = params.extensions;
  if (typeof extensions === 'string') {
    try {
      extensions = JSON.parse(extensions) as unknown;
    } catch {
      return refusal(400, 'BAD_REQUEST', 'The extensions are not valid JSON.');
    }
  }
  const named = typeof extensions === 'object' && extensions !== null ? (extensions as { persistedQuery?: unknown }).persistedQuery : undefined;
  if (named === undefined) return { kind: 'plain' };

  const { version, sha256Hash } = (typeof named === 'object' && named !== null ? named : {}) as { version?: unknown; sha256Hash?: unknown };
  if (version !== 1 || typeof sha256Hash !== 'string' || !/^[0-9a-f]{64}$/.test(sha256Hash)) {
    return refusal(400, 'BAD_REQUEST', 'This persisted query request is not understood: use version 1 and a lowercase SHA-256 hash.');
  }
  if (typeof params.query === 'string' && params.query.length > 0) {
    // The hash is checked, so a query can only be filed under its own hash: nobody can plant a query under another's.
    if (createHash('sha256').update(params.query, 'utf8').digest('hex') !== sha256Hash) return refusal(400, 'PERSISTED_QUERY_HASH_MISMATCH', 'The hash is not the hash of the query.');
    return { kind: 'query', query: params.query, hash: sha256Hash, register: true };
  }
  const stored = store.get(sha256Hash);
  if (stored === undefined) return refusal(200, 'PERSISTED_QUERY_NOT_FOUND', 'PersistedQueryNotFound');
  return { kind: 'query', query: stored, hash: sha256Hash, register: false };
}
