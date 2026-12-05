import type sql from 'mssql';

export interface HistoryPurgeResult { tables: { table: string; rows: number }[]; total: number }

/**
 * Removes history older than the retention period (Settings, Data retention) from the history tables (migration 0023, intellidoc.purge_old_history).
 * Only needed on SQL Server 2016, which cannot delete old history itself; on 2017 or later the procedure finds nothing to do and the result is empty.
 * With `preview` nothing is changed and the result says how many old versions would go.
 */
export async function purgeOldHistory(pool: sql.ConnectionPool, opts: { preview?: boolean } = {}): Promise<HistoryPurgeResult> {
  const rows = (await pool.request().query(`EXEC intellidoc.purge_old_history @preview = ${opts.preview ? 1 : 0}`)).recordset as { table_name: string; rows_removed: number | string }[];
  const tables = rows.map((r) => ({ table: r.table_name, rows: Number(r.rows_removed) }));
  return { tables, total: tables.reduce((n, t) => n + t.rows, 0) };
}
