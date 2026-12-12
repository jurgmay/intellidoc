import sql from 'mssql';

/**
 * The jobs someone has asked to be done next (Activity screen, "Do next"): file stems in lower case, in the order they were asked for. Read afresh each time the order of work is decided.
 * An older database without the table, or any read problem, gives none, so work simply goes in the usual order.
 */
export async function loadPriorities(pool: sql.ConnectionPool): Promise<string[]> {
  try {
    return ((await pool.request().query('SELECT base_name FROM intellidoc.priority_work ORDER BY requested_at, base_name')).recordset as { base_name: string }[]).map((r) => r.base_name.toLowerCase());
  } catch { return []; }
}

/** The job's print files have been made, so it no longer needs to be done next. Never throws. */
export async function clearPriorityForJob(pool: sql.ConnectionPool, jobId: number): Promise<void> {
  try {
    await pool.request().input('j', sql.BigInt, jobId).query('DELETE p FROM intellidoc.priority_work AS p INNER JOIN intellidoc.job AS j ON LOWER(j.base_name) = p.base_name WHERE j.job_id = @j');
  } catch { /* an older database without the table */ }
}

/** Clears requests that have been there longer than `keepDays`: a job that never got its print files (or a file that never came) should not hold its place for ever. */
export async function tidyPriorities(pool: sql.ConnectionPool, keepDays = 14): Promise<void> {
  try { await pool.request().input('d', sql.Int, keepDays).query('DELETE FROM intellidoc.priority_work WHERE requested_at < DATEADD(DAY, -@d, SYSUTCDATETIME())'); } catch { /* an older database without the table */ }
}
