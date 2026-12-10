/** One batch as the query finds it. `department` is batch.fulfilment_department. */
export interface SummaryBatch { customer: string; brand: string | null; batchCode: number; department: string; provider: string; format: string; service: string; mailpieces: number }

/** One line of the report: a batch. `enclosing` is the two-letter code production uses (ME machine enclosing, HP hand enclosing, RC reception). */
export interface SummaryRow { batchCode: number; enclosing: string; provider: string; format: string; service: string; mailpieces: number }
/** A customer (the invoicing account) and, when the batches are for one of its brands, the brand: one heading and its lines. */
export interface SummaryGroup { customer: string; brand: string | null; rows: SummaryRow[] }
export interface ProductionSummary {
  /** The mailing date, YYYY-MM-DD. */
  mailingDate: string;
  groups: SummaryGroup[];
  batches: number;
  mailpieces: number;
}

/** The codes on the FileMaker production summary, by fulfilment department. */
export const ENCLOSING_CODES: Readonly<Record<string, string>> = { 'Machine enclosing': 'ME', 'Hand enclosing': 'HP', Reception: 'RC' };

const collator = new Intl.Collator('en-GB', { sensitivity: 'base', numeric: true });

/**
 * The report for a mailing date: a heading for each customer and brand (customers A to Z, a customer's own batches before those of its brands, brands A to Z)
 * with its batches in batch code order. A batch with no mailpieces left (all cancelled) is not on it.
 */
export function buildProductionSummary(mailingDate: string, batches: readonly SummaryBatch[]): ProductionSummary {
  const groups = new Map<string, SummaryGroup>();
  for (const b of batches) {
    if (b.mailpieces <= 0) continue;
    const key = `${b.customer}\u0000${b.brand ?? ''}`;
    const g = groups.get(key) ?? { customer: b.customer, brand: b.brand || null, rows: [] };
    g.rows.push({ batchCode: b.batchCode, enclosing: ENCLOSING_CODES[b.department] ?? b.department, provider: b.provider, format: b.format, service: b.service, mailpieces: b.mailpieces });
    groups.set(key, g);
  }
  const list = [...groups.values()].sort((a, b) => collator.compare(a.customer, b.customer) || collator.compare(a.brand ?? '', b.brand ?? ''));
  for (const g of list) g.rows.sort((a, b) => a.batchCode - b.batchCode);
  const rows = list.flatMap((g) => g.rows);
  return { mailingDate, groups: list, batches: rows.length, mailpieces: rows.reduce((t, r) => t + r.mailpieces, 0) };
}

/** 10/12/2026 for 2026-12-10. */
export const ukDateText = (isoDate: string): string => isoDate.split('-').reverse().join('/');

/** IntelliDoc_Production_Summary_10-12-26.pdf for 2026-12-10. */
export function summaryFileName(isoDate: string): string {
  const [y, m, d] = isoDate.split('-') as [string, string, string];
  return `IntelliDoc_Production_Summary_${d}-${m}-${y.slice(2)}.pdf`;
}
