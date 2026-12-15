import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { DEFAULT_LOGO, poppins, safe } from '../runsheet/pdf.js';
import type { ChargeBasis, ChargeCondition } from './types.js';

/** What the default model's PDF needs of the Costing tab's list: the groups in order, each with its charges in order and their default prices. */
export interface PdfCharge { label: string; basis: ChargeBasis; appliesWhen: ChargeCondition; sellOnly: boolean; cost: number; sellPrice: number; adjustment: number }
export interface PdfSetup { groups: { name: string; charges: PdfCharge[] }[] }
/** A customer's price list: its charges by group, then its outer envelope prices and postage adjustments. */
export interface PdfPriceList {
  customer: { code: string; name: string }; name: string; validFrom: string | null; validTo: string | null; isActive: boolean; comments: string | null;
  groups: PdfSetup['groups'];
  envelopes: { label: string; cost: number; sellPrice: number; adjustment: number; chargeable: boolean }[];
  postage: { label: string; cost: number | null; sellPrice: number | null; adjustment: number }[];
}

const W = 595.28, H = 841.89, LEFT = 30, RIGHT = W - 30, BOTTOM = H - 40;
/** The right-hand edge of each money column; the charge's name has the room to their left. */
const COL = { cost: 330, sell: 400, adjustment: 474, pays: RIGHT };
const NAME_WIDTH = COL.cost - LEFT - 55;
const BLUE = rgb(52 / 255, 103 / 255, 177 / 255), RED = rgb(0.75, 0.15, 0.15);
const INK = rgb(0.1, 0.1, 0.12), MUTED = rgb(0.45, 0.45, 0.5), RULE = rgb(0.82, 0.84, 0.88);

// The same words as the Costing tab.
const BASIS: Record<ChargeBasis, string> = {
  MAILPIECE: 'Per mailpiece', PACK: 'Per letter', MERGED_PACK: 'Per extra letter in the envelope', SHEET: 'Per sheet', EXTRA_SHEET: 'Per sheet after the first',
  PAGE: 'Per page', COLOUR_PAGE: 'Per colour page', MONO_PAGE: 'Per mono page', BLANK_PAGE: 'Per blank page', INSERT: 'Per insert',
};
const CONDITION: Record<ChargeCondition, string> = {
  ALWAYS: 'Every mailpiece', MACHINE_ENCLOSED: 'Machine enclosed only', HAND_ENCLOSED: 'Hand enclosed only', SMALL_BATCH: 'Small batches only',
  LETTER: 'Letter format only', LARGE_LETTER: 'Large letter format only', OVERSTICKER: 'Overstickered envelopes only', ADDRESS_MATCHING: 'Customers with address matching',
};

/** 0.0125 → "0.0125", -0.005 → "-0.0050": four places, as on the screen. */
const money = (v: number): string => (Math.round(v * 1e4) / 1e4).toFixed(4);
const ukDay = (d: Date): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);

/** The font has plain hyphens only, and `safe` would turn a dash in a postal rate's name into "?". */
const plain = (s: string): string => safe(s.replace(/[–—]/g, '-'));

/** Word wrap on measured width; a single word too long for the line is broken. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const fits = (s: string): boolean => font.widthOfTextAtSize(s, size) <= width;
  const out: string[] = [];
  let line = '';
  for (let word of plain(text).split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) { line = next; continue; }
    if (line) out.push(line);
    while (!fits(word)) {
      let n = word.length - 1;
      while (n > 1 && !fits(word.slice(0, n))) n--;
      out.push(word.slice(0, n)); word = word.slice(n);
    }
    line = word;
  }
  out.push(line);
  return out;
}

/** A block of prices under its own heading: a name (with a smaller line under it) and four right-aligned columns, the last in bold. */
interface Section { name: string; first: string; heads: [string, string, string, string]; empty: string; rows: { label: string; note?: string; cells: [string, string, string, string] }[] }
interface Sheet { docTitle: string; title: string; about: { text: string; size: number; bold?: boolean; muted?: boolean }[]; sections: Section[] }

const chargeRow = (c: PdfCharge): Section['rows'][number] => ({
  label: c.label, note: `${BASIS[c.basis]} · ${CONDITION[c.appliesWhen]}`,
  cells: [c.sellOnly ? '-' : money(c.cost), money(c.sellPrice), c.sellOnly ? '-' : money(c.adjustment), money(c.sellPrice + (c.sellOnly ? 0 : c.adjustment))],
});
const priceHeads = (sell: string): Section['heads'] => ['Cost (£)', sell, 'Adjustment (£)', 'Customer pays (£)'];
const chargeSections = (groups: PdfSetup['groups']): Section[] => groups.map((g) => ({ name: g.name, first: 'Charge', heads: priceHeads('Sell price (£)'), empty: 'No charges', rows: g.charges.map(chargeRow) }));

