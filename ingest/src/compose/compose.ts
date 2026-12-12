import { PDFDocument, PDFName, PDFString, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { sourcePagesToGrey, type BatchPlan, type PlannedPage, type PlannedSegment, type SourcePageRef } from './plan.js';
import { SourceSet } from './sources.js';
import { addBookmarks, addMarksLayer, dataMatrixText, DEFAULT_PAGE_MM, drawMarks, drawMrdfMarks, loadOcrbFont, MM, sequenceText, type MarkSettings, type PageSize } from './marks.js';
import { mailpiecePages, mrdfPageCodes } from './mrdf.js';
import type { GreyConverter } from './grey.js';

export interface ComposeInput {
  batchCode: number;
  /** The customer's PDF for the whole job; for a job supplied as chunks, the SourceSet that reads each chunk's PDF as it is needed. */
  source: Uint8Array | SourceSet;
  /** The batch's run sheet. Its page count must match plan.runSheetPages (an odd run sheet is followed by a blank page). */
  runSheet: Uint8Array | null;
  plan: BatchPlan;
  marks: MarkSettings;
  /** Size of a blank page that has no page before it to copy from. Default A4 (the setting on the Settings page). */
  pageSize?: PageSize;
  /** Needed only when a page that is in colour has to be printed mono. */
  grey: GreyConverter | null;
  /** The file name of a segment, given its number and how many segments the batch has. */
  fileName: (segmentNumber: number, segmentCount: number) => string;
  /** PDF keywords, e.g. imposition:SRA4. */
  keywords?: string[];
  /** The customer uses MRDF: every sheet front also carries the MRDF Data Matrix and OCR code (needs marks.mrdf). */
  mrdf?: boolean;
  /** Told after each print file is built (how many of how many). */
  onFile?: (done: number, total: number) => void;
  /**
   * How far through this batch (0 to 1) and what it is doing, called often enough that a bar driven by it keeps moving: reading the PDF's colour (0 to 0.2),
   * converting colour pages to grey (to 0.3), building the files (to 1), each by its own steps. The caller may thin the calls out.
   */
  onProgress?: (fraction: number, detail: string) => void;
}

export interface ComposedFile {
  segmentNumber: number; fileName: string; bytes: Uint8Array; pageCount: number;
  mailpieceCount: number; firstSequence: number | null; lastSequence: number | null;
}

type Box = { x: number; y: number; width: number; height: number };

const refKey = (chunk: number | null, page: number): string => `${chunk ?? 0}:${page}`;

/** Source pages that are in colour and have to be greyed: blank and already-mono pages are left alone. The sources are read one at a time. */
export async function colourPagesToGrey(sources: SourceSet, plan: BatchPlan, onProgress?: (fraction: number, detail: string) => void): Promise<SourcePageRef[]> {
  const wanted = sourcePagesToGrey(plan);
  if (!wanted.length) return [];
  const chunks = [...new Set(wanted.map((w) => w.chunk))];
  const out: SourcePageRef[] = [];
  for (const [i, chunk] of chunks.entries()) {
    const ink = await sources.ink(chunk, (d, t) => onProgress?.((i + d / Math.max(1, t)) / chunks.length,
      `Inspecting ${chunks.length > 1 ? `PDF ${i + 1} of ${chunks.length}, ` : ''}page ${d.toLocaleString('en-GB')} of ${t.toLocaleString('en-GB')}.`));
    for (const w of wanted) if (w.chunk === chunk && ink[w.page - 1] === 'colour') out.push(w);
  }
  return out;
}

export async function composeBatch(input: ComposeInput): Promise<ComposedFile[]> {
  const sources = input.source instanceof SourceSet ? input.source : SourceSet.of(input.source);
  const runDoc = input.runSheet ? await PDFDocument.load(input.runSheet) : null;
  const runPages = input.plan.segments[0]?.pages.filter((p) => p.kind === 'run-sheet').length ?? 0;
  if (runPages > 0 && !runDoc) throw new Error('The plan reserves pages for a run sheet but none was given');
  if (runDoc && runDoc.getPageCount() + (runDoc.getPageCount() % 2) !== runPages) throw new Error(`The run sheet has ${runDoc.getPageCount()} pages but the plan reserved ${runPages}`);

  // Greyscale: one conversion for the whole batch
  const say = input.onProgress ?? (() => undefined);
  say(0, 'Reading the PDF.');
  const toGrey = await colourPagesToGrey(sources, input.plan, (f, what) => say(0.2 * f, what));
  say(0.2, 'Inspected the pages.');
  let greyDoc: PDFDocument | null = null;
  const greyIndex = new Map<string, number>();
  if (toGrey.length) {
    if (!input.grey) throw new Error(`${toGrey.length} colour pages must be printed mono but no greyscale converter is available (install Ghostscript)`);
    const tmp = await PDFDocument.create();
    const byChunk = new Map<number | null, SourcePageRef[]>();
    for (const r of toGrey) (byChunk.get(r.chunk) ?? byChunk.set(r.chunk, []).get(r.chunk)!).push(r);
    let n = 0;
    for (const [chunk, refs] of byChunk) {
      const doc = await sources.doc(chunk);
      (await tmp.copyPages(doc, refs.map((r) => r.page - 1))).forEach((pg, i) => { tmp.addPage(pg); greyIndex.set(refKey(chunk, refs[i]!.page), n++); });
    }
    say(0.2, `Converting ${toGrey.length.toLocaleString('en-GB')} colour pages to mono.`);
    greyDoc = await PDFDocument.load(await input.grey.convert(await tmp.save()));
  }
  say(0.3, 'Composing the files.');

  const font = await loadOcrbFont();
  const files: ComposedFile[] = [];
  // The files are most of the work and each is as big as its mailpieces: share 0.3 to 1 out in proportion to them.
  const totalPieces = Math.max(1, input.plan.segments.reduce((t, s) => t + s.mailpieces.length, 0));
  let piecesDone = 0;
  for (const seg of input.plan.segments) {
    const from = 0.3 + 0.7 * (piecesDone / totalPieces), span = 0.7 * (seg.mailpieces.length / totalPieces);
    files.push(await composeSegment(input, seg, { sources, runDoc, greyDoc, greyIndex, font, progress: (f, what) => say(from + span * f, what.replace('{file}', `file ${files.length + 1} of ${input.plan.segments.length}`)) }));
    piecesDone += seg.mailpieces.length;
    say(0.3 + 0.7 * (piecesDone / totalPieces), `Built file ${files.length} of ${input.plan.segments.length}.`);
    input.onFile?.(files.length, input.plan.segments.length);
  }
  return files;
}

async function composeSegment(input: ComposeInput, seg: PlannedSegment,
  ctx: { sources: SourceSet; runDoc: PDFDocument | null; greyDoc: PDFDocument | null; greyIndex: Map<string, number>; font: Uint8Array; progress?: (fraction: number, what: string) => void }): Promise<ComposedFile> {
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  const fileName = input.fileName(seg.segmentNumber, input.plan.segments.length);

  // Copy what this segment needs in as few calls as possible, then place it in order. A source PDF (a chunk) is read, copied from and let go in turn.
  const fromSrc = new Map<number, number[]>(), fromGrey: number[] = [], fromRun: number[] = [];
  let runIdx = 0;
  const where = seg.pages.map((p) => {
    if (p.kind === 'blank') return null;
    if (p.kind === 'run-sheet') return runIdx < (ctx.runDoc?.getPageCount() ?? 0) ? { from: 'run' as const, at: fromRun.push(runIdx++) - 1 } : null;
    const ck = p.sourceChunk ?? 0;
    const g = ctx.greyIndex.get(refKey(ck, p.sourcePage!));
    if (p.mono && g !== undefined) return { from: 'grey' as const, at: fromGrey.push(g) - 1 };
    const list = fromSrc.get(ck) ?? fromSrc.set(ck, []).get(ck)!;
    return { from: 'src' as const, chunk: ck, at: list.push(p.sourcePage! - 1) - 1 };
  });
  const step = ctx.progress ?? (() => undefined);
  step(0, 'Copying pages for {file}.');
  // The trim box of a page that carries marks is the SOURCE page's, whether the page is copied from the source or from the greyed copy
  const needsTrim = (p: PlannedPage): boolean => p.kind === 'source' && (p.mailpieceStart !== undefined || input.mrdf === true);
  const chunkKeys = new Set(seg.pages.filter((p) => p.kind === 'source').map((p) => p.sourceChunk ?? 0));
  const srcPages = new Map<number, PDFPage[]>();
  const trims = new Map<string, Box>();
  for (const ck of chunkKeys) {
    const doc = await ctx.sources.doc(ck === 0 ? null : ck);
    const idx = fromSrc.get(ck);
    if (idx?.length) srcPages.set(ck, await out.copyPages(doc, idx));
    for (const p of seg.pages) if (needsTrim(p) && (p.sourceChunk ?? 0) === ck) trims.set(refKey(ck, p.sourcePage!), doc.getPage(p.sourcePage! - 1).getTrimBox());
  }
  const greyPages = fromGrey.length ? await out.copyPages(ctx.greyDoc!, fromGrey) : [];
  const runPages = fromRun.length ? await out.copyPages(ctx.runDoc!, fromRun) : [];

  step(0.4, 'Placing pages in {file}.');
  const placed: PDFPage[] = [];
  const pageSize = input.pageSize ?? DEFAULT_PAGE_MM;
  let last: [number, number] = [pageSize.widthMm * MM, pageSize.heightMm * MM];
  seg.pages.forEach((_, i) => {
    const w = where[i];
    let page: PDFPage;
    if (!w) page = out.addPage(last);
    else { page = out.addPage(w.from === 'src' ? srcPages.get(w.chunk)![w.at]! : w.from === 'grey' ? greyPages[w.at]! : runPages[w.at]!); }
    last = [page.getWidth(), page.getHeight()];
    placed.push(page);
  });

  // Control marks and bookmarks
  const ocg = addMarksLayer(out);
  const ocrb = await out.embedFont(ctx.font, { subset: true });
  const bookmarks: { title: string; pageIndex: number }[] = [];
  let lastYield = Date.now();
  for (const [i, p] of seg.pages.entries()) {
    // A file can be thousands of pages of synchronous drawing: report and let the program breathe about every 200 ms.
    if (Date.now() - lastYield > 200) { step(0.5 + 0.4 * (i / seg.pages.length), 'Adding control marks to {file}.'); await new Promise((r) => setImmediate(r)); lastYield = Date.now(); }
    if (!p.mailpieceStart) continue;
    const seq = p.mailpieceStart.sequenceNumber;
    const matrix = dataMatrixText(input.batchCode, seq);
    const trim: Box = trims.get(refKey(p.sourceChunk ?? null, p.sourcePage!))!;
    drawMarks(placed[i]!, ocg, ocrb, input.marks, { sequence: sequenceText(input.batchCode, seq), matrix }, trim, p.mono ? 'black' : 'red');
    bookmarks.push({ title: matrix.slice(0, 11), pageIndex: i });
  }
  addBookmarks(out, bookmarks);

  // MRDF codes on the front of every sheet. Packs are padded to whole sheets, so a mailpiece starts on a front and its odd pages are all source pages.
  if (input.mrdf) {
    if (!input.marks.mrdf) throw new Error('MRDF is on but the MRDF mark positions are not set');
    const pages = mailpiecePages(input.plan);
    let seq = 0, first = 0;
    seg.pages.forEach((p, i) => {
      if (p.mailpieceStart) { seq = p.mailpieceStart.sequenceNumber; first = i; }
      if (p.kind !== 'source' || seq === 0) return;
      const inPiece = i - first + 1;
      if (inPiece % 2 === 0) return;
      drawMrdfMarks(placed[i]!, ocg, ocrb, input.marks.mrdf!, mrdfPageCodes(input.batchCode, seq, inPiece, pages.get(seq)!), trims.get(refKey(p.sourceChunk ?? null, p.sourcePage!))!);
    });
  }

  // Metadata: PDF/X-4, not trapped, title = file name
  out.setTitle(fileName); out.setProducer('IntelliDoc'); out.setCreator('IntelliDoc');
  if (input.keywords?.length) out.setKeywords(input.keywords);
  const info = (out as unknown as { getInfoDict(): { set(k: PDFName, v: PDFString | PDFName): void } }).getInfoDict(); // private in the typings, public at run time
  info.set(PDFName.of('GTS_PDFXVersion'), PDFString.of('PDF/X-4'));
  info.set(PDFName.of('Trapped'), PDFName.of('False'));

  step(0.9, 'Saving {file}.');
  const bytes = await out.save({ useObjectStreams: false });
  return {
    segmentNumber: seg.segmentNumber, fileName, bytes, pageCount: seg.pages.length, mailpieceCount: seg.mailpieces.length,
    firstSequence: seg.mailpieces[0]?.sequenceNumber ?? null, lastSequence: seg.mailpieces[seg.mailpieces.length - 1]?.sequenceNumber ?? null,
  };
}
