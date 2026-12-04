/**
 * MRDF read-back: the files the Bluecrest inserter writes for a batch. Fixed-width text, ANSI (Windows-1252), one record per line.
 * Output (.out, 647 characters a record) lists the status of every mailpiece; Select (.sel, 626 characters) lists the spoilt ones. Both start with
 * JobID (10, the batch code), PieceID (6, the sequence number) and AccountIdentifier (20), like the Input record we write.
 * The widths were worked out from the FileMaker fields (MRDF_OutputRecords, MRDF_SelectRecords) and checked against a real batch. Fields after the ones read here
 * (feeder scans, reprint and user fields) are not used. Pure: no database, no files.
 */
export interface MrdfSlice { name: string; start: number; width: number }
const slices = (defs: [string, number][], start = 0): MrdfSlice[] => defs.map(([name, width]) => { const s = { name, start, width }; start += width; return s; });

export const OUTPUT_SLICES: MrdfSlice[] = slices([
  ['JobID', 10], ['PieceID', 6], ['AccountIdentifier', 20], ['Feeds', 44], ['Weights', 15], ['MachineID', 10], ['OperatorID', 10], ['MailpieceStatus', 10], ['Disposition', 1],
  ['DispositionText', 25], ['CauseBin', 4], ['CauseBinText', 20], ['StatusSource', 25], ['ExitLocation', 25], ['Timestamp', 19], ['Mode', 20],
]);
export const SELECT_SLICES: MrdfSlice[] = slices([
  ['JobID', 10], ['PieceID', 6], ['AccountIdentifier', 20], ['MailpieceStatus', 10], ['Disposition', 1], ['DispositionText', 25], ['CauseBin', 4], ['CauseBinText', 20],
  ['ReprintIndex', 20], ['MRDFName', 15],
]);
export const OUTPUT_MIN_LENGTH = 264;
export const SELECT_MIN_LENGTH = 131;

export interface MrdfRecordBase {
  batchCode: number; sequenceNumber: number; accountIdentifier: string; mailpieceStatus: string; disposition: string; dispositionText: string; causeBin: string; causeBinText: string;
}
export interface MrdfOutputRecord extends MrdfRecordBase { machineId: string; operatorId: string; statusSource: string; exitLocation: string; insertedAt: string | null; mode: string }
export interface MrdfSelectRecord extends MrdfRecordBase { reprintIndex: string; mrdfName: string }
export interface MrdfRead<T> { records: T[]; problems: string[] }

/** Ordinary text of a Windows-1252 file (Node's latin1 differs only in 0x80-0x9F, which these files do not use for anything read here). */
export const decodeAnsi = (bytes: Uint8Array): string => new TextDecoder('windows-1252').decode(bytes);

function cut(line: string, defs: MrdfSlice[]): Record<string, string> {
  return Object.fromEntries(defs.map((d) => [d.name, line.slice(d.start, d.start + d.width).trim()]));
}
/** mm/dd/yyyy hh:mm:ss (the inserter's form) as ISO yyyy-mm-ddThh:mm:ss, or null when it is not a date. */
export function inserterTimestamp(text: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const [, mo, d, y, h, mi, s] = m;
  const date = new Date(Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s!));
  return date.getUTCMonth() === +mo! - 1 && date.getUTCDate() === +d! ? `${y}-${mo}-${d}T${h}:${mi}:${s}` : null;
}

function base(c: Record<string, string>, line: number, problems: string[]): MrdfRecordBase | null {
  const batchCode = /^\d{1,10}$/.test(c.JobID!) ? Number(c.JobID) : NaN, sequenceNumber = /^\d{1,6}$/.test(c.PieceID!) ? Number(c.PieceID) : NaN;
  if (!Number.isInteger(batchCode) || !Number.isInteger(sequenceNumber) || sequenceNumber < 1) { problems.push(`Line ${line}: the job and piece numbers are not numbers.`); return null; }
  return { batchCode, sequenceNumber, accountIdentifier: c.AccountIdentifier!, mailpieceStatus: c.MailpieceStatus!, disposition: c.Disposition!, dispositionText: c.DispositionText!, causeBin: c.CauseBin!, causeBinText: c.CauseBinText! };
}
function lines(text: string): string[] { return text.split(/\r?\n/).filter((l) => l.trim() !== ''); }

/** Reads an Output file. A short or unreadable line is reported and skipped; the rest are still read. */
export function parseOutput(text: string): MrdfRead<MrdfOutputRecord> {
  const records: MrdfOutputRecord[] = [], problems: string[] = [];
  lines(text).forEach((line, i) => {
    if (line.length < OUTPUT_MIN_LENGTH) { problems.push(`Line ${i + 1}: ${line.length} characters, expected at least ${OUTPUT_MIN_LENGTH}.`); return; }
    const c = cut(line, OUTPUT_SLICES), b = base(c, i + 1, problems);
    if (b) records.push({ ...b, machineId: c.MachineID!, operatorId: c.OperatorID!, statusSource: c.StatusSource!, exitLocation: c.ExitLocation!, insertedAt: inserterTimestamp(c.Timestamp!), mode: c.Mode! });
  });
  return { records, problems };
}
/** Reads a Select file. An empty file has no records and no problems: nothing was spoilt. */
export function parseSelect(text: string): MrdfRead<MrdfSelectRecord> {
  const records: MrdfSelectRecord[] = [], problems: string[] = [];
  lines(text).forEach((line, i) => {
    if (line.length < SELECT_MIN_LENGTH) { problems.push(`Line ${i + 1}: ${line.length} characters, expected at least ${SELECT_MIN_LENGTH}.`); return; }
    const c = cut(line, SELECT_SLICES), b = base(c, i + 1, problems);
    if (b) records.push({ ...b, reprintIndex: c.ReprintIndex!, mrdfName: c.MRDFName! });
  });
  return { records, problems };
}
