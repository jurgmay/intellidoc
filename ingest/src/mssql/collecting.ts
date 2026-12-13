import sql from 'mssql';
import type { CollectingGroup } from '../watcher/folderWatcher.js';

/**
 * Keeps intellidoc.job_collecting in step with the jobs the watcher is holding while it waits for more chunks, for the Activity screen's countdown.
 * Times are written as "seconds from now" against the database clock, so the screen needs nothing from the watcher's clock.
 */
export async function replaceCollecting(pool: sql.ConnectionPool, groups: CollectingGroup[], now: number): Promise<void> {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    await new sql.Request(tx).query('DELETE FROM intellidoc.job_collecting');
    // A database not migrated to 0035 has no size column: the countdown still works, without sizes
    const sized = (await new sql.Request(tx).query(`SELECT COL_LENGTH('intellidoc.job_collecting', 'pdf_bytes') AS n`)).recordset[0]?.n != null;
    for (const g of groups) {
      await new sql.Request(tx).input('k', sql.NVarChar(60), g.key.slice(0, 60)).input('l', sql.NVarChar(200), g.label.slice(0, 200)).input('n', sql.Int, g.chunks)
        .input('ago', sql.Int, Math.max(0, Math.round((now - g.lastChunkAt) / 1000))).input('left', sql.Int, Math.max(0, Math.round((g.closesAt - now) / 1000)))
        .input('b', sql.BigInt, g.pdfBytes)
        .query(sized
          ? `INSERT INTO intellidoc.job_collecting (collect_key, label, chunk_count, last_chunk_at, closes_at, pdf_bytes)
             VALUES (@k, @l, @n, DATEADD(SECOND, -@ago, SYSUTCDATETIME()), DATEADD(SECOND, @left, SYSUTCDATETIME()), @b)`
          : `INSERT INTO intellidoc.job_collecting (collect_key, label, chunk_count, last_chunk_at, closes_at)
             VALUES (@k, @l, @n, DATEADD(SECOND, -@ago, SYSUTCDATETIME()), DATEADD(SECOND, @left, SYSUTCDATETIME()))`);
    }
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => undefined); throw e; }
}

/** The jobs (by key) a person pressed Start now on. [] when the table is not there yet (a database not migrated to 0035). */
export async function loadStartRequests(pool: sql.ConnectionPool): Promise<string[]> {
  try { return ((await pool.request().query('SELECT collect_key FROM intellidoc.collecting_start')).recordset as { collect_key: string }[]).map((r) => r.collect_key); } catch { return []; }
}

/** Removes those requests once the jobs have been started (or are no longer waiting), and any left over for a day. */
export async function clearStartRequests(pool: sql.ConnectionPool, keys: string[]): Promise<void> {
  try {
    for (const k of keys) await pool.request().input('k', sql.NVarChar(60), k.slice(0, 60)).query('DELETE FROM intellidoc.collecting_start WHERE collect_key = @k');
    await pool.request().query('DELETE FROM intellidoc.collecting_start WHERE requested_at < DATEADD(DAY, -1, SYSUTCDATETIME())');
  } catch { /* an older database without the table */ }
}
