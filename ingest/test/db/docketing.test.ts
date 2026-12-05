import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { connect, hasDb, resetAndSeed } from './setup.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('docketing groundwork (migration 0013)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => { pool = await connect(); await resetAndSeed(pool); });
  afterAll(async () => { await pool?.close(); });
  const text = async (query: string): Promise<string> => { const r = (await pool.request().query(query)).recordset[0] as Record<string, unknown>; return String(Object.values(r)[0]); };

  it('finds the next working day, skipping weekends and bank holidays', async () => {
    const next = (d: string) => text(`SELECT CONVERT(CHAR(10), intellidoc.next_working_day('${d}'), 23)`);
    expect(await next('2026-12-03')).toBe('2026-12-04');   // Thursday -> Friday
    expect(await next('2026-12-04')).toBe('2026-12-07');   // Friday -> Monday
    expect(await next('2026-04-02')).toBe('2026-04-07');   // Thursday before Good Friday: Friday and Easter Monday are bank holidays
    expect(await next('2026-12-24')).toBe('2026-12-29');   // Christmas Day, the weekend and the substitute Boxing Day
    expect(await next('2027-12-24')).toBe('2027-12-29');   // 25th is a Saturday: Monday 27th and Tuesday 28th are the substitute days
  });

  it('gives a same-day service the day it was made in UK time, and any other service the next working day', async () => {
    const day = (at: string, same: number) => text(`SELECT CONVERT(CHAR(10), intellidoc.mailing_date('${at}', ${same}), 23)`);
    expect(await day('2026-12-03 10:00:00', 1)).toBe('2026-12-03');
    expect(await day('2026-12-03 10:00:00', 0)).toBe('2026-12-04');
    expect(await day('2026-07-01 23:30:00', 1)).toBe('2026-07-02');   // 00:30 on the 2nd in British Summer Time
    expect(await day('2026-12-01 23:30:00', 1)).toBe('2026-12-01');   // GMT: still the 1st
    expect(await day('2026-12-04 10:00:00', 0)).toBe('2026-12-07');
  });

  it('names Docketed, not Despatched, in the batch status and event checks', async () => {
    const defs = (await pool.request().query(`SELECT definition FROM sys.check_constraints WHERE schema_id = SCHEMA_ID(N'intellidoc') AND name IN (N'ck_batch_status', N'ck_batch_event_type')`)).recordset.map((r) => String(r.definition));
    expect(defs).toHaveLength(2);
    for (const d of defs) { expect(d).toContain('Docketed'); expect(d).not.toContain('Despatched'); }
  });

  it('keeps the docket files table to the five kinds', async () => {
    await expect(pool.request().query(`INSERT INTO intellidoc.docket_file (kind, posting_date, file_name) VALUES (N'Nonsense', '2026-12-04', N'x.xlsx')`)).rejects.toThrow(/ck_docket_file_kind/);
    await pool.request().query(`INSERT INTO intellidoc.docket_file (kind, posting_date, file_name) VALUES (N'MailingSummary', '2026-12-04', N'x.xlsx')`);
    expect(await text(`SELECT COUNT(*) FROM intellidoc.docket_file`)).toBe('1');
  });

  it('starts with bank holidays for 2026 and 2027, and an empty list of docket e-mail recipients', async () => {
    expect(Number(await text(`SELECT COUNT(*) FROM intellidoc.bank_holiday WHERE holiday_date BETWEEN '2026-01-01' AND '2027-12-31'`))).toBe(16);
    expect(await text(`SELECT dockets_recipients FROM intellidoc.settings`)).toBe('');
  });

  it('has the 2028 bank holidays, so mail is not posted on them', async () => {
    const next = (d: string) => text(`SELECT CONVERT(CHAR(10), intellidoc.next_working_day('${d}'), 23)`);
    expect(Number(await text(`SELECT COUNT(*) FROM intellidoc.bank_holiday WHERE holiday_date BETWEEN '2028-01-01' AND '2028-12-31'`))).toBe(8);
    expect(await next('2028-04-13')).toBe('2028-04-18'); // Good Friday and Easter Monday are skipped
    expect(await next('2028-12-22')).toBe('2028-12-27'); // Christmas Day and Boxing Day are skipped
  });
});
