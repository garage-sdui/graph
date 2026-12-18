import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildSchema } from 'graphql';
import { say } from './say.js';

/**
 * The combined graph from the registry, kept in memory and on disk. When it cannot be read, or what comes
 * back is not a schema, the last good one stays. The file is replaced in one step, so whoever watches it
 * (Apollo Router) never reads half of it.
 */
export function createSchemaSource({ url, file, now = Date.now }: { url: string; file: string; now?: () => number }) {
  let current: string | undefined = existsSync(file) ? readFileSync(file, 'utf8').replace(/\n# loaded again [^\n]*\n$/, '') : undefined;
  let reloaded = -Infinity;
  const write = (text: string) => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.next`, text);
      renameSync(`${file}.next`, file);
    } catch (error) {
      say('could not write the graph to disk', { reason: error instanceof Error ? error.message : String(error) });
    }
  };
  return {
    current: () => current,
    /**
     * Makes the router load the same schema again, at most once in ten seconds. It keeps each subgraph's address
     * for as long as the name server says (ten minutes in Docker), with no setting for less, so a subgraph that
     * was replaced is not found. A reload makes it ask again.
     */
    reload(): boolean {
      if (!current || now() - reloaded < 10_000) return false;
      reloaded = now();
      say('a subgraph was not reached; the router is told to load the graph again');
      write(`${current}\n# loaded again ${new Date(reloaded).toISOString()}\n`);
      return true;
    },
    async refresh(): Promise<string> {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (response.ok) {
          const text = await response.text();
          if (text !== current) {
            buildSchema(text); // throws when it is not a schema
            say('a new graph was loaded');
            current = text;
            write(text);
          }
        }
      } catch (error) {
        say('could not read the graph; keeping the last good one', { reason: error instanceof Error ? error.message : String(error) });
      }
      if (!current) throw new Error('The graph is not available yet.');
      return current;
    },
  };
}
export type SchemaSource = ReturnType<typeof createSchemaSource>;
