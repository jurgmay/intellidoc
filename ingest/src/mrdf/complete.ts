import { mkdir, readdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import sql from 'mssql';
import { MssqlRepository } from '../mssql/repository.js';
import { batchCodeOfFile, type BluecrestFolders } from './folders.js';

export interface CompletedRun { batchCode: number; enclosedAt: Date | null; archived: string[] }
export interface CompleteResult { completed: CompletedRun[]; problems: string[] }

const exists = async (path: string): Promise<boolean> => { try { await stat(path); return true; } catch { return false; } };

/**
 * A Select file of size 0 means the inserter has finished the run and nothing was spoilt (or every spoilt mailpiece has been dealt with): the batch is Enclosed, dated by
 * when the file was written, and its Input, Output, Select and Lock files are moved into the archive folder inside each folder. This is what FileMaker did.
 *
 * Safe to run every minute: a batch that is already Enclosed (or Docketed) is not given another event, and a file that has gone is skipped. It waits (does nothing) while the
 * Output file is in the folder but has not been read yet, so nothing is archived before it is stored. Nothing here throws.
 */
export async function completeFinishedRuns(pool: sql.ConnectionPool, folders: BluecrestFolders, now = new Date(), settleSeconds = 10): Promise<CompleteResult> {
  const result: CompleteResult = { completed: [], problems: [] };
  if (!folders.select) return result;
  let names: string[];
  try { names = await readdir(folders.select); } catch { return result; }   // an unreadable folder is reported by the reader
  const repo = new MssqlRepository(pool);
  for (const name of names) {
    const code = batchCodeOfFile(name, 'Select');
    if (code === null) continue;
    const path = join(folders.select, name);
    try {
      const st = await stat(path);
      if (st.size !== 0 || (now.getTime() - st.mtimeMs) / 1000 < settleSeconds) continue;
      const b = (await pool.request().input('c', sql.BigInt, code).query<{ batch_id: number; status: string }>(`SELECT batch_id, current_status AS status FROM intellidoc.batch WHERE batch_code = @c`)).recordset[0];
      if (!b) { result.problems.push(`${name}: no batch has the code ${code}.`); continue; }
      const outFile = join(folders.output, `${code}.out`);
      if (folders.output && (await exists(outFile))) {
        const stored = (await pool.request().input('b', sql.BigInt, b.batch_id).query<{ n: number }>(`SELECT COUNT(*) AS n FROM intellidoc.mrdf_file WHERE batch_id = @b AND kind = N'Output'`)).recordset[0]!.n;
        if (!stored) continue;   // the Output file is not read yet: try again next pass
      }
      if (b.status === 'Created' || b.status === 'Printed') {
        await repo.recordBatchEvent(Number(b.batch_id), 'Enclosed', { at: new Date(Math.floor((st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs) / 1000) * 1000), note: 'The inserter finished the run (empty Select file)' });
      }
      const archived: string[] = [];
      if (folders.archiveName) {
        for (const [dir, file] of [[folders.input, `${code}.txt`], [folders.output, `${code}.out`], [folders.select, `${code}.sel`], [folders.lock, `${code}.ilk`]] as const) {
          if (!dir || !(await exists(join(dir, file)))) continue;
          const to = join(dir, folders.archiveName);
          await mkdir(to, { recursive: true });
          await rename(join(dir, file), join(to, file));
          archived.push(file);
        }
      } else result.problems.push(`Batch ${code} is complete but the archive name is not set (Settings, Bluecrest File-Based folders), so its files were left where they are.`);
      await pool.request().input('b', sql.BigInt, b.batch_id).query(`DELETE FROM intellidoc.mrdf_file WHERE batch_id = @b AND kind = N'Lock'`);
      result.completed.push({ batchCode: code, enclosedAt: b.status === 'Created' || b.status === 'Printed' ? new Date(st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs) : null, archived });
    } catch (e) { result.problems.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return result;
}
