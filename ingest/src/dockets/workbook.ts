import ExcelJS from 'exceljs';
import { FORMAT_COLUMNS, FORMAT_LABEL, WEIGHT_COLUMNS, WEIGHT_LABEL, type DocketBatchLine, type DocketGroup } from './data.js';
import { ZONES, ZONE_LABEL, countryName } from './zones.js';

/** The second part of the job reference on an international docket, as FileMaker wrote it: "JOB / HYBRID / CUSTOMER / BATCH". */
export const DOCKET_REFERENCE_TAG = 'HYBRID';

const FONT = 'Arial';
const THIN: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FF808080' } };
const BOX: Partial<ExcelJS.Borders> = { top: THIN, left: THIN, bottom: THIN, right: THIN };

/** 2026-12-04 becomes 04-12-2026. */
export const dmy = (isoDate: string): string => isoDate.split('-').reverse().join('-');
/** A date cell value for an ISO day, with no time zone in it. */
const dayValue = (isoDate: string): Date => { const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number]; return new Date(Date.UTC(y, m - 1, d)); };
/** A file name part with the characters Windows does not allow replaced, cut to `max` characters. */
export const safePart = (s: string, max = 80): string => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, max).trim();

export const summaryFileName = (provider: string, service: string, postingDate: string): string => `IntelliDoc Summary - ${safePart(provider)} - ${safePart(service)} (${dmy(postingDate)}).xlsx`;
export const internationalFileName = (b: Pick<DocketBatchLine, 'jobNumber' | 'accountName' | 'batchCode'>, postingDate: string): string =>
  `IntelliDoc International Docket - ${[safePart(b.jobNumber, 30), safePart(b.accountName, 60), String(b.batchCode)].filter(Boolean).join(' - ')} (${dmy(postingDate)}).xlsx`;

function plain(cell: ExcelJS.Cell, opts: { bold?: boolean; size?: number; italic?: boolean } = {}): void {
  cell.font = { name: FONT, size: opts.size ?? 10, bold: opts.bold, italic: opts.italic };
}
const colLetter = (n: number): string => { let s = ''; for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s; return s; };

async function bytesOf(wb: ExcelJS.Workbook): Promise<Uint8Array> {
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
function newBook(title: string): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'IntelliDoc'; wb.title = title; wb.created = new Date(); wb.modified = new Date();
  return wb;
}

interface Col { header: string; width: number; value: (b: DocketBatchLine) => string | number; total?: boolean; group?: string; align?: 'left' | 'right' | 'center'; numFmt?: string }
const SUMMARY_COLUMNS: Col[] = [
  { header: 'Job number', width: 16, value: (b) => b.jobNumber, align: 'left' },
  { header: 'Account', width: 38, value: (b) => b.accountName, align: 'left' },
  { header: 'Batch', width: 9, value: (b) => b.batchCode, align: 'right', numFmt: '0' },   // a code, not a quantity: no thousands separator
  { header: 'Mailpieces', width: 12, value: (b) => b.mailpieces, total: true },
  ...FORMAT_COLUMNS.map((k): Col => ({ header: FORMAT_LABEL[k], width: 12, value: (b) => b.format[k], total: true, group: 'Format' })),
  ...WEIGHT_COLUMNS.map((k): Col => ({ header: WEIGHT_LABEL[k], width: 12, value: (b) => b.weight[k], total: true, group: 'Weight band' })),
  ...ZONES.map((z): Col => ({ header: ZONE_LABEL[z], width: 12, value: (b) => b.zone[z], total: true, group: 'Zone' })),
];
const FIRST_ROW = 7;

/**
 * The mailing summary for one postal provider and service on one posting date: a row for each batch (job number, account, batch code, mailpieces and how they split by
 * format, weight band and zone) and a totals row. Every total is shown (FileMaker's report left some weight totals out).
 */
