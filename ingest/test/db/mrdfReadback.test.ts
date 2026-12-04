import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type sql from 'mssql';
import { ingest } from '../../src/ingest.js';
import { loadReferenceData } from '../../src/mssql/reference.js';
import { MssqlRepository } from '../../src/mssql/repository.js';
import { loadBluecrestFolders, readBluecrestFolders } from '../../src/mrdf/folders.js';
import { OUTPUT_SLICES, SELECT_SLICES } from '../../src/mrdf/readback.js';
import { buildXml, FakePdf } from '../helpers.js';
import { connect, hasDb, resetAndSeed } from './setup.js';

const make = (slices: { name: string; start: number; width: number }[], values: Record<string, string>, length: number): string => {
  const chars = ' '.repeat(length).split('');
  for (const s of slices) { const v = (values[s.name] ?? '').padEnd(s.width).slice(0, s.width); chars.splice(s.start, s.width, ...v); }
  return chars.join('');
};
const outRec = (code: number, piece: number, bad = false): string => make(OUTPUT_SLICES, { JobID: String(code).padStart(10, '0'), PieceID: String(piece).padStart(6, '0'), AccountIdentifier: 'ACME', MachineID: 'Rival01',
  OperatorID: 'A.PECKS', MailpieceStatus: bad ? 'Bad' : 'Good', Disposition: bad ? '7' : '5', DispositionText: bad ? 'ManuallyRejected' : 'Completed', CauseBin: bad ? '4692' : '0000', CauseBinText: 'Ok',
  StatusSource: 'Mailpiece Manager', ExitLocation: 'Stacker', Timestamp: '11/26/2026 09:00:14', Mode: 'AC5' }, 647);
