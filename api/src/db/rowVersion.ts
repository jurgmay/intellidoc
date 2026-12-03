import sql from 'mssql';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';

/** A row version as the API shows it: the 8 bytes of the ROWVERSION column as hex, e.g. 0x00000000000007D1. */
export const rowVersionToken = (v: unknown): string => (Buffer.isBuffer(v) ? `0x${v.toString('hex').toUpperCase()}` : '');

const TOKEN = /^0x[0-9A-Fa-f]{16}$/;

/** The row version a client sent back with its save. A save without one is refused, so a client cannot skip the check by leaving it out. */
export function parseRowVersion(raw: unknown): string {
  if (typeof raw !== 'string' || !TOKEN.test(raw)) throw new ValidationError({ rowVersion: 'The version of this row is missing: reload the page and try again' });
  return raw.toUpperCase().replace(/^0X/, '0x');
}

export const CHANGED_MESSAGE = 'Someone else has changed this since you opened it. Reload to see their changes, then make yours again.';

/**
 * Throws NotFound if the row is gone and Conflict if its version is not the one the client opened. Locks the row until the transaction ends, so nobody can change it
 * between this check and the caller's UPDATE. `table` and `idColumn` are fixed names from the calling code, never user input.
 */
export async function assertCurrent(t: sql.Transaction, table: string, idColumn: string, id: number, token: string, what: string): Promise<void> {
  const r = await new sql.Request(t).input('id', sql.Int, id).query(`SELECT row_version FROM intellidoc.${table} WITH (UPDLOCK, HOLDLOCK) WHERE ${idColumn} = @id`);
  const row = r.recordset[0] as { row_version: Buffer } | undefined;
  if (!row) throw new NotFoundError(`${what} not found`);
  if (rowVersionToken(row.row_version) !== token.toUpperCase().replace(/^0X/, '0x')) throw new ConflictError(CHANGED_MESSAGE);
}

/** The same check for the in-memory stores that stand in for the database in tests and the stub server: a counter per row, shown as a token. */
export class MemoryVersions {
  private readonly counts = new Map<string, number>();
  token(kind: string, id: number | string): string { return `0x${(this.counts.get(`${kind}:${id}`) ?? 1).toString(16).toUpperCase().padStart(16, '0')}`; }
  bump(kind: string, id: number | string): void { this.counts.set(`${kind}:${id}`, (this.counts.get(`${kind}:${id}`) ?? 1) + 1); }
  check(kind: string, id: number | string, token: string): void {
    if (this.token(kind, id) !== token.toUpperCase().replace(/^0X/, '0x')) throw new ConflictError(CHANGED_MESSAGE);
  }
}
