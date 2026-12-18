import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';

/** How long a token may be kept: a short while, and never past ten seconds before it runs out. */
export function keepUntil(token: string, atMostMs: number, now = Date.now()): number {
  const exp = Number(decodeJwt(token).exp ?? 0) * 1000;
  return Math.min(now + atMostMs, exp - 10_000);
}

/** Swaps the person's token for one that only one team's subgraph accepts, kept for up to a minute. */
export function createNarrow(identityUrl: string) {
  const cache = new Map<string, { token: string; until: number }>();
  return async function narrowFor(authorization: string, subgraph: string): Promise<string | undefined> {
    const id = `${createHash('sha256').update(authorization).digest('hex').slice(0, 24)}|${subgraph}`;
    const hit = cache.get(id);
    if (hit && hit.until > Date.now()) return hit.token;
    try {
      const response = await fetch(`${identityUrl}/exchange`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-garage-exchange': process.env.EXCHANGE_SECRET ?? 'local-exchange-secret' },
        body: JSON.stringify({ token: authorization.replace(/^Bearer /, ''), audience: `garage:${subgraph}` }),
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return undefined;
      const { token } = (await response.json()) as { token: string };
      const until = keepUntil(token, 60_000);
      if (until > Date.now()) cache.set(id, { token, until });
      if (cache.size > 5000) cache.clear();
      return token;
    } catch {
      return undefined;
    }
  };
}
export type Narrow = ReturnType<typeof createNarrow>;
