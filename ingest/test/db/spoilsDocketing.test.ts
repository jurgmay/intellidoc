import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type sql from 'mssql';
import { ingest } from '../../src/ingest.js';
import { loadReferenceData } from '../../src/mssql/reference.js';
import { MssqlRepository } from '../../src/mssql/repository.js';
import { sqlSchedulerDeps } from '../../src/dockets/auto.js';
import { loadDataBatches, loadSpoilsDataBatches, makeDataFilesForSpoilsRuns, mergeDataBatches } from '../../src/dockets/datafile.js';
import { loadDocketRows } from '../../src/dockets/query.js';
import { docketSpoilsRuns, spoilsRunsOf } from '../../src/spoils/docket.js';
import { saveMrdfFile } from '../../src/mrdf/store.js';
import type { Mailer } from '../../src/mail.js';
import { buildXml, FakePdf } from '../helpers.js';
import { connect, hasDb, resetAndSeed } from './setup.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('docketing spoils (migration 0018)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let dir: string; let batchId: number; let batchCode: number; let serviceId: number; let seq: number[];
  const run = (text: string) => pool.request().query(text);
  const num = async (text: string): Promise<number> => Number(Object.values((await run(text)).recordset[0] as Record<string, unknown>)[0]);
  const total = async (day: string): Promise<number> => (await loadDocketRows(pool, day)).reduce((n, r) => n + r.mailpieces, 0);
  const spoil = (...sequenceNumbers: number[]) => saveMrdfFile(pool, batchId, batchCode, 'Select', `${batchCode}.sel`, new Date(),
    sequenceNumbers.map((s) => ({ batchCode, sequenceNumber: s, accountIdentifier: 'ACME', mailpieceStatus: 'Bad', disposition: '7', dispositionText: 'ManuallyRejected', causeBin: '4692', causeBinText: 'x', reprintIndex: '', mrdfName: '' })));
  /** A spoils run for these mailpieces, as makeSpoilsRun records it (without making a PDF). */
  const makeRun = async (runNumber: number, ...sequenceNumbers: number[]): Promise<number> => {
    const id = await num(`INSERT INTO intellidoc.spoils_run (batch_id, run_number, mailpiece_count, page_count) OUTPUT inserted.spoils_run_id VALUES (${batchId}, ${runNumber}, ${sequenceNumbers.length}, 2)`);
    for (const s of sequenceNumbers) await run(`INSERT INTO intellidoc.spoils_run_mailpiece (spoils_run_id, mailpiece_id, batch_id, sequence_number)
      SELECT ${id}, mailpiece_id, batch_id, sequence_number FROM intellidoc.mailpiece WHERE batch_id = ${batchId} AND sequence_number = ${s}`);
    return id;
  };

  beforeAll(async () => {
    pool = await connect(); await resetAndSeed(pool); dir = await mkdtemp(join(tmpdir(), 'spoils-dockets-'));
    const { xml, pages } = buildXml([
      { first: 'Ann', surname: 'Patel', lines: ['Ann Patel', '1 High Street', 'Town', 'AB1 2CD'] },
      { first: 'Bea', surname: 'Patel', lines: ['Bea Patel', '2 High Street', 'Town', 'AB1 2CD'] },
      { first: 'Cy', surname: 'Patel', lines: ['Cy Patel', '3 High Street', 'Town', 'AB1 2CD'] },
    ]);
    await ingest(xml, 'job-spoildocket.xml', 'job-spoildocket.pdf', { ref: await loadReferenceData(pool), pdf: new FakePdf(pages), repo: new MssqlRepository(pool) });
    const r = (await run(`SELECT TOP 1 batch_id, batch_code, postal_service_id FROM intellidoc.batch ORDER BY batch_id`)).recordset[0];
    batchId = Number(r.batch_id); batchCode = Number(r.batch_code); serviceId = Number(r.postal_service_id);
    await run(`WITH n AS (SELECT sequence_number, ROW_NUMBER() OVER (ORDER BY mailpiece_id) AS r FROM intellidoc.mailpiece WHERE batch_id = ${batchId}) UPDATE n SET sequence_number = r`);
    seq = (await run(`SELECT sequence_number AS s FROM intellidoc.mailpiece WHERE batch_id = ${batchId} ORDER BY sequence_number`)).recordset.map((x) => Number(x.s));
    await run(`UPDATE intellidoc.postal_service SET is_signed_for = 1 WHERE postal_service_id = ${serviceId}`);
    await run(`INSERT INTO intellidoc.batch_event (batch_id, event_type, occurred_at, recorded_by) VALUES (${batchId}, N'Docketed', '2026-07-01 23:30:00', N'test')`);   // 00:30 on 2 July in the UK
    await run(`UPDATE intellidoc.batch SET current_status = N'Docketed' WHERE batch_id = ${batchId}`);
  });
  afterAll(async () => { await run(`UPDATE intellidoc.postal_service SET is_signed_for = 0 WHERE postal_service_id = ${serviceId}`).catch(() => undefined); await pool?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

  it('docket the whole batch while nothing is spoilt', async () => {
    expect(seq).toEqual([1, 2, 3]);
    expect(await total('2026-07-02')).toBe(3);
    expect((await loadDataBatches(pool, { day: '2026-07-02' })).flatMap((b) => b.mailpieces).map((m) => m.number)).toEqual([1, 2, 3]);
  });

  it('deduct the mailpieces the Select file lists, from the dockets and from the data files', async () => {
    await spoil(seq[1]!);
    expect(await total('2026-07-02')).toBe(2);
    expect((await loadDataBatches(pool, { day: '2026-07-02' })).flatMap((b) => b.mailpieces).map((m) => m.number)).toEqual([1, 3]);
    expect((await loadDataBatches(pool, { codes: [batchCode] })).flatMap((b) => b.mailpieces).map((m) => m.number)).toEqual([1, 3]);
  });

  it('keep them out while the spoils run has not been docketed', async () => {
    await makeRun(1, seq[1]!);
    expect(await total('2026-07-02')).toBe(2);
    expect(await loadSpoilsDataBatches(pool, { day: '2026-07-02' })).toEqual([]);
    const runs = await spoilsRunsOf(pool, batchId);
    expect(runs).toEqual([{ spoilsRunId: expect.any(Number), runNumber: 1, mailpieces: 1, sequences: [2], docketedAt: null, docketedBy: null }]);
  });

  it('put them back on the docket of the batch when the run is docketed the same UK day: the batch is complete', async () => {
    // 10:30 on 2 July (UTC+1: 09:30 UTC)
    const r = await docketSpoilsRuns(pool, { batchCode, by: 'sam@example.com', at: new Date('2026-07-02T09:30:00Z') });
    expect(r).toMatchObject({ postingDate: '2026-07-02', withBatch: true, docketed: [{ runNumber: 1, mailpieces: 1 }] });
    expect(await total('2026-07-02')).toBe(3);
    const rows = await loadDocketRows(pool, '2026-07-02');
    expect(new Set(rows.map((x) => x.batchId)).size).toBe(1);   // one entry for the batch, not two
    const merged = mergeDataBatches([...(await loadDataBatches(pool, { day: '2026-07-02' })), ...(await loadSpoilsDataBatches(pool, { day: '2026-07-02' }))]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.mailpieces.map((m) => m.number)).toEqual([1, 2, 3]);
    const again = await docketSpoilsRuns(pool, { batchCode, by: 'sam@example.com' });
    expect(again.problem).toMatch(/already been docketed/);
    expect((await docketSpoilsRuns(pool, { batchCode, runNumber: 1, by: 'sam@example.com' })).problem).toMatch(/already been docketed/);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.spoils_run WHERE batch_id = ${batchId} AND docketed_by = N'sam@example.com'`)).toBe(1);
  });

  it('give a run docketed on a later day an entry of its own on that day, and leave the first day without it', async () => {
    await spoil(seq[1]!, seq[2]!);
    await makeRun(2, seq[2]!);
    expect(await total('2026-07-02')).toBe(2);   // mailpiece 3 is now spoilt and waiting
    const r = await docketSpoilsRuns(pool, { batchCode, runNumber: 2, by: 'sam@example.com', at: new Date('2026-07-03T09:30:00Z') });
    expect(r).toMatchObject({ postingDate: '2026-07-03', withBatch: false });
    expect(await total('2026-07-02')).toBe(2);
    expect(await total('2026-07-03')).toBe(1);
    const second = await loadSpoilsDataBatches(pool, { day: '2026-07-03' });
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ batchCode, postingDate: '2026-07-03' });
    expect(second[0]!.mailpieces.map((m) => m.number)).toEqual([3]);
    expect((await loadDataBatches(pool, { day: '2026-07-03' }))).toEqual([]);
  });

  it('writes the data file of a spoils run docketed on its own, with its own despatch date', async () => {
    const signed = await mkdtemp(join(tmpdir(), 'sf-'));
    try {
      const id = (await spoilsRunsOf(pool, batchId)).find((x) => x.runNumber === 2)!.spoilsRunId;
      const out = await makeDataFilesForSpoilsRuns(pool, [id], { folders: { signedFor: signed, tracked: '', recorded: '' }, by: 'sam@example.com' });
      expect(out.problems).toEqual([]);
      expect(out.files).toEqual([{ kind: 'SignedForData', batchCode, fileName: expect.stringMatching(/\.csv$/), mailpieces: 1 }]);
      const lines = (await readFile(join(signed, (await readdir(signed))[0]!), 'utf8')).trim().split('\r\n');
      expect(lines).toHaveLength(2);
      expect(lines[1]).toMatch(new RegExp(`^(.*/)?${batchCode}/3,`));   // <job number>/<batch code>/<number>; the job number may be empty
      expect(lines[1]).toContain('03/07/2026');
    } finally { await rm(signed, { recursive: true, force: true }); }
  });

  it('refuses what cannot be docketed', async () => {
    expect((await docketSpoilsRuns(pool, { batchCode: 999999999, by: 'x' })).problem).toMatch(/No batch has the code/);
    expect((await docketSpoilsRuns(pool, { batchCode, runNumber: 9, by: 'x' })).problem).toMatch(/has no spoils run 9/);
    await run(`DELETE FROM intellidoc.spoils_run_mailpiece; DELETE FROM intellidoc.spoils_run`);
    expect((await docketSpoilsRuns(pool, { batchCode, by: 'x' })).problem).toMatch(/has no spoils run/);
  });

  it('counts a day with only a spoils run as a docketed day for the scheduler', async () => {
    await makeRun(5, seq[0]!);
    await docketSpoilsRuns(pool, { batchCode, by: 'x', at: new Date('2026-07-10T09:30:00Z') });
    const mailer: Mailer = { configured: true, async send() { /* none */ } };
    const d = sqlSchedulerDeps(pool, mailer, () => undefined);
    expect(await d.docketed('2026-07-10')).toEqual({ total: 1, afterMade: 0 });   // no dockets made that day yet, so none is "after" them
    expect(await d.docketed('2026-07-11')).toEqual({ total: 0, afterMade: 0 });
  });
});
