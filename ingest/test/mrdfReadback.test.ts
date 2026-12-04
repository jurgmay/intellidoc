import { describe, expect, it } from 'vitest';
import { decodeAnsi, inserterTimestamp, OUTPUT_MIN_LENGTH, OUTPUT_SLICES, parseOutput, parseSelect, SELECT_SLICES } from '../src/mrdf/readback.js';

/** A record laid out the way the inserter writes it: each field at its start, the rest spaces (a real Output record is 647 characters, a Select record 626). */
const make = (slices: { name: string; start: number; width: number }[], values: Record<string, string>, length: number): string => {
  const chars = ' '.repeat(length).split('');
  for (const s of slices) { const v = (values[s.name] ?? '').padEnd(s.width).slice(0, s.width); chars.splice(s.start, s.width, ...v); }
  return chars.join('');
};
const out = (piece: number, over: Record<string, string> = {}): string => make(OUTPUT_SLICES, {
  JobID: '0000082314', PieceID: String(piece).padStart(6, '0'), AccountIdentifier: 'FEXCO', Feeds: '001'.padEnd(44, '0'), Weights: '0.00 0.00 0.000', MachineID: 'Rival01', OperatorID: 'A.PECKS',
  MailpieceStatus: 'Good', Disposition: '5', DispositionText: 'Completed', CauseBin: '0000', CauseBinText: 'Ok', StatusSource: 'Mailpiece Manager', ExitLocation: 'Stacker',
  Timestamp: '11/26/2026 09:00:14', Mode: 'AC5_2D_FB_SI_HYBRID', ...over }, 647);
const sel = (piece: number): string => make(SELECT_SLICES, {
  JobID: '0000082314', PieceID: String(piece).padStart(6, '0'), AccountIdentifier: 'FEXCO', MailpieceStatus: 'Bad', Disposition: '7', DispositionText: 'ManuallyRejected', CauseBin: '4692',
  CauseBinText: '[4692] Manually Reje', MRDFName: '0000082314' }, 626);

describe('Output file', () => {
  it('reads each record: batch, sequence, status, machine and time', () => {
    const r = parseOutput(`${out(1)}\n${out(255, { MailpieceStatus: 'Bad', Disposition: '7', DispositionText: 'ManuallyRejected', CauseBin: '4692' })}\n`);
    expect(r.problems).toEqual([]);
    expect(r.records).toHaveLength(2);
    expect(r.records[0]).toMatchObject({ batchCode: 82314, sequenceNumber: 1, accountIdentifier: 'FEXCO', machineId: 'Rival01', operatorId: 'A.PECKS', mailpieceStatus: 'Good', disposition: '5',
      dispositionText: 'Completed', causeBin: '0000', causeBinText: 'Ok', statusSource: 'Mailpiece Manager', exitLocation: 'Stacker', insertedAt: '2026-11-26T09:00:14', mode: 'AC5_2D_FB_SI_HYBRID' });
    expect(r.records[1]).toMatchObject({ sequenceNumber: 255, mailpieceStatus: 'Bad', dispositionText: 'ManuallyRejected', causeBin: '4692' });
  });
  it('lays the fields out where the real file has them', () => {
    const at = (n: string): number => OUTPUT_SLICES.find((s) => s.name === n)!.start;
    expect([at('MachineID'), at('MailpieceStatus'), at('Disposition'), at('DispositionText'), at('CauseBin'), at('StatusSource'), at('Timestamp'), at('Mode')]).toEqual([95, 115, 125, 126, 151, 175, 225, 244]);
  });
  it('accepts CRLF line ends, ignores blank lines, and reports a short or non-numeric line while reading the rest', () => {
    const r = parseOutput(`${out(1)}\r\n\r\nshort line\r\n${out(2, { PieceID: 'ABCDEF' })}\r\n${out(3)}`);
    expect(r.records.map((x) => x.sequenceNumber)).toEqual([1, 3]);
    expect(r.problems).toEqual([`Line 2: 10 characters, expected at least ${OUTPUT_MIN_LENGTH}.`, 'Line 3: the job and piece numbers are not numbers.']);
  });
  it('has no time for a date that is not one', () => {
    expect(parseOutput(out(1, { Timestamp: '13/45/2026 99:00:00' })).records[0]!.insertedAt).toBeNull();
    expect(inserterTimestamp('02/30/2026 10:00:00')).toBeNull();
    expect(inserterTimestamp('11/26/2026 09:00:14')).toBe('2026-11-26T09:00:14');
  });
});

describe('Select file', () => {
  it('reads the spoilt mailpieces', () => {
    const r = parseSelect(`${sel(255)}\n${sel(304)}\n\n`);
    expect(r.problems).toEqual([]);
    expect(r.records).toHaveLength(2);
    expect(r.records[1]).toMatchObject({ batchCode: 82314, sequenceNumber: 304, accountIdentifier: 'FEXCO', mailpieceStatus: 'Bad', disposition: '7', dispositionText: 'ManuallyRejected', causeBin: '4692',
      causeBinText: '[4692] Manually Reje', mrdfName: '0000082314' });
  });
  it('an empty file means nothing was spoilt', () => {
    for (const text of ['', '\r\n', '   \n']) expect(parseSelect(text)).toEqual({ records: [], problems: [] });
  });
});

describe('decodeAnsi', () => {
  it('reads Windows-1252 text', () => { expect(decodeAnsi(new Uint8Array([0x4a, 0xe9, 0x72]))).toBe('Jér'); });
});
