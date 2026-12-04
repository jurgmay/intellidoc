import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { PDFDocument } from 'pdf-lib';
import { connect, hasDb, resetAndSeed } from './setup.js';
import { MssqlRepository } from '../../src/mssql/repository.js';
import { loadReferenceData } from '../../src/mssql/reference.js';
import { ingest } from '../../src/ingest.js';
import { composeJob } from '../../src/compose/job.js';
import { pendingSpoils, makeSpoilsRun } from '../../src/spoils/run.js';
import { saveMrdfFile } from '../../src/mrdf/store.js';
import { buildXml, FakePdf, type PackSpec } from '../helpers.js';

/** Against a REAL scratch SQL Server database (INTELLIDOC_TEST_DB); see setup.ts. */
describe.skipIf(!hasDb)('spoils runs (migration 0017)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let dir: string; let pdfDir: string; let outDir: string; let batchId: number; let batchCode: number; let jobId: number; let seqs: number[];
  const run = (text: string) => pool.request().query(text);
  const num = async (text: string): Promise<number> => Number(Object.values((await run(text)).recordset[0] as Record<string, unknown>)[0]);
  const person = (first: string, surname: string, pages: number): PackSpec => ({ first, surname, pages, lines: [`${first} ${surname}`, '1 High Street', 'Town', 'AB1 2CD'] });
  const select = (...sequenceNumbers: number[]) => saveMrdfFile(pool, batchId, batchCode, 'Select', `${batchCode}.sel`, new Date(),
    sequenceNumbers.map((s) => ({ batchCode, sequenceNumber: s, accountIdentifier: 'ACME', mailpieceStatus: 'Bad', disposition: '7', dispositionText: 'ManuallyRejected', causeBin: '4692', causeBinText: 'x', reprintIndex: '', mrdfName: '' })));

  beforeAll(async () => {
    pool = await connect(); await resetAndSeed(pool); dir = mkdtempSync(join(tmpdir(), 'spoils-db-')); pdfDir = join(dir, 'processed'); outDir = join(dir, 'out'); mkdirSync(pdfDir);
    const { xml, pages } = buildXml([person('Ann', 'Lee', 3), person('Bea', 'Lee', 2), person('Cy', 'Lee', 1), person('Di', 'Lee', 2)]);
    await ingest(xml, 'job-spoils.xml', 'job-spoils.pdf', { ref: await loadReferenceData(pool), pdf: new FakePdf(pages), repo: new MssqlRepository(pool) });
    jobId = await num(`SELECT job_id FROM intellidoc.job WHERE base_name = N'job-spoils'`);
    batchId = await num(`SELECT TOP 1 batch_id FROM intellidoc.batch WHERE job_id = ${jobId}`);
    batchCode = await num(`SELECT batch_code FROM intellidoc.batch WHERE batch_id = ${batchId}`);
    const d = await PDFDocument.create();
    for (let i = 1; i <= pages; i++) d.addPage([595.276, 841.89]).drawText(`Page ${i}`, { x: 100, y: 700, size: 20 });
    writeFileSync(join(pdfDir, '20260101120000_job-spoils.pdf'), await d.save());
    await composeJob({ pool, jobId, pdfDir, outDir: join(dir, 'main'), grey: null });
    seqs = (await run(`SELECT sequence_number AS s FROM intellidoc.mailpiece WHERE batch_id = ${batchId} ORDER BY sequence_number`)).recordset.map((r) => Number(r.s));
  });
  afterAll(async () => { await pool?.close(); });

  it('has nothing to reprint until a Select file lists a mailpiece', async () => {
    expect(await pendingSpoils(pool, batchId)).toEqual([]);
    const r = await makeSpoilsRun({ pool, batchCode, pdfDir, outDir, grey: null });
    expect(r.problem).toMatch(/Nothing to reprint/);
    await select();   // an empty Select file
    expect((await makeSpoilsRun({ pool, batchCode, pdfDir, outDir, grey: null })).problem).toMatch(/Nothing to reprint/);
  });

  it('makes a file of just the spoilt letters, with the batch code and their own sequence numbers, and records the run', async () => {
    await select(seqs[1]!, seqs[3]!);
    expect((await pendingSpoils(pool, batchId)).map((p) => p.sequenceNumber)).toEqual([seqs[1], seqs[3]]);
    const r = await makeSpoilsRun({ pool, batchCode, pdfDir, outDir, grey: null, by: 'sam@example.com' });
    expect(r.problem).toBeUndefined();
    expect(r.runNumber).toBe(1); expect(r.sequences).toEqual([seqs[1], seqs[3]]);
    expect(r.files).toHaveLength(1);
    expect(r.files![0]).toMatch(new RegExp(`- ${batchCode} - Spoils 1\\.pdf$`));
    expect(existsSync(r.files![0]!)).toBe(true);
    // the run sheet (1 page, padded to 2) and the two letters, each with the blank page after an odd pack
    const letters = await num(`SELECT SUM(x.pages) FROM (SELECT m.page_count + (SELECT COUNT(*) FROM intellidoc.pack AS k WHERE k.mailpiece_id = m.mailpiece_id AND k.page_count % 2 = 1) AS pages FROM intellidoc.mailpiece AS m
      WHERE m.batch_id = ${batchId} AND m.sequence_number IN (${seqs[1]}, ${seqs[3]})) AS x`);
    expect((await PDFDocument.load(await readFile(r.files![0]!))).getPageCount()).toBe(2 + letters);
    expect(await num(`SELECT mailpiece_count FROM intellidoc.spoils_run WHERE batch_id = ${batchId} AND run_number = 1`)).toBe(2);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.spoils_run_mailpiece WHERE batch_id = ${batchId}`)).toBe(2);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.spoils_run_file`)).toBe(1);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.batch WHERE batch_id = ${batchId} AND current_status = N'Created'`)).toBe(1);   // the batch itself is unchanged
  });

  it('does not reprint a mailpiece twice, even when the Select file is read again', async () => {
    await select(seqs[1]!, seqs[3]!);
    expect(await pendingSpoils(pool, batchId)).toEqual([]);
    expect((await makeSpoilsRun({ pool, batchCode, pdfDir, outDir, grey: null })).problem).toMatch(/Nothing to reprint/);
  });

  it('makes a second run for a later spoil, and one by sequence number by hand', async () => {
    await select(seqs[0]!);
    const r2 = await makeSpoilsRun({ pool, batchCode, pdfDir, outDir, grey: null });
    expect(r2.runNumber).toBe(2); expect(r2.sequences).toEqual([seqs[0]]);
    const r3 = await makeSpoilsRun({ pool, batchCode, pdfDir, outDir, grey: null, sequences: [seqs[2]!] });
    expect(r3.runNumber).toBe(3);
    expect((await makeSpoilsRun({ pool, batchCode, pdfDir, outDir, grey: null, sequences: [seqs[2]!] })).problem).toMatch(/already in a spoils run/);
    expect((await makeSpoilsRun({ pool, batchCode, pdfDir, outDir, grey: null, sequences: [9999] })).problem).toMatch(/has no mailpiece 9999/);
    expect((await makeSpoilsRun({ pool, batchCode: 999999999, pdfDir, outDir, grey: null })).problem).toMatch(/No batch has the code/);
  });
});
