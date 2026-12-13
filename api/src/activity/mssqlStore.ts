import sql from 'mssql';
import { STALLED_AFTER_MS, type ActivityRow, type ActivityStore, type CollectingJob } from './types.js';

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const iso = (d: Date): string => d.toISOString();
function row(r: R, now = Date.now()): ActivityRow {
  return { id: Number(r['activity_id']), kind: r['kind'], label: r['label'], jobId: r['job_id'] === null ? null : Number(r['job_id']), state: r['state'], detail: r['detail'] ?? null,
    done: r['step_done'] ?? null, total: r['step_total'] ?? null, startedAt: iso(r['started_at']), updatedAt: iso(r['updated_at']), finishedAt: r['finished_at'] ? iso(r['finished_at']) : null,
    bytes: r['bytes'] === null || r['bytes'] === undefined ? null : Number(r['bytes']), withPdf: !!r['with_pdf'],
    stalled: r['state'] === 'Running' && now - (r['updated_at'] as Date).getTime() > STALLED_AFTER_MS };
}
const COLS = 'activity_id, kind, label, job_id, state, detail, step_done, step_total, bytes, with_pdf, started_at, updated_at, finished_at';

export class MssqlActivityStore implements ActivityStore {
  constructor(private readonly pool: sql.ConnectionPool) {}
  async running(): Promise<ActivityRow[]> {
    return ((await this.pool.request().query(`SELECT ${COLS} FROM intellidoc.activity WHERE state = N'Running' ORDER BY activity_id`)).recordset as R[]).map((r) => row(r));
  }
  async get(id: number): Promise<ActivityRow | null> {
    const rs = (await this.pool.request().input('i', sql.BigInt, id).query(`SELECT ${COLS} FROM intellidoc.activity WHERE activity_id = @i`)).recordset as R[];
    return rs[0] ? row(rs[0]) : null;
  }
  async dismiss(id: number): Promise<void> {
    await this.pool.request().input('i', sql.BigInt, id).query(`UPDATE intellidoc.activity SET state = N'Abandoned', updated_at = SYSUTCDATETIME() WHERE activity_id = @i AND state = N'Failed'`);
  }
  async fileCustomers(): Promise<Record<string, string>> {
    try {
      const rs = (await this.pool.request().query('SELECT file_name, customer_name FROM intellidoc.inbox_customer')).recordset as R[];
      return Object.fromEntries(rs.map((r) => [String(r['file_name']).toLowerCase(), String(r['customer_name'])]));
    } catch { return {}; } // an older database without the table: no early names, nothing else is affected
  }
  async collecting(): Promise<CollectingJob[]> {
    const read = async (sizes: boolean): Promise<R[]> => (await this.pool.request().query(`SELECT c.label, c.chunk_count, c.collect_key, CONVERT(VARCHAR(33), c.last_chunk_at, 126) + 'Z' AS last_chunk_at, DATEDIFF(SECOND, SYSUTCDATETIME(), c.closes_at) AS seconds_left${
      sizes ? ', c.pdf_bytes, CASE WHEN s.collect_key IS NULL THEN 0 ELSE 1 END AS starting' : ''}
      FROM intellidoc.job_collecting AS c ${sizes ? 'LEFT JOIN intellidoc.collecting_start AS s ON s.collect_key = c.collect_key' : ''} ORDER BY c.closes_at, c.label`)).recordset as R[];
    let rs: R[];
    try { rs = await read(true); } catch { try { rs = await read(false); } catch { return []; } }   // 0035 not applied: no sizes and no Start now; no table at all: nothing waiting
    return rs.map((r) => ({
      key: String(r['collect_key']), label: String(r['label']), chunks: Number(r['chunk_count']), lastChunkAt: String(r['last_chunk_at']), secondsLeft: Math.max(0, Number(r['seconds_left'])),
      pdfBytes: r['pdf_bytes'] === null || r['pdf_bytes'] === undefined ? null : Number(r['pdf_bytes']), starting: Number(r['starting'] ?? 0) === 1,
    }));
  }
  async startCollecting(key: string): Promise<boolean> {
    const r = await this.pool.request().input('k', sql.NVarChar(60), key).query(`
      IF EXISTS (SELECT 1 FROM intellidoc.job_collecting WHERE collect_key = @k)
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM intellidoc.collecting_start WHERE collect_key = @k) INSERT INTO intellidoc.collecting_start (collect_key) VALUES (@k);
        SELECT 1 AS found;
      END
      ELSE
      BEGIN
        SELECT 0 AS found;
      END`);
    return Number((r.recordset as R[])[0]?.['found']) === 1;
  }
  async priorities(): Promise<string[]> {
    try {
      return ((await this.pool.request().query('SELECT base_name FROM intellidoc.priority_work ORDER BY requested_at, base_name')).recordset as R[]).map((r) => String(r['base_name']));
    } catch { return []; } // an older database without the table
  }
  async prioritise(baseName: string): Promise<void> {
    await this.pool.request().input('n', sql.NVarChar(260), baseName).query(
      `IF NOT EXISTS (SELECT 1 FROM intellidoc.priority_work WHERE base_name = @n) INSERT INTO intellidoc.priority_work (base_name) VALUES (@n)`);
  }
  async unprioritise(baseName: string): Promise<void> {
    await this.pool.request().input('n', sql.NVarChar(260), baseName).query('DELETE FROM intellidoc.priority_work WHERE base_name = @n');
  }
  async recent(limit: number): Promise<ActivityRow[]> {
    return ((await this.pool.request().input('n', sql.Int, limit).query(`SELECT TOP (@n) ${COLS} FROM intellidoc.activity WHERE state <> N'Running' ORDER BY activity_id DESC`)).recordset as R[]).map((r) => row(r));
  }
}
