import { describe, expect, it } from 'vitest';
import { keepUntil } from './narrow.js';

/** An unsigned token with only an expiry: keepUntil reads it, it does not check it. */
const tokenEnding = (expMs: number) => `x.${Buffer.from(JSON.stringify({ exp: Math.floor(expMs / 1000) })).toString('base64url')}.y`;

describe('keepUntil', () => {
  const now = 1_800_000_000_000;
  it('keeps a long-lived token for the time given', () => {
    expect(keepUntil(tokenEnding(now + 120_000), 60_000, now)).toBe(now + 60_000);
  });
  it('never keeps a token past ten seconds before it runs out', () => {
    expect(keepUntil(tokenEnding(now + 30_000), 60_000, now)).toBe(now + 20_000);
    expect(keepUntil(tokenEnding(now + 5_000), 60_000, now)).toBeLessThan(now);
  });
});
