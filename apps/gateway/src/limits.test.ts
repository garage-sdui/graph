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
});
