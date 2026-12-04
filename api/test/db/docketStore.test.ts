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
});
