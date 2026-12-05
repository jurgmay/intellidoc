import { describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { purgeOldHistory } from '../src/mssql/historyPurge.js';

const poolReturning = (recordset: unknown[], seen: string[]): sql.ConnectionPool => ({ request: () => ({ query: async (q: string) => { seen.push(q); return { recordset }; } }) }) as unknown as sql.ConnectionPool;

describe('purgeOldHistory', () => {
  it('adds up what the procedure removed, table by table', async () => {
    const seen: string[] = [];
    const r = await purgeOldHistory(poolReturning([{ table_name: 'account', rows_removed: 4 }, { table_name: 'settings', rows_removed: '2' }], seen));
    expect(r).toEqual({ tables: [{ table: 'account', rows: 4 }, { table: 'settings', rows: 2 }], total: 6 });
    expect(seen).toEqual(['EXEC intellidoc.purge_old_history @preview = 0']);
  });
  it('can only count, and is empty when there is nothing to do', async () => {
    const seen: string[] = [];
    expect(await purgeOldHistory(poolReturning([], seen), { preview: true })).toEqual({ tables: [], total: 0 });
    expect(seen).toEqual(['EXEC intellidoc.purge_old_history @preview = 1']);
  });
});
