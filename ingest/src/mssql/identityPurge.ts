import type sql from 'mssql';

export interface IdentityPurgeResult { addresses: number; packs: number; passes: number }

/**
 * Removes the name and postcode of addresses whose identity period has passed (migration 0024, intellidoc.purge_identity_data), a batch at a time until none are due. This follows
 * purgeRecipientData, which removes the address lines first; only an address whose lines have gone is touched.
 * With `preview` nothing is changed and the result says how many addresses (and how many letters' first names and surnames) would be cleared.
 */
export async function purgeIdentityData(pool: sql.ConnectionPool, opts: { preview?: boolean; batch?: number; maxPasses?: number } = {}): Promise<IdentityPurgeResult> {
  const batch = opts.batch ?? 5000;
  const maxPasses = opts.maxPasses ?? 200;
  if (!Number.isInteger(batch) || batch < 1 || !Number.isInteger(maxPasses) || maxPasses < 1) throw new Error('batch and maxPasses must be whole numbers of 1 or more');
  const call = async (preview: boolean): Promise<{ addresses: number; packs: number }> => {
    const r = (await pool.request().query(`EXEC intellidoc.purge_identity_data @batch = ${batch}, @preview = ${preview ? 1 : 0}`)).recordset[0] as { addresses: number; packs_cleared: number };
    return { addresses: Number(r.addresses), packs: Number(r.packs_cleared) };
  };
  if (opts.preview) { const r = await call(true); return { ...r, passes: 1 }; }
  let addresses = 0, packs = 0, passes = 0;
  while (passes < maxPasses) {
    const r = await call(false);
    passes++; addresses += r.addresses; packs += r.packs;
    if (r.addresses < batch) break;
  }
  return { addresses, packs, passes };
}
