import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { buildRunSheet, buildSpoilsRunSheet, sequenceList, spoilsFileName, type RunSheetInput } from '../src/runsheet/data.js';
import { renderRunSheet } from '../src/runsheet/pdf.js';

const input: RunSheetInput = {
  batchCode: 82314, brand: null, batchNumber: 3, batchTotal: 5, jobNumber: '77440', customerName: 'Fexco', submitted: new Date('2026-11-25T12:00:00Z'), paper: 'A4 White', isDuplex: true, colour: 'Mono',
  mailpieces: 2, pages: 6, department: 'machine enclosing', envelopeCode: 'WH1', envelopeDescription: 'C5 window', inserts: [], postalProvider: 'Royal Mail', postalServiceName: 'Second Class', serviceCode: null,
  postalFormat: 'Letter', weightBandsG: [100, 100], returnAddress: null,
};

describe('sequenceList', () => {
  it('lists the numbers, with a range for three or more in a row', () => {
    expect(sequenceList([304, 255])).toBe('255, 304');
    expect(sequenceList([10, 11])).toBe('10, 11');
    expect(sequenceList([10, 11, 12, 40])).toBe('10-12, 40');
    expect(sequenceList([5, 3, 4, 3, 9, 10, 11, 12])).toBe('3-5, 9-12');
    expect(sequenceList([])).toBe('');
  });
});

describe('spoils run sheet', () => {
  it('keeps the batch code and says it is a reprint, with the sequence numbers in the comments', () => {
    const d = buildSpoilsRunSheet(input, 2, [255, 304]);
    expect(d.batchCode).toBe('82314');
    expect(d.fileName).toBe('77440 - IntelliDoc - Fexco - 82314 - Spoils 2.pdf');
    expect(d.fileName).toBe(spoilsFileName(input, 2));
    expect(d.spoils).toEqual({ run: 2, comments: 'Reprint of spoilt mailpieces, sequence numbers: 255, 304' });
    expect(d.totalMailpieces).toBe(2);
  });
  it('an ordinary run sheet has no spoils note', () => { expect(buildRunSheet(input).spoils).toBeUndefined(); });
  it('renders, and says SPOILS in the PDF', async () => {
    const ordinary = await renderRunSheet(buildRunSheet(input));
    const spoils = await renderRunSheet(buildSpoilsRunSheet(input, 1, [255, 304]));
    expect((await PDFDocument.load(spoils)).getTitle()).toBe('Spoils run sheet 82314');
    expect((await PDFDocument.load(ordinary)).getTitle()).toBe('Run sheet 82314');
    expect(spoils.length).toBeGreaterThan(ordinary.length);   // the banner and the comments row
  });
});
