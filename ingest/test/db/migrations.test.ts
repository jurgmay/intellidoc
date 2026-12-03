import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { connect, hasDb } from './setup.js';
import { dropSchema, runScript } from '../../src/mssql/devDb.js';
import { adopt, appliedVersions, listMigrations, migrate } from '../../src/mssql/migrate.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
const SNAPSHOT = `
SELECT 'column' AS kind, CAST(t.name COLLATE DATABASE_DEFAULT + '.' + c.name COLLATE DATABASE_DEFAULT AS NVARCHAR(400)) COLLATE DATABASE_DEFAULT AS item,
       CAST(ty.name COLLATE DATABASE_DEFAULT + '(' + CAST(c.max_length AS VARCHAR(10)) + ',' + CAST(c.precision AS VARCHAR(10)) + ',' + CAST(c.scale AS VARCHAR(10)) + ')'
         + CASE WHEN c.is_nullable = 1 THEN ' NULL' ELSE ' NOT NULL' END + CASE WHEN c.is_identity = 1 THEN ' IDENTITY' ELSE '' END
         + ' ' + ISNULL(dc.name COLLATE DATABASE_DEFAULT + '=' + dc.definition COLLATE DATABASE_DEFAULT, '') + ' ' + ISNULL(cc.definition COLLATE DATABASE_DEFAULT, '') AS NVARCHAR(MAX)) COLLATE DATABASE_DEFAULT AS detail
FROM sys.tables t JOIN sys.columns c ON c.object_id = t.object_id JOIN sys.types ty ON ty.user_type_id = c.user_type_id
LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = t.object_id AND dc.parent_column_id = c.column_id
LEFT JOIN sys.computed_columns cc ON cc.object_id = t.object_id AND cc.column_id = c.column_id
WHERE t.schema_id = SCHEMA_ID(N'intellidoc')
UNION ALL
SELECT 'check', CAST(t.name COLLATE DATABASE_DEFAULT + '.' + k.name COLLATE DATABASE_DEFAULT AS NVARCHAR(400)) COLLATE DATABASE_DEFAULT, CAST(k.definition COLLATE DATABASE_DEFAULT AS NVARCHAR(MAX)) COLLATE DATABASE_DEFAULT FROM sys.check_constraints k JOIN sys.tables t ON t.object_id = k.parent_object_id WHERE t.schema_id = SCHEMA_ID(N'intellidoc')
UNION ALL
SELECT 'fk', CAST(t.name COLLATE DATABASE_DEFAULT + '.' + f.name COLLATE DATABASE_DEFAULT AS NVARCHAR(400)) COLLATE DATABASE_DEFAULT, CAST(OBJECT_NAME(f.referenced_object_id) COLLATE DATABASE_DEFAULT + ' delete=' + f.delete_referential_action_desc COLLATE DATABASE_DEFAULT + ' update=' + f.update_referential_action_desc COLLATE DATABASE_DEFAULT AS NVARCHAR(MAX)) COLLATE DATABASE_DEFAULT
FROM sys.foreign_keys f JOIN sys.tables t ON t.object_id = f.parent_object_id WHERE t.schema_id = SCHEMA_ID(N'intellidoc')
UNION ALL
SELECT 'index', CAST(t.name COLLATE DATABASE_DEFAULT + '.' + i.name COLLATE DATABASE_DEFAULT AS NVARCHAR(400)) COLLATE DATABASE_DEFAULT,
       CAST(CASE WHEN i.is_unique = 1 THEN 'unique ' ELSE '' END + CASE WHEN i.is_primary_key = 1 THEN 'pk ' ELSE '' END + ISNULL(i.filter_definition COLLATE DATABASE_DEFAULT, '') + ' ' +
       STUFF((SELECT ',' + c.name COLLATE DATABASE_DEFAULT + CASE WHEN ic.is_descending_key = 1 THEN ' DESC' WHEN ic.is_included_column = 1 THEN ' INCL' ELSE '' END
        FROM sys.index_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id
        ORDER BY ic.is_included_column, ic.key_ordinal, ic.index_column_id FOR XML PATH('')), 1, 1, '') AS NVARCHAR(MAX)) COLLATE DATABASE_DEFAULT
FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id WHERE t.schema_id = SCHEMA_ID(N'intellidoc') AND i.name COLLATE DATABASE_DEFAULT IS NOT NULL
UNION ALL
SELECT 'view', CAST(v.name COLLATE DATABASE_DEFAULT AS NVARCHAR(400)) COLLATE DATABASE_DEFAULT, CAST(REPLACE(REPLACE(REPLACE(m.definition COLLATE DATABASE_DEFAULT, CHAR(13), ''), CHAR(10), ' '), '  ', ' ') AS NVARCHAR(MAX)) COLLATE DATABASE_DEFAULT FROM sys.views v JOIN sys.sql_modules m ON m.object_id = v.object_id WHERE v.schema_id = SCHEMA_ID(N'intellidoc')
UNION ALL
SELECT 'trigger', CAST(OBJECT_NAME(g.parent_id) + '.' + g.name AS NVARCHAR(400)) COLLATE DATABASE_DEFAULT, CAST(REPLACE(REPLACE(REPLACE(m.definition, CHAR(13), ''), CHAR(10), ' '), '  ', ' ') AS NVARCHAR(MAX)) COLLATE DATABASE_DEFAULT
FROM sys.triggers g JOIN sys.sql_modules m ON m.object_id = g.object_id WHERE g.parent_class = 1 AND OBJECT_SCHEMA_NAME(g.parent_id) = N'intellidoc'
UNION ALL
SELECT 'temporal', CAST(t.name COLLATE DATABASE_DEFAULT AS NVARCHAR(400)) COLLATE DATABASE_DEFAULT, CAST(ISNULL(OBJECT_NAME(t.history_table_id) COLLATE DATABASE_DEFAULT, '') AS NVARCHAR(MAX)) COLLATE DATABASE_DEFAULT
FROM sys.tables t WHERE t.schema_id = SCHEMA_ID(N'intellidoc') AND t.temporal_type = 2
UNION ALL
SELECT 'sequence', CAST(s.name COLLATE DATABASE_DEFAULT AS NVARCHAR(400)) COLLATE DATABASE_DEFAULT, CAST(CAST(s.start_value AS VARCHAR(30)) + ',' + CAST(s.increment AS VARCHAR(30)) + ',' + CAST(s.is_cycling AS VARCHAR(5)) + ',' + CAST(s.cache_size AS VARCHAR(10)) AS NVARCHAR(MAX)) COLLATE DATABASE_DEFAULT FROM sys.sequences s WHERE s.schema_id = SCHEMA_ID(N'intellidoc')
ORDER BY 1, 2`;

