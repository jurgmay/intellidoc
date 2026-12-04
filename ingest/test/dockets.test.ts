import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { buildGroups, formatColumn, weightColumn, type DocketRow } from '../src/dockets/data.js';
import { countryName, normaliseCountry, zoneOf } from '../src/dockets/zones.js';
import { dmy, internationalFileName, internationalWorkbook, safePart, summaryFileName, summaryWorkbook } from '../src/dockets/workbook.js';

const row = (o: Partial<DocketRow> = {}): DocketRow => ({ batchId: 1, batchCode: 7001, jobNumber: 'J100', accountName: 'Acme Ltd', providerId: 1, provider: 'Royal Mail', serviceId: 10, service: '2nd Class',
  format: 'Letter', bandG: 100, countryCode: 'GB', mailpieces: 1, heaviestG: 20, ...o });

async function load(bytes: Uint8Array): Promise<ExcelJS.Workbook> { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(bytes as unknown as ArrayBuffer); return wb; }
/** A cell's text; a formula gives its cached result. (exceljs's reader drops a cached 0, so a formula without one reads as 0 here; the XML test below checks the file itself has it.) */
const cellText = (ws: ExcelJS.Worksheet, r: number, c: number): string => {
  const v = ws.getCell(r, c).value;
  if (v !== null && typeof v === 'object' && 'formula' in v) return String(v.result ?? 0);
  return String(v ?? '');
};

describe('zones', () => {
  it('puts a country in UK, Europe, USA, rest of world, or unknown', () => {
    expect(zoneOf('GB')).toBe('UK'); expect(zoneOf('gb ')).toBe('UK'); expect(zoneOf('UK')).toBe('UK');
    expect(zoneOf('JE')).toBe('UK'); expect(zoneOf('IM')).toBe('UK');
    expect(zoneOf('IE')).toBe('EUR'); expect(zoneOf('DE')).toBe('EUR'); expect(zoneOf('CH')).toBe('EUR');
    expect(zoneOf('US')).toBe('USA');
    expect(zoneOf('AU')).toBe('ROW'); expect(zoneOf('IN')).toBe('ROW');
    expect(zoneOf(null)).toBe('Unknown'); expect(zoneOf('')).toBe('Unknown'); expect(zoneOf('GBR')).toBe('Unknown'); expect(zoneOf('1A')).toBe('Unknown');
  });
  it('names countries in English', () => {
    expect(countryName('DE')).toBe('Germany'); expect(countryName('us')).toBe('United States'); expect(countryName(null)).toBe('Unknown');
    expect(normaliseCountry('uk')).toBe('GB');
  });
});

describe('weight and format columns', () => {
  it('uses the smallest of 100, 250, 500 and 750 g that holds the band', () => {
    expect([0, 60, 100, 101, 250, 251, 500, 501, 750, 751, 2000].map(weightColumn)).toEqual(['g100', 'g100', 'g100', 'g250', 'g250', 'g500', 'g500', 'g750', 'g750', 'over', 'over']);
    expect(weightColumn(null)).toBe('none');
  });
  it('sorts formats into Letter, Large Letter and Parcel', () => {
    expect([' letter ', 'Large Letter', 'Small Parcel', 'Medium Parcel', 'Packet'].map(formatColumn)).toEqual(['letter', 'largeLetter', 'parcel', 'parcel', 'parcel']);
  });
});

