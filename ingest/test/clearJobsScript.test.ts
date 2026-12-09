import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const db = (f: string): string => readFileSync(fileURLToPath(new URL(`../../db/${f}`, import.meta.url)), 'utf8');

/** table -> the tables it has a foreign key to, read from the current schema file */
function foreignKeys(): Map<string, Set<string>> {
  const fk = new Map<string, Set<string>>();
  const add = (child: string, parent: string): void => { (fk.get(child) ?? fk.set(child, new Set()).get(child)!).add(parent); };
  const schema = db('intellidoc_core_schema.sql');
  for (const m of schema.matchAll(/CREATE TABLE intellidoc\.(\w+)\s*\(([\s\S]*?)\n\);/g)) {
    for (const r of m[2]!.matchAll(/REFERENCES intellidoc\.(\w+)/g)) add(m[1]!, r[1]!);
  }
  for (const m of schema.matchAll(/ALTER TABLE intellidoc\.(\w+)[^;]*?REFERENCES intellidoc\.(\w+)/g)) add(m[1]!, m[2]!);
  return fk;
}

describe('db/dev/clear_jobs.sql', () => {
  const deleted = [...db('dev/clear_jobs.sql').matchAll(/DELETE FROM intellidoc\.(\w+);/g)].map((m) => m[1]!);

  it('deletes exactly the tables that depend on job, directly or through batch, mailpiece or pack', () => {
    const fk = foreignKeys();
    const dependents = new Set(['job']);
    for (let grew = true; grew;) {
      grew = false;
      for (const [t, parents] of fk) if (!dependents.has(t) && [...parents].some((p) => dependents.has(p))) { dependents.add(t); grew = true; }
    }
    expect([...deleted].sort()).toEqual([...dependents].sort());
  });

  it('deletes a table before the tables it points at (children first)', () => {
    const fk = foreignKeys();
    deleted.forEach((t, i) => {
      for (const earlier of deleted.slice(0, i)) expect(fk.get(t)?.has(earlier) ?? false, `${earlier} is deleted before ${t}, which still points at it`).toBe(false);
    });
  });

  it('refuses a database marked live, in the same batch as the deletes', () => {
    const text = db('dev/clear_jobs.sql');
    expect(text).toMatch(/intellidoc_live/);
    expect(text).not.toMatch(/^\s*GO\s*$/im);
  });
});
