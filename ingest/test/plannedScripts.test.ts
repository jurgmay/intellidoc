import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('the planned removal of legacy_id (docs/legacy-id-removal.md)', () => {
  const schema = read('db/intellidoc_core_schema.sql');
  const planned = read('db/planned/0012_remove_legacy_id.sql');
  const tables = (text: string, re: RegExp): string[] => [...text.matchAll(re)].map((m) => m[1]!).sort();

  it('drops a legacy_id column from every table that has one, and no other', () => {
    // CREATE TABLE blocks that declare a legacy_id column
    const withColumn = [...schema.matchAll(/CREATE TABLE intellidoc\.(\w+) \(([\s\S]*?)\n\);/g)].filter((m) => /\n\s+legacy_id\s/.test(m[2]!)).map((m) => m[1]!).sort();
    expect(withColumn).toEqual(['account', 'account_envelope', 'brand', 'stock_item']);
    expect(tables(planned, /ALTER TABLE intellidoc\.(\w+) DROP COLUMN legacy_id/g)).toEqual(withColumn);
  });

  it('drops the unique index of each of those columns first', () => {
    const indexes = [...schema.matchAll(/CREATE UNIQUE INDEX (\w+) ON intellidoc\.(\w+) \(legacy_id\)/g)].map((m) => `${m[1]} on ${m[2]}`).sort();
    const dropped = [...planned.matchAll(/DROP INDEX (\w+) ON intellidoc\.(\w+);/g)].map((m) => `${m[1]} on ${m[2]}`).sort();
    expect(dropped).toEqual(indexes);
    expect(planned.indexOf('DROP INDEX')).toBeLessThan(planned.indexOf('DROP COLUMN'));
  });

  it('is not in the migrations folder, where the runner would apply it', () => {
    expect(() => read('db/migrations/0012_remove_legacy_id.sql')).toThrow();
  });
});
