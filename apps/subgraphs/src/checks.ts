import { mayPublish, RegistryError } from '@garage/registry';
import type { GraphCache } from './graph.js';
import { breakingChanges, usesOverride } from './schema-rules.js';

export interface Who {
  name: string;
  ns: string;
}

/** Asks the owner of the screens whether any screen version that can still be shown would stop working. */
export type ScreenImpact = (publicSdl: string) => Promise<string[]>;

/**
 * Everything a published schema must pass, in the order it is cheapest to say no.
 * Nothing is written here: the same checks serve `garage check` (a read) and `garage publish` (a write).
 */
/** Every check a schema must pass before it is published. Returns the public graph as it would be with it. */
export async function checkSubgraph(graphs: GraphCache, impact: ScreenImpact, who: Who, name: string, doc: { sdl: string; url: string }): Promise<string> {
  // The screen service's own part of the graph is the platform team's; a team publishes its own subgraph only.
  if (name === 'platform') {
    if (who.ns !== '*') throw new RegistryError('FORBIDDEN', 'Only the platform team changes the platform part of the graph.');
  } else if (!mayPublish(who.ns, name)) throw new RegistryError('FORBIDDEN', `You may publish for "${who.ns || 'no module'}" only.`);
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new RegistryError('INVALID', 'A subgraph name is lowercase letters, numbers and dashes.');
  if (!/^https?:\/\/[^\s]+$/.test(doc.url)) throw new RegistryError('INVALID', 'The subgraph needs an http or https address.');
  try {
    // @override takes a field from the team that owns it. That is the platform team's call, not a team's.
    if (usesOverride(doc.sdl) && who.ns !== '*') throw new RegistryError('FORBIDDEN', '@override takes a field away from another team. Only the platform team may use it.');
  } catch (error) {
    if (error instanceof RegistryError) throw error;
    throw new RegistryError('INVALID', 'The schema does not parse.', [error instanceof Error ? error.message : String(error)]);
  }
  const candidate = await graphs.candidate(name, doc);
  if (!candidate.ok || !candidate.schema) throw new RegistryError('INVALID', "This schema does not join the other teams' schemas.", candidate.errors);
  // A graph only grows: something the apps could ask for yesterday is still there today.
  const before = (await graphs.current()).schema;
  const removed = before ? breakingChanges(before, candidate.schema) : [];
  if (removed.length > 0) throw new RegistryError('INVALID', 'The graph may only grow. Mark a field @deprecated first, and remove it once no screen uses it.', removed);
  const problems = await impact(candidate.publicSdl ?? '');
  if (problems.length > 0) throw new RegistryError('INVALID', 'A screen version that can still be shown would break.', problems);
  return candidate.publicSdl ?? '';
}
