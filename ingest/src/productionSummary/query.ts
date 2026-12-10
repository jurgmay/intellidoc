import type sql from 'mssql';
import { assertIsoDate } from '../dockets/query.js';
import { buildProductionSummary, type ProductionSummary, type SummaryBatch } from './data.js';

/**
 * The batches to be mailed on a date (their mailing date, in UK time, YYYY-MM-DD), whatever has happened to them since: cancelled batches and mailpieces are left out,
 * a batch already printed or docketed stays on. The customer is the invoicing account, as on the run sheet. Read-only.
 */
export async function loadProductionSummary(pool: sql.ConnectionPool, mailingDate: string): Promise<ProductionSummary> {
  const day = assertIsoDate(mailingDate);
  // The date goes in without a type object: the API calls this with its own pool, and a type made by the ingest copy of the driver is not valid there
  // ("type.validate is not a function"). The driver picks NVARCHAR from the string, and assertIsoDate has already checked its shape.
  const rows = (await pool.request().input('d', day).query<{
    customer: string; brand: string | null; batch_code: number; department: string; provider: string; format: string; service: string; mailpieces: number;
  }>(`
    SELECT c.name AS customer, br.name AS brand, b.batch_code, b.fulfilment_department AS department, pp.name AS provider, pf.name AS format, ps.name AS service,
           (SELECT COUNT(*) FROM intellidoc.mailpiece AS m WHERE m.batch_id = b.batch_id AND m.is_cancelled = 0) AS mailpieces
    FROM intellidoc.batch AS b
    INNER JOIN intellidoc.account AS c ON c.account_id = b.invoicing_account_id
    LEFT JOIN intellidoc.brand AS br ON br.brand_id = b.brand_id
    INNER JOIN intellidoc.postal_format AS pf ON pf.postal_format_id = b.postal_format_id
    INNER JOIN intellidoc.postal_service AS ps ON ps.postal_service_id = b.postal_service_id
    INNER JOIN intellidoc.postal_provider AS pp ON pp.postal_provider_id = ps.postal_provider_id
    WHERE b.mailing_date = CONVERT(DATE, @d, 23) AND b.current_status <> N'Cancelled'`)).recordset;
  const batches: SummaryBatch[] = rows.map((r) => ({ customer: r.customer, brand: r.brand, batchCode: Number(r.batch_code), department: r.department, provider: r.provider, format: r.format, service: r.service, mailpieces: Number(r.mailpieces) }));
  return buildProductionSummary(day, batches);
}
