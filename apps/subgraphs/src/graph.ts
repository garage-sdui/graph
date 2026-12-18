import { composeServices } from '@apollo/composition';
import { createRequire } from 'node:module';
import { buildSchema, parse, type GraphQLSchema } from 'graphql';
import type { Registry } from '@garage/registry';

// graphql 17 ships two copies, one for `import` and one for `require`. The composition library uses the
// `require` one, so what it builds is printed with that copy; ours would refuse it as "from another realm".
const { printSchema } = createRequire(import.meta.url)('graphql') as typeof import('graphql');

export interface GraphDoc {
  sdl: string;
  url: string;
}

export interface Composed {
  ok: boolean;
  errors: string[];
  supergraph?: string;
  publicSdl?: string;
  schema?: GraphQLSchema;
}

/** Joins every team's schema into one graph. The result is checked before anything uses it. */
export function compose(graphs: { name: string; doc: GraphDoc }[]): Composed {
  try {
    const result = composeServices(graphs.map(({ name, doc }) => ({ name, url: doc.url, typeDefs: parse(doc.sdl) })));
    if (result.errors || !result.supergraphSdl) return { ok: false, errors: (result.errors ?? []).map((e) => e.message) };
    // The schema apps and screens see: the joined graph without what only the gateway needs.
    const publicSdl = printSchema(result.schema.toAPISchema().toGraphQLJSSchema());
    return { ok: true, errors: [], supergraph: result.supergraphSdl, publicSdl, schema: buildSchema(publicSdl) };
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : String(error)] };
  }
}

/** The live graph, composed from the registry and kept until a schema changes. */
export function createGraphCache(registry: Registry) {
  let cached: { key: string; composed: Composed } | undefined;
  const load = async () => {
    const docs = await registry.docs<GraphDoc>('graph');
    return docs.map((d) => ({ name: d.id, doc: d.body, version: d.version }));
  };
  return {
    async current(): Promise<Composed> {
      const docs = await load();
      const key = docs.map((d) => `${d.name}@${d.version}`).join(',');
      if (cached?.key !== key) cached = { key, composed: compose(docs) };
      return cached.composed;
    },
    async candidate(name: string, doc: GraphDoc): Promise<Composed> {
      const docs = (await load()).filter((d) => d.name !== name);
      return compose([...docs, { name, doc }]);
    },
    forget() {
      cached = undefined;
    },
  };
}
export type GraphCache = ReturnType<typeof createGraphCache>;
