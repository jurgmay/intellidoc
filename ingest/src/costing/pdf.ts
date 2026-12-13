import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { DEFAULT_LOGO, poppins, safe } from '../runsheet/pdf.js';
import type { ChargeBasis, ChargeCondition } from './types.js';

/** What the PDF needs of the Costing page's list: the groups in order, each with its charges in order and their default prices. */
export interface PdfCharge { label: string; basis: ChargeBasis; appliesWhen: ChargeCondition; sellOnly: boolean; cost: number; sellPrice: number; adjustment: number }
export interface PdfSetup { groups: { name: string; charges: PdfCharge[] }[] }

const W = 595.28, H = 841.89, LEFT = 30, RIGHT = W - 30, BOTTOM = H - 40;
/** The right-hand edge of each money column; the charge's name has the room to their left. */
const COL = { cost: 330, sell: 400, adjustment: 474, pays: RIGHT };
const NAME_WIDTH = COL.cost - LEFT - 55;
const BLUE = rgb(52 / 255, 103 / 255, 177 / 255), RED = rgb(0.75, 0.15, 0.15);
const INK = rgb(0.1, 0.1, 0.12), MUTED = rgb(0.45, 0.45, 0.5), RULE = rgb(0.82, 0.84, 0.88);

// The same words as the Costing page.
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

/** Word wrap on measured width; a single word too long for the line is broken. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const fits = (s: string): boolean => font.widthOfTextAtSize(s, size) <= width;
  const out: string[] = [];
  let line = '';
  for (let word of safe(text).split(' ')) {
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

/** The default costing model as an A4 PDF: each group and its charges in the order set on the Costing page. Internal: it shows costs. */
export async function defaultCostingPdf(setup: PdfSetup, generated: Date, logoPng?: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`Default costing model - ${ukDay(generated)}`);
  doc.setProducer('IntelliDoc');
  const light = await doc.embedFont(await poppins(400), { subset: true });
  const semi = await doc.embedFont(await poppins(600), { subset: true });
  const logo = await doc.embedPng(logoPng ?? new Uint8Array(await readFile(DEFAULT_LOGO)));

  let page: PDFPage, y = 0;   // y is the distance of the next baseline from the top of the page
  const put = (t: string, x: number, size: number, font: PDFFont = light, color = INK): void => { page.drawText(safe(t), { x, y: H - y, size, font, color }); };
  const right = (t: string, xRight: number, size: number, font: PDFFont = light, color = INK): void => put(t, xRight - font.widthOfTextAtSize(safe(t), size), size, font, color);
  const rule = (at: number, color = RULE): void => { page.drawLine({ start: { x: LEFT, y: H - at }, end: { x: RIGHT, y: H - at }, thickness: 0.5, color }); };
  const newPage = (): void => {
    page = doc.addPage([W, H]);
    const h = 36;
    page.drawImage(logo, { x: LEFT - 1, y: H - 26 - h, width: (logo.width / logo.height) * h, height: h });
    y = 38; right('Default costing model', RIGHT, 13, semi, BLUE);
    y = 52; right(`Produced ${ukDay(generated)}`, RIGHT, 8.5, light, MUTED);
    y = 64; right('INTERNAL - shows costs. Do not send to customers.', RIGHT, 8, semi, RED);
    y = 98;
  };
  const heading = (name: string, continued: boolean): void => {
    put(name, LEFT, 11.5, semi, BLUE);
    if (continued) put('(continued)', LEFT + semi.widthOfTextAtSize(safe(name), 11.5) + 6, 8, light, MUTED);
    y += 16;
    put('Charge', LEFT, 8, semi);
    right('Cost (£)', COL.cost, 8, semi); right('Sell price (£)', COL.sell, 8, semi); right('Adjustment (£)', COL.adjustment, 8, semi); right('Customer pays (£)', COL.pays, 8, semi);
    rule(y + 5, INK); y += 18;
  };
  const lines = (c: PdfCharge): string[] => wrap(c.label, light, 9, NAME_WIDTH);
  const rowHeight = (c: PdfCharge): number => lines(c).length * 11 + 17;
  newPage();

  for (const g of setup.groups) {
    // a heading is never left alone at the foot of a page
    if (y + 34 + (g.charges[0] ? rowHeight(g.charges[0]) : 14) > BOTTOM) newPage();
    heading(g.name, false);
    if (!g.charges.length) { put('No charges', LEFT, 9, light, MUTED); y += 14; }
    for (const c of g.charges) {
      if (y + rowHeight(c) > BOTTOM) { newPage(); heading(g.name, true); }
      right(c.sellOnly ? '-' : money(c.cost), COL.cost, 9);
      right(money(c.sellPrice), COL.sell, 9);
      right(c.sellOnly ? '-' : money(c.adjustment), COL.adjustment, 9);
      right(money(c.sellPrice + (c.sellOnly ? 0 : c.adjustment)), COL.pays, 9, semi);
      for (const l of lines(c)) { put(l, LEFT, 9); y += 11; }
      put(`${BASIS[c.basis]} · ${CONDITION[c.appliesWhen]}`, LEFT, 7, light, MUTED);
      rule(y + 5); y += 17;
    }
    y += 14;
  }

  doc.getPages().forEach((p, i, all) => {
    const t = `Page ${i + 1} of ${all.length}`;
    p.drawText(t, { x: RIGHT - light.widthOfTextAtSize(t, 7), y: 22, size: 7, font: light, color: MUTED });
  });
  return doc.save();
}
