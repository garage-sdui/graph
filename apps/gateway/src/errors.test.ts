import { parse } from 'graphql';
import { describe, expect, it } from 'vitest';
import { adapt, missedSubgraph, ownershipOf, UNAVAILABLE } from './errors.js';

// The parts of a combined schema that say who owns what.
const supergraph = `
  directive @join__graph(name: String!, url: String!) on ENUM_VALUE
  directive @join__type(graph: join__Graph!, key: String) repeatable on OBJECT
  directive @join__field(graph: join__Graph, external: Boolean, requires: String) repeatable on FIELD_DEFINITION
  enum join__Graph { THINGS @join__graph(name: "things", url: "http://things") NOTES @join__graph(name: "notes", url: "http://notes") }
  type Query @join__type(graph: THINGS) @join__type(graph: NOTES) {
    item: Item @join__field(graph: THINGS)
    items: Page @join__field(graph: THINGS)
  }
  type Page @join__type(graph: THINGS) { rows: [Item!]! }
  type Item @join__type(graph: THINGS, key: "id") @join__type(graph: NOTES, key: "id") {
    id: ID!
    label: String @join__field(graph: THINGS) @join__field(graph: NOTES, external: true)
    notes: [String!] @join__field(graph: NOTES, requires: "label")
    tags: [String!] @join__field(graph: NOTES)
  }
`;
const ownership = ownershipOf(supergraph);
const down = (path: (string | number)[], service = 'notes', code = 'SUBREQUEST_HTTP_ERROR') => ({ message: `HTTP fetch failed from '${service}': tcp connect error`, path, extensions: { code, service } });
const paths = (query: string, data: unknown, error = down(['item'])) => adapt({ data, errors: [error] }, ownership, parse(query), undefined).errors!.map((e) => e.path!.join('.'));

describe('errors from the router', () => {
  it('knows the subgraphs and who owns each field, a borrowed one not counted', () => {
    expect(ownership.subgraphs).toEqual(['things', 'notes']);
    expect(ownership.owns('Item', 'notes', 'notes')).toBe(true);
    expect(ownership.owns('Item', 'label', 'notes')).toBe(false);
    expect(ownership.owns('Item', 'label', 'things')).toBe(true);
  });

  it('puts the error on each field the silent team was to fill, and not on an empty one it does not own', () => {
    expect(paths('{ item { id label notes tags } }', { item: { id: '1', label: null, notes: null, tags: null } })).toEqual(['item.notes', 'item.tags']);
  });

  it('follows other names and fragments', () => {
    expect(paths('fragment F on Item { more: notes } { one: item { ... on Item { ...F } } }', { one: { more: null } }, down(['one']))).toEqual(['one.more']);
  });

  it('names the field in every row of a list', () => {
    expect(paths('{ items { rows { notes } } }', { items: { rows: [{ notes: null }, { notes: null }] } }, down(['items', 'rows', '@']))).toEqual(['items.rows.0.notes', 'items.rows.1.notes']);
    expect(paths('{ items { rows { notes } } }', { items: { rows: [{ notes: null }, { notes: null }] } }, down(['items', 'rows', 1]))).toEqual(['items.rows.1.notes']);
  });

  it('puts the error on the empty top field when the whole object never came', () => {
    expect(paths('{ item { label } }', { item: null }, down([], 'things', 'GATEWAY_TIMEOUT'))).toEqual(['item']);
  });

  it('says nothing about the inside, and keeps no subgraph name', () => {
    const out = adapt({ data: { item: { notes: null } }, errors: [down(['item'])], extensions: { valueCompletion: [] } }, ownership, parse('{ item { notes } }'), undefined);
    expect(out.errors).toEqual([{ message: UNAVAILABLE, path: ['item', 'notes'], extensions: { code: 'UNAVAILABLE' } }]);
    expect(out.extensions).toBeUndefined();
  });

  it("leaves a subgraph's own error as it is, without the name the router adds", () => {
    const own = { message: "You can't open this page.", path: ['item'], extensions: { code: 'FORBIDDEN', needs: 'x:read', service: 'things' } };
    expect(adapt({ data: null, errors: [own] }, ownership, parse('{ item { id } }'), undefined).errors).toEqual([{ message: "You can't open this page.", path: ['item'], extensions: { code: 'FORBIDDEN', needs: 'x:read' } }]);
  });

  it('keeps the path when there is nothing better to say', () => {
    expect(paths('{ item { notes } }', null, down([]))).toEqual(['']);
  });
});

describe('a subgraph that was not reached', () => {
  it('is told apart from an error a subgraph gave itself', () => {
    expect(missedSubgraph({ errors: [down(['item'])] })).toBe(true);
    expect(missedSubgraph({ errors: [down(['item'], 'notes', 'FORBIDDEN')] })).toBe(false);
    expect(missedSubgraph({ data: {} })).toBe(false);
  });
});
