import sql from 'mssql';
import { transactionAs } from '../db/transaction.js';
import { docketVerdict, formatSequences } from './rules.js';
import { MAX_PENDING } from './types.js';
import type { DocketBatch, DocketLookup, DocketOutcome, DocketStore, SpoilsInfo, SpoilsLookup } from './types.js';

const LONDON = `AT TIME ZONE N'UTC' AT TIME ZONE N'GMT Standard Time'`;
type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The batch rows for these codes (whole numbers, checked by the caller, so they go into the statement as they are). `lock` takes an update lock for confirm. */
const selectWhere = (where: string, lock: boolean, top = ''): string => `
  SELECT ${top} b.batch_id, b.postal_service_id, b.batch_code, b.current_status, a.name AS customer, j.base_name AS job, j.status AS job_status, j.pdf_error,
         pp.name + N' ' + ps.name + N' (' + pf.name + N')' AS service, pp.name AS provider, ps.name AS postal_service, pf.name AS postal_format,
         (SELECT STUFF((SELECT N',' + CAST(w.max_weight_g AS NVARCHAR(10))
                        FROM (SELECT DISTINCT r.max_weight_g FROM intellidoc.mailpiece m JOIN intellidoc.postal_rate r ON r.postal_rate_id = m.postal_rate_id
                              WHERE m.batch_id = b.batch_id AND m.is_cancelled = 0) w ORDER BY w.max_weight_g FOR XML PATH(N'')), 1, 1, N'')) AS weight_bands,
         CONVERT(CHAR(10), b.mailing_date, 23) AS mailing_date,
         (SELECT COUNT(*) FROM intellidoc.mailpiece m WHERE m.batch_id = b.batch_id AND m.is_cancelled = 0) AS mailpieces,
         (SELECT CONVERT(NVARCHAR(19), CAST(MAX(e.occurred_at) ${LONDON} AS DATETIME2(0)), 126) FROM intellidoc.batch_event e WHERE e.batch_id = b.batch_id AND e.event_type = N'Docketed') AS docketed_at,
         (SELECT STUFF((SELECT N',' + CAST(rm.sequence_number AS NVARCHAR(10)) FROM intellidoc.spoils_run sr JOIN intellidoc.spoils_run_mailpiece rm ON rm.spoils_run_id = sr.spoils_run_id
                        WHERE sr.batch_id = b.batch_id AND sr.kind = N'Held' AND sr.docketed_at IS NULL ORDER BY rm.sequence_number FOR XML PATH(N'')), 1, 1, N'')) AS held_seqs,
         CONVERT(CHAR(10), CAST(SYSUTCDATETIME() ${LONDON} AS DATE), 23) AS today
  FROM intellidoc.batch b ${lock ? 'WITH (UPDLOCK, ROWLOCK)' : ''}
  JOIN intellidoc.job j ON j.job_id = b.job_id
  JOIN intellidoc.account a ON a.account_id = b.account_id
  JOIN intellidoc.postal_service ps ON ps.postal_service_id = b.postal_service_id
  JOIN intellidoc.postal_provider pp ON pp.postal_provider_id = ps.postal_provider_id
  JOIN intellidoc.postal_format pf ON pf.postal_format_id = b.postal_format_id
  WHERE ${where}`;
const select = (codes: number[], lock: boolean): string => selectWhere(`b.batch_code IN (${codes.map((c) => Math.trunc(c)).join(', ')})`, lock);

const heldOf = (r: R): number[] => String(r['held_seqs'] ?? '').split(',').filter(Boolean).map(Number);
const toView = (r: R): DocketBatch => ({
  heldSequences: heldOf(r),
  batchId: Number(r['batch_id']), postalServiceId: Number(r['postal_service_id']), batchCode: Number(r['batch_code']), status: r['current_status'], customer: r['customer'], job: r['job'], service: r['service'],
  provider: r['provider'], postalService: r['postal_service'], postalFormat: r['postal_format'], weightBandsG: String(r['weight_bands'] ?? '').split(',').filter(Boolean).map(Number),
  mailingDate: r['mailing_date'], mailpieces: Number(r['mailpieces']), docketedAt: r['docketed_at'] ?? null,
  ...docketVerdict({ status: r['current_status'], jobStatus: r['job_status'], pdfError: r['pdf_error'] ?? null, docketedAt: r['docketed_at'] ?? null, mailingDate: r['mailing_date'], today: r['today'], heldSequences: heldOf(r) }),
});

/**
 * Leaves mailpieces (by sequence number) off the docket of a batch being docketed: records them as a held run, which the docket and data file queries already treat as "docketed later".
 * Returns why they cannot be left off (words for the operator), or null when the run was made.
 */
