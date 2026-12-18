import { buildSchema, parse, validate } from 'graphql';
import { describe, expect, it } from 'vitest';
import { limitsRule } from './limits.js';

const schema = buildSchema('type Q { a: Q  b: Int } schema { query: Q }');
const run = (q: string, o = {}) => validate(schema, parse(q), [limitsRule(o)]).map((e) => e.message);

describe('limits', () => {
  it('refuses a query that is too deep, too wide, or full of aliases, and allows a normal one', () => {
    expect(run('{ a { a { b } } }')).toEqual([]);
    expect(run('{ a { a { a { b } } } }', { maxDepth: 3 })[0]).toContain('levels deep');
    expect(run('{ x1: b x2: b x3: b }', { maxAliases: 2 })[0]).toContain('renames');
    expect(run('{ b a { b } }', { maxFields: 2 })[0]).toContain('fields');
  });

  it('refuses fragments that double at each step quickly, without walking all of them', () => {
    // F0 spreads F1 twice, F1 spreads F2 twice, … : 2^30 fields if every spread were walked.
    const levels = 30;
    const fragments = Array.from({ length: levels }, (_, i) => `fragment F${i} on Q { ...F${i + 1} ...F${i + 1} }`).join('\n');
    const query = `{ ...F0 }\n${fragments}\nfragment F${levels} on Q { b }`;
    const started = Date.now();
    expect(run(query)[0]).toContain('fields');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
