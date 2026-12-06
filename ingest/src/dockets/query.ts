import sql from 'mssql';
import type { DocketRow } from './data.js';

/** The posting date is a day in UK time, written YYYY-MM-DD. */
export function assertIsoDate(d: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const t = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  if (!m || Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d) throw new Error(`"${d}" is not a date (use YYYY-MM-DD)`);
  return d;
}

/** Declares @day and the two moments, in UTC, that bound that UK day; the batch events of the day are those at or after @from and before @to. Needs the date as @d. */
export const UK_DAY_SQL = `DECLARE @day DATE = CONVERT(DATE, @d, 23);
  DECLARE @from DATETIME2(0) = CAST(CAST(@day AS DATETIME2(0)) AT TIME ZONE 'GMT Standard Time' AT TIME ZONE 'UTC' AS DATETIME2(0));
  DECLARE @to DATETIME2(0) = CAST(CAST(DATEADD(DAY, 1, @day) AS DATETIME2(0)) AT TIME ZONE 'GMT Standard Time' AT TIME ZONE 'UTC' AS DATETIME2(0));`;

/**
 * The mailpieces that go on the docket of the UK day (needs UK_DAY_SQL first): a CTE `dm` of batch_id and mailpiece_id. Two kinds:
 * the live mailpieces of the batches docketed on the day, leaving out the spoilt ones (listed in a Select file, or in a spoils run), which are deducted from the batch; and the mailpieces
 * of the spoils runs docketed on the day, which are added back under their batch. On the day a batch and its spoils run are both docketed they are one entry, so the batch is complete.
 */
export const DOCKET_PIECES_SQL = `WITH dm AS (
    SELECT m.batch_id, m.mailpiece_id
    FROM (SELECT DISTINCT e.batch_id FROM intellidoc.batch_event AS e WHERE e.event_type = N'Docketed' AND e.occurred_at >= @from AND e.occurred_at < @to) AS d
    INNER JOIN intellidoc.mailpiece AS m ON m.batch_id = d.batch_id AND m.is_cancelled = 0
    WHERE NOT EXISTS (SELECT 1 FROM intellidoc.mrdf_select_record AS s WHERE s.mailpiece_id = m.mailpiece_id)
      AND NOT EXISTS (SELECT 1 FROM intellidoc.spoils_run_mailpiece AS r WHERE r.mailpiece_id = m.mailpiece_id)
    UNION
    SELECT r.batch_id, r.mailpiece_id
    FROM intellidoc.spoils_run AS sr
    INNER JOIN intellidoc.spoils_run_mailpiece AS r ON r.spoils_run_id = sr.spoils_run_id
    INNER JOIN intellidoc.mailpiece AS m ON m.mailpiece_id = r.mailpiece_id AND m.is_cancelled = 0
    WHERE sr.docketed_at >= @from AND sr.docketed_at < @to
  )`;

interface RawRow {
  batch_id: string | number; batch_code: number; job_number: string; account_name: string;
  postal_provider_id: number; provider: string; postal_service_id: number; service: string;
  format_name: string; band_g: number | null; country_code: string | null; mailpieces: number; heaviest_g: number | null;
}

/**
 * The mailpieces of the batches docketed on a UK day (not cancelled batches or mailpieces), counted for each batch, format, weight band and country.
 * The posting date is the day production recorded the batch as docketed, so a docket made again later for the same day gives the same batches.
 */
export async function loadDocketRows(pool: sql.ConnectionPool, postingDate: string): Promise<DocketRow[]> {
  const day = assertIsoDate(postingDate);
  const rs = (await pool.request().input('d', sql.NVarChar(10), day).query<RawRow>(`
    ${UK_DAY_SQL}
    ${DOCKET_PIECES_SQL}
    SELECT b.batch_id, b.batch_code, COALESCE(c.mis_job_number, N'') AS job_number, c.name AS account_name,
           pp.postal_provider_id, pp.name AS provider, ps.postal_service_id, ps.name AS service,
           pf.name AS format_name, r.max_weight_g AS band_g, a.country_code,
           COUNT(*) AS mailpieces, MAX(m.weight_g) AS heaviest_g
    FROM (SELECT DISTINCT batch_id FROM dm) AS d
    INNER JOIN intellidoc.batch AS b ON b.batch_id = d.batch_id AND b.current_status <> N'Cancelled'
    INNER JOIN intellidoc.account AS c ON c.account_id = b.invoicing_account_id
    INNER JOIN dm ON dm.batch_id = b.batch_id
    INNER JOIN intellidoc.mailpiece AS m ON m.mailpiece_id = dm.mailpiece_id
    INNER JOIN intellidoc.postal_service AS ps ON ps.postal_service_id = COALESCE(m.postal_service_id, b.postal_service_id)   -- a mailpiece whose postage was changed goes under its own service
    INNER JOIN intellidoc.postal_provider AS pp ON pp.postal_provider_id = ps.postal_provider_id
    INNER JOIN intellidoc.address AS a ON a.address_id = m.address_id
    INNER JOIN intellidoc.postal_format AS pf ON pf.postal_format_id = COALESCE(m.postal_format_id, b.postal_format_id)
    LEFT JOIN intellidoc.postal_rate AS r ON r.postal_rate_id = m.postal_rate_id
    GROUP BY b.batch_id, b.batch_code, c.mis_job_number, c.name, pp.postal_provider_id, pp.name, ps.postal_service_id, ps.name, pf.name, r.max_weight_g, a.country_code
    ORDER BY b.batch_code`)).recordset;
  return rs.map((r): DocketRow => ({
    batchId: Number(r.batch_id), batchCode: Number(r.batch_code), jobNumber: r.job_number, accountName: r.account_name,
    providerId: r.postal_provider_id, provider: r.provider, serviceId: r.postal_service_id, service: r.service,
    format: r.format_name, bandG: r.band_g, countryCode: r.country_code === null ? null : r.country_code.trim(), mailpieces: Number(r.mailpieces), heaviestG: r.heaviest_g,
  }));
}
