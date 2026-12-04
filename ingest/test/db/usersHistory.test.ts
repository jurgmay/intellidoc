import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { connect, hasDb, resetAndSeed } from './setup.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('people and configuration history (migrations 0008 and 0009)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => { pool = await connect(); await resetAndSeed(pool); });
  afterAll(async () => { await pool?.close(); });
  const run = (text: string) => pool.request().query(text);
  const one = async (text: string) => (await run(text)).recordset[0] as Record<string, unknown>;

  it('links audit rows to the person by e-mail, whoever wrote them, and leaves unknown text unlinked', async () => {
    await run(`INSERT INTO intellidoc.app_user (entra_object_id, email, display_name, roles) VALUES (N'oid-jo', N'jo@latcham.co.uk', N'Jo Staff', N'User')`);
    const jo = (await one(`SELECT app_user_id AS id FROM intellidoc.app_user WHERE entra_object_id = N'oid-jo'`))['id'];
    await run(`INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary) VALUES (N'jo@latcham.co.uk', N'customer', 1, N'by Jo'), (N'system', N'customer', 1, N'by the import')`);
    await run(`INSERT INTO intellidoc.settings_audit (changed_by, setting_name, old_value, new_value) VALUES (N'jo@latcham.co.uk', N'x', N'1', N'2'), (N'nobody@example.com', N'x', N'2', N'3')`);
    expect((await run(`SELECT summary, app_user_id AS id FROM intellidoc.audit_log ORDER BY audit_id`)).recordset.map((r) => r['id'])).toEqual([jo, null]);
    expect((await run(`SELECT app_user_id AS id FROM intellidoc.settings_audit ORDER BY audit_id`)).recordset.map((r) => r['id'])).toEqual([jo, null]);
  });

  it('refuses a second row for the same Entra person, and a user who is still referred to cannot be deleted', async () => {
    await expect(run(`INSERT INTO intellidoc.app_user (entra_object_id, email, display_name) VALUES (N'oid-jo', N'other@latcham.co.uk', N'Other')`)).rejects.toThrow(/uq_app_user_entra/);
    await expect(run(`DELETE FROM intellidoc.app_user WHERE entra_object_id = N'oid-jo'`)).rejects.toThrow(/fk_audit_log_user|fk_settings_audit_user/);
  });

  it('keeps the old row of an account when it is changed or deleted', async () => {
    await run(`INSERT INTO intellidoc.account (account_code, name) VALUES (N'HIST', N'Before')`);
    const id = (await one(`SELECT account_id AS id FROM intellidoc.account WHERE account_code = N'HIST'`))['id'];
    expect((await run(`SELECT COUNT(*) AS n FROM intellidoc.account_history WHERE account_id = ${id}`)).recordset[0]['n']).toBe(0);
    await run(`WAITFOR DELAY '00:00:00.050'; UPDATE intellidoc.account SET name = N'After' WHERE account_id = ${id}`);
    const hist = (await run(`SELECT name FROM intellidoc.account FOR SYSTEM_TIME ALL WHERE account_id = ${id} ORDER BY sys_start`)).recordset.map((r) => r['name']);
    expect(hist).toEqual(['Before', 'After']);
    await run(`DELETE FROM intellidoc.account WHERE account_id = ${id}`);
    // The audit-column trigger updates the row a second time in the same transaction, and SQL Server keeps the version that second update replaced as a history row with an empty
    // period (sys_start = sys_end). Those rows never match FOR SYSTEM_TIME AS OF; a reader who lists every version leaves them out with sys_end > sys_start.
    const kept = (await run(`SELECT name, sys_start, sys_end FROM intellidoc.account_history WHERE account_id = ${id} ORDER BY sys_start, sys_end`)).recordset as { name: string; sys_start: Date; sys_end: Date }[];
    expect(kept.every((r) => r.sys_end >= r.sys_start)).toBe(true);
    const real = kept.filter((r) => r.sys_end > r.sys_start);
    expect(real.map((r) => r.name)).toEqual(['Before', 'After']);
    expect((await run(`SELECT COUNT(*) AS n FROM intellidoc.account WHERE account_id = ${id}`)).recordset[0]['n']).toBe(0);
  });

  it('keeps history for a rate and for the settings row, and a change made by hand is recorded too', async () => {
    const before = (await one(`SELECT COUNT(*) AS n FROM intellidoc.settings_history`))['n'] as number;
    await run(`UPDATE intellidoc.settings SET machine_enclosing_min_mailpieces = machine_enclosing_min_mailpieces + 1`);
    expect((await one(`SELECT COUNT(*) AS n FROM intellidoc.settings_history`))['n']).toBe(before + 1);
    expect((await one(`SELECT COUNT(*) AS n FROM sys.tables WHERE temporal_type = 2 AND SCHEMA_NAME(schema_id) = N'intellidoc'`))['n']).toBe(9);
  });

  it('hides the period columns from SELECT * and from inserts without a column list', async () => {
    const cols = Object.keys((await run(`SELECT * FROM intellidoc.postal_rate WHERE 1 = 0`)).recordset.columns);
    expect(cols).not.toContain('sys_start');
    expect(cols).not.toContain('sys_end');
  });

  it('refuses TRUNCATE while history is on', async () => {
    await expect(run(`TRUNCATE TABLE intellidoc.costing_model_rate`)).rejects.toThrow(/system-versioned|SYSTEM_VERSIONING|truncate/i);
  });

  it('can be dropped and rebuilt (the test set-up switches versioning off first)', async () => {
    await resetAndSeed(pool);
    expect((await one(`SELECT COUNT(*) AS n FROM sys.tables WHERE temporal_type = 2 AND SCHEMA_NAME(schema_id) = N'intellidoc'`))['n']).toBe(9);
  });
});
