import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sql from 'mssql';
import { PDFDocument } from 'pdf-lib';
import { composeBatch } from '../compose/compose.js';
import { loadComposeSettings, loadJobToCompose } from '../compose/db.js';
import { assertSourcesFiled, sourceSetForJob } from '../compose/job.js';
import type { SourceSet } from '../compose/sources.js';
import type { GreyConverter } from '../compose/grey.js';
import { batchKeywords } from '../compose/keywords.js';
import { planBatch } from '../compose/plan.js';
import { buildSpoilsRunSheet, paperFacts } from '../runsheet/data.js';
import { renderRunSheet } from '../runsheet/pdf.js';
import { loadRunSheetInputs } from '../runsheet/query.js';

export interface SpoilsRunOptions {
  pool: sql.ConnectionPool;
  batchCode: number;
  /** Where the customer's PDF is: the watcher's processed folder. */
  pdfDir: string;
  /** Where the print file goes. */
  outDir: string;
  grey: GreyConverter | null;
  logo?: Uint8Array;
  /** Reprint these sequence numbers instead of the batch's spoilt mailpieces from the Select file (a mailpiece already in a spoils run is refused). */
  sequences?: number[];
  by?: string | null;
}

export interface SpoilsRunResult {
  /** No spoils run was made, and why (nothing is waiting to be reprinted; the batch cannot be). */
  problem?: string;
  runNumber?: number; spoilsRunId?: number; sequences?: number[]; files?: string[];
}

/** The mailpieces of the batch the Select file spoilt that are not in a spoils run yet: mailpiece id and sequence number, by sequence. */
export async function pendingSpoils(pool: sql.ConnectionPool, batchId: number): Promise<{ mailpieceId: number; sequenceNumber: number }[]> {
  const rs = await pool.request().input('b', sql.BigInt, batchId).query<{ mailpiece_id: number; sequence_number: number }>(`
    SELECT DISTINCT s.mailpiece_id, m.sequence_number
    FROM intellidoc.mrdf_select_record AS s INNER JOIN intellidoc.mailpiece AS m ON m.mailpiece_id = s.mailpiece_id
    WHERE s.batch_id = @b AND m.is_cancelled = 0 AND m.sequence_number IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM intellidoc.spoils_run_mailpiece AS r WHERE r.mailpiece_id = s.mailpiece_id)
    ORDER BY m.sequence_number`);
  return rs.recordset.map((r) => ({ mailpieceId: Number(r.mailpiece_id), sequenceNumber: r.sequence_number }));
}

/**
 * Makes a spoils run for a batch: one print file of just the spoilt letters, which keep their sequence numbers (and so the same control marks) and the batch code, with a
 * run sheet that says it is a reprint and lists the sequence numbers in its comments. Records the run, so each mailpiece is reprinted once. Never throws for something the
 * operator can fix; that comes back in `problem`.
 */
