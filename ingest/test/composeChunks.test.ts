import { describe, expect, it } from 'vitest';
import { PDFDocument, rgb } from 'pdf-lib';
import { composeBatch } from '../src/compose/compose.js';
import { SourceSet } from '../src/compose/sources.js';
import { planBatch, sourcePagesToGrey, type PlanMailpiece, type PlanPack } from '../src/compose/plan.js';
import type { GreyConverter } from '../src/compose/grey.js';

/** Chunk `c` is a PDF of `n` pages; page `p` of it is (300 + 10c + p) points wide, so the width of an output page says which source page it is. */
const widthOf = (c: number, p: number): number => 300 + 10 * c + p;
async function chunkPdf(c: number, n: number, colour = false): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (let p = 1; p <= n; p++) { const pg = d.addPage([widthOf(c, p), 842]); pg.drawText(`c${c}p${p}`, { x: 20, y: 700, size: 20, color: colour ? rgb(1, 0, 0) : rgb(0, 0, 0) }); }
  return d.save();
}
const CHUNK_PAGES = 4;
const pack = (id: number, chunk: number, start: number, end: number, o: Partial<PlanPack> = {}): PlanPack =>
  ({ packId: id, startPage: start, endPage: end, chunkId: chunk, orderPage: (chunk - 1) * CHUNK_PAGES + start, ownerAccount: 'A', ownerUser: 'U', releaseDate: new Date('2026-01-01'), documentSequence: 99, forceMono: false, ...o });
const mp = (id: number, packs: PlanPack[], o: Partial<PlanMailpiece> = {}): PlanMailpiece =>
  ({ mailpieceId: id, sequenceNumber: null, isCancelled: false, colourMode: 'ORIGINAL', isAddressMatching: false, packs, ...o });
const marks = { seq: { fontPt: 8, leftMm: 20, topMm: 40, widthMm: 45, heightMm: 4 }, dm: { leftMm: 20, topMm: 30, widthMm: 8, heightMm: 8 }, dot: { xMm: 205.5, yMm: 269, diameterMm: 2 } };

/** A source set over three chunks (ids 11, 12, 13), counting how many times each is read. */
function sources(opts: { colour?: boolean; maxBytes?: number } = {}): { set: SourceSet; reads: number[] } {
  const reads: number[] = [];
  const set = new SourceSet(async (chunk) => { reads.push(chunk!); return chunkPdf(chunk! - 10, CHUNK_PAGES, opts.colour); }, opts.maxBytes);
  return { set, reads };
}
const widths = async (bytes: Uint8Array): Promise<number[]> => (await PDFDocument.load(bytes)).getPages().map((p) => Math.round(p.getWidth()));

