import { describe, expect, it } from 'vitest';
import { compose } from './graph.js';

const link = 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.5", import: ["@key", "@external", "@requires"])\n';
const subgraph = (name: string, sdl: string) => ({ name, doc: { sdl: link + sdl, url: `http://${name}/graphql` } });
const things = subgraph('things', 'type Item @key(fields: "id") { id: ID!  "What it is." label: String! } type Query { item(id: ID!): Item }');
const notes = (label: string) => subgraph('notes', `type Item @key(fields: "id") { id: ID!  label: ${label} @external  notes: [String!] @requires(fields: "label") } type Query { notes: Int }`);

describe('composition', () => {
  it('joins two schemas, keeps who owns what for the gateway, and hides it from the apps', () => {
    const out = compose([things, notes('String!')]);
    expect(out.errors).toEqual([]);
    expect(out.supergraph).toContain('join__Graph');
    expect(out.supergraph).toContain('requires: "label"');
    expect(out.publicSdl).toContain('notes: [String!]');
    expect(out.publicSdl).toContain('What it is.');
    expect(out.publicSdl).not.toMatch(/join__|link__|@key/);
    expect(out.schema?.getQueryType()?.getFields()['item']).toBeDefined();
  });

  it('refuses two schemas that do not agree, and says where', () => {
    const out = compose([things, notes('Int!')]);
    expect(out.ok).toBe(false);
    expect(out.errors.join(' ')).toContain('Item.label');
  });

  it('says what is wrong with a schema that does not parse', () => {
    expect(compose([subgraph('bad', 'type {')]).ok).toBe(false);
  });
});
