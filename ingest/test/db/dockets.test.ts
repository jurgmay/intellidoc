import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import type sql from 'mssql';
import { ingest } from '../../src/ingest.js';
import { loadReferenceData } from '../../src/mssql/reference.js';
import { MssqlRepository } from '../../src/mssql/repository.js';
import type { Mailer, MailOptions } from '../../src/mail.js';
import { sqlSchedulerDeps } from '../../src/dockets/auto.js';
import { loadDataBatches, makeDataFilesForCodes, makeDataFilesForDay } from '../../src/dockets/datafile.js';
import { listDocketFiles, recordDocketFile } from '../../src/dockets/files.js';
import { makeDockets } from '../../src/dockets/make.js';
import { loadDocketRows } from '../../src/dockets/query.js';
import { loadDocketSettings } from '../../src/dockets/settings.js';
import { buildXml, FakePdf } from '../helpers.js';
import { connect, hasDb, resetAndSeed } from './setup.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('postal dockets (plan 3.3, migration 0014; data files, plan 3.4, migration 0015)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let dir: string; let batchIds: number[]; let serviceId: number; let originalService: string;
  const run = (text: string) => pool.request().query(text);
  const num = async (text: string): Promise<number> => Number(Object.values((await run(text)).recordset[0] as Record<string, unknown>)[0]);
  const docket = async (batchId: number, atUtc: string): Promise<void> => {
    await run(`INSERT INTO intellidoc.batch_event (batch_id, event_type, occurred_at, recorded_by) VALUES (${batchId}, N'Docketed', '${atUtc}', N'test')`);
    await run(`UPDATE intellidoc.batch SET current_status = N'Docketed' WHERE batch_id = ${batchId}`);
  };
  const sent: { to: string[]; subject: string; options: MailOptions }[] = [];
  const mailer: Mailer = { configured: true, async send(to, subject, _text, options = {}) { sent.push({ to, subject, options }); } };
  const make = (over: Partial<Parameters<typeof makeDockets>[1]> = {}) => makeDockets(pool, { postingDate: '2026-07-02', folder: dir, recipients: ['admin@example.com', 'boss@example.com'], email: false, mailer, by: 'sam@example.com', ...over });

  beforeAll(async () => {
    pool = await connect(); await resetAndSeed(pool); dir = await mkdtemp(join(tmpdir(), 'dockets-db-'));
    const { xml, pages } = buildXml([
      { first: 'Ann', surname: 'Patel', lines: ['Ann Patel', '1 High Street', 'Town', 'AB1 2CD'] },
      { first: 'Bea', surname: 'Patel', lines: ['Bea Patel', '2 High Street', 'Town', 'AB1 2CD'] },
      { first: 'Cy', surname: 'Patel', lines: ['Cy Patel', '3 High Street', 'Town', 'AB1 2CD'] },   // its country is changed to France below
    ]);
    await ingest(xml, 'job-dockets.xml', 'job-dockets.pdf', { ref: await loadReferenceData(pool), pdf: new FakePdf(pages), repo: new MssqlRepository(pool) });
    const jobId = await num(`SELECT job_id FROM intellidoc.job WHERE base_name = N'job-dockets'`);
    batchIds = (await run(`SELECT batch_id AS id FROM intellidoc.batch WHERE job_id = ${jobId} ORDER BY batch_code`)).recordset.map((r) => Number(r.id));
    await run(`UPDATE a SET country_code = N'FR' FROM intellidoc.address AS a INNER JOIN intellidoc.address_line AS l ON l.address_id = a.address_id AND l.line_no = 1 WHERE l.text = N'Cy Patel'`);
    serviceId = await num(`SELECT TOP 1 postal_service_id FROM intellidoc.batch WHERE job_id = ${jobId}`);
    originalService = String((await run(`SELECT name FROM intellidoc.postal_service WHERE postal_service_id = ${serviceId}`)).recordset[0].name);
    for (const b of batchIds) await docket(b, '2026-07-01 23:30:00');   // 00:30 on 2 July in British Summer Time
  });
  afterAll(async () => { await pool?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

  it('starts with the dockets off, at 5 pm, with no folder and nobody to send to; the hour must be 0 to 23', async () => {
    expect(await loadDocketSettings(pool)).toEqual({ folder: '', recipients: [], automatic: false, sendHour: 17, signedForFolder: '', trackedFolder: '', recordedFolder: '' });
    await expect(run(`UPDATE intellidoc.settings SET dockets_send_hour = 24`)).rejects.toThrow(/ck_settings_dockets_hour/);
    await run(`UPDATE intellidoc.settings SET dockets_recipients = N'a@x.com; b@x.com, c@x.com', dockets_folder = N' C:\\dockets ', dockets_automatic = 1, dockets_send_hour = 18`);
    expect(await loadDocketSettings(pool)).toEqual({ folder: 'C:\\dockets', recipients: ['a@x.com', 'b@x.com', 'c@x.com'], automatic: true, sendHour: 18, signedForFolder: '', trackedFolder: '', recordedFolder: '' });
    await run(`UPDATE intellidoc.settings SET dockets_recipients = N'', dockets_folder = N'', dockets_automatic = 0, dockets_send_hour = 17`);
  });

  it('finds the batches docketed on a UK day, counted by country, using UK time for the day', async () => {
    const rows = await loadDocketRows(pool, '2026-07-02');
    expect(rows.reduce((n, r) => n + r.mailpieces, 0)).toBe(3);
    const by = new Map<string, number>(); for (const r of rows) by.set(r.countryCode ?? '?', (by.get(r.countryCode ?? '?') ?? 0) + r.mailpieces);
    expect(Object.fromEntries(by)).toEqual({ GB: 2, FR: 1 });
    for (const r of rows) { expect(typeof r.batchId).toBe('number'); expect(r.accountName).not.toBe(''); expect(r.provider).not.toBe(''); expect(r.format).not.toBe(''); }
    expect(await loadDocketRows(pool, '2026-07-01')).toEqual([]);   // the event is at 23:30 UTC on the 1st, which is the 2nd in the UK
    // in winter UK time is UTC
    await docket(batchIds[0]!, '2026-12-01 23:30:00');
    expect((await loadDocketRows(pool, '2026-12-01')).length).toBeGreaterThan(0);
    expect(await loadDocketRows(pool, '2026-12-02')).toEqual([]);
  });

  it('leaves out cancelled mailpieces and cancelled batches, and counts a batch once however many Docketed events it has', async () => {
    const total = async () => (await loadDocketRows(pool, '2026-07-02')).reduce((n, r) => n + r.mailpieces, 0);
    await docket(batchIds[0]!, '2026-07-02 09:00:00');   // a second Docketed event on the same UK day
    expect(await total()).toBe(3);
    const mp = await num(`SELECT TOP 1 mailpiece_id FROM intellidoc.mailpiece WHERE batch_id = ${batchIds[0]} ORDER BY mailpiece_id`);
    await run(`UPDATE intellidoc.mailpiece SET is_cancelled = 1 WHERE mailpiece_id = ${mp}`);
    expect(await total()).toBe(2);
    await run(`UPDATE intellidoc.mailpiece SET is_cancelled = 0 WHERE mailpiece_id = ${mp}`);
    await run(`UPDATE intellidoc.batch SET current_status = N'Cancelled' WHERE batch_id = ${batchIds[0]}`);
    expect(await total()).toBeLessThan(3);
    await run(`UPDATE intellidoc.batch SET current_status = N'Docketed' WHERE batch_id = ${batchIds[0]}`);
    expect(await total()).toBe(3);
  });

  it('makes the files, records them, and records them again (not twice) when they are made again', async () => {
    const r = await make({ email: true });
    expect(r.problem).toBeNull(); expect(r.groups.length).toBeGreaterThan(0);
    for (const g of r.groups) { expect(g.error).toBeNull(); expect(g.email).toMatchObject({ sent: true, to: ['admin@example.com'], cc: ['boss@example.com'] }); }
    const files = (await readdir(dir)).filter((f) => f.endsWith('.xlsx'));
    expect(files.some((f) => f.startsWith('IntelliDoc Summary - ') && f.endsWith('(02-07-2026).xlsx'))).toBe(true);
    const first = await listDocketFiles(pool, '2026-07-02');
    expect(first.every((f) => f.createdBy === 'sam@example.com' && f.emailedAt !== null)).toBe(true);
    expect(first.filter((f) => f.kind === 'MailingSummary')).toHaveLength(r.groups.length);
    expect(sent).toHaveLength(r.groups.length);
    const again = await make({ email: false, by: null });
    expect(again.groups.length).toBe(r.groups.length);
    const second = await listDocketFiles(pool, '2026-07-02');
    expect(second.map((f) => f.id)).toEqual(first.map((f) => f.id));   // the same rows, updated
    expect(second.every((f) => f.createdBy === null && f.emailedAt === null)).toBe(true);
    // the summary adds up
    const g = r.groups[0]!;
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(join(dir, g.summaryFile!));
    const ws = wb.getWorksheet('Mailing summary')!;
    expect(Number(ws.getCell(7, 4).value)).toBeGreaterThan(0);
  });

  it('makes an international docket for each batch of an international service, with the countries', async () => {
    await run(`UPDATE intellidoc.postal_service SET name = N'International Standard' WHERE postal_service_id = ${serviceId}`);
    try {
      const r = await make();
      const intl = r.groups.flatMap((g) => g.internationalFiles);
      expect(intl.length).toBeGreaterThan(0);
      const rows = (await listDocketFiles(pool, '2026-07-02')).filter((f) => f.kind === 'InternationalDocket');
      expect(rows.map((f) => f.fileName).sort()).toEqual([...intl].sort());
      expect(rows.every((f) => f.batchCode !== null && f.service === 'International Standard')).toBe(true);
      const countries = new Set<string>();
      for (const name of intl) {
        const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(join(dir, name));
        const ws = wb.getWorksheet('International docket')!;
        expect(String(ws.getCell(3, 2).value)).toMatch(/(^| \/ )HYBRID \/ .+ \/ \d+$/);   // the job number is left out when the account has none
        for (let i = 13; i < 30; i++) { const v = ws.getCell(i, 2).value; if (v) countries.add(String(v)); }
      }
      expect(countries).toEqual(new Set(['United Kingdom', 'France']));
    } finally { await run(`UPDATE intellidoc.postal_service SET name = N'${originalService.replace(/'/g, "''")}' WHERE postal_service_id = ${serviceId}`); }
  });

  it('answers the scheduler: working days, whether the watcher already made the dockets, and batches docketed after', async () => {
    const d = sqlSchedulerDeps(pool, mailer, () => {});
    expect(await d.isWorkingDay('2026-12-04')).toBe(true);    // a Friday
    expect(await d.isWorkingDay('2026-12-05')).toBe(false);   // Saturday
    expect(await d.isWorkingDay('2026-12-06')).toBe(false);   // Sunday
    expect(await d.isWorkingDay('2026-12-25')).toBe(false);   // Christmas Day
    expect(await d.isWorkingDay('2026-12-28')).toBe(false);   // the substitute Boxing Day
    expect(await d.isWorkingDay('2026-12-29')).toBe(true);
    // the files made above for 2 July were made by a user or by "no one" (by: null) the second time
    expect(await d.alreadyMade('2026-07-03')).toBe(false);
    await recordDocketFile(pool, { kind: 'MailingSummary', postingDate: '2026-07-03', providerId: 1, serviceId, batchId: null, fileName: 'x.xlsx', by: null });
    expect(await d.alreadyMade('2026-07-03')).toBe(true);
    expect(await d.docketed('2026-07-02')).toEqual({ total: batchIds.length, afterMade: 0 });
    await run(`UPDATE intellidoc.docket_file SET created_at = '2026-07-02 08:00:00' WHERE kind = N'MailingSummary' AND posting_date = '2026-07-02'`);
    expect(await d.docketed('2026-07-02')).toEqual({ total: batchIds.length, afterMade: 1 });   // the batch docketed at 09:00 UTC, after the dockets of 08:00
  });

  it('has the tracked and recorded folders, empty to start with, beside the signed for one', async () => {
    expect(await loadDocketSettings(pool)).toMatchObject({ signedForFolder: '', trackedFolder: '', recordedFolder: '' });
    await run(`UPDATE intellidoc.settings SET dockets_signed_for_folder = N' C:\\sf ', dockets_tracked_folder = N'C:\\tr', dockets_recorded_folder = N'C:\\rec'`);
    expect(await loadDocketSettings(pool)).toMatchObject({ signedForFolder: 'C:\\sf', trackedFolder: 'C:\\tr', recordedFolder: 'C:\\rec' });
    await run(`UPDATE intellidoc.settings SET dockets_signed_for_folder = N'', dockets_tracked_folder = N'', dockets_recorded_folder = N''`);
  });

  describe('data files', () => {
    const setFlags = (signed: number, tracked: number, recorded: number) =>
      run(`UPDATE intellidoc.postal_service SET is_signed_for = ${signed}, is_tracked = ${tracked}, is_recorded = ${recorded} WHERE postal_service_id = ${serviceId}`);
    afterAll(async () => { await setFlags(0, 0, 0); });
    // The tests above add later Docketed events to a batch. A batch's despatch date is the UK day of its LAST Docketed event, so put the fixture back to the one event of 2 July (UK).
    beforeAll(async () => { await run(`DELETE FROM intellidoc.batch_event WHERE event_type = N'Docketed' AND occurred_at <> '2026-07-01 23:30:00'`); });

    it('finds nothing for a service that is not signed for, tracked or recorded', async () => {
      await setFlags(0, 0, 0);
      expect(await loadDataBatches(pool, { day: '2026-07-02' })).toEqual([]);
    });

    it('finds the docketed batches of a flagged service with their mailpieces, address lines and the UK despatch day', async () => {
      await setFlags(1, 0, 0);
      const found = await loadDataBatches(pool, { day: '2026-07-02' });   // docketed at 23:30 UTC on 1 July, which is the 2nd in the UK
      expect(found.map((b) => b.batchId).sort()).toEqual([...batchIds].sort());
      const all = found.flatMap((b) => b.mailpieces);
      expect(all).toHaveLength(3);
      for (const b of found) { expect(b).toMatchObject({ postingDate: '2026-07-02', signedFor: true, tracked: false }); expect(b.accountName).not.toBe(''); }
      const ann = all.find((m) => m.lines.includes('1 High Street'))!;
      expect(ann.lines).toContain('Town');
      expect(ann.lines).not.toContain('AB1 2CD');   // the postcode is its own column, not an address line
      expect(ann.lines.indexOf('1 High Street')).toBeLessThan(ann.lines.indexOf('Town'));   // in order
      expect(ann.postcode).toBe('AB1 2CD');
      expect(ann.number).toBeGreaterThanOrEqual(1);
      expect(await loadDataBatches(pool, { day: '2026-07-01' })).toEqual([]);
      expect((await loadDataBatches(pool, { codes: [await num(`SELECT batch_code FROM intellidoc.batch WHERE batch_id = ${batchIds[0]}`)] })).map((b) => b.batchId)).toEqual([batchIds[0]]);
      expect(await loadDataBatches(pool, { codes: [] })).toEqual([]);
    });

    it('leaves out a cancelled batch and a cancelled mailpiece', async () => {
      await setFlags(1, 0, 0);
      const mp = await num(`SELECT TOP 1 mailpiece_id FROM intellidoc.mailpiece WHERE batch_id = ${batchIds[0]} ORDER BY mailpiece_id`);
      await run(`UPDATE intellidoc.mailpiece SET is_cancelled = 1 WHERE mailpiece_id = ${mp}`);
      const count = async () => (await loadDataBatches(pool, { day: '2026-07-02' })).flatMap((b) => b.mailpieces).length;
      expect(await count()).toBe(2);
      await run(`UPDATE intellidoc.mailpiece SET is_cancelled = 0 WHERE mailpiece_id = ${mp}`);
      await run(`UPDATE intellidoc.batch SET current_status = N'Cancelled' WHERE batch_id = ${batchIds[0]}`);
      expect((await loadDataBatches(pool, { day: '2026-07-02' })).some((b) => b.batchId === batchIds[0])).toBe(false);
      await run(`UPDATE intellidoc.batch SET current_status = N'Docketed' WHERE batch_id = ${batchIds[0]}`);
    });

    it('writes the files to the folder of each kind, records them as SignedForData and TrackedData, and records them again (not twice) when made again', async () => {
      await setFlags(1, 1, 0);
      const folders = { signedFor: await mkdtemp(join(tmpdir(), 'sf-')), tracked: await mkdtemp(join(tmpdir(), 'tr-')), recorded: '' };
      try {
        const r = await makeDataFilesForDay(pool, '2026-07-02', { folders, by: 'sam@example.com' });
        expect(r.problems).toEqual([]);
        expect(r.files).toHaveLength(batchIds.length * 2);
        expect((await readdir(folders.signedFor)).length).toBe(batchIds.length);
        expect((await readdir(folders.tracked)).length).toBe(batchIds.length);
        const rows = async () => (await listDocketFiles(pool, '2026-07-02')).filter((f) => f.kind === 'SignedForData' || f.kind === 'TrackedData');
        const first = await rows();
        expect(first).toHaveLength(batchIds.length * 2);
        expect(first.every((f) => f.batchCode !== null && f.createdBy === 'sam@example.com' && f.fileName.endsWith('.csv'))).toBe(true);
        await makeDataFilesForCodes(pool, [first[0]!.batchCode!], { folders, by: null });
        const second = await rows();
        expect(second.map((f) => f.id).sort()).toEqual(first.map((f) => f.id).sort());   // updated in place, not added
      } finally { await rm(folders.signedFor, { recursive: true, force: true }); await rm(folders.tracked, { recursive: true, force: true }); }
    });

    it('is a problem, not an error, when a folder is not set, and the files of the other kinds are still made', async () => {
      await setFlags(1, 1, 0);
      const signed = await mkdtemp(join(tmpdir(), 'sf-'));
      try {
        const r = await makeDataFilesForDay(pool, '2026-07-02', { folders: { signedFor: signed, tracked: '', recorded: '' }, by: null });
        expect(r.problems).toEqual(['The Tracked data folder is not set (Settings, Postal docketing).']);
        expect(r.files.every((f) => f.kind === 'SignedForData')).toBe(true);
        expect(r.files.length).toBeGreaterThan(0);
      } finally { await rm(signed, { recursive: true, force: true }); }
    });
  });
});
