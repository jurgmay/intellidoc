import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sql from 'mssql';
import { assertScratchDatabase } from '../../../ingest/src/mssql/devDb.js';
import { connect as connectIngest, resetAndSeed } from '../../../ingest/test/db/setup.js';
import { ingest } from '../../../ingest/src/ingest.js';
import { loadReferenceData } from '../../../ingest/src/mssql/reference.js';
import { MssqlRepository } from '../../../ingest/src/mssql/repository.js';
import { buildXml, FakePdf } from '../../../ingest/test/helpers.js';
import { MssqlDocketStore } from '../../src/dockets/mssqlStore.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
const cs = process.env['INTELLIDOC_TEST_DB'];
describe.skipIf(!cs)('MssqlDocketStore', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let ipool: Awaited<ReturnType<typeof connectIngest>>; let store: MssqlDocketStore; let codes: number[]; let jobId: number;
  const run = (text: string) => pool.request().query(text);

  beforeAll(async () => {
    pool = new sql.ConnectionPool(cs!); await pool.connect();
    await assertScratchDatabase(pool, /test|scratch|tmp/i);
    ipool = await connectIngest(); await resetAndSeed(ipool); store = new MssqlDocketStore(pool);
    const { xml, pages } = buildXml([{ first: 'Ann', surname: 'Patel', lines: ['Ann Patel', '1 High Street', 'Town', 'AB1 2CD'] }, { first: 'Joe', surname: 'Patel', lines: ['Joe Patel', '2 High Street', 'Town', 'AB1 2CD'] }]);
    await ingest(xml, 'job-docket.xml', 'job-docket.pdf', { ref: await loadReferenceData(ipool), pdf: new FakePdf(pages), repo: new MssqlRepository(ipool) });
    jobId = (await run(`SELECT job_id AS n FROM intellidoc.job WHERE base_name = N'job-docket'`)).recordset[0].n;
    codes = (await run(`SELECT batch_code AS c FROM intellidoc.batch WHERE job_id = ${jobId} ORDER BY batch_code`)).recordset.map((r) => Number(r.c));
  });
  afterAll(async () => { await pool?.close(); await ipool?.close(); });

  it('describes a batch: customer, service, mailing date, mailpieces, and that it can be docketed', async () => {
    const r = await store.lookup([codes[0]!, 999999999]);
    expect(r.unknown).toEqual([999999999]);
    expect(r.batches).toHaveLength(1);
    expect(r.batches[0]).toMatchObject({ batchCode: codes[0], status: 'Created', canDocket: true, docketedAt: null });
    expect(r.batches[0]!.mailingDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.batches[0]!.mailpieces).toBeGreaterThan(0);
    expect(r.batches[0]!.service).toMatch(/\(.+\)$/);
  });

  it('lists the batches waiting to be docketed, and not one whose job PDF has not arrived', async () => {
    expect((await store.pending()).map((b) => b.batchCode)).toContain(codes[0]);
    await run(`UPDATE intellidoc.job SET status = N'Awaiting PDF' WHERE job_id = ${jobId}`);
    expect((await store.pending()).map((b) => b.batchCode)).not.toContain(codes[0]);
    await run(`UPDATE intellidoc.job SET status = N'Received' WHERE job_id = ${jobId}`);
  });

  it('holds a batch whose job PDF has not arrived, and lets it go once it has', async () => {
    await run(`UPDATE intellidoc.job SET status = N'Awaiting PDF' WHERE job_id = ${jobId}`);
    const held = await store.lookup([codes[0]!]);
    expect(held.batches[0]).toMatchObject({ canDocket: false, reason: 'Waiting for the PDF of its job.' });
    expect((await store.confirm([codes[0]!], 'sam@example.com')).refused).toEqual([{ code: codes[0], reason: 'Waiting for the PDF of its job.' }]);
    await run(`UPDATE intellidoc.job SET status = N'Received' WHERE job_id = ${jobId}`);
  });

  it('dockets a batch: status, an event naming who did it, and a second try is refused with the date', async () => {
    const r = await store.confirm([codes[0]!, 999999999], 'sam@example.com');
    expect(r.docketed).toEqual([codes[0]]);
    expect(r.refused).toEqual([{ code: 999999999, reason: 'No batch has this code.' }]);
    const ev = (await run(`SELECT e.event_type, e.recorded_by FROM intellidoc.batch_event e JOIN intellidoc.batch b ON b.batch_id = e.batch_id WHERE b.batch_code = ${codes[0]} ORDER BY e.batch_event_id`)).recordset;
    expect(ev.map((e) => e.event_type)).toEqual(['Created', 'Docketed']);
    expect(ev[1]!.recorded_by).toBe('sam@example.com');
    expect((await run(`SELECT current_status AS s FROM intellidoc.batch WHERE batch_code = ${codes[0]}`)).recordset[0].s).toBe('Docketed');
    const again = await store.confirm([codes[0]!], 'sam@example.com');
    expect(again.docketed).toEqual([]);
    expect(again.refused[0]!.reason).toMatch(/^Already docketed on \d{2}\/\d{2}\/\d{4}\.$/);
    expect((await store.lookup([codes[0]!])).batches[0]).toMatchObject({ canDocket: false });
  });

  it('refuses a cancelled batch', async () => {
    const code = codes[1] ?? codes[0]!;
    if (codes.length < 2) return;   // the job made a single batch: nothing left to cancel
    await run(`UPDATE intellidoc.batch SET current_status = N'Cancelled' WHERE batch_code = ${code}`);
    expect((await store.confirm([code], 'sam@example.com')).refused).toEqual([{ code, reason: 'The batch was cancelled.' }]);
  });

  it('shows the inserter status and the spoils runs of a batch', async () => {
    const code = codes[0]!;
    const id = Number((await run(`SELECT batch_id AS n FROM intellidoc.batch WHERE batch_code = ${code}`)).recordset[0].n);
    let r = (await store.spoils([code, 999999999]));
    expect(r.unknown).toEqual([999999999]);
    expect(r.batches[0]).toMatchObject({ batchCode: code, running: false, output: null, spoilt: null, runs: [] });
    await run(`INSERT INTO intellidoc.mrdf_file (batch_id, kind, file_name, record_count) VALUES (${id}, N'Lock', N'${code}.ilk', 0), (${id}, N'Select', N'${code}.sel', 1), (${id}, N'Output', N'${code}.out', 2)`);
    const out = Number((await run(`SELECT mrdf_file_id AS n FROM intellidoc.mrdf_file WHERE batch_id = ${id} AND kind = N'Output'`)).recordset[0].n);
    // sequence numbers are given when the print files are made, which this test does not do
    await run(`UPDATE m SET sequence_number = x.n FROM intellidoc.mailpiece AS m INNER JOIN (SELECT mailpiece_id, ROW_NUMBER() OVER (ORDER BY mailpiece_id) AS n FROM intellidoc.mailpiece WHERE batch_id = ${id}) AS x ON x.mailpiece_id = m.mailpiece_id WHERE m.sequence_number IS NULL`);
    const mp = (await run(`SELECT TOP 2 mailpiece_id AS m, sequence_number AS s FROM intellidoc.mailpiece WHERE batch_id = ${id} ORDER BY sequence_number`)).recordset;
    for (const [i, m] of mp.entries()) await run(`INSERT INTO intellidoc.mrdf_output_record (mrdf_file_id, batch_id, mailpiece_id, sequence_number, account_identifier, machine_id, operator_id, mailpiece_status, disposition, disposition_text, cause_bin, cause_bin_text, status_source, exit_location, inserted_at, mode)
      VALUES (${out}, ${id}, ${m.m}, ${m.s}, N'', N'', N'', N'${i === 0 ? 'Good' : 'Bad'}', N'1', N'', N'', N'', N'', N'', SYSUTCDATETIME(), N'')`);
    const runId = Number((await run(`INSERT INTO intellidoc.spoils_run (batch_id, run_number, mailpiece_count, page_count) OUTPUT inserted.spoils_run_id VALUES (${id}, 1, 1, 2)`)).recordset[0].spoils_run_id);
    await run(`INSERT INTO intellidoc.spoils_run_mailpiece (spoils_run_id, mailpiece_id, batch_id, sequence_number) VALUES (${runId}, ${mp[1].m}, ${id}, ${mp[1].s})`);
    r = await store.spoils([code]);
    expect(r.batches[0]).toMatchObject({ running: true, output: { good: 1, bad: 1 }, spoilt: 1, runs: [{ runNumber: 1, mailpieces: 1, sequences: [Number(mp[1].s)], docketedAt: null, docketedBy: null }] });
    await run(`UPDATE intellidoc.spoils_run SET docketed_at = '2026-07-02 09:30:00', docketed_by = N'sam' WHERE spoils_run_id = ${runId}`);
    expect((await store.spoils([code])).batches[0]!.runs[0]).toMatchObject({ docketedAt: '2026-07-02T10:30:00', docketedBy: 'sam' });   // UK time
    await run(`DELETE FROM intellidoc.spoils_run_mailpiece; DELETE FROM intellidoc.spoils_run; DELETE FROM intellidoc.mrdf_output_record; DELETE FROM intellidoc.mrdf_file`);
  });

  it('leaves named mailpieces off a batch docket, refuses what cannot be left off, and shows the docketed batch as waiting', async () => {
    const { xml, pages } = buildXml([{ first: 'Ann', surname: 'Patel', lines: ['Ann Patel', '1 High Street', 'Town', 'AB1 2CD'] }, { first: 'Joe', surname: 'Patel', lines: ['Joe Patel', '2 High Street', 'Town', 'AB1 2CD'] }]);
    await ingest(xml, 'job-held.xml', 'job-held.pdf', { ref: await loadReferenceData(ipool), pdf: new FakePdf(pages), repo: new MssqlRepository(ipool) });
    const code = Number((await run(`SELECT b.batch_code AS c FROM intellidoc.batch b JOIN intellidoc.job j ON j.job_id = b.job_id WHERE j.base_name = N'job-held'`)).recordset[0].c);
    // sequence numbers are given when the print files are made, which this test does not do
    await run(`UPDATE m SET sequence_number = x.n FROM intellidoc.mailpiece AS m INNER JOIN (SELECT mp.mailpiece_id, ROW_NUMBER() OVER (ORDER BY mp.mailpiece_id) AS n FROM intellidoc.mailpiece mp INNER JOIN intellidoc.batch b ON b.batch_id = mp.batch_id WHERE b.batch_code = ${code}) AS x ON x.mailpiece_id = m.mailpiece_id WHERE m.sequence_number IS NULL`);
    const n = (await store.lookup([code])).batches[0]!.mailpieces;
    expect((await store.confirm([code], 'sam@example.com', { [code]: [n + 5] })).refused[0]!.reason).toBe(`Batch ${code} has no mailpiece ${n + 5}.`);
    expect((await store.confirm([code], 'sam@example.com', { [code]: Array.from({ length: n }, (_, i) => i + 1) })).refused[0]!.reason).toMatch(/Every mailpiece/);
    expect((await store.lookup([code])).batches[0]!.status).not.toBe('Docketed');
    const r = await store.confirm([code], 'sam@example.com', { [code]: [1] });
    expect(r.docketed).toEqual([code]); expect(r.held).toEqual([{ code, mailpieces: 1 }]);
    const runs = (await run(`SELECT sr.kind, sr.docketed_at, (SELECT COUNT(*) FROM intellidoc.spoils_run_mailpiece x WHERE x.spoils_run_id = sr.spoils_run_id) AS n FROM intellidoc.spoils_run sr JOIN intellidoc.batch b ON b.batch_id = sr.batch_id WHERE b.batch_code = ${code}`)).recordset;
    expect(runs).toHaveLength(1); expect(runs[0]).toMatchObject({ kind: 'Held', docketed_at: null, n: 1 });
    const again = (await store.lookup([code])).batches[0]!;
    expect(again).toMatchObject({ status: 'Docketed', heldSequences: [1], canDocket: true });
    expect((await store.pending()).map((b) => b.batchCode)).toContain(code);
    expect((await store.confirm([code], 'sam@example.com')).refused[0]!.reason).toMatch(/docketed already/);
    expect((await store.spoils([code])).batches[0]!.runs).toEqual([]);   // a held run is not a reprint
  });
});