export async function summaryWorkbook(g: DocketGroup, postingDate: string): Promise<Uint8Array> {
  const title = `INTELLIDOC SUMMARY - ${g.provider} - ${g.service}`.toUpperCase();
  const wb = newBook(title);
  const ws = wb.addWorksheet('Mailing summary', { views: [{ state: 'frozen', ySplit: FIRST_ROW - 1 }], pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  const cols = SUMMARY_COLUMNS;
  cols.forEach((c, i) => { ws.getColumn(i + 1).width = c.width; });
  ws.mergeCells(1, 1, 1, cols.length);
  ws.getCell(1, 1).value = title; plain(ws.getCell(1, 1), { bold: true, size: 14 });
  const info: [string, ExcelJS.CellValue][] = [['Posting date', dayValue(postingDate)], ['Postal provider', g.provider], ['Service', g.service]];
  info.forEach(([label, value], i) => {
    const a = ws.getCell(2 + i, 1); a.value = label; plain(a, { bold: true });
    ws.mergeCells(2 + i, 2, 2 + i, 4);
    const b = ws.getCell(2 + i, 2); b.value = value; plain(b); b.alignment = { horizontal: 'left' };
    if (value instanceof Date) b.numFmt = 'dddd d mmmm yyyy';
  });
  // Group headings above the column headings: Format, Weight band, Zone
  let start = 0;
  for (let i = 0; i <= cols.length; i++) {
    const grp = cols[i]?.group;
    if (i > 0 && grp !== cols[start]?.group) {
      const name = cols[start]?.group;
      if (name) { if (i - 1 > start) ws.mergeCells(5, start + 1, 5, i); const c = ws.getCell(5, start + 1); c.value = name; plain(c, { bold: true }); c.alignment = { horizontal: 'center' }; c.border = BOX; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBFBFBF' } }; }
      start = i;
    }
  }
  const head = FIRST_ROW - 1;
  cols.forEach((c, i) => {
    const cell = ws.getCell(head, i + 1); cell.value = c.header; plain(cell, { bold: true });
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; cell.border = BOX; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } };
  });
  ws.getRow(head).height = 30;
  g.batches.forEach((b, r) => {
    cols.forEach((c, i) => {
      const cell = ws.getCell(FIRST_ROW + r, i + 1); cell.value = c.value(b); plain(cell); cell.border = BOX;
      if (typeof cell.value === 'number') { cell.numFmt = c.numFmt ?? '#,##0'; cell.alignment = { horizontal: c.align ?? 'right' }; } else cell.alignment = { horizontal: c.align ?? 'left' };
    });
  });
  const last = FIRST_ROW + g.batches.length - 1, totals = last + 1;
  const t = ws.getCell(totals, 1); t.value = 'Totals'; plain(t, { bold: true });
  cols.forEach((c, i) => {
    const cell = ws.getCell(totals, i + 1);
    if (c.total) { const sum = g.batches.reduce((n, b) => n + (c.value(b) as number), 0); cell.value = { formula: `SUM(${colLetter(i + 1)}${FIRST_ROW}:${colLetter(i + 1)}${last})`, result: sum }; cell.numFmt = '#,##0'; cell.alignment = { horizontal: 'right' }; }
    plain(cell, { bold: true });
    cell.border = { top: { style: 'medium' }, left: THIN, bottom: { style: 'double' }, right: THIN }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
  });
  const notes = ['Mailpieces are counted by the format, weight band and zone recorded for each one. Cancelled mailpieces are not counted.',
    'Zones follow the country on the address (UK includes the Channel Islands and the Isle of Man); a mailpiece with no country is counted as Unknown. "Not banded" mailpieces have no price band.'];
  notes.forEach((n, i) => { const c = ws.getCell(totals + 2 + i, 1); c.value = n; plain(c, { italic: true, size: 9 }); });
  return bytesOf(wb);
}

/**
 * The international docket of one batch: the job reference, the heaviest mailpiece, the format, one pallet, and how many mailpieces go to each country.
 */
export async function internationalWorkbook(b: DocketBatchLine, g: Pick<DocketGroup, 'provider' | 'service'>, postingDate: string): Promise<Uint8Array> {
  const title = 'INTELLIDOC INTERNATIONAL DOCKET';
  const wb = newBook(title);
  const ws = wb.addWorksheet('International docket', { pageSetup: { orientation: 'portrait', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.getColumn(1).width = 26; ws.getColumn(2).width = 40; ws.getColumn(3).width = 14;
  ws.mergeCells(1, 1, 1, 3); ws.getCell(1, 1).value = title; plain(ws.getCell(1, 1), { bold: true, size: 14 });
  const first = 13, last = first + b.countries.length - 1;
  const total = b.countries.reduce((n, c) => n + c.mailpieces, 0);
  const rows: [string, ExcelJS.CellValue][] = [
    ['Job reference', [b.jobNumber, DOCKET_REFERENCE_TAG, b.accountName, String(b.batchCode)].filter(Boolean).join(' / ')],
    ['Posting date', dayValue(postingDate)],
    ['Postal provider', g.provider],
    ['Service', g.service],
    ['Format', b.formatName],
    ['Maximum weight (g)', b.heaviestG ?? ''],
    ['Pallets', 1],
    ['Total quantity', { formula: `SUM(C${first}:C${last})`, result: total }],
  ];
  rows.forEach(([label, value], i) => {
    const a = ws.getCell(3 + i, 1); a.value = label; plain(a, { bold: true });
    ws.mergeCells(3 + i, 2, 3 + i, 3);
    const c = ws.getCell(3 + i, 2); c.value = value; plain(c); c.alignment = { horizontal: 'left' };
    if (value instanceof Date) c.numFmt = 'dddd d mmmm yyyy'; else if (typeof value === 'number' || (typeof value === 'object' && value !== null && 'formula' in value)) c.numFmt = '#,##0';
  });
  ['Country code', 'Country', 'Quantity'].forEach((h, i) => {
    const c = ws.getCell(first - 1, i + 1); c.value = h; plain(c, { bold: true }); c.border = BOX; c.alignment = { horizontal: i === 2 ? 'right' : 'left' }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } };
  });
  b.countries.forEach((c, i) => {
    const vals: (string | number)[] = [c.code, c.code === '??' ? 'Unknown' : countryName(c.code), c.mailpieces];
    vals.forEach((v, k) => { const cell = ws.getCell(first + i, k + 1); cell.value = v; plain(cell); cell.border = BOX; if (k === 2) { cell.numFmt = '#,##0'; cell.alignment = { horizontal: 'right' }; } });
  });
  return bytesOf(wb);
}
