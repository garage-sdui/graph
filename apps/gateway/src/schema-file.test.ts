import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSchemaSource } from './schema-file.js';

const schema = 'type Query { a: Int }';

describe('loading the same schema again', () => {
  it('changes the file the router watches, not the schema, and not more than once in ten seconds', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'graph-')), 'supergraph.graphql');
    writeFileSync(file, schema);
    let time = 0;
    const source = createSchemaSource({ url: 'http://127.0.0.1:1', file, now: () => time });
    expect(source.reload()).toBe(true);
    const first = readFileSync(file, 'utf8');
    expect(first).toContain('# loaded again');
    time = 9_000;
    expect(source.reload()).toBe(false);
    time = 10_000;
    expect(source.reload()).toBe(true);
    expect(readFileSync(file, 'utf8')).not.toBe(first);
    expect(source.current()).toBe(schema);
    // After a restart the added line is not taken for part of the schema.
    expect(createSchemaSource({ url: 'http://127.0.0.1:1', file }).current()).toBe(schema);
  });
});
