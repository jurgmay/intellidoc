import sql from 'mssql';
import { loadProductionSummary } from '../../../ingest/src/productionSummary/query.js';
import type { InvoicingAccount, MarginLine, ReportStore, UsageLine, UsageQuery } from './types.js';

export class MssqlReportStore implements ReportStore {
  constructor(private readonly pool: sql.ConnectionPool) {}

  productionSummary(mailingDate: string) { return loadProductionSummary(this.pool, mailingDate); }

  async invoicingAccounts(): Promise<InvoicingAccount[]> {
    const r = await this.pool.request().query(`
      SELECT a.account_id AS id, a.account_code AS code, a.name
      FROM intellidoc.account a WHERE a.account_id IN (SELECT DISTINCT invoicing_account_id FROM intellidoc.mailpiece) ORDER BY a.name`);
    return r.recordset as InvoicingAccount[];
  }

  private async lines<T>(q: UsageQuery, columns: string): Promise<{ account: InvoicingAccount; lines: T[] } | null> {
    const acct = (await this.pool.request().input('id', sql.Int, q.invoicingAccountId)
      .query(`SELECT account_id AS id, account_code AS code, name FROM intellidoc.account WHERE account_id = @id`)).recordset[0] as InvoicingAccount | undefined;
    if (!acct) return null;
    const r = await this.pool.request().input('id', sql.Int, q.invoicingAccountId).input('from', sql.Date, q.from).input('to', sql.Date, q.to).query(`
      SELECT CONVERT(NVARCHAR(10), usage_day, 23) AS day, brand, postal_format AS format, postal_service AS service, ${columns}
      FROM intellidoc.v_usage_daily WHERE invoicing_account_id = @id AND usage_day BETWEEN @from AND @to
      ORDER BY usage_day, brand, postal_format, postal_service`);
    return { account: acct, lines: r.recordset as T[] };
  }

  usageLines(q: UsageQuery) { return this.lines<UsageLine>(q, 'mailpieces, packs, sheets, priced, production_sell AS productionSell, postage_sell AS postageSell'); }
  marginLines(q: UsageQuery) {
    return this.lines<MarginLine>(q, 'mailpieces, priced, production_sell AS productionSell, postage_sell AS postageSell, production_cost AS productionCost, postage_cost AS postageCost');
  }
}