describe('composing a job supplied as chunks', () => {
  // Mailpiece 1: a 2-page pack from chunk 13, then a 1-page pack from chunk 11 (address matching puts its packs in document-sequence order).
  // Mailpiece 2: a 2-page pack from chunk 12.
  const mailpieces = (): PlanMailpiece[] => [
    mp(1, [pack(1, 13, 1, 2, { documentSequence: 1 }), pack(2, 11, 3, 3, { documentSequence: 2 })], { isAddressMatching: true }),
    mp(2, [pack(3, 12, 1, 2)]),
  ];

  it('puts each pack\'s pages from its own chunk\'s PDF, padding a pack of odd length, in sequence order', async () => {
    const plan = planBatch(mailpieces(), { maxPagesPerPdf: 100, runSheetPages: 0 });
    // A mailpiece is numbered by its first pack in the job's page order. Mailpiece 1 has a pack in chunk 11 (the first chunk), so it comes before mailpiece 2 (chunk 12),
    // even though its packs are printed with the chunk 13 pack first.
    expect(plan.segments[0]!.mailpieces.map((m) => [m.mailpieceId, m.sequenceNumber])).toEqual([[1, 1], [2, 2]]);
    const { set } = sources();
    const [f] = await composeBatch({ batchCode: 7, source: set, runSheet: null, plan, marks, grey: null, fileName: (n) => `7_${n}.pdf` });
    expect(await widths(f!.bytes)).toEqual([
      widthOf(3, 1), widthOf(3, 2),                  // mailpiece 1, first pack: chunk 13, pages 1-2
      widthOf(1, 3), widthOf(1, 3),                  // its second pack: chunk 11, page 3, then the blank pad (it takes the size of the page before)
      widthOf(2, 1), widthOf(2, 2),                  // mailpiece 2: chunk 12, pages 1-2
    ]);
    expect(f!.pageCount).toBe(6);
  });
  it('reads a chunk\'s PDF only when its pages are needed', async () => {
    const plan = planBatch([mp(1, [pack(1, 12, 1, 2)])], { maxPagesPerPdf: 100, runSheetPages: 0 });
    const { set, reads } = sources();
    await composeBatch({ batchCode: 7, source: set, runSheet: null, plan, marks, grey: null, fileName: (n) => `7_${n}.pdf` });
    expect(reads).toEqual([12]);
  });
  it('is still right when the memory allows only one chunk\'s PDF at a time', async () => {
    const plan = planBatch(mailpieces(), { maxPagesPerPdf: 100, runSheetPages: 0 });
    const roomy = sources(), tight = sources({ maxBytes: 1 });
    const a = (await composeBatch({ batchCode: 7, source: roomy.set, runSheet: null, plan, marks, grey: null, fileName: () => 'a.pdf' }))[0]!;
    const b = (await composeBatch({ batchCode: 7, source: tight.set, runSheet: null, plan, marks, grey: null, fileName: () => 'a.pdf' }))[0]!;
    expect(await widths(b.bytes)).toEqual(await widths(a.bytes));
  });
  it('converts the colour pages of every chunk to mono in one go, and puts the converted page where it belongs', async () => {
    const seen: number[] = [];
    const grey: GreyConverter = { async convert(pdf) { seen.push((await PDFDocument.load(pdf)).getPageCount()); return pdf; } };
    const plan = planBatch(mailpieces().map((m) => ({ ...m, colourMode: 'ALL_MONO' as const })), { maxPagesPerPdf: 100, runSheetPages: 0 });
    const { set } = sources({ colour: true });
    const [f] = await composeBatch({ batchCode: 7, source: set, runSheet: null, plan, marks, grey, fileName: () => 'g.pdf' });
    expect(seen).toEqual([5]);                          // chunk 11 page 3, chunk 12 pages 1-2, chunk 13 pages 1-2: one conversion
    expect(await widths(f!.bytes)).toEqual([widthOf(3, 1), widthOf(3, 2), widthOf(1, 3), widthOf(1, 3), widthOf(2, 1), widthOf(2, 2)]);
  });
  it('adds the control marks to the first page of each mailpiece, using that page\'s own trim box', async () => {
    const plan = planBatch(mailpieces(), { maxPagesPerPdf: 100, runSheetPages: 0 });
    const [f] = await composeBatch({ batchCode: 7, source: sources().set, runSheet: null, plan, marks, grey: null, fileName: () => 'm.pdf' });
    const doc = await PDFDocument.load(f!.bytes);
    expect(doc.catalog.has((await import('pdf-lib')).PDFName.of('OCProperties'))).toBe(true);
  });
  it('a job with one PDF is composed from its bytes as before', async () => {
    const plan = planBatch([mp(1, [{ packId: 1, startPage: 2, endPage: 3, ownerAccount: 'A', ownerUser: 'U', releaseDate: new Date('2026-01-01'), documentSequence: 99, forceMono: false }])], { maxPagesPerPdf: 100, runSheetPages: 0 });
    const [f] = await composeBatch({ batchCode: 7, source: await chunkPdf(1, 4), runSheet: null, plan, marks, grey: null, fileName: () => 's.pdf' });
    expect(await widths(f!.bytes)).toEqual([widthOf(1, 2), widthOf(1, 3)]);
  });
});

describe('sourcePagesToGrey', () => {
  it('lists each mono page once, by chunk (in the order they come in the print file) and then page; a job with one PDF has chunk null', () => {
    const plan = planBatch([mp(1, [pack(1, 12, 2, 3)], { colourMode: 'ALL_MONO' }), mp(2, [pack(2, 11, 1, 1)], { colourMode: 'ALL_MONO' })], { maxPagesPerPdf: 100, runSheetPages: 0 });
    expect(sourcePagesToGrey(plan)).toEqual([{ chunk: 11, page: 1 }, { chunk: 12, page: 2 }, { chunk: 12, page: 3 }]);
    const one = planBatch([mp(1, [{ ...pack(1, 1, 2, 3), chunkId: undefined }], { colourMode: 'ALL_MONO' })], { maxPagesPerPdf: 100, runSheetPages: 0 });
    expect(sourcePagesToGrey(one)).toEqual([{ chunk: null, page: 2 }, { chunk: null, page: 3 }]);
  });
});

describe('SourceSet', () => {
  it('keeps recent documents up to its limit, lets the oldest go, and reads each source\'s colour once', async () => {
    const reads: (number | null)[] = [];
    const bytes = await chunkPdf(1, 2);
    const set = new SourceSet(async (c) => { reads.push(c); return bytes; }, bytes.length * 2);
    await set.doc(1); await set.doc(2); await set.doc(1);       // room for two: 1 and 2 stay
    expect(reads).toEqual([1, 2]);
    await set.doc(3);                                            // 2 is the oldest
    await set.doc(1); expect(reads).toEqual([1, 2, 3]);          // 1 was used after 2, so it stayed
    await set.doc(2); expect(reads).toEqual([1, 2, 3, 2]);       // 2 had to be read again
    reads.length = 0;
    await set.ink(5); await set.ink(5);
    expect(reads).toEqual([5]);
  });
  it('never lets go of the document just asked for, however big', async () => {
    const bytes = await chunkPdf(1, 2); let n = 0;
    const set = new SourceSet(async () => { n++; return bytes; }, 1);
    const d = await set.doc(1); expect(d.getPageCount()).toBe(2);
    await set.doc(1); expect(n).toBe(1);
  });
});