async function holdMailpieces(t: sql.Transaction, code: number, batchId: number, sequences: number[], by: string): Promise<string | null> {
  const seqs = [...new Set(sequences)].sort((a, b) => a - b);
  const rows = (await new sql.Request(t).input('b', sql.BigInt, batchId).input('j', sql.NVarChar(sql.MAX), JSON.stringify(seqs)).query(`
    SELECT m.mailpiece_id, m.sequence_number, m.is_cancelled,
           CASE WHEN EXISTS (SELECT 1 FROM intellidoc.spoils_run_mailpiece rm WHERE rm.mailpiece_id = m.mailpiece_id) THEN 1 ELSE 0 END AS in_run,
           CASE WHEN EXISTS (SELECT 1 FROM intellidoc.mrdf_select_record s WHERE s.mailpiece_id = m.mailpiece_id) THEN 1 ELSE 0 END AS spoilt
    FROM intellidoc.mailpiece m INNER JOIN OPENJSON(@j) AS j ON j.value = m.sequence_number WHERE m.batch_id = @b;
    SELECT COUNT(*) AS remaining FROM intellidoc.mailpiece m WHERE m.batch_id = @b AND m.is_cancelled = 0
      AND NOT EXISTS (SELECT 1 FROM intellidoc.spoils_run_mailpiece rm WHERE rm.mailpiece_id = m.mailpiece_id)
      AND NOT EXISTS (SELECT 1 FROM intellidoc.mrdf_select_record s WHERE s.mailpiece_id = m.mailpiece_id)`)).recordsets as unknown as R[][];
  const found = new Map<number, R>(rows[0]!.map((r) => [Number(r['sequence_number']), r]));
  const missing = seqs.filter((s) => !found.has(s));
  if (missing.length) return `Batch ${code} has no mailpiece ${formatSequences(missing)}.`;
  const cancelled = seqs.filter((s) => found.get(s)!['is_cancelled']);
  if (cancelled.length) return `Mailpiece ${formatSequences(cancelled)} of batch ${code} is cancelled, so it is not on the docket anyway.`;
  const spoilt = seqs.filter((s) => found.get(s)!['spoilt']);
  if (spoilt.length) return `Mailpiece ${formatSequences(spoilt)} of batch ${code} was spoilt, so it is already left off the docket until its reprint is scanned.`;
  const inRun = seqs.filter((s) => found.get(s)!['in_run']);
  if (inRun.length) return `Mailpiece ${formatSequences(inRun)} of batch ${code} is already in a spoils run or left off a docket.`;
  if (seqs.length >= Number(rows[1]![0]!['remaining'])) return `Every mailpiece of batch ${code} would be left off. Leave the batch undocketed instead.`;
  const runNumber = Number((await new sql.Request(t).query(`SELECT COALESCE(MAX(run_number), 0) + 1 AS n FROM intellidoc.spoils_run WHERE batch_id = ${Math.trunc(batchId)} AND kind = N'Held'`)).recordset[0]!['n']);
  const id = Number((await new sql.Request(t).input('b', sql.BigInt, batchId).input('n', sql.Int, runNumber).input('m', sql.Int, seqs.length).input('by', sql.NVarChar(100), by.slice(0, 100)).query(
    `INSERT INTO intellidoc.spoils_run (batch_id, run_number, kind, mailpiece_count, page_count, created_by) OUTPUT inserted.spoils_run_id AS id VALUES (@b, @n, N'Held', @m, 0, @by)`)).recordset[0]!['id']);
  await new sql.Request(t).input('r', sql.BigInt, id).input('b', sql.BigInt, batchId).input('j', sql.NVarChar(sql.MAX), JSON.stringify(seqs.map((s) => ({ m: Number(found.get(s)!['mailpiece_id']), s }))))
    .query(`INSERT INTO intellidoc.spoils_run_mailpiece (spoils_run_id, mailpiece_id, batch_id, sequence_number) SELECT @r, j.m, @b, j.s FROM OPENJSON(@j) WITH (m BIGINT '$.m', s INT '$.s') AS j`);
  return null;
}

/** The SQL behind the docketing scan screen. */
export class MssqlDocketStore implements DocketStore {
  constructor(private readonly pool: sql.ConnectionPool) {}

  async pending(): Promise<DocketBatch[]> {
    const rows = (await this.pool.request().query(`${selectWhere(`((b.current_status NOT IN (N'Docketed', N'Cancelled') AND j.status = N'Received') OR (b.current_status = N'Docketed' AND EXISTS (SELECT 1 FROM intellidoc.spoils_run hr WHERE hr.batch_id = b.batch_id AND hr.kind = N'Held' AND hr.docketed_at IS NULL)))`, false, `TOP (${MAX_PENDING})`)} ORDER BY b.mailing_date, b.batch_code`)).recordset as R[];
    return rows.map(toView);
  }

  async lookup(codes: number[]): Promise<DocketLookup> {
    const found = new Map<number, DocketBatch>(((await this.pool.request().query(select(codes, false))).recordset as R[]).map((r) => [Number(r['batch_code']), toView(r)]));
    return { batches: codes.filter((c) => found.has(c)).map((c) => found.get(c)!), unknown: codes.filter((c) => !found.has(c)) };
  }

  async confirm(codes: number[], by: string, hold: Record<number, number[]> = {}): Promise<DocketOutcome> {
    return transactionAs(this.pool, by, async (t) => {
      const rows = new Map<number, R>(((await new sql.Request(t).query(select(codes, true))).recordset as R[]).map((r) => [Number(r['batch_code']), r]));
      const out: DocketOutcome = { docketed: [], refused: [], held: [], released: [] };
      for (const code of codes) {
        const r = rows.get(code);
        if (!r) { out.refused.push({ code, reason: 'No batch has this code.' }); continue; }
        const v = toView(r);
        if (!v.canDocket) { out.refused.push({ code, reason: v.reason! }); continue; }
        if (v.status === 'Docketed') { out.refused.push({ code, reason: 'It is docketed already. Its left-off mailpieces are docketed by scanning it again.' }); continue; }   // the route releases those
        const seqs = hold[code] ?? [];
        if (seqs.length) {
          const problem = await holdMailpieces(t, code, v.batchId, seqs, by);
          if (problem) { out.refused.push({ code, reason: problem }); continue; }
          out.held.push({ code, mailpieces: new Set(seqs).size });
        }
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
      FROM intellidoc.spoils_run sr JOIN intellidoc.batch b ON b.batch_id = sr.batch_id WHERE sr.kind = N'Reprint' AND b.batch_code IN (${list}) ORDER BY b.batch_code, sr.run_number`)).recordset as R[];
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
