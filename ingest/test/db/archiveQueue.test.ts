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
import { sqlQueueDeps, ArchiveQueue } from '../../src/archive/queue.js';
import { buildXml, FakePdf, type PackSpec } from '../helpers.js';

/** Against a REAL scratch SQL Server database (INTELLIDOC_TEST_DB); see setup.ts. */
describe.skipIf(!hasDb)('archive queue', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let dir: string; let mainDir: string; let batchId: number; let batchCode: number; let ownerId: number;
  const run = (text: string) => pool.request().query(text);
  const num = async (text: string): Promise<number> => Number(Object.values((await run(text)).recordset[0] as Record<string, unknown>)[0]);
  const person = (first: string, surname: string, pages: number, passthrough?: Record<string, string>): PackSpec => ({ first, surname, pages, passthrough, lines: [`${first} ${surname}`, '1 High Street', 'Town', 'AB1 2CD'] });

  beforeAll(async () => {
    pool = await connect(); await resetAndSeed(pool); dir = mkdtempSync(join(tmpdir(), 'archive-db-')); const pdfDir = join(dir, 'processed'); mainDir = join(dir, 'main'); mkdirSync(pdfDir);
    const { xml, pages } = buildXml([person('Ann', 'Lee', 3, { Ref: 'A1' }), person('Bea', 'Lee', 2), person('Cy', 'Lee', 1), person('Di', 'Lee', 2)]);
    await ingest(xml, 'job-archive-queue.xml', 'job-archive-queue.pdf', { ref: await loadReferenceData(pool), pdf: new FakePdf(pages), repo: new MssqlRepository(pool) });
    const jobId = await num(`SELECT job_id FROM intellidoc.job WHERE base_name = N'job-archive-queue'`);
    batchId = await num(`SELECT TOP 1 batch_id FROM intellidoc.batch WHERE job_id = ${jobId}`);
    batchCode = await num(`SELECT batch_code FROM intellidoc.batch WHERE batch_id = ${batchId}`);
    ownerId = await num(`SELECT o.owner_account_id FROM intellidoc.batch b INNER JOIN intellidoc.v_account_owner o ON o.account_id = b.account_id WHERE b.batch_id = ${batchId}`);
    const d = await PDFDocument.create();
    for (let i = 1; i <= pages; i++) d.addPage([595.276, 841.89]).drawText(`Page ${i}`, { x: 100, y: 700, size: 20 });
    writeFileSync(join(pdfDir, '20260101120000_job-archive-queue.pdf'), await d.save());
  });
  afterAll(async () => { await pool?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

  const FIELDS = ['DOCUMENT_TYPE', 'DOCUMENT_STATUS', 'RECIPIENT_NAME', 'ADDRESS_1', 'ADDRESS_2', 'ADDRESS_3', 'ADDRESS_4', 'ADDRESS_5', 'ADDRESS_6', 'COUNTRY', 'POSTCODE', 'MAILPIECE_ID', 'PAGE_COUNT',
    'POSTAL_SERVICE', 'POSTAL_FORMAT', 'WEIGHT_BAND', 'CUSTOMER', 'MAILING_DATE', 'METADATA'];
  /** A DocuWare that accepts every upload except the ones whose file name is in `refuse`. */
  function fakeDocuware(refuse: Set<string>) {
    const stored: string[] = []; let id = 1000;
    const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const fetchFn = (async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/IdentityServiceInfo')) return json(200, { IdentityServiceUrl: 'https://x.docuware.cloud/DocuWare/Identity' });
      if (url.endsWith('/openid-configuration')) return json(200, { token_endpoint: 'https://x.docuware.cloud/DocuWare/Identity/connect/token' });
      if (url.endsWith('/connect/token')) return json(200, { access_token: 't', expires_in: 3600 });
      if (url.endsWith('/Documents')) {
        const text = Buffer.from(init.body as Buffer).toString('latin1');
        const name = /filename="([^"]+)"/.exec(text)![1]!;
        if (refuse.has(name)) return json(400, { Message: 'refused' });
        stored.push(name); return json(200, { Id: ++id });
      }
      return json(200, { Name: 'IntelliDoc', Fields: FIELDS.map((f) => ({ DBFieldName: f, DWFieldType: f === 'MAILING_DATE' ? 'Date' : f === 'METADATA' ? 'Memo' : 'Text', Length: 255 })) });
    }) as unknown as typeof fetch;
    return { fetchFn, stored };
  }
  const env = { DOCUWARE_USERNAME: 'svc', DOCUWARE_PASSWORD: 'pw' } as NodeJS.ProcessEnv;
  const archived = (): Promise<number> => num(`SELECT COUNT(*) FROM intellidoc.mailpiece_archive a JOIN intellidoc.mailpiece m ON m.mailpiece_id = a.mailpiece_id WHERE m.batch_id = ${batchId} AND a.archived_at IS NOT NULL`);

  it('archives each mailpiece of a docketed batch once, and nothing the second time', async () => {
    await run(`UPDATE intellidoc.account SET is_archive_mailpieces = 1 WHERE account_id = ${ownerId}`);
    await composeJob({ pool, jobId: await num(`SELECT job_id FROM intellidoc.batch WHERE batch_id = ${batchId}`), pdfDir: join(dir, 'processed'), outDir: mainDir, grey: null });
    await run(`UPDATE intellidoc.settings SET docuware_enabled = 1, docuware_url = N'https://x.docuware.cloud', docuware_cabinet_id = N'cab' WHERE settings_id = 1`);
    const logs: string[] = []; const dw = fakeDocuware(new Set());
    const q = new ArchiveQueue(sqlQueueDeps(pool, mainDir, (l, m) => logs.push(`${l}: ${m}`), env, dw.fetchFn));
    expect(await q.run()).toBeNull();                       // a batch that is not docketed yet is not archived
    await run(`UPDATE intellidoc.batch SET current_status = N'Docketed' WHERE batch_id = ${batchId}`);
    expect(await q.run()).toEqual({ archived: 4, failed: 0 });
    expect(dw.stored).toEqual([1, 2, 3, 4].map((n) => `${batchCode}-00000${n}.pdf`));
    expect(await archived()).toBe(4);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.mailpiece_archive WHERE docuware_document_id IS NOT NULL AND attempts = 1 AND last_error IS NULL`)).toBe(4);
    expect(await q.run()).toBeNull(); expect(dw.stored).toHaveLength(4);
  });

  it('records a refusal, waits before trying again, and then archives only that mailpiece', async () => {
    await run(`DELETE FROM intellidoc.mailpiece_archive`);
    const bad = `${batchCode}-000002.pdf`;
    const refusing = fakeDocuware(new Set([bad]));
    const q1 = new ArchiveQueue(sqlQueueDeps(pool, mainDir, () => undefined, env, refusing.fetchFn));
    expect(await q1.run()).toEqual({ archived: 3, failed: 1 });
    expect(await num(`SELECT COUNT(*) FROM intellidoc.mailpiece_archive WHERE archived_at IS NULL AND attempts = 1 AND last_error LIKE N'%refused%'`)).toBe(1);
    expect(await q1.run()).toBeNull();                      // still waiting out the first delay
    await run(`UPDATE intellidoc.mailpiece_archive SET last_attempt_at = DATEADD(MINUTE, -10, SYSUTCDATETIME()) WHERE archived_at IS NULL`);
    const ok = fakeDocuware(new Set());
    expect(await new ArchiveQueue(sqlQueueDeps(pool, mainDir, () => undefined, env, ok.fetchFn)).run()).toEqual({ archived: 1, failed: 0 });
    expect(ok.stored).toEqual([bad]);
    expect(await num(`SELECT attempts FROM intellidoc.mailpiece_archive WHERE archived_at IS NOT NULL AND last_error IS NULL AND attempts = 2`)).toBe(2);
  });

  it('leaves out a batch whose files are past the seven days, a customer that does not archive, and a switched-off setting', async () => {
    await run(`DELETE FROM intellidoc.mailpiece_archive`);
    const dw = fakeDocuware(new Set());
    const q = new ArchiveQueue(sqlQueueDeps(pool, mainDir, () => undefined, env, dw.fetchFn));
    await run(`UPDATE intellidoc.batch SET created_at = DATEADD(DAY, -8, SYSUTCDATETIME()) WHERE batch_id = ${batchId}`);
    expect(await q.run()).toBeNull();
    await run(`UPDATE intellidoc.batch SET created_at = SYSUTCDATETIME() WHERE batch_id = ${batchId}; UPDATE intellidoc.account SET is_archive_mailpieces = 0 WHERE account_id = ${ownerId}`);
    expect(await q.run()).toBeNull();
    await run(`UPDATE intellidoc.account SET is_archive_mailpieces = 1 WHERE account_id = ${ownerId}; UPDATE intellidoc.settings SET docuware_enabled = 0 WHERE settings_id = 1`);
    expect(await q.run()).toBeNull();
    expect(dw.stored).toEqual([]);
    expect(await archived()).toBe(0);
  });
});