/** An A4 PDF of prices, with the logo at the top of every page. Internal: it shows costs. */
async function render(sheet: Sheet, generated: Date, logoPng?: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(sheet.docTitle);
  doc.setProducer('IntelliDoc');
  const light = await doc.embedFont(await poppins(400), { subset: true });
  const semi = await doc.embedFont(await poppins(600), { subset: true });
  const logo = await doc.embedPng(logoPng ?? new Uint8Array(await readFile(DEFAULT_LOGO)));

  let page: PDFPage, y = 0;   // y is the distance of the next baseline from the top of the page
  const put = (t: string, x: number, size: number, font: PDFFont = light, color = INK): void => { page.drawText(plain(t), { x, y: H - y, size, font, color }); };
  const right = (t: string, xRight: number, size: number, font: PDFFont = light, color = INK): void => put(t, xRight - font.widthOfTextAtSize(plain(t), size), size, font, color);
  const rule = (at: number, color = RULE): void => { page.drawLine({ start: { x: LEFT, y: H - at }, end: { x: RIGHT, y: H - at }, thickness: 0.5, color }); };
  const newPage = (): void => {
    page = doc.addPage([W, H]);
    const h = 36;
    page.drawImage(logo, { x: LEFT - 1, y: H - 26 - h, width: (logo.width / logo.height) * h, height: h });
    y = 38; right(sheet.title, RIGHT, 13, semi, BLUE);
    y = 52; right(`Produced ${ukDay(generated)}`, RIGHT, 8.5, light, MUTED);
    y = 64; right('INTERNAL - shows costs. Do not send to customers.', RIGHT, 8, semi, RED);
    y = 98;
  };
  const heading = (s: Section, continued: boolean): void => {
    const name = wrap(s.name, semi, 11.5, RIGHT - LEFT - 60);
    name.forEach((l, i) => { if (i) y += 14; put(l, LEFT, 11.5, semi, BLUE); });
    if (continued) put('(continued)', LEFT + semi.widthOfTextAtSize(name.at(-1)!, 11.5) + 6, 8, light, MUTED);
    y += 16;
    put(s.first, LEFT, 8, semi);
    right(s.heads[0], COL.cost, 8, semi); right(s.heads[1], COL.sell, 8, semi); right(s.heads[2], COL.adjustment, 8, semi); right(s.heads[3], COL.pays, 8, semi);
    rule(y + 5, INK); y += 18;
  };
  const lines = (r: Section['rows'][number]): string[] => wrap(r.label, light, 9, NAME_WIDTH);
  const rowHeight = (r: Section['rows'][number]): number => lines(r).length * 11 + (r.note ? 17 : 9);
  newPage();

  // whose prices these are, on the first page
  for (const a of sheet.about) {
    const font = a.bold ? semi : light;
    for (const l of wrap(a.text, font, a.size, RIGHT - LEFT)) {
      if (y > BOTTOM) newPage();
      put(l, LEFT, a.size, font, a.muted ? MUTED : INK); y += a.size + 5;
    }
  }
  if (sheet.about.length) y += 12;

  for (const s of sheet.sections) {
    // a heading is never left alone at the foot of a page
    if (y + 34 + (s.rows[0] ? rowHeight(s.rows[0]) : 14) > BOTTOM) newPage();
    heading(s, false);
    if (!s.rows.length) { put(s.empty, LEFT, 9, light, MUTED); y += 14; }
    for (const r of s.rows) {
      if (y + rowHeight(r) > BOTTOM) { newPage(); heading(s, true); }
      const [first, second, third, fourth] = r.cells;
      right(first, COL.cost, 9); right(second, COL.sell, 9); right(third, COL.adjustment, 9); right(fourth, COL.pays, 9, semi);
      for (const l of lines(r)) { put(l, LEFT, 9); y += 11; }
      if (r.note) put(r.note, LEFT, 7, light, MUTED);
      const under = r.note ? 0 : -8;   // without the smaller line the row is that much shorter
      rule(y + 5 + under); y += 17 + under;
    }
    y += 14;
  }

  doc.getPages().forEach((p, i, all) => {
    const t = `Page ${i + 1} of ${all.length}`;
    p.drawText(t, { x: RIGHT - light.widthOfTextAtSize(t, 7), y: 22, size: 7, font: light, color: MUTED });
  });
  return doc.save();
}

