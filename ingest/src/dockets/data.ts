import { normaliseCountry, zoneOf, type Zone } from './zones.js';

/** One row of what the database says: the mailpieces of a batch that share a format, a weight band and a destination country. */
export interface DocketRow {
  batchId: number; batchCode: number;
  jobNumber: string; accountName: string;
  providerId: number; provider: string; serviceId: number; service: string;
  /** The mailpieces' postal format ("Letter", "Large Letter"...). */
  format: string;
  /** The weight band the mailpieces were priced in (the rate's top weight, grams); null when they were not priced. */
  bandG: number | null;
  countryCode: string | null;
  mailpieces: number;
  /** The heaviest of these mailpieces, in grams; null when none is weighed. */
  heaviestG: number | null;
}

export type FormatColumn = 'letter' | 'largeLetter' | 'parcel';
export type WeightColumn = 'g100' | 'g250' | 'g500' | 'g750' | 'over' | 'none';
export const FORMAT_COLUMNS: readonly FormatColumn[] = ['letter', 'largeLetter', 'parcel'];
export const WEIGHT_COLUMNS: readonly WeightColumn[] = ['g100', 'g250', 'g500', 'g750', 'over', 'none'];
export const FORMAT_LABEL: Record<FormatColumn, string> = { letter: 'Letter', largeLetter: 'Large Letter', parcel: 'Parcel' };
export const WEIGHT_LABEL: Record<WeightColumn, string> = { g100: 'Up to 100 g', g250: '101 - 250 g', g500: '251 - 500 g', g750: '501 - 750 g', over: 'Over 750 g', none: 'Not banded' };

export function formatColumn(name: string): FormatColumn {
  const n = name.trim().toLowerCase();
  return n === 'letter' ? 'letter' : n === 'large letter' ? 'largeLetter' : 'parcel';
}
/** The column for a weight band: the smallest of 100, 250, 500 and 750 g that holds it. */
export function weightColumn(bandG: number | null): WeightColumn {
  if (bandG === null || !Number.isFinite(bandG)) return 'none';
  return bandG <= 100 ? 'g100' : bandG <= 250 ? 'g250' : bandG <= 500 ? 'g500' : bandG <= 750 ? 'g750' : 'over';
}

export interface Counts {
  mailpieces: number;
  format: Record<FormatColumn, number>;
  weight: Record<WeightColumn, number>;
  zone: Record<Zone, number>;
}
export const emptyCounts = (): Counts => ({
  mailpieces: 0,
  format: { letter: 0, largeLetter: 0, parcel: 0 },
  weight: { g100: 0, g250: 0, g500: 0, g750: 0, over: 0, none: 0 },
  zone: { UK: 0, EUR: 0, ROW: 0, USA: 0, Unknown: 0 },
});
function add(c: Counts, r: DocketRow): void {
  c.mailpieces += r.mailpieces;
  c.format[formatColumn(r.format)] += r.mailpieces;
  c.weight[weightColumn(r.bandG)] += r.mailpieces;
  c.zone[zoneOf(r.countryCode)] += r.mailpieces;
}

/** One batch on a docket. */
export interface DocketBatchLine extends Counts {
  batchId: number; batchCode: number; jobNumber: string; accountName: string; service: string;
  /** The format most of its mailpieces are in, for the international docket. */
  formatName: string;
  /** Mailpieces for each destination country (code, or '??' when none), most first. */
  countries: { code: string; mailpieces: number }[];
  heaviestG: number | null;
  /** The batch's service is an international one (as the run sheet decides: the name says "international"). */
  isInternational: boolean;
}

/** A postal provider's service: one mailing summary. Services of one provider with the same name but different formats ("2nd Class" letter and large letter) share it. */
export interface DocketGroup {
  providerId: number; provider: string;
  /** The lowest of the service ids in the group, kept on the docket_file row. */
  serviceId: number; service: string;
  batches: DocketBatchLine[];
  total: Counts;
}

export const isInternationalService = (name: string): boolean => /international/i.test(name);

const byText = (a: string, b: string): number => a.localeCompare(b, 'en', { sensitivity: 'base' });

/** Groups the rows by provider and service name, batches in batch code order. Cancelled mailpieces and batches are not in the rows. */
export function buildGroups(rows: readonly DocketRow[]): DocketGroup[] {
  const groups = new Map<string, DocketGroup>();
  const lines = new Map<number, { line: DocketBatchLine; byFormat: Map<string, number>; byCountry: Map<string, number> }>();
  for (const r of rows) {
    const gk = `${r.providerId}|${r.service.trim().toLowerCase()}`;
    let g = groups.get(gk);
    if (!g) { g = { providerId: r.providerId, provider: r.provider, serviceId: r.serviceId, service: r.service, batches: [], total: emptyCounts() }; groups.set(gk, g); }
    g.serviceId = Math.min(g.serviceId, r.serviceId);
    let l = lines.get(r.batchId);
    if (!l) {
      const line: DocketBatchLine = { ...emptyCounts(), batchId: r.batchId, batchCode: r.batchCode, jobNumber: r.jobNumber, accountName: r.accountName, service: r.service, formatName: r.format,
        countries: [], heaviestG: null, isInternational: isInternationalService(r.service) };
      l = { line, byFormat: new Map(), byCountry: new Map() };
      lines.set(r.batchId, l); g.batches.push(line);
    }
    add(l.line, r); add(g.total, r);
    l.byFormat.set(r.format, (l.byFormat.get(r.format) ?? 0) + r.mailpieces);
    const cc = normaliseCountry(r.countryCode) ?? '??';
    l.byCountry.set(cc, (l.byCountry.get(cc) ?? 0) + r.mailpieces);
    if (r.heaviestG !== null) l.line.heaviestG = Math.max(l.line.heaviestG ?? 0, r.heaviestG);
  }
  for (const l of lines.values()) {
    l.line.formatName = [...l.byFormat].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))[0]![0];
    l.line.countries = [...l.byCountry].map(([code, mailpieces]) => ({ code, mailpieces })).sort((a, b) => b.mailpieces - a.mailpieces || byText(a.code, b.code));
  }
  const out = [...groups.values()].sort((a, b) => byText(a.provider, b.provider) || byText(a.service, b.service));
  for (const g of out) g.batches.sort((a, b) => a.batchCode - b.batchCode);
  return out;
}
