import { buildSchema, getNamedType, isObjectType, Kind, type ConstArgumentNode, type DocumentNode, type FieldNode, type FragmentDefinitionNode, type GraphQLSchema, type SelectionSetNode } from 'graphql';

/**
 * Apollo Router reports a team that did not answer at the object its fields were to be added to: `order`,
 * although only `order.notes` is missing. The screen service turns an error's path into "this part of the
 * page is missing", so here each such error is put on the missing fields themselves. The
 * message is replaced too: the router's one names the subgraph and the network error.
 */
export const UNAVAILABLE = 'A service is not available right now. Try again in a moment.';

/** What the router says when a subgraph gave no usable answer, as opposed to what a subgraph said itself. */
const NO_ANSWER = new Set(['SUBREQUEST_HTTP_ERROR', 'SUBREQUEST_MALFORMED_RESPONSE', 'SUBREQUEST_ERROR', 'GATEWAY_TIMEOUT', 'REQUEST_TIMEOUT']);

/** True when some subgraph gave no usable answer. */
export const missedSubgraph = (answer: Answer) => Boolean(answer.errors?.some((e) => NO_ANSWER.has(String(e.extensions?.code))));

type Path = (string | number)[];
export interface GatewayError { message: string; path?: Path; locations?: unknown; extensions?: Record<string, unknown> }
export interface Answer { data?: unknown; errors?: GatewayError[]; extensions?: Record<string, unknown> }

export interface Ownership {
  schema: GraphQLSchema;
  subgraphs: string[];
  owns(type: string, field: string, subgraph: string): boolean;
}

const arg = (args: readonly ConstArgumentNode[] | undefined, name: string) => {
  const value = args?.find((a) => a.name.value === name)?.value;
  return value && (value.kind === Kind.ENUM || value.kind === Kind.STRING || value.kind === Kind.BOOLEAN) ? value.value : undefined;
};

/** Which subgraph answers which field, read from the combined schema's own notes. */
export function ownershipOf(supergraph: string): Ownership {
  const schema = buildSchema(supergraph);
  const graphs = schema.getType('join__Graph') as { getValues(): readonly { name: string; astNode?: { directives?: readonly { name: { value: string }; arguments?: readonly ConstArgumentNode[] }[] } | null }[] } | undefined;
  const names = new Map((graphs?.getValues() ?? []).map((v) => [v.name, String(arg(v.astNode?.directives?.find((d) => d.name.value === 'join__graph')?.arguments, 'name') ?? '')]));
  return {
    schema,
    subgraphs: [...names.values()].filter(Boolean),
    owns(typeName, fieldName, subgraph) {
      const type = schema.getType(typeName);
      if (!isObjectType(type)) return false;
      const notes = type.getFields()[fieldName]?.astNode?.directives?.filter((d) => d.name.value === 'join__field' && arg(d.arguments, 'graph') !== undefined) ?? [];
      // A field with no note of its own is answered by every subgraph that has the type.
      const owners = notes.length > 0
        ? notes.filter((d) => arg(d.arguments, 'external') !== true)
        : (type.astNode?.directives?.filter((d) => d.name.value === 'join__type') ?? []);
      return owners.some((d) => names.get(String(arg(d.arguments, 'graph'))) === subgraph);
    },
  };
}

interface Place { value: unknown; type: string; selections: SelectionSetNode[]; path: Path }
type Fragments = Map<string, FragmentDefinitionNode>;

/** The fields asked for in one object, by the name they have in the answer. */
function fieldsOf(selections: SelectionSetNode[], fragments: Fragments) {
  const out = new Map<string, FieldNode[]>();
  const walk = (set: SelectionSetNode, seen: Set<string>) => {
    for (const s of set.selections) {
      if (s.kind === Kind.FIELD) {
        const key = s.alias?.value ?? s.name.value;
        out.set(key, [...(out.get(key) ?? []), s]);
      } else if (s.kind === Kind.INLINE_FRAGMENT) walk(s.selectionSet, seen);
      else if (!seen.has(s.name.value)) {
        const fragment = fragments.get(s.name.value);
        if (fragment) walk(fragment.selectionSet, new Set([...seen, s.name.value]));
      }
    }
  };
  for (const set of selections) walk(set, new Set());
  return out;
}