describe('buildGroups', () => {
  const rows: DocketRow[] = [
    row({ batchId: 2, batchCode: 7002, accountName: 'Beta plc', jobNumber: 'J200', format: 'Large Letter', bandG: 250, countryCode: 'GB', mailpieces: 5, heaviestG: 180 }),
    row({ batchId: 1, batchCode: 7001, mailpieces: 10, bandG: 100, countryCode: 'GB' }),
    row({ batchId: 1, batchCode: 7001, mailpieces: 3, bandG: 250, countryCode: 'FR', heaviestG: 90 }),
    row({ batchId: 1, batchCode: 7001, mailpieces: 2, bandG: null, countryCode: null }),
    // the same service name with another format and id shares the summary
    row({ batchId: 3, batchCode: 7003, serviceId: 9, format: 'Large Letter', bandG: 500, mailpieces: 4, countryCode: 'US', heaviestG: 400 }),
    row({ batchId: 4, batchCode: 7004, providerId: 2, provider: 'DPD', serviceId: 20, service: 'International Standard', bandG: 1500, mailpieces: 6, format: 'Small Parcel', countryCode: 'DE', heaviestG: 1400 }),
    row({ batchId: 4, batchCode: 7004, providerId: 2, provider: 'DPD', serviceId: 20, service: 'International Standard', bandG: 1500, mailpieces: 2, format: 'Small Parcel', countryCode: 'FR', heaviestG: 1450 }),
  ];
  const groups = buildGroups(rows);

  it('makes one group for each provider and service name, in name order, with the batches in code order', () => {
    expect(groups.map((g) => [g.provider, g.service, g.batches.map((b) => b.batchCode)])).toEqual([
      ['DPD', 'International Standard', [7004]], ['Royal Mail', '2nd Class', [7001, 7002, 7003]]]);
  });
  it('keeps the lowest service id of a merged service', () => { expect(groups[1]!.serviceId).toBe(9); });
  it('counts each batch by format, weight band and zone, and they all add up to the mailpieces', () => {
    const b = groups[1]!.batches[0]!;
    expect(b.mailpieces).toBe(15);
    expect(b.format).toEqual({ letter: 15, largeLetter: 0, parcel: 0 });
    expect(b.weight).toEqual({ g100: 10, g250: 3, g500: 0, g750: 0, over: 0, none: 2 });
    expect(b.zone).toEqual({ UK: 10, EUR: 3, ROW: 0, USA: 0, Unknown: 2 });
    for (const g of groups) for (const x of g.batches) {
      const sum = (o: Record<string, number>): number => Object.values(o).reduce((n, v) => n + v, 0);
      expect([sum(x.format), sum(x.weight), sum(x.zone)]).toEqual([x.mailpieces, x.mailpieces, x.mailpieces]);
    }
  });
  it('totals every column of a group', () => {
    const t = groups[1]!.total;
    expect(t.mailpieces).toBe(24);
    expect(t.format).toEqual({ letter: 15, largeLetter: 9, parcel: 0 });
    expect(t.weight).toEqual({ g100: 10, g250: 8, g500: 4, g750: 0, over: 0, none: 2 });
    expect(t.zone).toEqual({ UK: 15, EUR: 3, ROW: 0, USA: 4, Unknown: 2 });
  });
  it('lists the countries of a batch, most first, with unknown as ??, and its heaviest mailpiece', () => {
    const b = groups[1]!.batches[0]!;
    expect(b.countries).toEqual([{ code: 'GB', mailpieces: 10 }, { code: 'FR', mailpieces: 3 }, { code: '??', mailpieces: 2 }]);
    expect(b.heaviestG).toBe(90);
  });
  it('knows an international service by its name', () => {
    expect(groups[0]!.batches[0]!.isInternational).toBe(true); expect(groups[1]!.batches[0]!.isInternational).toBe(false);
    expect(groups[0]!.batches[0]!.countries).toEqual([{ code: 'DE', mailpieces: 6 }, { code: 'FR', mailpieces: 2 }]);
    expect(groups[0]!.batches[0]!.heaviestG).toBe(1450);
  });
  it('gives nothing for no rows', () => { expect(buildGroups([])).toEqual([]); });
});

describe('file names', () => {
  it('follow the FileMaker name and are safe on Windows', () => {
    expect(summaryFileName('Royal Mail', '2nd Class', '2026-12-04')).toBe('IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026).xlsx');
    expect(summaryFileName('A/B', 'Signed: For?', '2026-01-09')).toBe('IntelliDoc Summary - A-B - Signed- For- (09-01-2026).xlsx');
    expect(internationalFileName({ jobNumber: 'J1', accountName: 'Acme "Ltd"', batchCode: 7004 }, '2026-12-04')).toBe('IntelliDoc International Docket - J1 - Acme -Ltd- - 7004 (04-12-2026).xlsx');
    expect(dmy('2026-12-04')).toBe('04-12-2026'); expect(safePart('x'.repeat(200), 10)).toHaveLength(10);
  });
});

