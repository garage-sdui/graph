import { BreakingChangeType, findBreakingChanges, Kind, parse, visit, type GraphQLSchema } from 'graphql';

/**
 * What changed in the shared graph that an app, or a screen, could already rely on. Additions are fine.
 * Removing something that was already marked @deprecated is fine too: the check that every version
 * still in use keeps working (next to this one) is what makes that safe.
 */
export function breakingChanges(before: GraphQLSchema, after: GraphQLSchema): string[] {
  return findBreakingChanges(before, after)
    .filter((change) => {
      if (change.type === BreakingChangeType.FIELD_REMOVED) {
        const match = /^Field (\w+)\.(\w+) was removed\.$/.exec(change.description);
        const field = match && (before.getType(match[1]!) as { getFields?: () => Record<string, { deprecationReason?: string | null }> } | undefined)?.getFields?.()[match[2]!];
        return !field?.deprecationReason;
      }
      if (change.type === BreakingChangeType.VALUE_REMOVED_FROM_ENUM) {
        const match = /^Enum value (\w+)\.(\w+) was removed\.$/.exec(change.description);
        const value = match && (before.getType(match[1]!) as { getValues?: () => { name: string; deprecationReason?: string | null }[] } | undefined)?.getValues?.().find((v) => v.name === match[2]);
        return !value?.deprecationReason;
      }
      return true;
    })
    .map((change) => change.description);
}

/**
 * `@override` takes a field away from the team that owns it. Only the platform team may do that.
 * The directive can be reached under other names, so this looks for all of them: `@override`,
 * `@<anything>__override` (a federation namespace, as in `@federation__override`), and an @link that
 * imports it, with or without a new name (`{ name: "@override", as: "@steal" }`).
 */
export function usesOverride(sdl: string): boolean {
  let found = false;
  const mentionsOverride = (value: unknown): boolean => (typeof value === 'string' ? /(^|@|__)override$/.test(value) : false);
  visit(parse(sdl), {
    [Kind.DIRECTIVE](node) {
      if (node.name.value === 'override' || node.name.value.endsWith('__override')) found = true;
      if (node.name.value === 'link' || node.name.value.endsWith('__link')) {
        const imports = node.arguments?.find((a) => a.name.value === 'import')?.value;
        const items = imports?.kind === Kind.LIST ? imports.values : [];
        for (const item of items) {
          if (item.kind === Kind.STRING && mentionsOverride(item.value)) found = true;
          if (item.kind === Kind.OBJECT && item.fields.some((f) => f.name.value === 'name' && f.value.kind === Kind.STRING && mentionsOverride(f.value.value))) found = true;
        }
      }
    },
  });
  return found;
}
