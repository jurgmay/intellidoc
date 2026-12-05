import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { connect, hasDb, resetAndSeed } from './setup.js';
import { purgeOldHistory } from '../../src/mssql/historyPurge.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('removing history past its retention period (migration 0023)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => { pool = await connect(); await resetAndSeed(pool); });
  afterAll(async () => { await pool?.close(); });
  const run = (text: string) => pool.request().query(text);
  const count = async (text: string): Promise<number> => Number((await run(text)).recordset[0]['n']);
  /** Does this server delete old history itself? (SQL Server 2017 or later; the column does not exist on 2016, so the statement is only built when the version allows.) */
  const builtIn = async (): Promise<boolean> => {
    if (await count(`SELECT CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) AS n`) < 14) return false;
    return (await count(`DECLARE @r INT = 0; EXEC sys.sp_executesql N'SELECT @r = CASE WHEN compatibility_level >= 140 AND is_temporal_history_retention_enabled = 1 THEN 1 ELSE 0 END FROM sys.databases WHERE database_id = DB_ID()', N'@r INT OUTPUT', @r = @r OUTPUT; SELECT @r AS n`)) === 1;
  };

  /** Makes two history rows for the settings table, then moves every version in the table `years` years into the past (start and end by the same amount, so versions do not overlap). */
  async function ageSettingsHistory(years: number): Promise<void> {
    await run(`UPDATE intellidoc.settings SET dockets_recipients = N'a@example.com'`);
    await run(`UPDATE intellidoc.settings SET dockets_recipients = N'b@example.com'`);
    await run(`ALTER TABLE intellidoc.settings SET (SYSTEM_VERSIONING = OFF)`);
    await run(`UPDATE intellidoc.settings_history SET sys_start = DATEADD(YEAR, -${years}, sys_start), sys_end = DATEADD(YEAR, -${years}, sys_end)`);
    await run(`ALTER TABLE intellidoc.settings SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = intellidoc.settings_history))`);
  }

  it('previews, then removes only the versions that ended more than the retention period ago, and says so in the audit log', async () => {
    const years = await count(`SELECT history_retention_years AS n FROM intellidoc.settings`);
    await ageSettingsHistory(years + 1);
    const aged = await count(`SELECT COUNT(*) AS n FROM intellidoc.settings_history`);   // every version so far is now older than the retention period
    expect(aged).toBeGreaterThanOrEqual(2);
    await run(`UPDATE intellidoc.settings SET dockets_recipients = N'c@example.com'`);   // a recent version, which must stay
    const before = await count(`SELECT COUNT(*) AS n FROM intellidoc.settings_history`);
    const recent = before - aged;   // an update can leave more than one history row (the audit-column trigger updates the row a second time)
    expect(recent).toBeGreaterThanOrEqual(1);

    if (await builtIn()) {
      expect(await purgeOldHistory(pool)).toEqual({ tables: [], total: 0 });   // the server looks after it
      return;
    }
    const preview = await purgeOldHistory(pool, { preview: true });
    expect(preview.tables.find((t) => t.table === 'settings')?.rows).toBe(aged);
    expect(await count(`SELECT COUNT(*) AS n FROM intellidoc.settings_history`)).toBe(before);

    const done = await purgeOldHistory(pool);
    expect(done.tables.find((t) => t.table === 'settings')?.rows).toBe(aged);
    expect(await count(`SELECT COUNT(*) AS n FROM intellidoc.settings_history`)).toBe(recent);
    expect(await count(`SELECT temporal_type AS n FROM sys.tables WHERE name = N'settings' AND schema_id = SCHEMA_ID(N'intellidoc')`)).toBe(2);   // versioning is back on
    expect(await count(`SELECT COUNT(*) AS n FROM intellidoc.audit_log WHERE entity = N'history_purge'`)).toBe(1);
    expect(await purgeOldHistory(pool)).toEqual({ tables: [], total: 0 });   // nothing left to do
  });

  it('keeps writing history after a purge', async () => {
    const before = await count(`SELECT COUNT(*) AS n FROM intellidoc.settings_history`);
    await run(`UPDATE intellidoc.settings SET dockets_recipients = N'd@example.com'`);
    expect(await count(`SELECT COUNT(*) AS n FROM intellidoc.settings_history`)).toBeGreaterThan(before);
  });
});
