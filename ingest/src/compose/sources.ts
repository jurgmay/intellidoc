import { PDFDocument } from 'pdf-lib';
import { analysePageInk, type PageInk } from '../pdfInk.js';

/**
 * The customer's PDF(s) for a job, as the composer reads them. A job with one PDF has one source; a job supplied as chunks has one per chunk, named by the chunk's id
 * (`null` is the job's only PDF). Only a few are held in memory at a time: documents are kept most-recently-used first up to `maxBytes` of file, and the oldest are let go,
 * so a job whose PDFs add up to more than the memory the program can use is still made, by reading the chunks again when they are needed.
 * The colour of each source's pages is worked out once and kept (it is small).
 */
export class SourceSet {
  private readonly docs = new Map<number, { doc: PDFDocument; bytes: number }>();
  private readonly inks = new Map<number, PageInk[]>();
  private held = 0;

  constructor(private readonly read: (chunk: number | null) => Promise<Uint8Array>, private readonly maxBytes = 512 * 1024 * 1024) {}

  /** A job with one PDF, already read. */
  static of(bytes: Uint8Array): SourceSet { return new SourceSet(async () => bytes, Number.POSITIVE_INFINITY); }

  /** The source as a document to copy pages from (1 page = index 0). Do not keep it: a later call may let it go. */
  async doc(chunk: number | null): Promise<PDFDocument> {
    const key = chunk ?? 0;
    const hit = this.docs.get(key);
    if (hit) { this.docs.delete(key); this.docs.set(key, hit); return hit.doc; }   // most recently used goes last
    const bytes = await this.read(chunk);
    const doc = await PDFDocument.load(bytes);
    this.held += bytes.length;
    this.docs.set(key, { doc, bytes: bytes.length });
    for (const [k, v] of this.docs) {
      if (this.held <= this.maxBytes || k === key) break;   // never let go of the one just asked for
      this.docs.delete(k); this.held -= v.bytes;
    }
    return doc;
  }

  /** What each page of the source carries (blank, mono or colour), read once. */
  async ink(chunk: number | null, onProgress?: (done: number, total: number) => void): Promise<PageInk[]> {
    const key = chunk ?? 0;
    const hit = this.inks.get(key);
    if (hit) { onProgress?.(hit.length, hit.length); return hit; }
    const ink = await analysePageInk(await this.read(chunk), onProgress);
    this.inks.set(key, ink);
    return ink;
  }
}
