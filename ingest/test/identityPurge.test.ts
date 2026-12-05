import { describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { purgeIdentityData } from '../src/mssql/identityPurge.js';

const poolReturning = (rows: { addresses: number; packs_cleared: number }[], seen: string[]): sql.ConnectionPool => {
  let i = 0;
  return { request: () => ({ query: async (q: string) => { seen.push(q); return { recordset: [rows[Math.min(i++, rows.length - 1)]] }; } }) } as unknown as sql.ConnectionPool;
};

describe('purgeIdentityData', () => {
  it('goes on a batch at a time until a batch is not full, and adds up the addresses and letters', async () => {
    const seen: string[] = [];
    const r = await purgeIdentityData(poolReturning([{ addresses: 2, packs_cleared: 3 }, { addresses: 2, packs_cleared: 1 }, { addresses: 1, packs_cleared: 0 }], seen), { batch: 2 });
    expect(r).toEqual({ addresses: 5, packs: 4, passes: 3 });
    expect(seen).toEqual(Array(3).fill('EXEC intellidoc.purge_identity_data @batch = 2, @preview = 0'));
  });
  it('only counts when asked to preview', async () => {
    const seen: string[] = [];
    expect(await purgeIdentityData(poolReturning([{ addresses: 7, packs_cleared: 9 }], seen), { preview: true })).toEqual({ addresses: 7, packs: 9, passes: 1 });
    expect(seen).toEqual(['EXEC intellidoc.purge_identity_data @batch = 5000, @preview = 1']);
  });
  it('refuses a batch size that is not a whole number of 1 or more', async () => {
    await expect(purgeIdentityData(poolReturning([], []), { batch: 0 })).rejects.toThrow(/whole numbers/);
  });
});
