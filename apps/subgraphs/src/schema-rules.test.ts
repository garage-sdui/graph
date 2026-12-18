import { buildSchema } from 'graphql';
import { describe, expect, it } from 'vitest';
import { breakingChanges, usesOverride } from './schema-rules.js';

const s = (sdl: string) => buildSchema(sdl);

describe('breaking changes', () => {
  it('lets a team add fields, types and enum values', () => {
    expect(breakingChanges(s('type Query { a: Int }'), s('type Query { a: Int b: String } type X { id: ID }'))).toEqual([]);
  });
  it('refuses to remove a field, change a type, or add a required argument', () => {
    expect(breakingChanges(s('type Query { a: Int b: Int }'), s('type Query { a: Int }'))).toHaveLength(1);
    expect(breakingChanges(s('type Query { a: Int }'), s('type Query { a: String }')).length).toBeGreaterThan(0);
    expect(breakingChanges(s('type Query { a: Int }'), s('type Query { a(x: Int!): Int }')).length).toBeGreaterThan(0);
  });
  it('lets a field go once it was deprecated, and not before', () => {
    const before = s('type Query { a: Int b: Int @deprecated(reason: "use a") }');
    expect(breakingChanges(before, s('type Query { a: Int }'))).toEqual([]);
    expect(breakingChanges(s('type Query { a: Int b: Int }'), s('type Query { a: Int }'))).toHaveLength(1);
  });
  it('treats a removed enum value the same way', () => {
    expect(breakingChanges(s('enum E { A B } type Query { e: E }'), s('enum E { A } type Query { e: E }'))).toHaveLength(1);
    expect(breakingChanges(s('enum E { A B @deprecated } type Query { e: E }'), s('enum E { A } type Query { e: E }'))).toEqual([]);
  });
});

describe('@override', () => {
  it('is found anywhere in a schema', () => {
    expect(usesOverride('type Item @key(fields: "id") { id: ID! make: String! @override(from: "samples") }')).toBe(true);
    expect(usesOverride('type Item @key(fields: "id") { id: ID! make: String! }')).toBe(false);
  });
  it('is found under another name too: a namespace, or an import that renames it', () => {
    expect(usesOverride('extend schema @link(url: "https://specs.apollo.dev/federation/v2.5") type V @key(fields: "id") { id: ID! m: String! @federation__override(from: "a") }')).toBe(true);
    expect(usesOverride('extend schema @link(url: "https://specs.apollo.dev/federation/v2.5", import: [{ name: "@override", as: "@steal" }]) type V { m: String! @steal(from: "a") }')).toBe(true);
    expect(usesOverride('extend schema @link(url: "https://specs.apollo.dev/federation/v2.5", import: ["@key", "@override"]) type V { id: ID }')).toBe(true);
    expect(usesOverride('extend schema @link(url: "https://specs.apollo.dev/federation/v2.5", import: ["@key", "@external"]) type V @key(fields: "id") { id: ID }')).toBe(false);
  });
});