const selRec = (code: number, piece: number): string => make(SELECT_SLICES, { JobID: String(code).padStart(10, '0'), PieceID: String(piece).padStart(6, '0'), AccountIdentifier: 'ACME', MailpieceStatus: 'Bad',
  Disposition: '7', DispositionText: 'ManuallyRejected', CauseBin: '4692', CauseBinText: '[4692] Manually Reje', MRDFName: String(code).padStart(10, '0') }, 626);

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('MRDF read-back (migration 0016)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let dir: string; let code: number; let batchId: number;
  const run = (text: string) => pool.request().query(text);
  const num = async (text: string): Promise<number> => Number(Object.values((await run(text)).recordset[0] as Record<string, unknown>)[0]);
  const old = async (path: string): Promise<void> => { const t = new Date(Date.now() - 60_000); await utimes(path, t, t); };

  beforeAll(async () => {
    pool = await connect(); await resetAndSeed(pool); dir = await mkdtemp(join(tmpdir(), 'mrdf-db-'));
    const { xml, pages } = buildXml([
      { first: 'Ann', surname: 'Patel', lines: ['Ann Patel', '1 High Street', 'Town', 'AB1 2CD'] },
      { first: 'Bea', surname: 'Patel', lines: ['Bea Patel', '2 High Street', 'Town', 'AB1 2CD'] },
    ]);
    await ingest(xml, 'job-mrdf.xml', 'job-mrdf.pdf', { ref: await loadReferenceData(pool), pdf: new FakePdf(pages), repo: new MssqlRepository(pool) });
    const r = (await run(`SELECT TOP 1 batch_id, batch_code FROM intellidoc.batch ORDER BY batch_id`)).recordset[0];
    batchId = Number(r.batch_id); code = Number(r.batch_code);
    await run(`WITH n AS (SELECT sequence_number, ROW_NUMBER() OVER (ORDER BY mailpiece_id) AS r FROM intellidoc.mailpiece WHERE batch_id = ${batchId}) UPDATE n SET sequence_number = r`);   // numbered as composing does
    for (const d of ['lock', 'output', 'select']) await mkdir(join(dir, d));
    await run(`UPDATE intellidoc.settings SET bluecrest_lock_folder = N'${join(dir, 'lock')}', bluecrest_output_folder = N'${join(dir, 'output')}', bluecrest_select_folder = N'${join(dir, 'select')}' WHERE settings_id = 1`);
  });
  afterAll(async () => { await pool?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

  it('reads the folders set in Settings', async () => {
    const f = await loadBluecrestFolders(pool);
    expect(f).toEqual({ lock: join(dir, 'lock'), output: join(dir, 'output'), select: join(dir, 'select'), input: '', archiveName: '' });
  });

  it('notes a Lock file, then drops the note when the inserter removes it', async () => {
    const lock = join(dir, 'lock', `${code}.ilk`);
    await writeFile(lock, Buffer.from([1, 2, 3])); await old(lock);
    const f = await loadBluecrestFolders(pool);
    expect((await readBluecrestFolders(pool, f)).read).toEqual([{ batchCode: code, kind: 'Lock', records: 0, unmatched: 0 }]);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.mrdf_file WHERE batch_id = ${batchId} AND kind = N'Lock'`)).toBe(1);
    await rm(lock);
    await readBluecrestFolders(pool, f);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.mrdf_file WHERE batch_id = ${batchId} AND kind = N'Lock'`)).toBe(0);
  });

  it('stores an Output and an Select file, linked to the mailpieces; a sequence that is not a mailpiece is kept without one', async () => {
    const seqs = (await run(`SELECT sequence_number AS s FROM intellidoc.mailpiece WHERE batch_id = ${batchId} ORDER BY sequence_number`)).recordset.map((x) => Number(x.s));
    expect(seqs.length).toBeGreaterThan(0);
    const first = seqs[0]!;
    const o = join(dir, 'output', `${code}.out`), s = join(dir, 'select', `${code}.sel`);
    await writeFile(o, `${outRec(code, first)}\r\n${outRec(code, 9999, true)}\r\n`); await old(o);
    await writeFile(s, `${selRec(code, first)}\r\n`); await old(s);
    const f = await loadBluecrestFolders(pool);
    const r = await readBluecrestFolders(pool, f);
    expect(r.problems).toEqual([]);
    expect(r.read).toContainEqual({ batchCode: code, kind: 'Output', records: 2, unmatched: 1 });
    expect(r.read).toContainEqual({ batchCode: code, kind: 'Select', records: 1, unmatched: 0 });
    expect(await num(`SELECT COUNT(*) FROM intellidoc.mrdf_output_record WHERE batch_id = ${batchId} AND mailpiece_id IS NOT NULL AND sequence_number = ${first}`)).toBe(1);
    const rec = (await run(`SELECT * FROM intellidoc.mrdf_output_record WHERE sequence_number = 9999`)).recordset[0];
    expect(rec).toMatchObject({ mailpiece_id: null, mailpiece_status: 'Bad', disposition_text: 'ManuallyRejected', machine_id: 'Rival01' });
    expect(new Date(rec.inserted_at).toISOString()).toBe('2026-11-26T09:00:14.000Z');
  });

  it('does not read an unchanged file again, but replaces the records when it changes; an empty Select file is recorded as no spoils', async () => {
    const f = await loadBluecrestFolders(pool);
    expect((await readBluecrestFolders(pool, f)).read).toEqual([]);
    const s = join(dir, 'select', `${code}.sel`);
    await writeFile(s, ''); const t = new Date(Date.now() - 30_000); await utimes(s, t, t);
    expect((await readBluecrestFolders(pool, f)).read).toEqual([{ batchCode: code, kind: 'Select', records: 0, unmatched: 0 }]);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.mrdf_select_record WHERE batch_id = ${batchId}`)).toBe(0);
    expect(await num(`SELECT record_count FROM intellidoc.mrdf_file WHERE batch_id = ${batchId} AND kind = N'Select'`)).toBe(0);
  });

  it('leaves a file the inserter may still be writing, and reports a file for no batch or a missing folder', async () => {
    const f = await loadBluecrestFolders(pool);
    const fresh = join(dir, 'select', `${code}.sel`);
    await writeFile(fresh, selRec(code, 1));                     // modified just now
    expect((await readBluecrestFolders(pool, f)).read).toEqual([]);
    await rm(fresh);
    const stray = join(dir, 'output', '999999999.out'); await writeFile(stray, ''); await old(stray);
    const r = await readBluecrestFolders(pool, { ...f, select: join(dir, 'nowhere') });
    expect(r.problems).toEqual(['999999999.out: no batch has the code 999999999.', `The select folder (${join(dir, 'nowhere')}) cannot be read.`]);
  });
});