async function snapshot(pool: sql.ConnectionPool): Promise<string[]> {
  return (await pool.request().query(SNAPSHOT)).recordset.map((r) => `${r['kind']} ${r['item']} :: ${String(r['detail']).replace(/\s+/g, ' ').trim()}`);
}

describe.skipIf(!hasDb)('migrations', () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => { pool = await connect(); });
  afterAll(async () => { await pool?.close(); });

  it('build a database identical to the one intellidoc_core_schema.sql builds', async () => {
    await dropSchema(pool); await migrate(pool);
    const viaMigrations = await snapshot(pool);
    await dropSchema(pool); await runScript(pool, 'intellidoc_core_schema.sql');
    const viaFile = await snapshot(pool);
    expect(viaFile.length).toBeGreaterThan(100);
    expect(viaMigrations).toEqual(viaFile);
  }, 120_000);

  it('leave no foreign key without an index that starts with its first column', async () => {
    await dropSchema(pool); await migrate(pool);
    const r = await pool.request().query(`
      SELECT OBJECT_NAME(f.parent_object_id) + '.' + c.name AS fk_column
      FROM sys.foreign_key_columns fc
      JOIN sys.foreign_keys f ON f.object_id = fc.constraint_object_id
      JOIN sys.columns c ON c.object_id = fc.parent_object_id AND c.column_id = fc.parent_column_id
      WHERE fc.constraint_column_id = 1 AND OBJECT_SCHEMA_NAME(f.parent_object_id) = N'intellidoc'
        AND NOT EXISTS (SELECT 1 FROM sys.index_columns ic
                        WHERE ic.object_id = fc.parent_object_id AND ic.column_id = fc.parent_column_id AND ic.key_ordinal = 1 AND ic.is_included_column = 0)
      ORDER BY 1`);
    expect(r.recordset.map((x) => x['fk_column'])).toEqual([]);
  }, 120_000);

  it('are recorded, and a second run applies nothing', async () => {
    await dropSchema(pool);
    const all = listMigrations();
    expect(await migrate(pool)).toEqual(all.map((m) => m.version));
    expect((await appliedVersions(pool)).map((a) => a.version)).toEqual(all.map((m) => m.version));
    expect(await migrate(pool)).toEqual([]);
  }, 120_000);

  it('refuse a database that has tables but no record, until it is adopted', async () => {
    await dropSchema(pool); await runScript(pool, 'intellidoc_core_schema.sql');
    await expect(migrate(pool)).rejects.toThrow(/--adopt/);
    const latest = listMigrations().at(-1)!.version;
    expect(await adopt(pool, latest)).toEqual(listMigrations().map((m) => m.version));
    expect(await migrate(pool)).toEqual([]);
  }, 120_000);

  it('refuse a script edited after it was applied', async () => {
    await dropSchema(pool); await migrate(pool);
    await pool.request().query(`UPDATE intellidoc.schema_version SET checksum = REPLICATE('0', 64) WHERE version = 1`);
    await expect(migrate(pool)).rejects.toThrow(/changed after it was applied/);
  }, 120_000);

  it('roll back a script that fails, leaving the version unrecorded', async () => {
    const { mkdtempSync, writeFileSync, copyFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'intellidoc-mig-fail-'));
    copyFileSync(fileURLToPath(new URL('../../../db/migrations/0001_baseline.sql', import.meta.url)), join(dir, '0001_baseline.sql'));
    writeFileSync(join(dir, '0002_breaks.sql'), 'CREATE TABLE intellidoc.half_done (x INT);\nGO\nSELECT 1/0;\n');
    await dropSchema(pool);
    await expect(migrate(pool, { dir: dir + '/' })).rejects.toThrow(/0002_breaks.sql failed and was rolled back/);
    expect((await appliedVersions(pool)).map((a) => a.version)).toEqual([1]);
    expect((await pool.request().query(`SELECT OBJECT_ID(N'intellidoc.half_done') AS id`)).recordset[0].id).toBeNull();
    expect(readFileSync(join(dir, '0002_breaks.sql'), 'utf8')).toContain('half_done');
  }, 120_000);

  afterAll(async () => { /* leave the schema in place for whatever runs next */ });
});
