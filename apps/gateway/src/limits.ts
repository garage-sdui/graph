import { GraphQLError, Kind, type ASTVisitor, type FragmentDefinitionNode, type SelectionSetNode, type ValidationContext } from 'graphql';

/**
 * Limits on one request's size, so a single call cannot ask for thousands: how deep it goes, how many
 * fields it asks for in all, and how many of them are renamed (aliased) copies.
 */
export function limitsRule({ maxDepth = 12, maxFields = 400, maxAliases = 20 } = {}) {
  return (context: ValidationContext): ASTVisitor => {
    const fragments = new Map<string, FragmentDefinitionNode>(context.getDocument().definitions.flatMap((d) => (d.kind === Kind.FRAGMENT_DEFINITION ? [[d.name.value, d] as const] : [])));
    let fields = 0;
    let aliases = 0;
    const walk = (set: SelectionSetNode | undefined, seen: Set<string>): number => {
      if (!set) return 0;
      let deepest = 0;
      for (const s of set.selections) {
        // Past the limit the query is refused anyway. Stopping here also bounds the work: a fragment is walked
        // again at every spread, so fragments that each spread the next one twice would otherwise cost 2^n.
        if (fields > maxFields) return deepest;
        if (s.kind === Kind.FIELD) {
          fields += 1;
          if (s.alias) aliases += 1;
          deepest = Math.max(deepest, 1 + walk(s.selectionSet, seen));
        } else if (s.kind === Kind.INLINE_FRAGMENT) deepest = Math.max(deepest, walk(s.selectionSet, seen));
        else if (!seen.has(s.name.value)) deepest = Math.max(deepest, walk(fragments.get(s.name.value)?.selectionSet, new Set([...seen, s.name.value])));
      }
      return deepest;
    };
    return {
      OperationDefinition(operation) {
        fields = 0;
        aliases = 0;
        const depth = walk(operation.selectionSet, new Set());
        const refuse = (message: string) => context.reportError(new GraphQLError(message, { nodes: [operation], extensions: { code: 'QUERY_TOO_BIG' } }));
        if (depth > maxDepth) refuse(`This query is ${depth} levels deep; the limit is ${maxDepth}.`);
        if (fields > maxFields) refuse(`This query asks for ${fields} fields; the limit is ${maxFields}.`);
        if (aliases > maxAliases) refuse(`This query renames ${aliases} fields; the limit is ${maxAliases}.`);
      },
    };
  };
}
