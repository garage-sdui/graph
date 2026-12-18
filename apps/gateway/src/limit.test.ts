import { describe, expect, it } from 'vitest';
import { createLimiter } from './limit.js';

describe('limiter', () => {
  it('counts each person apart, and guests by address, and forgets after a minute', () => {
    let t = 1_000_000;
    const limiter = createLimiter(2, () => t);
    expect([limiter.allow('Bearer a', 'x'), limiter.allow('Bearer a', 'x'), limiter.allow('Bearer a', 'x')]).toEqual([true, true, false]);
    expect(limiter.allow('Bearer b', 'x')).toBe(true);
    expect([limiter.allow(undefined, '1.1.1.1'), limiter.allow(undefined, '1.1.1.1'), limiter.allow(undefined, '1.1.1.1')]).toEqual([true, true, false]);
    t += 61_000;
    expect(limiter.allow('Bearer a', 'x')).toBe(true);
  });
});
