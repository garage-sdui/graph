import { createHash } from 'node:crypto';

/** Requests per minute for one person, or one address for a guest. Old entries are forgotten. */
export function createLimiter(perMinute: number, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  setInterval(() => {
    const cutoff = now() - 60_000;
    for (const [key, times] of hits) if ((times[times.length - 1] ?? 0) < cutoff) hits.delete(key);
  }, 30_000).unref();
  return {
    /** True when the request may go on. `who` names a signed-in person (sub:<id>); without it the address counts. */
    allow(who: string | undefined, address: string | undefined): boolean {
      const key = who ? createHash('sha256').update(who).digest('hex').slice(0, 16) : `ip:${address ?? '?'}`;
      const t = now();
      const recent = (hits.get(key) ?? []).filter((time) => time > t - 60_000);
      if (recent.length >= perMinute) {
        hits.set(key, recent);
        return false;
      }
      recent.push(t);
      hits.set(key, recent);
      return true;
    },
  };
}