/** The default costing model: each group and its charges in the order set on the Costing tab. */
export function defaultCostingPdf(setup: PdfSetup, generated: Date, logoPng?: Uint8Array): Promise<Uint8Array> {
  return render({ docTitle: `Default costing model - ${ukDay(generated)}`, title: 'Default costing model', about: [], sections: chargeSections(setup.groups) }, generated, logoPng);
}

/** One customer's price list, with the outer envelope prices and postage adjustments that go with it. */
export function priceListPdf(list: PdfPriceList, generated: Date, logoPng?: Uint8Array): Promise<Uint8Array> {
  const day = (iso: string): string => iso.split('-').reverse().join('/');
  const applies = list.validFrom === null ? 'Draft: no dates yet' : `Applies from ${day(list.validFrom)} ${list.validTo === null ? 'until replaced' : `to ${day(list.validTo)}`}`;
  const orDash = (v: number | null): string => (v === null ? '-' : money(v));
  return render({
    docTitle: `${list.customer.name} - ${list.name}`, title: 'Customer price list',
    about: [
      { text: `${list.customer.name} (${list.customer.code})`, size: 13, bold: true },
      { text: list.name, size: 10, bold: true },
      { text: list.isActive || list.validFrom === null ? applies : `${applies} · Switched off`, size: 8.5, muted: true },
      ...(list.comments ? list.comments.split('\n').map((text) => ({ text, size: 8.5 })) : []),
    ],
    sections: [
      ...chargeSections(list.groups),
      { name: 'Outer envelopes', first: 'Envelope', heads: priceHeads('Sell price (£)'), empty: 'No envelope prices',
        rows: list.envelopes.map((e) => ({ label: e.chargeable ? e.label : `${e.label} (not chargeable)`, cells: [money(e.cost), money(e.sellPrice), money(e.adjustment), money(e.chargeable ? e.sellPrice + e.adjustment : 0)] })) },
      { name: 'Postage', first: 'Postal rate', heads: priceHeads('Suggested (£)'), empty: 'No postal rates',
        rows: list.postage.map((p) => ({ label: p.label, cells: [orDash(p.cost), orDash(p.sellPrice), money(p.adjustment), orDash(p.sellPrice === null ? null : p.sellPrice + p.adjustment)] })) },
    ],
  }, generated, logoPng);
}

/** The postal rates of Settings: a block for each provider's service, with a line for each weight band and the dates its price applies. */
export interface PdfPostal {
  includesEnded: boolean;
  providers: { name: string; services: { name: string; formatName: string; rates: { minWeightG: number; maxWeightG: number; validFrom: string; validTo: string | null; cost: number | null; sellPrice: number | null; status: 'current' | 'planned' | 'ended' }[] }[] }[];
}
export function postalRatesPdf(postal: PdfPostal, generated: Date, logoPng?: Uint8Array): Promise<Uint8Array> {
  const day = (iso: string): string => iso.split('-').reverse().join('/');
  // as on the screen: at least two decimal places, up to four
  const price = (v: number | null): string => (v === null ? '-' : v.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false }));
  const note = { current: undefined, planned: 'Starts later', ended: 'Ended' } as const;
  return render({
    docTitle: `Postal rates - ${ukDay(generated)}`, title: 'Postal rates',
    about: [{ text: postal.includesEnded ? 'All prices, including those that have ended.' : 'Prices in force and those that start later.', size: 8.5, muted: true }],
    sections: postal.providers.flatMap((p) => p.services.map((s) => {
      const rates = s.rates.filter((r) => postal.includesEnded || r.status !== 'ended');
      return {
        name: `${p.name} - ${s.name} (${s.formatName})`, first: 'Weights', heads: ['First day', 'Last day', 'Cost (£)', 'Sell price (£)'],
        empty: s.rates.length ? 'All prices have ended' : 'No prices yet',
        rows: rates.map((r) => ({
          label: r.minWeightG <= 1 ? `up to ${r.maxWeightG}g` : `${r.minWeightG}-${r.maxWeightG}g`, note: note[r.status],
          cells: [day(r.validFrom), r.validTo === null ? 'until replaced' : day(r.validTo), price(r.cost), price(r.sellPrice)],
        })),
      } satisfies Section;
    })),
  }, generated, logoPng);
}
