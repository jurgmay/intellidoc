import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import sql from 'mssql';
import { decodeAnsi, parseOutput, parseSelect } from './readback.js';
import { findBatchByCode, saveMrdfFile, type MrdfFileKind } from './store.js';

export interface BluecrestFolders {
  lock: string; output: string; select: string;
  /** The inserter's Input folder (where our <batch code>.txt is) and the name of the archive folder inside each of the four folders; used when a run is complete. */
  input: string; archiveName: string;
}

/** The three folders of Settings, Bluecrest File-Based folders. A relative folder is taken from the network path. */
export async function loadBluecrestFolders(pool: sql.ConnectionPool): Promise<BluecrestFolders> {
  const r = (await pool.request().query<{ net: string; lock: string; out: string; sel: string; inp: string; arch: string }>(
    `SELECT bluecrest_network_path AS net, bluecrest_lock_folder AS lock, bluecrest_output_folder AS out, bluecrest_select_folder AS sel, bluecrest_input_folder AS inp, bluecrest_archive_name AS arch
     FROM intellidoc.settings WHERE settings_id = 1`)).recordset[0];
  if (!r) throw new Error('intellidoc.settings has no row');
  const full = (f: string): string => (!f.trim() ? '' : /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(f.trim()) || !r.net.trim() ? f.trim() : join(r.net.trim(), f.trim()));
  return { lock: full(r.lock), output: full(r.out), select: full(r.sel), input: full(r.inp), archiveName: r.arch.trim() };
}

const EXT: Record<MrdfFileKind, string> = { Lock: 'ilk', Output: 'out', Select: 'sel' };
/** A file name like 82314.out or 0000082314.sel: its batch code, or null for anything else. */
export function batchCodeOfFile(name: string, kind: MrdfFileKind): number | null {
  const m = new RegExp(`^(\\d{1,10})\\.${EXT[kind]}$`, 'i').exec(name);
  return m ? Number(m[1]) : null;
}

export interface ReadbackResult { read: { batchCode: number; kind: MrdfFileKind; records: number; unmatched: number }[]; problems: string[] }

/**
 * One pass over the folders. A file is read when it is new or has changed since it was last read, and only when it is old enough (`settleSeconds`) that the inserter has finished with it.
 * A Lock file is only noted. Files for a batch code that is not a batch, and unreadable lines, are reported in `problems`; nothing here throws for a folder that is missing.
 */
export async function readBluecrestFolders(pool: sql.ConnectionPool, folders: BluecrestFolders, now = new Date(), settleSeconds = 10): Promise<ReadbackResult> {
  const result: ReadbackResult = { read: [], problems: [] };
  for (const kind of ['Lock', 'Output', 'Select'] as const) {
    const dir = { Lock: folders.lock, Output: folders.output, Select: folders.select }[kind];
    if (!dir) continue;
    let names: string[];
    try { names = await readdir(dir); } catch { result.problems.push(`The ${kind.toLowerCase()} folder (${dir}) cannot be read.`); continue; }
    if (kind === 'Lock') {   // the inserter removes the Lock file when the job is done, so a Lock row whose file has gone is dropped
      const there = names.map((n) => batchCodeOfFile(n, 'Lock')).filter((c): c is number => c !== null);
      await pool.request().query(`DELETE f FROM intellidoc.mrdf_file AS f INNER JOIN intellidoc.batch AS b ON b.batch_id = f.batch_id
        WHERE f.kind = N'Lock' ${there.length ? `AND b.batch_code NOT IN (${there.join(',')})` : ''}`);
    }
    for (const name of names) {
      const code = batchCodeOfFile(name, kind);
      if (code === null) continue;
      const path = join(dir, name);
      try {
        const st = await stat(path);
        if ((now.getTime() - st.mtimeMs) / 1000 < settleSeconds) continue;
        const batchId = await findBatchByCode(pool, code);
        if (batchId === null) { result.problems.push(`${name}: no batch has the code ${code}.`); continue; }
        const known = (await pool.request().input('b', sql.BigInt, batchId).input('k', sql.NVarChar(10), kind).query<{ m: Date | null }>(
          `SELECT file_modified AS m FROM intellidoc.mrdf_file WHERE batch_id = @b AND kind = @k`)).recordset[0];
        const modified = new Date(Math.floor(st.mtimeMs / 1000) * 1000);
        if (known?.m && known.m.getTime() === modified.getTime()) continue;
        if (kind === 'Lock') { await saveMrdfFile(pool, batchId, code, kind, name, modified); result.read.push({ batchCode: code, kind, records: 0, unmatched: 0 }); continue; }
        const text = decodeAnsi(await readFile(path));
        const parsed = kind === 'Output' ? parseOutput(text) : parseSelect(text);
        result.problems.push(...parsed.problems.map((p) => `${name}: ${p}`));
        const saved = await saveMrdfFile(pool, batchId, code, kind, name, modified, parsed.records);
        result.read.push({ batchCode: code, kind, records: saved.records, unmatched: saved.unmatched });
      } catch (e) { result.problems.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }
  return result;
}
