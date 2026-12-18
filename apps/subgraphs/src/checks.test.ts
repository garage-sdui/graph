import { describe, expect, it } from 'vitest';
import { MemoryBackend, Registry, RegistryError } from '@garage/registry';
import { checkSubgraph } from './checks.js';
import { createGraphCache } from './graph.js';

const link = 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.5", import: ["@key", "@shareable"])\n';
const actor = { by: 'test', namespace: '*' };
const none = async () => [];

async function graphWith(...subgraphs: [string, string][]) {
  const registry = new Registry(new MemoryBackend(), async () => ({ knownFlags: new Set<string>(), teamComponents: [] }));
  for (const [name, sdl] of subgraphs) await registry.putDoc('graph', name, { sdl: link + sdl, url: `http://${name}/graphql` }, actor);
  return createGraphCache(registry);
}
const things = 'type Item @key(fields: "id") { id: ID! label: String! } type Query { item(id: ID!): Item }';
const refuses = async (promise: Promise<void>) => {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(RegistryError);
  return error as RegistryError;
};

describe('checking a subgraph before it is published', () => {
  it('lets a team publish its own subgraph when it joins the rest and no screen would break', async () => {
    const graphs = await graphWith(['platform', 'type Query { me: String }']);
    await expect(checkSubgraph(graphs, none, { name: 'team-things', ns: 'things' }, 'things', { sdl: link + things, url: 'http://things/graphql' })).resolves.toContain('item(id: ID!): Item');
  });

  it("does not let a team publish another team's subgraph, or the platform's", async () => {
    const graphs = await graphWith(['platform', 'type Query { me: String }']);
    const doc = { sdl: link + things, url: 'http://things/graphql' };
    expect((await refuses(checkSubgraph(graphs, none, { name: 'team-notes', ns: 'notes' }, 'things', doc))).code).toBe('FORBIDDEN');
    expect((await refuses(checkSubgraph(graphs, none, { name: 'team-things', ns: 'things' }, 'platform', doc))).code).toBe('FORBIDDEN');
  });

  it('lets the platform team publish any part of the graph', async () => {
    const graphs = await graphWith(['platform', 'type Query { me: String }']);
    await expect(checkSubgraph(graphs, none, { name: 'team-platform', ns: '*' }, 'things', { sdl: link + things, url: 'http://things/graphql' })).resolves.toContain('item(id: ID!): Item');
  });

  it('refuses a schema that takes something away from the graph', async () => {
    const graphs = await graphWith(['platform', 'type Query { me: String }'], ['things', things]);
    const smaller = 'type Item @key(fields: "id") { id: ID! } type Query { item(id: ID!): Item }';
    const error = await refuses(checkSubgraph(graphs, none, { name: 'team-things', ns: 'things' }, 'things', { sdl: link + smaller, url: 'http://things/graphql' }));
    expect(error.message).toContain('only grow');
    expect(error.problems.join(' ')).toContain('label');
  });

  it('refuses a schema when a screen that can still be shown would break, and says which', async () => {
    const graphs = await graphWith(['platform', 'type Query { me: String }']);
    const error = await refuses(checkSubgraph(graphs, async () => ['things.list version 3, query: Cannot query field "x"'], { name: 'team-things', ns: 'things' }, 'things', { sdl: link + things, url: 'http://things/graphql' }));
    expect(error.message).toContain('would break');
    expect(error.problems[0]).toContain('things.list version 3');
  });

  it('does not publish when the screens cannot be asked', async () => {
    const graphs = await graphWith(['platform', 'type Query { me: String }']);
    const asking = async () => {
      throw new RegistryError('INVALID', 'The screen service could not say.');
    };
    await refuses(checkSubgraph(graphs, asking, { name: 'team-things', ns: 'things' }, 'things', { sdl: link + things, url: 'http://things/graphql' }));
  });

  it('takes @override away from teams', async () => {
    const graphs = await graphWith(['platform', 'type Query { me: String }']);
    const sdl = link.replace('"@shareable"', '"@shareable", "@override"') + 'type Query { me: String @override(from: "platform") }';
    expect((await refuses(checkSubgraph(graphs, none, { name: 'team-things', ns: 'things' }, 'things', { sdl, url: 'http://things/graphql' }))).code).toBe('FORBIDDEN');
  });
});
