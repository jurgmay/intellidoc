import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { connect, hasDb, resetAndSeed } from './setup.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('audit columns and row version', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => { pool = await connect(); await resetAndSeed(pool); });
  afterAll(async () => { await pool?.close(); });

  // One batch per scenario: the session context belongs to a connection, and each request may use a different one.
  const one = async (text: string) => (await pool.request().query(text)).recordset[0] as Record<string, unknown>;

  it('dates and names a new row, then the first change, and moves the row version', async () => {
    const r = await one(`
      EXEC sys.sp_set_session_context @key = N'actor', @value = N'ann@latcham.co.uk';
      INSERT INTO intellidoc.paper (name, batch_name) VALUES (N'Audit A4', N'AUDIT A4');
      DECLARE @id INT = SCOPE_IDENTITY();
      SELECT created_by, DATEDIFF(MINUTE, created_at, SYSUTCDATETIME()) AS age, updated_at, updated_by, CAST(row_version AS BIGINT) AS v1 INTO #a FROM intellidoc.paper WHERE paper_id = @id;
      EXEC sys.sp_set_session_context @key = N'actor', @value = N'bob@latcham.co.uk';
      UPDATE intellidoc.paper SET paper_code = N'X' WHERE paper_id = @id;
      SELECT a.created_by, a.age, a.updated_at AS before_at, a.updated_by AS before_by, a.v1, p.updated_at, p.updated_by, CAST(p.row_version AS BIGINT) AS v2
      FROM #a a CROSS JOIN intellidoc.paper p WHERE p.paper_id = @id;
      EXEC sys.sp_set_session_context @key = N'actor', @value = NULL;`);
    expect(r['created_by']).toBe('ann@latcham.co.uk');
    expect(Number(r['age'])).toBeLessThanOrEqual(1);
    expect(r['before_at']).toBeNull(); expect(r['before_by']).toBeNull();
    expect(r['updated_by']).toBe('bob@latcham.co.uk');
    expect(r['updated_at']).toBeInstanceOf(Date);
    expect(BigInt(String(r['v2']))).toBeGreaterThan(BigInt(String(r['v1'])));
  });

  it('names the SQL login when nobody has been named', async () => {
    const r = await one(`
      INSERT INTO intellidoc.paper (name, batch_name) VALUES (N'Audit A3', N'AUDIT A3');
      DECLARE @id INT = SCOPE_IDENTITY();
      UPDATE intellidoc.paper SET paper_code = N'Y' WHERE paper_id = @id;
      SELECT created_by, updated_by, SUSER_SNAME() AS me FROM intellidoc.paper WHERE paper_id = @id;`);
    expect(r['created_by']).toBe(r['me']); expect(r['updated_by']).toBe(r['me']);
  });

  it('dates a job from its export date, and the costing model rows are dated and named', async () => {
    const cols = (await pool.request().query(`
      SELECT OBJECT_NAME(object_id) + '.' + name AS c FROM sys.columns
      WHERE object_id IN (OBJECT_ID(N'intellidoc.job'), OBJECT_ID(N'intellidoc.costing_model_rate'), OBJECT_ID(N'intellidoc.costing_model_postage'), OBJECT_ID(N'intellidoc.costing_model_envelope')) AND name IN (N'created_at', N'created_by')`))
      .recordset.map((x) => x['c'] as string).sort();
    expect(cols).toEqual(['costing_model_envelope.created_at', 'costing_model_envelope.created_by', 'costing_model_postage.created_at', 'costing_model_postage.created_by',
      'costing_model_rate.created_at', 'costing_model_rate.created_by', 'job.created_at']);
  });

  it('has a row version and an update trigger on every table people edit', async () => {
    const tables = ['account', 'brand', 'stock_item', 'account_envelope', 'costing_model', 'postal_rate', 'paper', 'envelope_size', 'insert_size'];
    const rows = (await pool.request().query(`
      SELECT t.name,
             (SELECT COUNT(*) FROM sys.columns c WHERE c.object_id = t.object_id AND c.name IN (N'created_at', N'created_by', N'updated_at', N'updated_by')) AS stamps,
             (SELECT COUNT(*) FROM sys.columns c JOIN sys.types y ON y.user_type_id = c.user_type_id WHERE c.object_id = t.object_id AND c.name = N'row_version' AND y.name = N'timestamp') AS rv,
             (SELECT COUNT(*) FROM sys.triggers g WHERE g.parent_id = t.object_id AND g.is_disabled = 0) AS trg
      FROM sys.tables t WHERE t.schema_id = SCHEMA_ID(N'intellidoc') AND t.name IN (${tables.map((x) => `N'${x}'`).join(',')})`)).recordset;
    expect(rows.map((x) => x['name']).sort()).toEqual([...tables].sort());
    for (const x of rows) expect([x['name'], x['stamps'], x['rv'], x['trg']]).toEqual([x['name'], 4, 1, 1]);
  });
});
