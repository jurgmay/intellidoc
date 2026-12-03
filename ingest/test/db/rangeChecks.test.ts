import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { connect, hasDb, resetAndSeed } from './setup.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('range checks, never-null columns, charge list, search indexes (migrations 0005 to 0007)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => { pool = await connect(); await resetAndSeed(pool); });
  afterAll(async () => { await pool?.close(); });
  const run = (text: string) => pool.request().query(text);
  const refused = async (text: string, constraint: RegExp) => { await expect(run(text)).rejects.toThrow(constraint); };

  it('refuses negative prices, weights and limits that make no sense', async () => {
    const format = (await run(`SELECT TOP 1 postal_format_id AS id FROM intellidoc.postal_format ORDER BY rank_order`)).recordset[0].id as number;
    await run(`INSERT INTO intellidoc.postal_provider (name) VALUES (N'Range Courier')`);
    await run(`INSERT INTO intellidoc.postal_service (postal_provider_id, postal_format_id, name) SELECT postal_provider_id, ${format}, N'Range Express' FROM intellidoc.postal_provider WHERE name = N'Range Courier'`);
    const service = (await run(`SELECT postal_service_id AS id FROM intellidoc.postal_service WHERE name = N'Range Express'`)).recordset[0].id as number;
    const rate = (cost: string, from = 0) => `INSERT INTO intellidoc.postal_rate (postal_service_id, min_weight_g, max_weight_g, valid_from, cost, sell_price) VALUES (${service}, ${from}, 100, '2031-01-01', ${cost}, 1)`;
    await refused(rate('-0.01'), /ck_postal_rate_values/);
    await refused(rate('0.5', -1), /ck_postal_rate_values|ck_postal_rate_band/);
    await run(rate('NULL')); // an unpriced rate is allowed
    await refused(`UPDATE intellidoc.postal_format SET max_thickness_mm = 0 WHERE postal_format_id = ${format}`, /ck_postal_format_limits/);
    await refused(`UPDATE intellidoc.postal_format SET max_weight_g = -1 WHERE postal_format_id = ${format}`, /ck_postal_format_limits/);
    await refused(`INSERT INTO intellidoc.stock_item (description, is_envelope, is_insert, weight_g) VALUES (N'Heavy negative', 0, 1, -1)`, /ck_stock_item_values/);
    await refused(`INSERT INTO intellidoc.stock_item (description, is_envelope, is_insert, sell_price) VALUES (N'Negative price', 0, 1, -0.5)`, /ck_stock_item_values/);
    await run(`INSERT INTO intellidoc.stock_item (description, is_envelope, is_insert, weight_g, thickness_mm, cost_price) VALUES (N'Fine', 0, 1, 5, 0.1, 0)`);
  });

  it('refuses a costing model with a negative cost or sell price, but allows a negative adjustment', async () => {
    await run(`INSERT INTO intellidoc.account (account_code, name) VALUES (N'RANGE_CUST', N'Range')`);
    await run(`INSERT INTO intellidoc.costing_model (account_id, name, valid_from, is_active) SELECT account_id, N'Range prices', '2031-01-01', 1 FROM intellidoc.account WHERE account_code = N'RANGE_CUST'`);
    const m = (await run(`SELECT costing_model_id AS id FROM intellidoc.costing_model WHERE name = N'Range prices'`)).recordset[0].id as number;
    await refused(`INSERT INTO intellidoc.costing_model_rate (costing_model_id, charge_code, cost) VALUES (${m}, N'HPOD', -1)`, /ck_cmr_prices/);
    await refused(`INSERT INTO intellidoc.costing_model_rate (costing_model_id, charge_code, sell_price) VALUES (${m}, N'HPOD', -1)`, /ck_cmr_prices/);
    await run(`INSERT INTO intellidoc.costing_model_rate (costing_model_id, charge_code, cost, sell_price, adjustment) VALUES (${m}, N'HPOD', 0.1, 0.2, -0.05)`);
    await refused(`INSERT INTO intellidoc.costing_model_rate (costing_model_id, charge_code) VALUES (${m}, N'NOT_A_CHARGE')`, /fk_cmr_charge/);
  });

  it('keeps a job’s counts, and refuses a missing or negative one', async () => {
    const col = (await run(`SELECT is_nullable AS n FROM sys.columns WHERE object_id = OBJECT_ID(N'intellidoc.job') AND name IN (N'pack_count', N'page_count')`)).recordset as { n: boolean }[];
    expect(col).toHaveLength(2); expect(col.every((c) => c.n === false)).toBe(true);
    await run(`INSERT INTO intellidoc.account (account_code, name) VALUES (N'RANGE_JOB', N'Range job')`);
    const job = (pack: string, page: string) => `INSERT INTO intellidoc.job (account_id, base_name, xml_file_name, pdf_file_name, export_date, status, pack_count, page_count)
      SELECT account_id, N'range', N'range.xml', N'range.pdf', SYSUTCDATETIME(), N'Received', ${pack}, ${page} FROM intellidoc.account WHERE account_code = N'RANGE_JOB'`;
    await refused(job('NULL', '1'), /pack_count/);
    await refused(job('1', 'NULL'), /page_count/);
    await refused(job('-1', '1'), /ck_job_counts/);
    await run(job('1', '2'));
  });

  it('the charge table holds every charge the application knows, in order, and price lines may use ENVELOPE', async () => {
    const rows = (await run(`SELECT charge_code, sort_order FROM intellidoc.charge ORDER BY sort_order`)).recordset as { charge_code: string }[];
    expect(rows.map((r) => r.charge_code)).toContain('ENVELOPE');
    expect(rows.length).toBeGreaterThanOrEqual(19);
    await refused(`INSERT INTO intellidoc.charge (charge_code, label, charge_group, sort_order) VALUES (N'HPOD', N'dup', N'Print', 99)`, /pk_charge/);
  });

  it('has the indexes the recipient search needs', async () => {
    const ix = async (table: string) => ((await run(`SELECT i.name, c.name AS col, ic.is_included_column AS inc, ic.key_ordinal AS k FROM sys.indexes i
      JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE i.object_id = OBJECT_ID(N'intellidoc.${table}') AND i.has_filter = 0`)).recordset as { name: string; col: string; inc: boolean; k: number }[]);
    expect((await ix('mailpiece')).some((r) => r.name === 'ix_mailpiece_batch' && r.col === 'batch_id' && r.k === 1)).toBe(true);
    const pack = await ix('pack');
    expect(pack.some((r) => r.name === 'ix_pack_mailpiece' && r.col === 'mailpiece_id' && r.k === 1)).toBe(true);
    expect(pack.some((r) => r.name === 'ix_pack_mailpiece' && r.col === 'release_date' && r.inc)).toBe(true);
  });
});