export async function makeSpoilsRun(o: SpoilsRunOptions): Promise<SpoilsRunResult> {
  const b = (await o.pool.request().input('c', sql.BigInt, o.batchCode).query<{ batch_id: number; job_id: number; current_status: string }>(
    `SELECT batch_id, job_id, current_status FROM intellidoc.batch WHERE batch_code = @c`)).recordset[0];
  if (!b) return { problem: `No batch has the code ${o.batchCode}.` };
  if (b.current_status === 'Cancelled') return { problem: `Batch ${o.batchCode} was cancelled.` };
  const batchId = Number(b.batch_id), jobId = Number(b.job_id);

  const job = await loadJobToCompose(o.pool, jobId);
  const batch = job.batches.find((x) => x.batchId === batchId)!;
  let wanted: { mailpieceId: number; sequenceNumber: number }[];
  if (o.sequences) {
    const bySeq = new Map(batch.mailpieces.filter((m) => !m.isCancelled && m.sequenceNumber !== null).map((m) => [m.sequenceNumber!, m.mailpieceId]));
    const missing = o.sequences.filter((s) => !bySeq.has(s));
    if (missing.length) return { problem: `Batch ${o.batchCode} has no mailpiece ${missing.join(', ')}.` };
    const done = new Set((await o.pool.request().query<{ id: number }>(`SELECT mailpiece_id AS id FROM intellidoc.spoils_run_mailpiece WHERE batch_id = ${batchId}`)).recordset.map((r) => Number(r.id)));
    const again = o.sequences.filter((s) => done.has(bySeq.get(s)!));
    if (again.length) return { problem: `Mailpiece ${again.join(', ')} of batch ${o.batchCode} is already in a spoils run.` };
    wanted = [...new Set(o.sequences)].sort((x, y) => x - y).map((s) => ({ mailpieceId: bySeq.get(s)!, sequenceNumber: s }));
  } else wanted = await pendingSpoils(o.pool, batchId);
  if (!wanted.length) return { problem: `Nothing to reprint for batch ${o.batchCode}: no spoilt mailpiece is waiting.` };
  if (job.status !== 'Received') return { problem: `Job ${jobId} is "${job.status}"; its PDF has to be received first.` };

  let source: SourceSet;
  try { await assertSourcesFiled(job, o.pdfDir); source = sourceSetForJob(job, o.pdfDir); } catch (e) { return { problem: (e as Error).message }; }
  const settings = await loadComposeSettings(o.pool);
  const ids = new Set(wanted.map((w) => w.mailpieceId));
  const mailpieces = batch.mailpieces.filter((m) => ids.has(m.mailpieceId));

  const runNumber = Number((await o.pool.request().query<{ n: number }>(`SELECT COALESCE(MAX(run_number), 0) + 1 AS n FROM intellidoc.spoils_run WHERE batch_id = ${batchId} AND kind = N'Reprint'`)).recordset[0]!.n);
  // The run sheet is the batch's, counted for the spoilt mailpieces only
  const input = (await loadRunSheetInputs(o.pool, jobId)).find((r) => Number(r.batchCode) === o.batchCode)!;
  const sub = (await o.pool.request().query<{ page_count: number; padding: number; max_weight_g: number | null }>(`
    SELECT m.page_count, r.max_weight_g, (SELECT COUNT(*) FROM intellidoc.pack AS k WHERE k.mailpiece_id = m.mailpiece_id AND k.page_count % 2 = 1) AS padding
    FROM intellidoc.mailpiece AS m LEFT JOIN intellidoc.postal_rate AS r ON r.postal_rate_id = m.postal_rate_id
    WHERE m.mailpiece_id IN (${[...ids].join(',')})`)).recordset;
  const spoilInput = { ...input, mailpieces: sub.length, pages: sub.reduce((n, m) => n + m.page_count + m.padding, 0), weightBandsG: sub.map((m) => m.max_weight_g) };
  const sequences = wanted.map((w) => w.sequenceNumber);
  const runData = buildSpoilsRunSheet(spoilInput, runNumber, sequences);
  const runSheet = await renderRunSheet(runData, o.logo);
  const runPages = (await PDFDocument.load(runSheet)).getPageCount();
  const plan = planBatch(mailpieces, { maxPagesPerPdf: settings.maxPagesPerPdf, runSheetPages: runPages + (runPages % 2) });
  if (plan.newSequences.size) return { problem: `Batch ${o.batchCode} has mailpieces that were never numbered, so it has not been composed.` };

  const kw = batchKeywords({ archive: batch.archive, edgeToEdge: !!batch.paperName && paperFacts(batch.paperName).edgeToEdge });
  const files = await composeBatch({
    batchCode: o.batchCode, source, runSheet, plan, marks: settings.marks, pageSize: settings.pageSize, grey: o.grey,
    fileName: (n, total) => (total <= 1 ? runData.fileName : `${runData.fileName.replace(/\.pdf$/i, '')} - Segment ${n} of ${total}.pdf`),
    keywords: kw ? [kw] : undefined, mrdf: batch.mrdf !== null,   // the same codes on the sheets; no new MRDF file is written, the spoils are not run through the inserter again
  });
  await mkdir(o.outDir, { recursive: true });
  for (const f of files) await writeFile(join(o.outDir, f.fileName), f.bytes);

  const pageCount = files.reduce((n, f) => n + f.pageCount, 0) - runPages - (runPages % 2);
  const tx = new sql.Transaction(o.pool);
  await tx.begin();
  try {
    const id = Number((await new sql.Request(tx).input('b', sql.BigInt, batchId).input('n', sql.Int, runNumber).input('m', sql.Int, wanted.length).input('p', sql.Int, pageCount).input('by', sql.NVarChar(100), o.by ?? null)
      .query<{ id: number }>(`INSERT INTO intellidoc.spoils_run (batch_id, run_number, mailpiece_count, page_count, created_by) OUTPUT inserted.spoils_run_id AS id VALUES (@b, @n, @m, @p, @by)`)).recordset[0]!.id);
    for (const f of files) await new sql.Request(tx).input('r', sql.BigInt, id).input('s', sql.Int, f.segmentNumber).input('f', sql.NVarChar(260), f.fileName)
      .query(`INSERT INTO intellidoc.spoils_run_file (spoils_run_id, segment_number, file_name) VALUES (@r, @s, @f)`);
    await new sql.Request(tx).input('r', sql.BigInt, id).input('b', sql.BigInt, batchId).input('j', sql.NVarChar(sql.MAX), JSON.stringify(wanted.map((w) => ({ m: w.mailpieceId, s: w.sequenceNumber }))))
      .query(`INSERT INTO intellidoc.spoils_run_mailpiece (spoils_run_id, mailpiece_id, batch_id, sequence_number) SELECT @r, j.m, @b, j.s FROM OPENJSON(@j) WITH (m BIGINT '$.m', s INT '$.s') AS j`);
    await tx.commit();
    return { runNumber, spoilsRunId: id, sequences, files: files.map((f) => join(o.outDir, f.fileName)) };
  } catch (e) { await tx.rollback().catch(() => undefined); throw e; }
}

