import type sql from 'mssql';

export interface PurgeResult { addresses: number; lines: number; passes: number }

/**
 * Removes the address lines after the name from addresses whose retention period has passed (migration 0012, intellidoc.purge_recipient_data), a batch at a time until none are due.
 * With `preview` nothing is changed and the result says how many addresses and lines would go. `maxPasses` stops one run from going on for ever on a very large backlog; the next run carries on.
 * (No typed parameters on purpose, as elsewhere in this folder: the numbers are checked here and written into the statement.)
 */
export async function purgeRecipientData(pool: sql.ConnectionPool, opts: { preview?: boolean; batch?: number; maxPasses?: number } = {}): Promise<PurgeResult> {
  const batch = opts.batch ?? 5000;
  const maxPasses = opts.maxPasses ?? 200;
  if (!Number.isInteger(batch) || batch < 1 || !Number.isInteger(maxPasses) || maxPasses < 1) throw new Error('batch and maxPasses must be whole numbers of 1 or more');
  const call = async (preview: boolean): Promise<{ addresses: number; lines: number }> => {
    const r = (await pool.request().query(`EXEC intellidoc.purge_recipient_data @batch = ${batch}, @preview = ${preview ? 1 : 0}`)).recordset[0] as { addresses: number; lines_removed: number };
    return { addresses: Number(r.addresses), lines: Number(r.lines_removed) };
  };
  if (opts.preview) { const r = await call(true); return { ...r, passes: 1 }; }
  let addresses = 0, lines = 0, passes = 0;
  while (passes < maxPasses) {
    const r = await call(false);
    passes++; addresses += r.addresses; lines += r.lines;
    if (r.addresses < batch) break;
  }
  return { addresses, lines, passes };
}
