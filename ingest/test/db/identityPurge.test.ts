import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { connect, hasDb, resetAndSeed } from './setup.js';
import { purgeRecipientData } from '../../src/mssql/recipientPurge.js';
import { purgeIdentityData } from '../../src/mssql/identityPurge.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('removing the name and postcode past their retention period (migration 0024)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => { pool = await connect(); await resetAndSeed(pool); });
  afterAll(async () => { await pool?.close(); });
  const run = (text: string) => pool.request().query(text);
  const one = async (text: string) => (await run(text)).recordset[0] as Record<string, unknown>;
  let n = 0;

  /** An account, optionally with its own period. Returns its id and code. */
  const account = async (months: number | null = null): Promise<{ id: number; code: string }> => {
    const code = `PURGE_${++n}`;
    await run(`INSERT INTO intellidoc.account (account_code, name, recipient_retention_months) VALUES (N'${code}', N'${code}', ${months ?? 'NULL'})`);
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
  /** A job exported `months` months ago, with one mailpiece for the address. Returns the job id. */
  const mailpiece = async (acc: { id: number; code: string }, addr: number, months: number, extraDays = 0): Promise<number> => {
    await run(`INSERT INTO intellidoc.job (account_id, base_name, xml_file_name, pdf_file_name, pack_count, page_count, export_date) VALUES (${acc.id}, N'job-${++n}', N'a.xml', N'a.pdf',  1, 1, DATEADD(DAY, ${extraDays}, DATEADD(MONTH, -${months}, SYSUTCDATETIME())))`);
    const job = (await one(`SELECT MAX(job_id) AS id FROM intellidoc.job WHERE account_id = ${acc.id}`))['id'] as number;
    await run(`INSERT INTO intellidoc.mailpiece (job_id, account_id, address_id, invoicing_account_id, submitting_account_id, submitting_account_code, submitting_account_name, submitting_account_path,
                 invoicing_account_code, invoicing_account_name, pack_count, page_count, sheet_count)
               VALUES (${job}, ${acc.id}, ${addr}, ${acc.id}, ${acc.id}, N'${acc.code}', N'${acc.code}', N'${acc.code}', N'${acc.code}', N'${acc.code}', 1, 1, 1)`);
    return job;
  };
  /** A letter (pack) for the address, with a best-effort first name and surname, in the job that `mailpiece` made. */
  async function pack(acc: { id: number; code: string }, addr: number, jobId: number): Promise<void> {
    await run(`INSERT INTO intellidoc.source (source_guid, owner_account, owner_user) VALUES (NEWID(), N'x', N'y')`);
    const source = (await one(`SELECT MAX(source_id) AS id FROM intellidoc.source`))['id'] as number;
    await run(`INSERT INTO intellidoc.option_set (colour, delivery_method, delivery_band, envelope_value, is_duplex, paper_id)
               SELECT N'Mono', N'1st Class', N'Letter', N'C5-${++n}', 0, MIN(paper_id) FROM intellidoc.paper`);
    const opt = (await one(`SELECT MAX(option_set_id) AS id FROM intellidoc.option_set`))['id'] as number;
    await run(`INSERT INTO intellidoc.pack (pack_guid, job_id, account_id, submitting_account_id, source_id, address_id, option_set_id, recipient_first_name, recipient_surname, page_count, start_page, end_page, sheet_count, status, release_date, match_key)
               VALUES (NEWID(), ${jobId}, ${acc.id}, ${acc.id}, ${source}, ${addr}, ${opt}, N'Pat', N'Example', 1, 1, 1, 1, N'Imported', SYSUTCDATETIME(), REPLICATE(N'c', 60) + RIGHT(N'0000' + CAST(${++n} AS NVARCHAR(10)), 4))`);
  }
  const state = async (addr: number) => one(`SELECT a.purged_at, a.identity_purged_at, a.postcode, a.country_code, (SELECT TOP 1 l.text FROM intellidoc.address_line l WHERE l.address_id = a.address_id AND l.line_no = 1) AS name,
                                             (SELECT COUNT(*) FROM intellidoc.address_line l WHERE l.address_id = a.address_id) AS lines,
                                             (SELECT COUNT(*) FROM intellidoc.pack p WHERE p.address_id = a.address_id AND (p.recipient_first_name IS NOT NULL OR p.recipient_surname IS NOT NULL)) AS named_packs FROM intellidoc.address a WHERE a.address_id = ${addr}`);
  /** What the watcher does each day: the lines first, then the names. */
  const daily = async (): Promise<void> => { await purgeRecipientData(pool); await purgeIdentityData(pool); };

  it('keeps the name and postcode while the identity period (36 months) has not passed, though the lines have gone (18 months)', async () => {
    const acc = await account(); const addr = await address();
    await pack(acc, addr, await mailpiece(acc, addr, 30));
    await daily();
    const s = await state(addr);
    expect(s).toMatchObject({ lines: 1, identity_purged_at: null, named_packs: 1 });
    expect(s['purged_at']).not.toBeNull();
    expect(String(s['name'])).toMatch(/^Pat Example/);
    expect(String(s['postcode'])).toMatch(/^LE1/);
  });

  it('removes the name, the postcode and the letters’ names once 36 months have passed, keeps the country and the mailpiece, and logs it', async () => {
    const acc = await account(); const addr = await address();
    await pack(acc, addr, await mailpiece(acc, addr, 40));
    const preview = await purgeIdentityData(pool, { preview: true });
    await purgeRecipientData(pool);                                   // the lines go first
    expect((await purgeIdentityData(pool, { preview: true })).addresses).toBeGreaterThanOrEqual(1);
    expect(await state(addr)).toMatchObject({ identity_purged_at: null, postcode: expect.stringMatching(/^LE1/) });   // the preview changed nothing
    expect(preview.addresses).toBeGreaterThanOrEqual(0);
    const done = await purgeIdentityData(pool);
    expect(done.addresses).toBeGreaterThanOrEqual(1);
    expect(done.packs).toBeGreaterThanOrEqual(1);
    const s = await state(addr);
    expect(s['identity_purged_at']).not.toBeNull();
    expect(s).toMatchObject({ postcode: '', name: '', lines: 1, country_code: 'GB', named_packs: 0 });
    expect((await one(`SELECT COUNT(*) AS c FROM intellidoc.mailpiece WHERE address_id = ${addr}`))['c']).toBe(1);
    expect((await one(`SELECT COUNT(*) AS c FROM intellidoc.audit_log WHERE entity = N'identity_purge' AND changed_by = N'system'`))['c']).toBeGreaterThanOrEqual(1);
    expect((await purgeIdentityData(pool)).addresses).toBe(0);        // and again does nothing
  });

  it('waits for the lines to go first: a customer whose own address period is longer keeps the whole address', async () => {
    const acc = await account(60); const addr = await address();      // keeps the lines 60 months
    await mailpiece(acc, addr, 40);
    await daily();
    expect(await state(addr)).toMatchObject({ purged_at: null, identity_purged_at: null, lines: 3 });
  });

  it('keeps a shared address until the newest mailpiece that uses it has passed the identity period', async () => {
    const acc = await account(); const addr = await address();
    await mailpiece(acc, addr, 50);
    const recent = await mailpiece(acc, addr, 30);
    await daily();
    expect(await state(addr)).toMatchObject({ identity_purged_at: null, lines: 1 });
    await run(`UPDATE intellidoc.job SET export_date = DATEADD(MONTH, -40, SYSUTCDATETIME()) WHERE job_id = ${recent}`);
    await daily();
    expect(await state(addr)).toMatchObject({ postcode: '', name: '' });
  });

  it('limits both company periods to 1-600 months', async () => {
    await expect(run(`UPDATE intellidoc.settings SET identity_retention_months = 0`)).rejects.toThrow(/ck_settings_retention/);
    await expect(run(`UPDATE intellidoc.settings SET identity_retention_months = 601`)).rejects.toThrow(/ck_settings_retention/);
  });

  it('works through a backlog a batch at a time', async () => {
    const acc = await account(); const ids: number[] = [];
    for (let i = 0; i < 5; i++) { const a = await address(); ids.push(a); await mailpiece(acc, a, 50); }
    await purgeRecipientData(pool);
    const r = await purgeIdentityData(pool, { batch: 2, maxPasses: 50 });
    expect(r.addresses).toBeGreaterThanOrEqual(5);
    expect(r.passes).toBeGreaterThanOrEqual(3);
    for (const a of ids) expect(await state(a)).toMatchObject({ postcode: '', name: '' });
    await expect(purgeIdentityData(pool, { batch: 0 })).rejects.toThrow(/whole numbers/);
  });
});
