import sql from 'mssql';
import { priceMailpieces } from '../mssql/pricing.js';

/** One weight band of a service that can be chosen today. */
export interface PostageBand { rateId: number; minG: number; maxG: number }
export interface PostageService { id: number; name: string; format: string; bands: PostageBand[] }
export interface PostageProvider { id: number; name: string; services: PostageService[] }

/** Today in UK time, YYYY-MM-DD. */
const TODAY = `CONVERT(CHAR(10), CAST(SYSUTCDATETIME() AT TIME ZONE N'UTC' AT TIME ZONE N'GMT Standard Time' AS DATE), 23)`;

/**
 * The providers, their services and the weight bands of each that are in force today (one for each band: the latest valid_from), for choosing what to change a mailpiece to.
 * A service with no band in force is left out.
 */
export async function loadPostageOptions(pool: sql.ConnectionPool): Promise<PostageProvider[]> {
  const rows = (await pool.request().query<{ pid: number; provider: string; sid: number; service: string; format: string; rate_id: number; min_g: number; max_g: number }>(`
    DECLARE @today DATE = CONVERT(DATE, ${TODAY}, 23);
    SELECT pp.postal_provider_id AS pid, pp.name AS provider, ps.postal_service_id AS sid, ps.name AS service, pf.name AS format, x.postal_rate_id AS rate_id, x.min_weight_g AS min_g, x.max_weight_g AS max_g
    FROM (SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.postal_service_id, r.min_weight_g, r.max_weight_g ORDER BY r.valid_from DESC) AS rn
          FROM intellidoc.postal_rate AS r WHERE r.valid_from <= @today AND (r.valid_to IS NULL OR r.valid_to >= @today)) AS x
    INNER JOIN intellidoc.postal_service AS ps ON ps.postal_service_id = x.postal_service_id
    INNER JOIN intellidoc.postal_provider AS pp ON pp.postal_provider_id = ps.postal_provider_id
    INNER JOIN intellidoc.postal_format AS pf ON pf.postal_format_id = ps.postal_format_id
    WHERE x.rn = 1
    ORDER BY pp.name, ps.name, pf.rank_order, x.min_weight_g, x.max_weight_g`)).recordset;
  const providers = new Map<number, PostageProvider>(); const services = new Map<number, PostageService>();
  for (const r of rows) {
    let p = providers.get(r.pid); if (!p) { p = { id: r.pid, name: r.provider, services: [] }; providers.set(r.pid, p); }
    let s = services.get(r.sid); if (!s) { s = { id: r.sid, name: r.service, format: r.format, bands: [] }; services.set(r.sid, s); p.services.push(s); }
    s.bands.push({ rateId: r.rate_id, minG: r.min_g, maxG: r.max_g });
  }
  return [...providers.values()];
}

/** The mailpieces (by sequence number in the batch) to move to one weight band of a service: the band says the service, its provider and its format. */
export interface PostageChange { sequences: number[]; rateId: number }

export interface ChangePostageResult {
  /** Why nothing was changed (words for the operator); absent when the changes were made. */
  problem?: string;
  /** Mailpieces changed. */
  changed?: number;
  /** Things to look at: a mailpiece that could not be priced again, for example. */
  warnings?: string[];
}

const fmt = (g: number | null): string => (g === null ? '' : `${g} g`);

/**
 * Changes the postage of mailpieces of a batch that has not been docketed: their weight band (postal_rate_id), the format of that service and, when it is not the batch's own service,
 * the service (mailpiece.postal_service_id; NULL otherwise). Each change is written on the audit log, and the mailpieces are priced again so the postage on the invoice follows. All
 * or nothing: a bad change (no such mailpiece, a band that is not in force today, a mailpiece in two changes) changes none. Never throws for something the operator can fix.
 */