/** A list stands for each of its items. */
const items = (place: Place): Place[] =>
  Array.isArray(place.value) ? place.value.flatMap((value, i) => items({ ...place, value, path: [...place.path, i] })) : [place];

/** The places in the answer that an error's path names. */
function placesAt(ownership: Ownership, document: DocumentNode, fragments: Fragments, operationName: string | undefined, data: unknown, path: Path): Place[] {
  const operation = document.definitions.find((d) => d.kind === Kind.OPERATION_DEFINITION && (!operationName || d.name?.value === operationName));
  if (!operation || operation.kind !== Kind.OPERATION_DEFINITION) return [];
  const root = operation.operation === 'mutation' ? ownership.schema.getMutationType() : ownership.schema.getQueryType();
  if (!root) return [];
  let places: Place[] = [{ value: data, type: root.name, selections: [operation.selectionSet], path: [] }];
  for (const step of path) {
    places = places.flatMap((place): Place[] => {
      if (Array.isArray(place.value)) {
        if (typeof step === 'number') return [{ ...place, value: place.value[step], path: [...place.path, step] }];
        if (step === '@') return items(place);
      }
      const nodes = fieldsOf(place.selections, fragments).get(String(step));
      const type = ownership.schema.getType(place.type);
      const field = isObjectType(type) && nodes ? type.getFields()[nodes[0]!.name.value] : undefined;
      if (!field || !place.value || typeof place.value !== 'object') return [];
      return [{ value: (place.value as Record<string, unknown>)[String(step)], type: getNamedType(field.type).name, selections: nodes!.flatMap((n) => (n.selectionSet ? [n.selectionSet] : [])), path: [...place.path, step] }];
    });
  }
  return places.flatMap(items);
}

function missingFields(ownership: Ownership, fragments: Fragments, place: Place, subgraph: string): Path[] {
  if (!place.value || typeof place.value !== 'object') return [];
  return [...fieldsOf(place.selections, fragments)].flatMap(([key, nodes]) =>
    (place.value as Record<string, unknown>)[key] === null && ownership.owns(place.type, nodes[0]!.name.value, subgraph) ? [[...place.path, key]] : [],
  );
}

/** The router's answer, made to read the way apps and the screen service expect. */
export function adapt(answer: Answer, ownership: Ownership | undefined, document: DocumentNode | undefined, operationName: string | undefined): Answer {
  const out: Answer = { ...answer };
  // The router's own notes about the answer are of no use to an app.
  delete out.extensions;
  if (!answer.errors) return out;
  const fragments: Fragments = new Map(document?.definitions.flatMap((d) => (d.kind === Kind.FRAGMENT_DEFINITION ? [[d.name.value, d] as const] : [])) ?? []);
  out.errors = answer.errors.flatMap((error): GatewayError[] => {
    const { service, ...extensions } = error.extensions ?? {};
    const code = String(extensions['code'] ?? '');
    const unanswered = NO_ANSWER.has(code) || (code === 'UNAVAILABLE' && typeof service === 'string' && service !== 'platform');
    if (!unanswered) return [{ ...error, ...(error.extensions && { extensions }) }];
    const plain = { message: UNAVAILABLE, extensions: { code: 'UNAVAILABLE' } };
    const paths = ownership && document && typeof service === 'string'
      ? placesAt(ownership, document, fragments, operationName, answer.data, error.path ?? []).flatMap((place) => missingFields(ownership, fragments, place, service))
      : [];
    return paths.length > 0 ? paths.map((path) => ({ ...plain, path })) : [{ ...plain, path: error.path ?? [] }];
  });
  return out;
}
