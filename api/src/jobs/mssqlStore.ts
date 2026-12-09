import sql from 'mssql';
import { NotFoundError } from '../errors.js';
import type { JobBatch, JobDetail, JobQuery, JobRow, JobStatus, JobStore } from './types.js';

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const like = (s: string): string => `%${s.replace(/[\\%_[]/g, (c) => `\\${c}`)}%`;

const LONDON = `AT TIME ZONE N'UTC' AT TIME ZONE N'GMT Standard Time'`;
const ROW = `j.job_id, j.account_id, a.account_code, a.name AS account_name, j.base_name, j.pdf_file_name, j.export_date, j.status, j.pack_count, j.page_count, j.pdf_error, j.run_sheets_emailed_at,
  (SELECT COUNT(*) FROM intellidoc.batch b WHERE b.job_id = j.job_id) AS batch_count,
  (SELECT COUNT(*) FROM intellidoc.batch b WHERE b.job_id = j.job_id AND EXISTS (SELECT 1 FROM intellidoc.batch_file f WHERE f.batch_id = b.batch_id)) AS composed_count
  , s.mailpiece_count, s.sell, s.unpriced
  FROM intellidoc.job AS j INNER JOIN intellidoc.account AS a ON a.account_id = j.account_id
  CROSS APPLY (
    SELECT COUNT(*) AS mailpiece_count,
           SUM(CASE WHEN m.priced_at IS NOT NULL THEN m.production_sell + m.postage_sell ELSE 0 END) AS sell,
           SUM(CASE WHEN m.priced_at IS NULL THEN 1 ELSE 0 END) AS unpriced
    FROM intellidoc.mailpiece m INNER JOIN intellidoc.batch b ON b.batch_id = m.batch_id
    WHERE b.job_id = j.job_id AND m.is_cancelled = 0) s`;

function row(r: R): JobRow {
  return {
    id: Number(r['job_id']), accountId: Number(r['account_id']), customerCode: r['account_code'], customerName: r['account_name'], baseName: r['base_name'], pdfFileName: r['pdf_file_name'],
    receivedAt: (r['export_date'] as Date).toISOString(), status: r['status'] as JobStatus, packCount: r['pack_count'] ?? null, pageCount: r['page_count'] ?? null, pdfError: r['pdf_error'] ?? null,
    batchCount: r['batch_count'], composedBatchCount: r['composed_count'],
    mailpieceCount: Number(r['mailpiece_count'] ?? 0), priceSell: Math.round(Number(r['sell'] ?? 0) * 1e4) / 1e4, unpriced: Number(r['unpriced'] ?? 0),
    runSheetsEmailedAt: r['run_sheets_emailed_at'] ? (r['run_sheets_emailed_at'] as Date).toISOString() : null,
  };
}

export class MssqlJobStore implements JobStore {
  constructor(private readonly pool: sql.ConnectionPool) {}

  async list(q: JobQuery): Promise<JobRow[]> {
    const rs = await this.pool.request().input('n', sql.Int, q.limit).input('q', sql.NVarChar(210), q.search ? like(q.search) : null).input('s', sql.NVarChar(30), q.status)
      .input('from', sql.Date, q.from).input('to', sql.Date, q.to)
      .query(`SELECT TOP (@n) ${ROW}
              WHERE (@s IS NULL OR j.status = @s)
                AND (@from IS NULL OR CAST(j.export_date ${LONDON} AS DATE) >= @from) AND (@to IS NULL OR CAST(j.export_date ${LONDON} AS DATE) <= @to)
                AND (@q IS NULL OR a.account_code LIKE @q ESCAPE N'\\' OR a.name LIKE @q ESCAPE N'\\' OR j.base_name LIKE @q ESCAPE N'\\')
              ORDER BY j.job_id DESC`);
    return (rs.recordset as R[]).map(row);
  }

  async get(id: number): Promise<JobDetail> {
    const [j, b, w, f] = await Promise.all([
      this.pool.request().input('id', sql.BigInt, id).query(`SELECT ${ROW} WHERE j.job_id = @id`),
      this.pool.request().input('id', sql.BigInt, id).query(`SELECT b.batch_id, b.batch_code, b.current_status, b.mailpiece_count, si.description AS envelope, pp.name AS provider, ps.name AS service,
                s.pages, s.sell, s.unpriced
              FROM intellidoc.batch b
              INNER JOIN intellidoc.stock_item si ON si.stock_item_id = b.outer_stock_item_id
              INNER JOIN intellidoc.postal_service ps ON ps.postal_service_id = b.postal_service_id
              INNER JOIN intellidoc.postal_provider pp ON pp.postal_provider_id = ps.postal_provider_id
              CROSS APPLY (
                SELECT SUM(m.page_count) AS pages,
                       SUM(CASE WHEN m.priced_at IS NOT NULL THEN m.production_sell + m.postage_sell ELSE 0 END) AS sell,
                       SUM(CASE WHEN m.priced_at IS NULL THEN 1 ELSE 0 END) AS unpriced
                FROM intellidoc.mailpiece m WHERE m.batch_id = b.batch_id AND m.is_cancelled = 0) s
              WHERE b.job_id = @id ORDER BY b.batch_code`),
      this.pool.request().input('id', sql.BigInt, id).query(`SELECT DISTINCT m.batch_id, r.max_weight_g FROM intellidoc.mailpiece m
                                                              INNER JOIN intellidoc.batch b ON b.batch_id = m.batch_id
                                                              INNER JOIN intellidoc.postal_rate r ON r.postal_rate_id = m.postal_rate_id
                                                              WHERE b.job_id = @id AND m.is_cancelled = 0 ORDER BY m.batch_id, r.max_weight_g`),
      this.pool.request().input('id', sql.BigInt, id).query(`SELECT f.batch_id, f.segment_number, f.file_name, f.mailpiece_count, f.page_count FROM intellidoc.batch_file AS f
                                                              INNER JOIN intellidoc.batch AS b ON b.batch_id = f.batch_id WHERE b.job_id = @id ORDER BY f.batch_id, f.segment_number`),
    ]);
    const r = j.recordset[0] as R | undefined;
    if (!r) throw new NotFoundError('Job not found');
    const batches: JobBatch[] = (b.recordset as R[]).map((x) => ({
      id: Number(x['batch_id']), batchCode: Number(x['batch_code']), status: x['current_status'], mailpieceCount: x['mailpiece_count'],
      envelope: x['envelope'], postalProvider: x['provider'], postalService: x['service'],
      weightBandsG: (w.recordset as R[]).filter((y) => String(y['batch_id']) === String(x['batch_id'])).map((y) => Number(y['max_weight_g'])),
      pageCount: Number(x['pages'] ?? 0), priceSell: Math.round(Number(x['sell'] ?? 0) * 1e4) / 1e4, unpriced: Number(x['unpriced'] ?? 0),
      files: (f.recordset as R[]).filter((y) => String(y['batch_id']) === String(x['batch_id'])).map((y) => ({ fileName: y['file_name'], segment: y['segment_number'], mailpieces: y['mailpiece_count'], pages: y['page_count'] })),
    }));
    return { ...row(r), batches };
  }
}
