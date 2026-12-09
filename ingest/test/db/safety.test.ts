import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { connect, hasDb } from './setup.js';
import { dropSchema, isLive, resetAndSeed, setLive } from '../../src/mssql/devDb.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema, and creates then removes a test user. */
describe.skipIf(!hasDb)('live mark and database role', () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => { pool = await connect(); await resetAndSeed(pool); }, 120_000);
  afterAll(async () => {
    if (!pool) return;
    await setLive(pool, false);
    await pool.request().batch(`IF DATABASE_PRINCIPAL_ID(N'intellidoc_roletest') IS NOT NULL DROP USER intellidoc_roletest`);
    await pool.close();
  });

  it('a database marked live is not dropped or seeded, and the mark can be seen', async () => {
    await setLive(pool, true);
    expect(await isLive(pool)).toBe(true);
    await expect(dropSchema(pool)).rejects.toThrow(/marked live/);
    await expect(resetAndSeed(pool)).rejects.toThrow(/marked live/);
    const { runScript } = await import('../../src/mssql/devDb.js');
    await expect(runScript(pool, 'dev/test_seed.sql')).rejects.toThrow(/marked live/);
    await expect(runScript(pool, 'dev/clear_jobs.sql')).rejects.toThrow(/marked live/);
    await setLive(pool, false);
    expect(await isLive(pool)).toBe(false);
  }, 120_000);

  it('the app role can change data and set the next batch code, but cannot change the structure or the version record', async () => {
    await pool.request().batch(`IF DATABASE_PRINCIPAL_ID(N'intellidoc_roletest') IS NULL CREATE USER intellidoc_roletest WITHOUT LOGIN; ALTER ROLE intellidoc_app ADD MEMBER intellidoc_roletest;`);
    const asApp = async (text: string) => { await pool.request().batch(`EXECUTE AS USER = N'intellidoc_roletest'; BEGIN TRY ${text} END TRY BEGIN CATCH REVERT; THROW; END CATCH; REVERT;`); };
    await asApp(`SELECT TOP 1 * FROM intellidoc.settings; UPDATE intellidoc.settings SET settings_id = settings_id;`);
    await asApp(`SELECT NEXT VALUE FOR intellidoc.batch_code_seq;`);
    await asApp(`ALTER SEQUENCE intellidoc.batch_code_seq RESTART WITH 9000;`);
    await asApp(`SELECT * FROM intellidoc.schema_version;`);
    await expect(asApp(`UPDATE intellidoc.schema_version SET name = name;`)).rejects.toThrow(/denied|permission/i);
    await expect(asApp(`DELETE FROM intellidoc.schema_version;`)).rejects.toThrow(/denied|permission/i);
    await expect(asApp(`CREATE TABLE intellidoc.should_not_exist (x INT);`)).rejects.toThrow(/denied|permission/i);
    await expect(asApp(`ALTER TABLE intellidoc.paper ADD nope INT NULL;`)).rejects.toThrow(/denied|permission/i);
    await expect(asApp(`DROP TABLE intellidoc.paper;`)).rejects.toThrow(/denied|permission/i);
    await expect(asApp(`DROP SEQUENCE intellidoc.batch_code_seq;`)).rejects.toThrow(/denied|permission/i);
  }, 120_000);
});
