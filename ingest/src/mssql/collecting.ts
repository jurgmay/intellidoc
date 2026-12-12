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
    for (const g of groups) {
      await new sql.Request(tx).input('k', sql.NVarChar(60), g.key.slice(0, 60)).input('l', sql.NVarChar(200), g.label.slice(0, 200)).input('n', sql.Int, g.chunks)
        .input('ago', sql.Int, Math.max(0, Math.round((now - g.lastChunkAt) / 1000))).input('left', sql.Int, Math.max(0, Math.round((g.closesAt - now) / 1000)))
        .query(`INSERT INTO intellidoc.job_collecting (collect_key, label, chunk_count, last_chunk_at, closes_at)
                VALUES (@k, @l, @n, DATEADD(SECOND, -@ago, SYSUTCDATETIME()), DATEADD(SECOND, @left, SYSUTCDATETIME()))`);
    }
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => undefined); throw e; }
}
