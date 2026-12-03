import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { batches, listMigrations, MIGRATIONS_DIR, pending, sha256, type Migration } from '../src/mssql/migrate.js';

const folder = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'intellidoc-migrate-')); mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir + '/';
};
const mig = (version: number, text = `-- ${version}`): Migration => ({ version, name: `m${version}`, file: `000${version}_m${version}.sql`, text, checksum: sha256(text) });
const done = (m: Migration) => ({ version: m.version, name: m.name, checksum: m.checksum });

describe('the migration scripts folder', () => {
  it('lists the scripts in order with their names and checksums', () => {
    const list = listMigrations(folder({ '0002_add_thing.sql': 'SELECT 2', '0001_baseline.sql': 'SELECT 1', 'notes.txt': 'ignored' }));
    expect(list.map((m) => [m.version, m.name, m.file])).toEqual([[1, 'baseline', '0001_baseline.sql'], [2, 'add_thing', '0002_add_thing.sql']]);
    expect(list[0]!.checksum).toBe(sha256('SELECT 1'));
  });
  it('gives a script the same checksum whatever its line endings', () => { expect(sha256('a\r\nb')).toBe(sha256('a\nb')); });
  it('refuses a badly named file, a gap and a repeated number', () => {
    expect(() => listMigrations(folder({ '0001_baseline.sql': '', 'add thing.sql': '' }))).toThrow(/not named like/);
    expect(() => listMigrations(folder({ '0001_a.sql': '', '0003_c.sql': '' }))).toThrow(/no gaps or repeats/);
    expect(() => listMigrations(folder({ '0001_a.sql': '', '0001_b.sql': '' }))).toThrow(/no gaps or repeats/);
  });
  it('has the baseline as script 1, and every script numbered without gaps', () => {
    const list = listMigrations(MIGRATIONS_DIR);
    expect(list[0]!.file).toBe('0001_baseline.sql');
  });
});

describe('what is still to apply', () => {
  const [a, b, c] = [mig(1), mig(2), mig(3)] as [Migration, Migration, Migration];
  it('is everything for a new database, and only the later scripts otherwise', () => {
    expect(pending([a, b, c], []).map((m) => m.version)).toEqual([1, 2, 3]);
    expect(pending([a, b, c], [done(a)]).map((m) => m.version)).toEqual([2, 3]);
    expect(pending([a, b, c], [done(a), done(b), done(c)])).toEqual([]);
  });
  it('refuses a script that was edited after it was applied', () => {
    expect(() => pending([a, { ...b, checksum: 'x'.repeat(64) }], [done(a), done(b)])).toThrow(/changed after it was applied/);
  });
  it('refuses a database that is ahead of the folder, or has a hole', () => {
    expect(() => pending([a], [done(a), done(b)])).toThrow(/not in db\/migrations/);
    expect(() => pending([a, b, c], [done(a), done(c)])).toThrow(/has not been applied but a later one/);
  });
});

describe('splitting a script into batches', () => {
  it('splits on lines holding only GO and drops empty batches', () => {
    expect(batches('CREATE TABLE a (x INT)\nGO\n\n  go  \nSELECT 1\nGO\n')).toEqual(['CREATE TABLE a (x INT)', 'SELECT 1']);
    expect(batches('SELECT 1 -- GOTO later\nGO')).toEqual(['SELECT 1 -- GOTO later']);
  });
});
