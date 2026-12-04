import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { archiveFileName, PrintFileCutter } from '../src/archive/items.js';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'archive-cut-'));
  const d = await PDFDocument.create();
  for (let i = 1; i <= 6; i++) d.addPage([200 + i, 300]);   // each page has its own width, so a cut can be checked by it
  await writeFile(join(dir, 'print.pdf'), await d.save());
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe('PrintFileCutter', () => {
  it('cuts the pages of a mailpiece, in order, into a PDF of its own', async () => {
    const cutter = new PrintFileCutter(dir);
    const pdf = await PDFDocument.load(await cutter.cut({ fileName: 'print.pdf', firstPage: 3, lastPage: 5 }));
    expect(pdf.getPages().map((p) => p.getWidth())).toEqual([203, 204, 205]);
    const one = await PDFDocument.load(await cutter.cut({ fileName: 'print.pdf', firstPage: 6, lastPage: 6 }));
    expect(one.getPageCount()).toBe(1);
  });
  it('says what is wrong when the file is missing or the pages are not in it', async () => {
    const cutter = new PrintFileCutter(dir);
    await expect(cutter.cut({ fileName: 'gone.pdf', firstPage: 1, lastPage: 2 })).rejects.toThrow(/"gone\.pdf" is not in/);
    await expect(cutter.cut({ fileName: 'print.pdf', firstPage: 5, lastPage: 7 })).rejects.toThrow(/Pages 5 to 7 are not in "print\.pdf", which has 6 pages/);
    await expect(cutter.cut({ fileName: 'print.pdf', firstPage: 0, lastPage: 1 })).rejects.toThrow(/Pages 0 to 1/);
  });
});

describe('archiveFileName', () => {
  it('is the mailpiece ID: <batch code>-<sequence number, 6 digits>.pdf', () => expect(archiveFileName({ batchCode: 82314, sequenceNumber: 42 })).toBe('82314-000042.pdf'));
});