describe('mailing summary workbook', () => {
  const g = buildGroups([
    row({ batchId: 1, batchCode: 7001, mailpieces: 10, bandG: 100, countryCode: 'GB' }),
    row({ batchId: 1, batchCode: 7001, mailpieces: 3, bandG: 250, countryCode: 'FR' }),
    row({ batchId: 2, batchCode: 7002, accountName: 'Beta plc', jobNumber: 'J200', format: 'Large Letter', bandG: 500, mailpieces: 5, countryCode: 'US' }),
  ])[0]!;

  it('has a title, the posting date, a row for each batch and totals that are formulas', async () => {
    const wb = await load(await summaryWorkbook(g, '2026-12-04'));
    const ws = wb.getWorksheet('Mailing summary')!;
    expect(cellText(ws, 1, 1)).toBe('INTELLIDOC SUMMARY - ROYAL MAIL - 2ND CLASS');
    expect(ws.getCell(2, 2).value).toEqual(new Date(Date.UTC(2026, 11, 4)));
    expect(cellText(ws, 3, 2)).toBe('Royal Mail'); expect(cellText(ws, 4, 2)).toBe('2nd Class');
    const header = Array.from({ length: 18 }, (_, i) => cellText(ws, 6, i + 1));
    expect(header).toEqual(['Job number', 'Account', 'Batch', 'Mailpieces', 'Letter', 'Large Letter', 'Parcel', 'Up to 100 g', '101 - 250 g', '251 - 500 g', '501 - 750 g', 'Over 750 g', 'Not banded',
      'UK', 'Europe', 'Rest of world', 'USA', 'Unknown']);
    expect([cellText(ws, 5, 5), cellText(ws, 5, 8), cellText(ws, 5, 14)]).toEqual(['Format', 'Weight band', 'Zone']);
    const r1 = Array.from({ length: 18 }, (_, i) => cellText(ws, 7, i + 1)), r2 = Array.from({ length: 18 }, (_, i) => cellText(ws, 8, i + 1));
    expect(r1).toEqual(['J100', 'Acme Ltd', '7001', '13', '13', '0', '0', '10', '3', '0', '0', '0', '0', '10', '3', '0', '0', '0']);
    expect(r2).toEqual(['J200', 'Beta plc', '7002', '5', '0', '5', '0', '0', '0', '5', '0', '0', '0', '0', '0', '0', '5', '0']);
    expect(cellText(ws, 9, 1)).toBe('Totals');
    const sum = ws.getCell(9, 4).value as { formula: string; result: number };
    expect(sum.formula).toBe('SUM(D7:D8)'); expect(sum.result).toBe(18);
  });
  it('writes a cached result for every total, zero too, so a viewer that does not calculate still shows it', async () => {
    const zip = await JSZip.loadAsync(await summaryWorkbook(g, '2026-12-04'));
    const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    const formulas = xml.match(/<c [^>]*><f>SUM\([A-R]7:[A-R]8\)<\/f>(<v>[^<]*<\/v>)?<\/c>/g) ?? [];
    expect(formulas).toHaveLength(15);
    expect(formulas.every((f) => /<v>\d+<\/v>/.test(f))).toBe(true);
  });
  it('shows a batch code as it is, with no thousands separator, and quantities with one', async () => {
    const big = buildGroups([row({ batchId: 1, batchCode: 7250, mailpieces: 12345 })])[0]!;
    const ws = (await load(await summaryWorkbook(big, '2026-12-04'))).getWorksheet('Mailing summary')!;
    expect(ws.getCell(7, 3).numFmt).toBe('0');
    expect(ws.getCell(7, 4).numFmt).toBe('#,##0');
  });
  it('shows every total, including the 250, 500 and 750 g bands (FileMaker hid some)', async () => {
    const ws = (await load(await summaryWorkbook(g, '2026-12-04'))).getWorksheet('Mailing summary')!;
    const totals = Array.from({ length: 15 }, (_, i) => cellText(ws, 9, i + 4));
    expect(totals).toEqual(['18', '13', '5', '0', '10', '3', '5', '0', '0', '0', '10', '3', '0', '5', '0']);
  });
});

describe('international docket workbook', () => {
  const b = buildGroups([
    row({ batchId: 4, batchCode: 7004, jobNumber: 'J400', accountName: 'Gamma Ltd', providerId: 2, provider: 'DPD', serviceId: 20, service: 'International Standard', bandG: 100, mailpieces: 6, countryCode: 'DE', heaviestG: 95 }),
    row({ batchId: 4, batchCode: 7004, jobNumber: 'J400', accountName: 'Gamma Ltd', providerId: 2, provider: 'DPD', serviceId: 20, service: 'International Standard', bandG: 100, mailpieces: 2, countryCode: 'FR', heaviestG: 99 }),
  ])[0]!.batches[0]!;

  it('has the job reference, weight, format, one pallet and a quantity for each country', async () => {
    const ws = (await load(await internationalWorkbook(b, { provider: 'DPD', service: 'International Standard' }, '2026-12-04'))).getWorksheet('International docket')!;
    expect(cellText(ws, 3, 2)).toBe('J400 / HYBRID / Gamma Ltd / 7004');
    expect(cellText(ws, 5, 2)).toBe('DPD'); expect(cellText(ws, 6, 2)).toBe('International Standard'); expect(cellText(ws, 7, 2)).toBe('Letter');
    expect(cellText(ws, 8, 2)).toBe('99'); expect(cellText(ws, 9, 2)).toBe('1');
    const total = ws.getCell(10, 2).value as { formula: string; result: number };
    expect(total.formula).toBe('SUM(C13:C14)'); expect(total.result).toBe(8);
    expect([12, 13, 14].map((r) => [1, 2, 3].map((c) => cellText(ws, r, c)))).toEqual([['Country code', 'Country', 'Quantity'], ['DE', 'Germany', '6'], ['FR', 'France', '2']]);
  });
});
