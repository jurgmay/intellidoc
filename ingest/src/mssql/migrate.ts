import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sql from 'mssql';

/** The folder of numbered scripts: 0001_baseline.sql, 0002_<what it does>.sql, ... */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../../db/migrations/', import.meta.url));

export interface Migration { version: number; name: string; file: string; text: string; checksum: string }
export interface Applied { version: number; name: string; checksum: string }

const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
export const sha256 = (text: string): string => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

/** The scripts in a folder, in order. Refuses a file that is not named 0001_name.sql, a repeated number, or a gap in the numbers. */
export function listMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const found: Migration[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.sql')) continue;
    const m = FILE.exec(file);
    if (!m) throw new Error(`${dir}${file} is not named like 0002_what_it_does.sql (four digits, an underscore, lower case words, .sql)`);
    const text = readFileSync(dir + file, 'utf8');
    found.push({ version: Number(m[1]), name: m[2]!, file, text, checksum: sha256(text) });
  }
  found.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error(`Migrations must be numbered 1, 2, 3 with no gaps or repeats: ${m.file} is in position ${i + 1}`);
  });
  return found;
}

/** Which scripts still need to run. Throws when the database has had a script that is no longer in the folder, or one that has since been edited. */
export function pending(all: Migration[], applied: Applied[]): Migration[] {
  const have = new Map(applied.map((a) => [a.version, a]));
  for (const a of applied) {
    const m = all.find((x) => x.version === a.version);
    if (!m) throw new Error(`This database has migration ${a.version} (${a.name}), which is not in db/migrations. Is this an older copy of the program?`);
    if (m.checksum !== a.checksum) throw new Error(`Migration ${m.file} was changed after it was applied to this database. An applied script must never be edited: put the change in a new script.`);
  }
  const todo = all.filter((m) => !have.has(m.version));
  const firstTodo = todo[0]?.version ?? Infinity;
  const gap = applied.find((a) => a.version > firstTodo);
  if (gap) throw new Error(`Migration ${firstTodo} has not been applied but a later one (${gap.version}) has. The database and db/migrations disagree.`);
  return todo;
}

/** A script's batches: split on lines that hold only GO, as SSMS does. */
export function batches(text: string): string[] { return text.split(/^\s*GO\s*$/gim).map((b) => b.trim()).filter(Boolean); }

const ENSURE = [
  `IF SCHEMA_ID(N'intellidoc') IS NULL EXEC(N'CREATE SCHEMA intellidoc')`,
  `IF OBJECT_ID(N'intellidoc.schema_version', N'U') IS NULL
     CREATE TABLE intellidoc.schema_version (
       version    INT           NOT NULL CONSTRAINT pk_schema_version PRIMARY KEY,
       name       NVARCHAR(200) NOT NULL,
       checksum   CHAR(64)      NOT NULL,
       applied_at DATETIME2(0)  NOT NULL CONSTRAINT df_schema_version_at DEFAULT (SYSUTCDATETIME()),
       applied_by NVARCHAR(256) NOT NULL CONSTRAINT df_schema_version_by DEFAULT (SUSER_SNAME()))`,
];

export async function appliedVersions(pool: sql.ConnectionPool): Promise<Applied[]> {
  const t = await pool.request().query(`SELECT OBJECT_ID(N'intellidoc.schema_version', N'U') AS id`);
  if (t.recordset[0].id === null) return [];
  return (await pool.request().query('SELECT version, name, RTRIM(checksum) AS checksum FROM intellidoc.schema_version ORDER BY version')).recordset
    .map((r) => ({ version: Number(r['version']), name: String(r['name']), checksum: String(r['checksum']) }));
}

async function hasTables(pool: sql.ConnectionPool): Promise<boolean> {
  return (await pool.request().query(`SELECT COUNT(*) AS n FROM sys.tables WHERE schema_id = SCHEMA_ID(N'intellidoc') AND name <> N'schema_version'`)).recordset[0].n > 0;
}

export interface MigrateOptions { dir?: string; dryRun?: boolean; log?: (line: string) => void }

/** Applies every script that has not been applied, in order. Each runs in its own transaction with its version row, so a failure leaves the database as it was before that script. Returns the versions applied (or that would be, for a dry run). */
export async function migrate(pool: sql.ConnectionPool, opts: MigrateOptions = {}): Promise<number[]> {
  const log = opts.log ?? (() => {});
  const all = listMigrations(opts.dir);
  const before = await appliedVersions(pool);
  if (before.length === 0 && await hasTables(pool)) {
    throw new Error(`This database already has IntelliDoc tables but no record of which migrations it has had. Run: npm run db:migrate -- --adopt 1 if it was built before migrations existed, or --adopt ${all.at(-1)?.version ?? 1} if it was built from the current intellidoc_core_schema.sql.`);
  }
  const todo = pending(all, before);
  if (opts.dryRun) { for (const m of todo) log(`Would apply ${m.file}`); return todo.map((m) => m.version); }
  if (todo.length === 0) { log('The database is up to date.'); return []; }
  for (const stmt of ENSURE) await pool.request().batch(stmt);
  for (const m of todo) {
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      for (const b of batches(m.text)) await new sql.Request(tx).batch(b);
      await new sql.Request(tx).input('v', sql.Int, m.version).input('n', sql.NVarChar(200), m.name).input('c', sql.Char(64), m.checksum)
        .query('INSERT INTO intellidoc.schema_version (version, name, checksum) VALUES (@v, @n, @c)');
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch { /* the transaction was already ended by the server */ }
      throw new Error(`${m.file} failed and was rolled back: ${(e as Error).message}`);
    }
    log(`Applied ${m.file}`);
  }
  return todo.map((m) => m.version);
}

/** Records scripts 1..upTo as applied, without running them, for a database that was built from intellidoc_core_schema.sql (or by an older program) and already has their changes. */
export async function adopt(pool: sql.ConnectionPool, upTo: number, opts: MigrateOptions = {}): Promise<number[]> {
  const all = listMigrations(opts.dir).filter((m) => m.version <= upTo);
  if (all.length === 0 || all.at(-1)!.version !== upTo) throw new Error(`There is no migration ${upTo}`);
  if (!(await hasTables(pool))) throw new Error('There is nothing to adopt: this database has no IntelliDoc tables. Run db:migrate instead.');
  for (const stmt of ENSURE) await pool.request().batch(stmt);
  const have = new Set((await appliedVersions(pool)).map((a) => a.version));
  const added: number[] = [];
  for (const m of all) {
    if (have.has(m.version)) continue;
    await pool.request().input('v', sql.Int, m.version).input('n', sql.NVarChar(200), m.name).input('c', sql.Char(64), m.checksum)
      .query('INSERT INTO intellidoc.schema_version (version, name, checksum) VALUES (@v, @n, @c)');
    added.push(m.version);
  }
  return added;
}
