import sql from 'mssql';
import { rowVersionToken } from '../../src/db/rowVersion.js';
import type { MssqlCustomerStore } from '../../src/customers/mssqlStore.js';
import type { CustomerDetailsInput } from '../../src/customers/types.js';

/** The row version the database holds right now: what a screen would have read a moment ago. */
export async function versionOf(pool: sql.ConnectionPool, table: string, idColumn: string, id: number): Promise<string> {
  const r = await pool.request().input('id', sql.Int, id).query(`SELECT row_version FROM intellidoc.${table} WHERE ${idColumn} = @id`);
  return r.recordset[0] ? rowVersionToken(r.recordset[0].row_version) : '0x0000000000000000';
}

type Without<T, K extends string> = Omit<T, K> & { rowVersion?: string };
/** The customer store as the tests call it: saves read the current version themselves unless the test passes one (to simulate a stale screen). */
export type LooseCustomerStore = Omit<MssqlCustomerStore, 'updateDetails' | 'updateAccount' | 'renameBrand'> & {
  updateDetails(id: number, input: Without<CustomerDetailsInput, 'rowVersion'>, by: string): Promise<void>;
  updateAccount(id: number, input: { code: string; name: string; isDeleted: boolean; rowVersion?: string }, by: string): Promise<void>;
  renameBrand(id: number, name: string, by: string, rowVersion?: string): Promise<void>;
};

export function withCurrentVersions(store: MssqlCustomerStore, pool: sql.ConnectionPool): LooseCustomerStore {
  const s = store as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const orig = { ...Object.fromEntries(['updateDetails', 'updateAccount', 'renameBrand', 'updateEnvelope', 'updateInsert'].map((m) => [m, s[m]!.bind(store)])) } as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const tables: Record<string, [string, string]> = { updateDetails: ['account', 'account_id'], updateAccount: ['account', 'account_id'], renameBrand: ['brand', 'brand_id'], updateEnvelope: ['account_envelope', 'account_envelope_id'], updateInsert: ['stock_item', 'stock_item_id'] };
  for (const m of Object.keys(tables)) {
    s[m] = async (id: unknown, a: unknown, b: unknown, c?: unknown) => {
      const [table, col] = tables[m]!;
      if (m === 'renameBrand') return orig[m]!(id, a, (c as string | undefined) ?? (await versionOf(pool, table, col, id as number)), b);
      const input = a as { rowVersion?: string };
      return orig[m]!(id, { ...input, rowVersion: input.rowVersion ?? (await versionOf(pool, table, col, id as number)) }, b);
    };
  }
  return store as unknown as LooseCustomerStore;
}

/** Makes the named save methods of a store read the row's current version when the test does not pass one. The input is the second argument. */
export function autoVersion<S extends object>(store: S, pool: sql.ConnectionPool, methods: Record<string, [table: string, idColumn: string]>): S {
  const s = store as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  for (const [m, [table, col]] of Object.entries(methods)) {
    const orig = s[m]!.bind(store);
    s[m] = async (id: unknown, input: unknown, ...rest: unknown[]) => {
      const given = (input as { rowVersion?: string }).rowVersion;
      return orig(id, { ...(input as object), rowVersion: given ?? (await versionOf(pool, table, col, id as number)) }, ...rest);
    };
  }
  return store;
}
