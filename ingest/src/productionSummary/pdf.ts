import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { DEFAULT_LOGO, poppins, safe } from '../runsheet/pdf.js';
import { ukDateText, type ProductionSummary } from './data.js';

const W = 595.28, H = 841.89;
const LEFT = 25, RIGHT = W - 27;
/** Columns, from the left edge: batch code, enclosing, postal provider, format, service; the mailpiece count is right-aligned at RIGHT. */
const COL = { code: LEFT, enclosing: LEFT + 64, provider: LEFT + 120, format: LEFT + 256, service: LEFT + 360 };
const BLUE = rgb(52 / 255, 103 / 255, 177 / 255);
const TEAL = rgb(41 / 255, 160 / 255, 176 / 255);
const PALE = rgb(110 / 255, 150 / 255, 200 / 255);
const INK = rgb(0.1, 0.1, 0.12), MUTED = rgb(0.45, 0.45, 0.5);
/** Distances down the page, in points. */
const FIRST_HEADING = 115, BOTTOM = 800, ROW = 20, BRAND_LINE = 16, AFTER_NAME = 26, AFTER_BRAND = 22, BEFORE_HEADING = 24.5;

/**
 * The production summary as an A4 PDF laid out like the FileMaker report: the logo and title at the top of every page, then a heading for each customer (and its brand underneath)
 * with a line for each batch. Poppins is embedded.
 */
export async function renderProductionSummary(s: ProductionSummary, logoPng?: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`Production Summary - ${ukDateText(s.mailingDate)}`);
  doc.setProducer('IntelliDoc');
  const light = await doc.embedFont(await poppins(400), { subset: true });
  const semi = await doc.embedFont(await poppins(600), { subset: true });
  const logo = await doc.embedPng(logoPng ?? new Uint8Array(await readFile(DEFAULT_LOGO)));

  let page: PDFPage, y = 0;   // y is the distance of the next baseline from the top of the page
  const put = (t: string, x: number, size: number, font: PDFFont, color = INK): void => { page.drawText(safe(t), { x, y: H - y, size, font, color }); };
  const putRight = (t: string, xRight: number, size: number, font: PDFFont, color = INK): void => { const v = safe(t); page.drawText(v, { x: xRight - font.widthOfTextAtSize(v, size), y: H - y, size, font, color }); };
  const newPage = (): void => {
    page = doc.addPage([W, H]);
    const h = 41;
    page.drawImage(logo, { x: LEFT - 1, y: H - 27 - h, width: (logo.width / logo.height) * h, height: h });
    y = 35; putRight('Hybrid Mail', RIGHT, 13, semi, BLUE);
    y = 50.5; putRight('Production Summary', RIGHT, 13, semi, BLUE);
    y = 65; putRight(`Mailing date: ${ukDateText(s.mailingDate)}`, RIGHT, 8.5, light, PALE);
    y = FIRST_HEADING;
  };
  newPage();

  if (s.groups.length === 0) {
    put('No batches are due to be mailed on this date.', LEFT, 10, light, MUTED);
  }
  s.groups.forEach((g, gi) => {
    if (gi > 0) y += BEFORE_HEADING - ROW;   // the gap after the last row is a little more than a row
    const headBlock = (g.brand ? BRAND_LINE + AFTER_BRAND : AFTER_NAME);
    const heading = (continued: boolean): void => {
      put(g.customer, LEFT, 12, semi, BLUE);
      if (continued) { const w = semi.widthOfTextAtSize(safe(g.customer), 12); put('(continued)', LEFT + w + 6, 8, light, MUTED); }
      if (g.brand) { y += BRAND_LINE; put(g.brand, LEFT, 10, semi, TEAL); }
      y += g.brand ? AFTER_BRAND : AFTER_NAME;
    };
    if (y + headBlock + 4 > BOTTOM) newPage();   // a heading is never left alone at the foot of a page
    heading(false);
    g.rows.forEach((r) => {
      if (y > BOTTOM) { newPage(); heading(true); }
      put(String(r.batchCode), COL.code, 9, light); put(r.enclosing, COL.enclosing, 9, light);
      put(r.provider, COL.provider, 9, light); put(r.format, COL.format, 9, light); put(r.service, COL.service, 9, light);
      putRight(String(r.mailpieces), RIGHT, 9, light);
      y += ROW;
    });
  });
  if (s.groups.length > 0) {
    y += 8;
    if (y > BOTTOM) { newPage(); }
    page!.drawLine({ start: { x: LEFT, y: H - y + 14 }, end: { x: RIGHT, y: H - y + 14 }, thickness: 0.6, color: BLUE });
    put('Total', COL.code, 9, semi, BLUE);
    put(`${s.batches.toLocaleString('en-GB')} batch${s.batches === 1 ? '' : 'es'}`, COL.provider, 9, semi, BLUE);
    putRight(s.mailpieces.toLocaleString('en-GB'), RIGHT, 9, semi, BLUE);
  }
  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(`Page ${i + 1} of ${pages.length}`, { x: RIGHT - light.widthOfTextAtSize(`Page ${i + 1} of ${pages.length}`, 7.5), y: 22, size: 7.5, font: light, color: MUTED }));
  return doc.save();
}
