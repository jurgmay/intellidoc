import sql from 'mssql';

export interface SpoilsRunToDocket { spoilsRunId: number; runNumber: number; mailpieces: number; sequences: number[]; docketedAt: Date | null; docketedBy: string | null }
export interface SpoilsDocketResult {
  /** Why nothing was done, in words for the operator. */
  problem?: string;
  /** The runs docketed now. */
  docketed?: { spoilsRunId: number; runNumber: number; mailpieces: number }[];
  /** The UK day they were docketed, YYYY-MM-DD: the day of the docket they are on. */
  postingDate?: string;
  /** The batch itself is docketed on that day, so its docket now covers the whole batch. */
  withBatch?: boolean;
}

/** The spoils runs of a batch (reprints, or the held runs of mailpieces left off its docket), oldest first, with their mailpieces' sequence numbers and whether (and by whom) they have been docketed. */
export type RunKind = 'Reprint' | 'Held';

export async function spoilsRunsOf(pool: sql.ConnectionPool, batchId: number, kind: RunKind = 'Reprint'): Promise<SpoilsRunToDocket[]> {
  const rs = await pool.request().input('b', sql.BigInt, batchId).input('k', sql.NVarChar(10), kind).query<{ id: number; run: number; docketed_at: Date | null; docketed_by: string | null; seqs: string | null }>(`
    SELECT sr.spoils_run_id AS id, sr.run_number AS run, sr.docketed_at, sr.docketed_by,
           STUFF((SELECT N',' + CAST(r.sequence_number AS NVARCHAR(10)) FROM intellidoc.spoils_run_mailpiece AS r WHERE r.spoils_run_id = sr.spoils_run_id ORDER BY r.sequence_number FOR XML PATH(N'')), 1, 1, N'') AS seqs
    FROM intellidoc.spoils_run AS sr WHERE sr.batch_id = @b AND sr.kind = @k ORDER BY sr.run_number`);
  return rs.recordset.map((r) => {
    const sequences = (r.seqs ?? '').split(',').filter(Boolean).map(Number);
    return { spoilsRunId: Number(r.id), runNumber: r.run, mailpieces: sequences.length, sequences, docketedAt: r.docketed_at, docketedBy: r.docketed_by };
  });
}

/**
 * Dockets the spoils run(s) of a batch, as a scan does for a batch: every run not docketed yet, or only run number `runNumber`. The mailpieces then count on the postal docket of today (UK
 * time, or the day of `at`) under the batch code they keep. When that is the day the batch itself is docketed they are on its docket, so it covers the whole batch; making the day's dockets
 * again prints the new sheet. A run is docketed once. Never throws for something the operator can fix.
 */
export async function docketSpoilsRuns(pool: sql.ConnectionPool, o: { batchCode: number; runNumber?: number; by: string; at?: Date; /** 'Held' dockets the mailpieces left off the batch's docket instead of reprints. */ kind?: RunKind }): Promise<SpoilsDocketResult> {
  const b = (await pool.request().input('c', sql.BigInt, o.batchCode).query<{ batch_id: number; status: string }>(`SELECT batch_id, current_status AS status FROM intellidoc.batch WHERE batch_code = @c`)).recordset[0];
  if (!b) return { problem: `No batch has the code ${o.batchCode}.` };
  if (b.status === 'Cancelled') return { problem: `Batch ${o.batchCode} was cancelled.` };
  const kind = o.kind ?? 'Reprint', held = kind === 'Held';
  const runs = await spoilsRunsOf(pool, Number(b.batch_id), kind);
  if (!runs.length) return { problem: held ? `Batch ${o.batchCode} has no mailpieces left off its docket.` : `Batch ${o.batchCode} has no spoils run.` };
  const chosen = o.runNumber === undefined ? runs.filter((r) => r.docketedAt === null) : runs.filter((r) => r.runNumber === o.runNumber);
  if (o.runNumber !== undefined && !chosen.length) return { problem: `Batch ${o.batchCode} has no spoils run ${o.runNumber}.` };
  if (o.runNumber !== undefined && chosen[0]!.docketedAt) return { problem: `Spoils run ${o.runNumber} of batch ${o.batchCode} has already been docketed.` };
  if (!chosen.length) return { problem: held ? `The mailpieces left off the docket of batch ${o.batchCode} have already been docketed.` : `Every spoils run of batch ${o.batchCode} has already been docketed.` };
  const at = o.at ?? new Date();
  const r = (await pool.request().input('at', sql.DateTime2(0), at).input('b', sql.BigInt, b.batch_id).input('by', sql.NVarChar(100), o.by.slice(0, 100)).input('ids', sql.NVarChar(sql.MAX), JSON.stringify(chosen.map((c) => c.spoilsRunId))).query<{ posting_date: string; with_batch: number }>(`
    UPDATE sr SET docketed_at = @at, docketed_by = @by FROM intellidoc.spoils_run AS sr INNER JOIN OPENJSON(@ids) AS j ON j.value = sr.spoils_run_id WHERE sr.docketed_at IS NULL;
    DECLARE @day DATE = CAST(CAST(@at AS DATETIMEOFFSET(0)) AT TIME ZONE 'GMT Standard Time' AS DATE);
    DECLARE @from DATETIME2(0) = CAST(CAST(@day AS DATETIME2(0)) AT TIME ZONE 'GMT Standard Time' AT TIME ZONE 'UTC' AS DATETIME2(0));
    DECLARE @to DATETIME2(0) = CAST(CAST(DATEADD(DAY, 1, @day) AS DATETIME2(0)) AT TIME ZONE 'GMT Standard Time' AT TIME ZONE 'UTC' AS DATETIME2(0));
    SELECT CONVERT(NVARCHAR(10), @day, 23) AS posting_date,
           CASE WHEN EXISTS (SELECT 1 FROM intellidoc.batch_event AS e WHERE e.batch_id = @b AND e.event_type = N'Docketed' AND e.occurred_at >= @from AND e.occurred_at < @to) THEN 1 ELSE 0 END AS with_batch`)).recordset[0]!;
  return { docketed: chosen.map((c) => ({ spoilsRunId: c.spoilsRunId, runNumber: c.runNumber, mailpieces: c.mailpieces })), postingDate: r.posting_date, withBatch: r.with_batch === 1 };
}
