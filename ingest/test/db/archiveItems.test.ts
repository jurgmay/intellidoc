import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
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
import { loadArchiveItems, PrintFileCutter } from '../../src/archive/items.js';
import { saveMrdfFile } from '../../src/mrdf/store.js';
import { buildXml, FakePdf, type PackSpec } from '../helpers.js';

/** Against a REAL scratch SQL Server database (INTELLIDOC_TEST_DB); see setup.ts. */
describe.skipIf(!hasDb)('archive items', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let dir: string; let mainDir: string; let batchId: number; let batchCode: number; let ownerId: number;
  const run = (text: string) => pool.request().query(text);
  const num = async (text: string): Promise<number> => Number(Object.values((await run(text)).recordset[0] as Record<string, unknown>)[0]);
  const person = (first: string, surname: string, pages: number, passthrough?: Record<string, string>): PackSpec => ({ first, surname, pages, passthrough, lines: [`${first} ${surname}`, '1 High Street', 'Town', 'AB1 2CD'] });

  beforeAll(async () => {
    pool = await connect(); await resetAndSeed(pool); dir = mkdtempSync(join(tmpdir(), 'archive-db-')); const pdfDir = join(dir, 'processed'); mainDir = join(dir, 'main'); mkdirSync(pdfDir);
    const { xml, pages } = buildXml([person('Ann', 'Lee', 3, { Ref: 'A1' }), person('Bea', 'Lee', 2), person('Cy', 'Lee', 1), person('Di', 'Lee', 2)]);
    await ingest(xml, 'job-archive.xml', 'job-archive.pdf', { ref: await loadReferenceData(pool), pdf: new FakePdf(pages), repo: new MssqlRepository(pool) });
    const jobId = await num(`SELECT job_id FROM intellidoc.job WHERE base_name = N'job-archive'`);
    batchId = await num(`SELECT TOP 1 batch_id FROM intellidoc.batch WHERE job_id = ${jobId}`);
    batchCode = await num(`SELECT batch_code FROM intellidoc.batch WHERE batch_id = ${batchId}`);
    ownerId = await num(`SELECT o.owner_account_id FROM intellidoc.batch b INNER JOIN intellidoc.v_account_owner o ON o.account_id = b.account_id WHERE b.batch_id = ${batchId}`);
    const d = await PDFDocument.create();
    for (let i = 1; i <= pages; i++) d.addPage([595.276, 841.89]).drawText(`Page ${i}`, { x: 100, y: 700, size: 20 });
    writeFileSync(join(pdfDir, '20260101120000_job-archive.pdf'), await d.save());
  });
  afterAll(async () => { await pool?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

  it('says why nothing is archived: unknown batch, no print files yet, customer does not archive', async () => {
    expect((await loadArchiveItems(pool, 999999999)).skipped).toMatch(/No batch has the code/);
    await run(`UPDATE intellidoc.account SET is_archive_mailpieces = 1 WHERE account_id = ${ownerId}`);
    expect((await loadArchiveItems(pool, batchCode)).skipped).toMatch(/no print files yet/);
    await composeJob({ pool, jobId: await num(`SELECT job_id FROM intellidoc.batch WHERE batch_id = ${batchId}`), pdfDir: join(dir, 'processed'), outDir: mainDir, grey: null });
    await run(`UPDATE intellidoc.account SET is_archive_mailpieces = 0 WHERE account_id = ${ownerId}`);
    expect((await loadArchiveItems(pool, batchCode)).skipped).toMatch(/does not archive mailpieces/);
  });

  it('lists every mailpiece with its pages and the fields DocuWare is given', async () => {
    await run(`UPDATE intellidoc.account SET is_archive_mailpieces = 1 WHERE account_id = ${ownerId}`);
    const r = await loadArchiveItems(pool, batchCode);
    expect(r.skipped).toBeUndefined();
    expect(r.items).toHaveLength(4);
    const [ann, bea, cy, di] = r.items;
    expect(ann!.fields).toMatchObject({ batchCode, sequenceNumber: 1, recipientName: 'Ann Lee', postcode: 'AB1 2CD', country: 'GB', passthrough: { Ref: 'A1' }, pageCount: 4 });
    expect(ann!.fields.addressLines[0]).toBe('1 High Street');
    expect(ann!.fields.addressLines.length).toBeLessThanOrEqual(6);
    expect(ann!.fields.customer).not.toBe('');
    expect(ann!.fields.postalService).toBeTruthy(); expect(ann!.fields.postalFormat).toBeTruthy();
    expect(ann!.fields.mailingDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(bea!.fields.passthrough).toEqual({ Brand: 'Remus' });   // the test helper gives every pack Brand=Remus
    // as printed: a pack of an odd number of pages is followed by a blank page, so the next mailpiece starts on a front
    const counts = r.items.map((i) => i.lastPage - i.firstPage + 1);
    expect(counts).toEqual([4, 2, 2, 2]);
    // the pages of one mailpiece follow those of the one before, in the same file
    expect([bea, cy, di].map((x, i) => x!.firstPage === r.items[i]!.lastPage + 1 && x!.fileName === r.items[i]!.fileName)).toEqual([true, true, true]);
    const cutter = new PrintFileCutter(mainDir);
    expect((await PDFDocument.load(await cutter.cut(ann!))).getPageCount()).toBe(4);
    expect((await PDFDocument.load(await cutter.cut(di!))).getPageCount()).toBe(2);
  });

  it('includes a spoilt mailpiece, and leaves out a cancelled one', async () => {
    await saveMrdfFile(pool, batchId, batchCode, 'Select', `${batchCode}.sel`, new Date(), [{ batchCode, sequenceNumber: 2, accountIdentifier: 'ACME', mailpieceStatus: 'Bad', disposition: '7', dispositionText: 'ManuallyRejected', causeBin: '4692', causeBinText: 'x', reprintIndex: '', mrdfName: '' }]);
    expect((await loadArchiveItems(pool, batchCode)).items.map((i) => i.fields.sequenceNumber)).toEqual([1, 2, 3, 4]);
    await run(`UPDATE intellidoc.mailpiece SET is_cancelled = 1 WHERE batch_id = ${batchId} AND sequence_number = 3`);
    expect((await loadArchiveItems(pool, batchCode)).items.map((i) => i.fields.sequenceNumber)).toEqual([1, 2, 4]);
    await run(`UPDATE intellidoc.batch SET current_status = N'Cancelled' WHERE batch_id = ${batchId}`);
    expect((await loadArchiveItems(pool, batchCode)).skipped).toMatch(/was cancelled/);
  });
});
