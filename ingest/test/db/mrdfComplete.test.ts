import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type sql from 'mssql';
import { ingest } from '../../src/ingest.js';
import { loadReferenceData } from '../../src/mssql/reference.js';
import { MssqlRepository } from '../../src/mssql/repository.js';
import { completeFinishedRuns } from '../../src/mrdf/complete.js';
import { loadBluecrestFolders, readBluecrestFolders } from '../../src/mrdf/folders.js';
import { buildXml, FakePdf } from '../helpers.js';
import { connect, hasDb, resetAndSeed } from './setup.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('a finished inserter run (empty Select file)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let dir: string; let code: number; let batchId: number;
  const run = (text: string) => pool.request().query(text);
  const num = async (text: string): Promise<number> => Number(Object.values((await run(text)).recordset[0] as Record<string, unknown>)[0]);
  const old = async (path: string, ageSeconds = 3600): Promise<void> => { const t = new Date(Date.now() - ageSeconds * 1000); await utimes(path, t, t); };
  const status = async (): Promise<string> => String((await run(`SELECT current_status FROM intellidoc.batch WHERE batch_id = ${batchId}`)).recordset[0].current_status);

  beforeAll(async () => {
    pool = await connect(); await resetAndSeed(pool); dir = await mkdtemp(join(tmpdir(), 'mrdf-complete-'));
    const { xml, pages } = buildXml([{ first: 'Ann', surname: 'Patel', lines: ['Ann Patel', '1 High Street', 'Town', 'AB1 2CD'] }]);
    await ingest(xml, 'job-complete.xml', 'job-complete.pdf', { ref: await loadReferenceData(pool), pdf: new FakePdf(pages), repo: new MssqlRepository(pool) });
    const r = (await run(`SELECT TOP 1 batch_id, batch_code FROM intellidoc.batch ORDER BY batch_id`)).recordset[0];
    batchId = Number(r.batch_id); code = Number(r.batch_code);
    for (const d of ['input', 'lock', 'output', 'select']) await mkdir(join(dir, d));
    await run(`UPDATE intellidoc.settings SET bluecrest_input_folder = N'${join(dir, 'input')}', bluecrest_lock_folder = N'${join(dir, 'lock')}', bluecrest_output_folder = N'${join(dir, 'output')}',
      bluecrest_select_folder = N'${join(dir, 'select')}', bluecrest_archive_name = N'Archive' WHERE settings_id = 1`);
  });
  afterAll(async () => { await pool?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

  it('does nothing while the Select file has something in it', async () => {
    const sel = join(dir, 'select', `${code}.sel`);
    await writeFile(sel, 'x'.repeat(626)); await old(sel);
    const r = await completeFinishedRuns(pool, await loadBluecrestFolders(pool));
    expect(r).toEqual({ completed: [], problems: [] });
    expect(await status()).toBe('Created');
    await rm(sel);
  });

  it('waits for the Output file to be read, then marks the batch Enclosed (dated by the Select file) and archives the four files', async () => {
    const files = { input: join(dir, 'input', `${code}.txt`), lock: join(dir, 'lock', `${code}.ilk`), output: join(dir, 'output', `${code}.out`), select: join(dir, 'select', `${code}.sel`) };
    for (const f of Object.values(files)) { await writeFile(f, ''); await old(f); }
    const folders = await loadBluecrestFolders(pool);
    expect(folders.archiveName).toBe('Archive');
    // the Output file is there but has not been read: nothing happens yet
    expect(await completeFinishedRuns(pool, folders)).toEqual({ completed: [], problems: [] });
    expect(await status()).toBe('Created');
    await readBluecrestFolders(pool, folders);
    const r = await completeFinishedRuns(pool, folders);
    expect(r.problems).toEqual([]);
    expect(r.completed).toHaveLength(1);
    expect(r.completed[0]!.archived.sort()).toEqual([`${code}.ilk`, `${code}.out`, `${code}.sel`, `${code}.txt`]);
    expect(await status()).toBe('Enclosed');
    const ev = (await run(`SELECT occurred_at, note FROM intellidoc.batch_event WHERE batch_id = ${batchId} AND event_type = N'Enclosed'`)).recordset;
    expect(ev).toHaveLength(1);
    expect(Date.now() - new Date(ev[0].occurred_at).getTime()).toBeGreaterThan(50 * 60_000);   // the file's time (an hour ago), not now
    for (const [dirName, f] of [['input', `${code}.txt`], ['lock', `${code}.ilk`], ['output', `${code}.out`], ['select', `${code}.sel`]] as const) {
      expect(existsSync(join(dir, dirName, f))).toBe(false);
      expect(existsSync(join(dir, dirName, 'Archive', f))).toBe(true);
    }
    expect(await num(`SELECT COUNT(*) FROM intellidoc.mrdf_file WHERE batch_id = ${batchId} AND kind = N'Lock'`)).toBe(0);
    // again: nothing left to do
    expect(await completeFinishedRuns(pool, folders)).toEqual({ completed: [], problems: [] });
    expect(await num(`SELECT COUNT(*) FROM intellidoc.batch_event WHERE batch_id = ${batchId} AND event_type = N'Enclosed'`)).toBe(1);
  });

  it('does not record a second Enclosed event, and says when the archive name is not set (the files stay)', async () => {
    const sel = join(dir, 'select', `${code}.sel`);
    await writeFile(sel, ''); await old(sel);
    await run(`UPDATE intellidoc.settings SET bluecrest_archive_name = N'' WHERE settings_id = 1`);
    const r = await completeFinishedRuns(pool, await loadBluecrestFolders(pool));
    expect(r.problems).toEqual([`Batch ${code} is complete but the archive name is not set (Settings, Bluecrest File-Based folders), so its files were left where they are.`]);
    expect(existsSync(sel)).toBe(true);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.batch_event WHERE batch_id = ${batchId} AND event_type = N'Enclosed'`)).toBe(1);
  });

  it('leaves a Select file the inserter may still be writing, and reports a file for no batch', async () => {
    const folders = await loadBluecrestFolders(pool);
    await rm(join(dir, 'select', `${code}.sel`));
    await writeFile(join(dir, 'select', `${code}.sel`), '');
    expect(await completeFinishedRuns(pool, folders)).toEqual({ completed: [], problems: [] });
    const stray = join(dir, 'select', '999999999.sel'); await writeFile(stray, ''); await old(stray);
    expect((await completeFinishedRuns(pool, folders)).problems).toEqual(['999999999.sel: no batch has the code 999999999.']);
  });
});
