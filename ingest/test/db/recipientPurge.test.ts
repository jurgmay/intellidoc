import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { connect, hasDb, resetAndSeed } from './setup.js';
import { purgeRecipientData } from '../../src/mssql/recipientPurge.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('removing recipient address lines past their retention period (migration 0012)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => { pool = await connect(); await resetAndSeed(pool); });
  afterAll(async () => { await pool?.close(); });
  const run = (text: string) => pool.request().query(text);
  const one = async (text: string) => (await run(text)).recordset[0] as Record<string, unknown>;
  let n = 0;

  /** An account, optionally with its own period. Returns its id and code. */
  const account = async (years: number | null = null): Promise<{ id: number; code: string }> => {
    const code = `PURGE_${++n}`;
    await run(`INSERT INTO intellidoc.account (account_code, name, recipient_retention_years) VALUES (N'${code}', N'${code}', ${years ?? 'NULL'})`);
    return { id: (await one(`SELECT account_id AS id FROM intellidoc.account WHERE account_code = N'${code}'`))['id'] as number, code };
  };
  /** An address with a name, two more lines and a postcode. */
  const address = async (): Promise<number> => {
    const k = ++n;
    await run(`INSERT INTO intellidoc.address (address_hash, postcode, country_code) VALUES (REPLICATE(N'a', 60) + RIGHT(N'0000' + CAST(${k} AS NVARCHAR(10)), 4), N'LE1 ${k}AA', N'GB')`);
    const id = (await one(`SELECT address_id AS id FROM intellidoc.address WHERE postcode = N'LE1 ${k}AA'`))['id'] as number;
    await run(`INSERT INTO intellidoc.address_line (address_id, line_no, text) VALUES (${id}, 1, N'Pat Example ${k}'), (${id}, 2, N'${k} Mill Lane'), (${id}, 3, N'Leicester')`);
    return id;
  };
  /** A job exported `years` years ago, with one mailpiece for the address. Returns the job id. */
  const mailpiece = async (acc: { id: number; code: string }, addr: number, years: number, extraDays = 0): Promise<number> => {
    await run(`INSERT INTO intellidoc.job (account_id, base_name, xml_file_name, pdf_file_name, pack_count, page_count, export_date) VALUES (${acc.id}, N'job-${++n}', N'a.xml', N'a.pdf',  1, 1, DATEADD(DAY, ${extraDays}, DATEADD(YEAR, -${years}, SYSUTCDATETIME())))`);
    const job = (await one(`SELECT MAX(job_id) AS id FROM intellidoc.job WHERE account_id = ${acc.id}`))['id'] as number;
    await run(`INSERT INTO intellidoc.mailpiece (job_id, account_id, address_id, invoicing_account_id, submitting_account_id, submitting_account_code, submitting_account_name, submitting_account_path,
                 invoicing_account_code, invoicing_account_name, pack_count, page_count, sheet_count)
               VALUES (${job}, ${acc.id}, ${addr}, ${acc.id}, ${acc.id}, N'${acc.code}', N'${acc.code}', N'${acc.code}', N'${acc.code}', N'${acc.code}', 1, 1, 1)`);
    return job;
  };
  const state = async (addr: number) => one(`SELECT a.purged_at, a.postcode, a.address_hash, (SELECT COUNT(*) FROM intellidoc.address_line l WHERE l.address_id = a.address_id) AS lines FROM intellidoc.address a WHERE a.address_id = ${addr}`);
  const purge = (preview = false) => purgeRecipientData(pool, { preview });

  it('leaves recent mail alone, and previews without changing anything', async () => {
    const waiting = (await purge(true)).addresses;     // whatever the seed left (an address nothing uses is due at once)
    const acc = await account(); const addr = await address();
    await mailpiece(acc, addr, 1);
    expect((await purge(true)).addresses).toBe(waiting);
    await purge();
    expect(await state(addr)).toMatchObject({ purged_at: null, lines: 3 });
  });

  it('removes the lines after the name from mail past the company period, keeps the name, postcode and mailpiece, changes the hash, and logs it', async () => {
    const acc = await account(); const addr = await address();
    await mailpiece(acc, addr, 8);
    const before = await state(addr);
    const preview = await purge(true);
    expect(preview.addresses).toBeGreaterThanOrEqual(1);
    expect(preview.lines).toBeGreaterThanOrEqual(2);
    expect(await state(addr)).toMatchObject({ purged_at: null, lines: 3 });          // preview changed nothing
    const done = await purge();
    expect(done.addresses).toBeGreaterThanOrEqual(1);
    const after = await state(addr);
    expect(after['purged_at']).not.toBeNull();
    expect(after).toMatchObject({ postcode: before['postcode'], lines: 1 });
    expect(after['address_hash']).not.toBe(before['address_hash']);
    expect(String(after['address_hash'])).toMatch(/^[0-9a-f]{64}$/);
    expect((await one(`SELECT text FROM intellidoc.address_line WHERE address_id = ${addr}`))['text']).toMatch(/^Pat Example/);
    expect((await one(`SELECT COUNT(*) AS c FROM intellidoc.mailpiece WHERE address_id = ${addr}`))['c']).toBe(1);
    expect((await one(`SELECT COUNT(*) AS c FROM intellidoc.address WHERE address_hash = N'${String(before['address_hash'])}'`))['c']).toBe(0);   // never matched again
    expect((await one(`SELECT COUNT(*) AS c FROM intellidoc.audit_log WHERE entity = N'recipient_purge' AND changed_by = N'system'`))['c']).toBeGreaterThanOrEqual(1);
    expect((await purge()).addresses).toBe(0);                                         // and again does nothing
  });

  it('keeps a shared address until the newest mailpiece that uses it has passed its period', async () => {
    const acc = await account(); const addr = await address();
    await mailpiece(acc, addr, 9);
    const recent = await mailpiece(acc, addr, 1);
    await purge();
    expect(await state(addr)).toMatchObject({ purged_at: null, lines: 3 });
    await run(`UPDATE intellidoc.job SET export_date = DATEADD(YEAR, -8, SYSUTCDATETIME()) WHERE job_id = ${recent}`);
    await purge();
    expect(await state(addr)).toMatchObject({ lines: 1 });
  });

  it('uses the customer’s own period instead of the company one', async () => {
    const short = await account(1); const long = await account(10); const dflt = await account();
    const a1 = await address(); const a2 = await address(); const a3 = await address();
    await mailpiece(short, a1, 2);      // 2 years old, customer keeps 1: due though the company keeps 7
    await mailpiece(long, a2, 8);       // 8 years old, customer keeps 10: not due though the company keeps 7
    await mailpiece(dflt, a3, 2);       // company period: not due
    await purge();
    expect(await state(a1)).toMatchObject({ lines: 1 });
    expect(await state(a2)).toMatchObject({ purged_at: null, lines: 3 });
    expect(await state(a3)).toMatchObject({ purged_at: null, lines: 3 });
    await run(`UPDATE intellidoc.settings SET recipient_retention_years = 1`);
    await purge();
    expect(await state(a3)).toMatchObject({ lines: 1 });                               // the company setting moved
    expect(await state(a2)).toMatchObject({ purged_at: null, lines: 3 });              // the customer's own did not
    await run(`UPDATE intellidoc.settings SET recipient_retention_years = 7`);
  });

  it('counts packs as well as mailpieces', async () => {
    const acc = await account(); const addr = await address();
    await mailpiece(acc, addr, 9);
    const job = (await one(`SELECT MAX(job_id) AS id FROM intellidoc.job WHERE account_id = ${acc.id}`))['id'] as number;
    await run(`INSERT INTO intellidoc.source (source_guid, owner_account, owner_user) VALUES (NEWID(), N'x', N'y')`);
    const source = (await one(`SELECT MAX(source_id) AS id FROM intellidoc.source`))['id'] as number;
    await run(`INSERT INTO intellidoc.option_set (colour, delivery_method, delivery_band, envelope_value, is_duplex, paper_id)
               SELECT N'Mono', N'1st Class', N'Letter', N'C5-${++n}', 0, MIN(paper_id) FROM intellidoc.paper`);
    const opt = (await one(`SELECT MAX(option_set_id) AS id FROM intellidoc.option_set`))['id'] as number;
    const pack = async (jobId: number): Promise<void> => {
      await run(`INSERT INTO intellidoc.pack (pack_guid, job_id, account_id, submitting_account_id, source_id, address_id, option_set_id, page_count, start_page, end_page, sheet_count, status, release_date, match_key)
                 VALUES (NEWID(), ${jobId}, ${acc.id}, ${acc.id}, ${source}, ${addr}, ${opt}, 1, 1, 1, 1, N'Imported', SYSUTCDATETIME(), REPLICATE(N'b', 60) + RIGHT(N'0000' + CAST(${++n} AS NVARCHAR(10)), 4))`);
    };
    // a recent job with a pack (and no mailpiece) for the same address keeps it
    await run(`INSERT INTO intellidoc.job (account_id, base_name, xml_file_name, pdf_file_name, pack_count, page_count, export_date) VALUES (${acc.id}, N'job-${++n}', N'a.xml', N'a.pdf',  1, 1, SYSUTCDATETIME())`);
    const recent = (await one(`SELECT MAX(job_id) AS id FROM intellidoc.job WHERE account_id = ${acc.id}`))['id'] as number;
    await pack(recent);
    await purge();
    expect(await state(addr)).toMatchObject({ purged_at: null, lines: 3 });
    await run(`UPDATE intellidoc.job SET export_date = DATEADD(YEAR, -8, SYSUTCDATETIME()) WHERE job_id = ${recent}`);
    await purge();
    expect(await state(addr)).toMatchObject({ lines: 1 });
    expect(job).toBeGreaterThan(0);
  });

  it('works through a backlog a batch at a time', async () => {
    const acc = await account();
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) { const a = await address(); ids.push(a); await mailpiece(acc, a, 9); }
    const r = await purgeRecipientData(pool, { batch: 2, maxPasses: 50 });
    expect(r.addresses).toBeGreaterThanOrEqual(5);
    expect(r.passes).toBeGreaterThanOrEqual(3);
    for (const a of ids) expect(await state(a)).toMatchObject({ lines: 1 });
    await expect(purgeRecipientData(pool, { batch: 0 })).rejects.toThrow(/whole numbers/);
  });

  it('limits a customer’s period to 1-50 years', async () => {
    await expect(run(`INSERT INTO intellidoc.account (account_code, name, recipient_retention_years) VALUES (N'PURGE_BAD0', N'x', 0)`)).rejects.toThrow(/ck_account_retention/);
    await expect(run(`INSERT INTO intellidoc.account (account_code, name, recipient_retention_years) VALUES (N'PURGE_BAD51', N'x', 51)`)).rejects.toThrow(/ck_account_retention/);
  });
});
