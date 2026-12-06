import sql from 'mssql';
import { transactionAs } from '../db/transaction.js';
import { docketVerdict } from './rules.js';
import { MAX_PENDING } from './types.js';
import type { DocketBatch, DocketLookup, DocketOutcome, DocketStore, SpoilsInfo, SpoilsLookup } from './types.js';

const LONDON = `AT TIME ZONE N'UTC' AT TIME ZONE N'GMT Standard Time'`;
type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The batch rows for these codes (whole numbers, checked by the caller, so they go into the statement as they are). `lock` takes an update lock for confirm. */
const selectWhere = (where: string, lock: boolean, top = ''): string => `
  SELECT ${top} b.batch_id, b.batch_code, b.current_status, a.name AS customer, j.base_name AS job, j.status AS job_status, j.pdf_error,
         pp.name + N' ' + ps.name + N' (' + pf.name + N')' AS service, CONVERT(CHAR(10), b.mailing_date, 23) AS mailing_date,
         (SELECT COUNT(*) FROM intellidoc.mailpiece m WHERE m.batch_id = b.batch_id AND m.is_cancelled = 0) AS mailpieces,
         (SELECT CONVERT(NVARCHAR(19), CAST(MAX(e.occurred_at) ${LONDON} AS DATETIME2(0)), 126) FROM intellidoc.batch_event e WHERE e.batch_id = b.batch_id AND e.event_type = N'Docketed') AS docketed_at,
         CONVERT(CHAR(10), CAST(SYSUTCDATETIME() ${LONDON} AS DATE), 23) AS today
  FROM intellidoc.batch b ${lock ? 'WITH (UPDLOCK, ROWLOCK)' : ''}
  JOIN intellidoc.job j ON j.job_id = b.job_id
  JOIN intellidoc.account a ON a.account_id = b.account_id
  JOIN intellidoc.postal_service ps ON ps.postal_service_id = b.postal_service_id
  JOIN intellidoc.postal_provider pp ON pp.postal_provider_id = ps.postal_provider_id
  JOIN intellidoc.postal_format pf ON pf.postal_format_id = b.postal_format_id
  WHERE ${where}`;
const select = (codes: number[], lock: boolean): string => selectWhere(`b.batch_code IN (${codes.map((c) => Math.trunc(c)).join(', ')})`, lock);

const toView = (r: R): DocketBatch => ({
  batchId: Number(r['batch_id']), batchCode: Number(r['batch_code']), status: r['current_status'], customer: r['customer'], job: r['job'], service: r['service'],
  mailingDate: r['mailing_date'], mailpieces: Number(r['mailpieces']), docketedAt: r['docketed_at'] ?? null,
  ...docketVerdict({ status: r['current_status'], jobStatus: r['job_status'], pdfError: r['pdf_error'] ?? null, docketedAt: r['docketed_at'] ?? null, mailingDate: r['mailing_date'], today: r['today'] }),
});

/** The SQL behind the docketing scan screen. */
export class MssqlDocketStore implements DocketStore {
  constructor(private readonly pool: sql.ConnectionPool) {}

  async pending(): Promise<DocketBatch[]> {
    const rows = (await this.pool.request().query(`${selectWhere(`b.current_status NOT IN (N'Docketed', N'Cancelled') AND j.status = N'Received'`, false, `TOP (${MAX_PENDING})`)} ORDER BY b.mailing_date, b.batch_code`)).recordset as R[];
    return rows.map(toView);
  }

  async lookup(codes: number[]): Promise<DocketLookup> {
    const found = new Map<number, DocketBatch>(((await this.pool.request().query(select(codes, false))).recordset as R[]).map((r) => [Number(r['batch_code']), toView(r)]));
    return { batches: codes.filter((c) => found.has(c)).map((c) => found.get(c)!), unknown: codes.filter((c) => !found.has(c)) };
  }

