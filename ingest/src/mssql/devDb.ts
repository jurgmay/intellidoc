import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sql from 'mssql';
import { migrate } from './migrate.js';

const dbDir = fileURLToPath(new URL('../../../db/', import.meta.url));

const DROP_ALL = `
DECLARE @s NVARCHAR(MAX) = N'';
-- a table with system versioning on cannot be dropped: switch it off first (the history tables are then ordinary tables and go with the rest)
IF COL_LENGTH('sys.tables', 'temporal_type') IS NOT NULL
BEGIN
  EXEC sp_executesql N'SELECT @x += N''ALTER TABLE intellidoc.'' + QUOTENAME(name) + N'' SET (SYSTEM_VERSIONING = OFF);'' FROM sys.tables WHERE schema_id = SCHEMA_ID(N''intellidoc'') AND temporal_type = 2',
    N'@x NVARCHAR(MAX) OUTPUT', @x = @s OUTPUT;
  EXEC sp_executesql @s;
  SET @s = N'';
END
SELECT @s += N'ALTER TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(OBJECT_NAME(parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(name) + N';'
FROM sys.foreign_keys WHERE schema_id = SCHEMA_ID(N'intellidoc');
EXEC sp_executesql @s;
SET @s = N'';
SELECT @s += N'DROP VIEW intellidoc.' + QUOTENAME(name) + N';' FROM sys.views WHERE schema_id = SCHEMA_ID(N'intellidoc');
EXEC sp_executesql @s;
SET @s = N'';
SELECT @s += N'DROP TABLE intellidoc.' + QUOTENAME(name) + N';' FROM sys.tables WHERE schema_id = SCHEMA_ID(N'intellidoc');
EXEC sp_executesql @s;
SET @s = N'';
SELECT @s += N'DROP SEQUENCE intellidoc.' + QUOTENAME(name) + N';' FROM sys.sequences WHERE schema_id = SCHEMA_ID(N'intellidoc');
EXEC sp_executesql @s;
SET @s = N'';
SELECT @s += N'DROP PROCEDURE intellidoc.' + QUOTENAME(name) + N';' FROM sys.procedures WHERE schema_id = SCHEMA_ID(N'intellidoc');
EXEC sp_executesql @s;
SET @s = N'';
SELECT @s += N'DROP FUNCTION intellidoc.' + QUOTENAME(name) + N';' FROM sys.objects WHERE schema_id = SCHEMA_ID(N'intellidoc') AND type IN (N'FN', N'IF', N'TF');
EXEC sp_executesql @s;
IF SCHEMA_ID(N'intellidoc') IS NOT NULL DROP SCHEMA intellidoc;`;

/** The connection string with a 10 minute request timeout (unless it sets one): dropping or loading a database that holds a day of mail takes longer than the driver's 15 seconds. */
export function longTimeout(cs: string): string { return /request\s*timeout\s*=/i.test(cs) ? cs : `${cs.replace(/;?\s*$/, '')};Request Timeout=600000`; }

export async function schemaExists(pool: sql.ConnectionPool): Promise<boolean> {
  return (await pool.request().query(`SELECT SCHEMA_ID(N'intellidoc') AS id`)).recordset[0].id !== null;
}

/** (These helpers take no typed parameters on purpose: the api tests pass in a pool made by the api's own copy of mssql, and a type from this copy is not accepted by it.) */
/** The database property that marks a database as live. Every tool that destroys data refuses a database that has it, whatever the database is called. */
export const LIVE_MARKER = 'intellidoc_live';

export async function isLive(pool: sql.ConnectionPool): Promise<boolean> {
  return (await pool.request().query(`SELECT COUNT(*) AS c FROM sys.extended_properties WHERE class = 0 AND name = N'${LIVE_MARKER}'`)).recordset[0].c > 0;
}

/** Marks (or, for tests, unmarks) the connected database as live. Needs ALTER on the database. */
export async function setLive(pool: sql.ConnectionPool, live: boolean): Promise<void> {
  const now = await isLive(pool);
  if (live && !now) await pool.request().batch(`EXEC sp_addextendedproperty @name = N'${LIVE_MARKER}', @value = N'1'`);
  if (!live && now) await pool.request().batch(`EXEC sp_dropextendedproperty @name = N'${LIVE_MARKER}'`);
}

/** Throws when the connected database is marked live. */
export async function assertNotLive(pool: sql.ConnectionPool): Promise<void> {
  if (await isLive(pool)) {
    const name = (await pool.request().query('SELECT DB_NAME() AS n')).recordset[0].n as string;
    throw new Error(`Refusing to touch database "${name}": it is marked live (database property ${LIVE_MARKER}). This tool destroys data and is for scratch databases only.`);
  }
}

/** Throws unless the connected database name looks like a scratch/dev database and the database is not marked live. */
export async function assertScratchDatabase(pool: sql.ConnectionPool, pattern: RegExp): Promise<string> {
  const name = (await pool.request().query('SELECT DB_NAME() AS n')).recordset[0].n as string;
  if (!pattern.test(name)) throw new Error(`Refusing to touch database "${name}": its name must match ${pattern}`);
  await assertNotLive(pool);
  return name;
}

export async function runScript(pool: sql.ConnectionPool, file: string): Promise<void> {
  const text = readFileSync(dbDir + file, 'utf8');
  for (const batch of text.split(/^\s*GO\s*$/gim)) {
    if (batch.trim()) await pool.request().batch(batch);
  }
}

/** Drops every object in the intellidoc schema. Refuses a live database, whoever calls it. */
export async function dropSchema(pool: sql.ConnectionPool): Promise<void> { await assertNotLive(pool); await pool.request().batch(DROP_ALL); }

/** Drops the intellidoc schema and rebuilds it from the migrations (db/migrations) with the TEST seed reference data. Scratch databases only. */
export async function resetAndSeed(pool: sql.ConnectionPool): Promise<void> {
  await dropSchema(pool);
  await migrate(pool); // the same route a live database takes
  await runScript(pool, 'dev/test_seed.sql');
}
