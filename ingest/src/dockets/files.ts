import { constants } from 'node:fs';
import { access, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sql from 'mssql';
import { assertIsoDate } from './query.js';

export type DocketKind = 'MailingSummary' | 'InternationalDocket' | 'SignedForData' | 'TrackedData' | 'RecordedData';

/** Says why a folder cannot be used for dockets, or null when it can. `name` is how the setting is called in the message. */
export async function folderProblem(folder: string, name = 'postal dockets folder'): Promise<string | null> {
  if (!folder.trim()) return `The ${name} is not set (Settings, Postal docketing).`;
  try {
    if (!(await stat(folder)).isDirectory()) return `The ${name} (${folder}) is not a folder.`;
    await access(folder, constants.W_OK);
    return null;
  } catch { return `The ${name} (${folder}) does not exist or cannot be written to.`; }
}

/** Writes the file under a temporary name and then renames it, so nothing reading the folder sees a half-written file. An existing file of that name is replaced. */
export async function saveDocketFile(folder: string, name: string, bytes: Uint8Array): Promise<string> {
  const path = join(folder, name), tmp = `${path}.part`;
  try {
    await writeFile(tmp, bytes);
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);   // never leave a half-written file in the folder
    throw e;
  }
  return path;
}

export interface DocketFileRecord { kind: DocketKind; postingDate: string; providerId: number; serviceId: number; batchId: number | null; fileName: string; by: string | null }

/** Records a file in docket_file. Making the same file again (same kind, date and name) updates its row and clears emailed_at, because the file was replaced. Returns the row's id. */
export async function recordDocketFile(pool: sql.ConnectionPool, r: DocketFileRecord): Promise<number> {
  const day = assertIsoDate(r.postingDate);
  const rs = await pool.request()
    .input('k', sql.NVarChar(30), r.kind).input('d', sql.NVarChar(10), day).input('p', sql.Int, r.providerId).input('s', sql.Int, r.serviceId)
    .input('b', sql.BigInt, r.batchId).input('f', sql.NVarChar(260), r.fileName).input('by', sql.NVarChar(100), r.by).query<{ id: string | number }>(`
    DECLARE @day DATE = CONVERT(DATE, @d, 23);
    UPDATE intellidoc.docket_file SET postal_provider_id = @p, postal_service_id = @s, batch_id = @b, created_at = SYSUTCDATETIME(), created_by = @by, emailed_at = NULL
    WHERE kind = @k AND posting_date = @day AND file_name = @f;
    IF @@ROWCOUNT = 0
      INSERT INTO intellidoc.docket_file (kind, posting_date, postal_provider_id, postal_service_id, batch_id, file_name, created_by) VALUES (@k, @day, @p, @s, @b, @f, @by);
    SELECT TOP 1 docket_file_id AS id FROM intellidoc.docket_file WHERE kind = @k AND posting_date = @day AND file_name = @f ORDER BY docket_file_id DESC;`);
  return Number(rs.recordset[0]!.id);
}

export async function markDocketFilesEmailed(pool: sql.ConnectionPool, ids: readonly number[]): Promise<void> {
  for (const id of ids) await pool.request().input('i', sql.BigInt, id).query('UPDATE intellidoc.docket_file SET emailed_at = SYSUTCDATETIME() WHERE docket_file_id = @i');
}

export interface DocketFileRow { id: number; kind: DocketKind | string; postingDate: string; provider: string | null; service: string | null; batchCode: number | null; fileName: string; createdAt: string; createdBy: string | null; emailedAt: string | null }

/** The files made for a posting date, oldest first. Times are UTC ISO strings. */
export async function listDocketFiles(pool: sql.ConnectionPool, postingDate: string): Promise<DocketFileRow[]> {
  const day = assertIsoDate(postingDate);
  const rs = (await pool.request().input('d', sql.NVarChar(10), day).query<{ id: string | number; kind: string; posting: Date; provider: string | null; service: string | null; batch_code: number | null; file_name: string; created_at: Date; created_by: string | null; emailed_at: Date | null }>(`
    SELECT f.docket_file_id AS id, f.kind, f.posting_date AS posting, pp.name AS provider, ps.name AS service, b.batch_code, f.file_name, f.created_at, f.created_by, f.emailed_at
    FROM intellidoc.docket_file AS f
    LEFT JOIN intellidoc.postal_provider AS pp ON pp.postal_provider_id = f.postal_provider_id
    LEFT JOIN intellidoc.postal_service AS ps ON ps.postal_service_id = f.postal_service_id
    LEFT JOIN intellidoc.batch AS b ON b.batch_id = f.batch_id
    WHERE f.posting_date = CONVERT(DATE, @d, 23) ORDER BY f.docket_file_id`)).recordset;
  return rs.map((r) => ({ id: Number(r.id), kind: r.kind, postingDate: day, provider: r.provider, service: r.service, batchCode: r.batch_code === null ? null : Number(r.batch_code),
    fileName: r.file_name, createdAt: r.created_at.toISOString(), createdBy: r.created_by, emailedAt: r.emailed_at ? r.emailed_at.toISOString() : null }));
}