  async confirm(codes: number[], by: string): Promise<DocketOutcome> {
    return transactionAs(this.pool, by, async (t) => {
      const rows = new Map<number, R>(((await new sql.Request(t).query(select(codes, true))).recordset as R[]).map((r) => [Number(r['batch_code']), r]));
      const out: DocketOutcome = { docketed: [], refused: [] };
      for (const code of codes) {
        const r = rows.get(code);
        if (!r) { out.refused.push({ code, reason: 'No batch has this code.' }); continue; }
        const v = toView(r);
        if (!v.canDocket) { out.refused.push({ code, reason: v.reason! }); continue; }
        await new sql.Request(t).input('b', sql.BigInt, v.batchId).input('by', sql.NVarChar(100), by.slice(0, 100)).query(
          `INSERT INTO intellidoc.batch_event (batch_id, event_type, recorded_by) VALUES (@b, N'Docketed', @by);
           UPDATE intellidoc.batch SET current_status = N'Docketed' WHERE batch_id = @b;`);
        out.docketed.push(code);
      }
      return out;
    });
  }

  async spoils(codes: number[]): Promise<SpoilsLookup> {
    const list = codes.map((c) => Math.trunc(c)).join(', ');
    const rows = (await this.pool.request().query(`
      SELECT b.batch_id, b.batch_code, b.current_status, a.name AS customer, j.base_name AS job,
             (SELECT COUNT(*) FROM intellidoc.mailpiece m WHERE m.batch_id = b.batch_id AND m.is_cancelled = 0) AS mailpieces,
             (SELECT COUNT(*) FROM intellidoc.mrdf_file f WHERE f.batch_id = b.batch_id AND f.kind = N'Lock') AS locked,
             (SELECT f.record_count FROM intellidoc.mrdf_file f WHERE f.batch_id = b.batch_id AND f.kind = N'Output') AS output_records,
             (SELECT COUNT(*) FROM intellidoc.mrdf_output_record o WHERE o.batch_id = b.batch_id AND o.mailpiece_status = N'Bad') AS output_bad,
             (SELECT f.record_count FROM intellidoc.mrdf_file f WHERE f.batch_id = b.batch_id AND f.kind = N'Select') AS spoilt
      FROM intellidoc.batch b JOIN intellidoc.job j ON j.job_id = b.job_id JOIN intellidoc.account a ON a.account_id = b.account_id
      WHERE b.batch_code IN (${list})`)).recordset as R[];
    const runs = (await this.pool.request().query(`
      SELECT b.batch_code, sr.run_number, sr.spoils_run_id, sr.docketed_by,
             CONVERT(NVARCHAR(19), CAST(sr.docketed_at AT TIME ZONE N'UTC' AT TIME ZONE N'GMT Standard Time' AS DATETIME2(0)), 126) AS docketed_at,
             STUFF((SELECT N',' + CAST(r.sequence_number AS NVARCHAR(10)) FROM intellidoc.spoils_run_mailpiece AS r WHERE r.spoils_run_id = sr.spoils_run_id ORDER BY r.sequence_number FOR XML PATH(N'')), 1, 1, N'') AS seqs
      FROM intellidoc.spoils_run sr JOIN intellidoc.batch b ON b.batch_id = sr.batch_id WHERE b.batch_code IN (${list}) ORDER BY b.batch_code, sr.run_number`)).recordset as R[];
    const found = new Map<number, SpoilsInfo>(rows.map((r) => {
      const records = r['output_records'] === null ? null : Number(r['output_records']);
      return [Number(r['batch_code']), {
        batchCode: Number(r['batch_code']), customer: r['customer'], job: r['job'], status: r['current_status'], mailpieces: Number(r['mailpieces']), running: Number(r['locked']) > 0,
        output: records === null ? null : { good: Math.max(0, records - Number(r['output_bad'])), bad: Number(r['output_bad']) },
        spoilt: r['spoilt'] === null ? null : Number(r['spoilt']), runs: [],
      }];
    }));
    for (const r of runs) {
      const seqs = String(r['seqs'] ?? '').split(',').filter(Boolean).map(Number);
      found.get(Number(r['batch_code']))?.runs.push({ runNumber: Number(r['run_number']), mailpieces: seqs.length, sequences: seqs, docketedAt: r['docketed_at'] ?? null, docketedBy: r['docketed_by'] ?? null });
    }
    return { batches: codes.filter((c) => found.has(c)).map((c) => found.get(c)!), unknown: codes.filter((c) => !found.has(c)) };
  }
}