export async function changePostage(pool: sql.ConnectionPool, o: { batchCode: number; changes: PostageChange[]; by: string }): Promise<ChangePostageResult> {
  if (!o.changes.length) return { changed: 0, warnings: [] };
  const b = (await pool.request().input('c', sql.BigInt, o.batchCode).query<{ batch_id: number; status: string; service_id: number }>(
    `SELECT batch_id, current_status AS status, postal_service_id AS service_id FROM intellidoc.batch WHERE batch_code = @c`)).recordset[0];
  if (!b) return { problem: `No batch has the code ${o.batchCode}.` };
  if (b.status === 'Cancelled') return { problem: `Batch ${o.batchCode} was cancelled.` };
  if (b.status === 'Docketed') return { problem: `Batch ${o.batchCode} has been docketed, so its postage cannot be changed.` };
  const batchId = Number(b.batch_id);

  const all = o.changes.flatMap((c) => c.sequences);
  if (new Set(all).size !== all.length) return { problem: `A mailpiece of batch ${o.batchCode} is in more than one postage change.` };
  const pieces = (await pool.request().input('b', sql.BigInt, batchId).input('j', sql.NVarChar(sql.MAX), JSON.stringify(all)).query<{ mailpiece_id: number; sequence_number: number; is_cancelled: boolean }>(
    `SELECT m.mailpiece_id, m.sequence_number, m.is_cancelled FROM intellidoc.mailpiece AS m INNER JOIN OPENJSON(@j) AS j ON CAST(j.value AS INT) = m.sequence_number WHERE m.batch_id = @b`)).recordset;
  const bySeq = new Map(pieces.map((p) => [p.sequence_number, p]));
  const missing = all.filter((s) => !bySeq.has(s));
  if (missing.length) return { problem: `Batch ${o.batchCode} has no mailpiece ${missing.join(', ')}.` };
  const cancelled = all.filter((s) => bySeq.get(s)!.is_cancelled);
  if (cancelled.length) return { problem: `Mailpiece ${cancelled.join(', ')} of batch ${o.batchCode} is cancelled.` };

  const rateIds = [...new Set(o.changes.map((c) => c.rateId))];
  const rates = (await pool.request().input('j', sql.NVarChar(sql.MAX), JSON.stringify(rateIds)).query<{ rate_id: number; service_id: number; format_id: number; provider: string; service: string; min_g: number; max_g: number; ok: number }>(`
    DECLARE @today DATE = CONVERT(DATE, ${TODAY}, 23);
    SELECT r.postal_rate_id AS rate_id, ps.postal_service_id AS service_id, ps.postal_format_id AS format_id, pp.name AS provider, ps.name AS service, r.min_weight_g AS min_g, r.max_weight_g AS max_g,
           CASE WHEN r.valid_from <= @today AND (r.valid_to IS NULL OR r.valid_to >= @today) THEN 1 ELSE 0 END AS ok
    FROM intellidoc.postal_rate AS r INNER JOIN intellidoc.postal_service AS ps ON ps.postal_service_id = r.postal_service_id
    INNER JOIN intellidoc.postal_provider AS pp ON pp.postal_provider_id = ps.postal_provider_id
    INNER JOIN OPENJSON(@j) AS j ON CAST(j.value AS INT) = r.postal_rate_id`)).recordset;
  const rateOf = new Map(rates.map((r) => [r.rate_id, r]));
  for (const id of rateIds) {
    const r = rateOf.get(id);
    if (!r) return { problem: `Weight band ${id} does not exist.` };
    if (!r.ok) return { problem: `${r.provider} ${r.service} ${fmt(r.min_g)} to ${fmt(r.max_g)} is not in force today.` };
  }

  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    for (const c of o.changes) {
      const r = rateOf.get(c.rateId)!;
      const ids = c.sequences.map((s) => Number(bySeq.get(s)!.mailpiece_id));
      await new sql.Request(tx).input('j', sql.NVarChar(sql.MAX), JSON.stringify(ids)).input('r', sql.Int, c.rateId).input('f', sql.Int, r.format_id)
        .input('s', sql.Int, Number(r.service_id) === Number(b.service_id) ? null : r.service_id)
        .query(`UPDATE m SET postal_rate_id = @r, postal_format_id = @f, postal_service_id = @s FROM intellidoc.mailpiece AS m INNER JOIN OPENJSON(@j) AS j ON CAST(j.value AS BIGINT) = m.mailpiece_id`);
      await new sql.Request(tx).input('by', sql.NVarChar(200), o.by.slice(0, 200)).input('b', sql.BigInt, batchId)
        .input('t', sql.NVarChar(1000), `Batch ${o.batchCode}: postage of ${c.sequences.length === 1 ? 'mailpiece' : 'mailpieces'} ${summarise(c.sequences)} changed to ${r.provider} ${r.service}, ${fmt(r.min_g)} to ${fmt(r.max_g)}.`.slice(0, 1000))
        .query(`INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary) VALUES (@by, N'batch', @b, @t)`);
    }
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => undefined); throw e; }

  // Price the mailpieces again, so the postage that is invoiced follows the change.
  const ids = o.changes.flatMap((c) => c.sequences.map((s) => Number(bySeq.get(s)!.mailpiece_id)));
  const warnings: string[] = [];
  const priced = await priceMailpieces(pool, { mailpieceIds: ids }, false).catch((e: Error) => { warnings.push(`The postage was changed but the mailpieces could not be priced again: ${e.message}`); return null; });
  if (priced && priced.priced < ids.length) warnings.push(`${ids.length - priced.priced} of the ${ids.length} changed mailpieces could not be priced again (no costing model, or a page colour not known); their price is as it was.`);
  return { changed: ids.length, warnings };
}

/** Sequence numbers as a short list: runs of three or more are ranges. */
function summarise(seqs: readonly number[]): string {
  const s = [...new Set(seqs)].sort((a, b) => a - b), out: string[] = [];
  for (let i = 0; i < s.length;) { let j = i; while (j + 1 < s.length && s[j + 1] === s[j]! + 1) j++; out.push(j - i >= 2 ? `${s[i]}-${s[j]}` : s.slice(i, j + 1).join(', ')); i = j + 1; }
  return out.join(', ');
}
