import { ValidationError } from '../errors.js';
import { normaliseAnonymous } from './rules.js';
import type { BankHolidayInput, FormatInput, InsertSizeInput, PaperInput } from './types.js';

type Body = Record<string, unknown> | null | undefined;
const done = (errs: Record<string, string>): void => { if (Object.keys(errs).length) throw new ValidationError(errs); };

function text(errs: Record<string, string>, v: unknown, key: string, label: string, max: number, required: boolean): string | null {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) { if (required) errs[key] = `${label} is required`; return null; }
  if (typeof v !== 'string') { errs[key] = `${label} must be text`; return null; }
  const t = v.trim();
  if (t.length > max) { errs[key] = `${label} can be at most ${max} characters`; return null; }
  return t;
}
function whole(errs: Record<string, string>, v: unknown, key: string, label: string, max: number, required: boolean): number | null {
  if (v === undefined || v === null) { if (required) errs[key] = `${label} is required`; return null; }
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) { errs[key] = `${label} must be a whole number of at least 1`; return null; }
  if (v > max) { errs[key] = `${label} is too large`; return null; }
  return v;
}

/** A required size in mm: above 0, at most 2 decimal places, fits DECIMAL(7,2). */
function size(errs: Record<string, string>, v: unknown, key: string, label: string): number | null {
  if (v === undefined || v === null) { errs[key] = `${label} is required`; return null; }
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) { errs[key] = `${label} must be a number above 0`; return null; }
  if (v >= 100000) { errs[key] = `${label} is too large`; return null; }
  if (Math.abs(Math.round(v * 100) / 100 - v) > 1e-9) { errs[key] = `${label} can have at most 2 decimal places`; return null; }
  return Math.round(v * 100) / 100;
}

export function parsePaper(body: Body): PaperInput {
  const errs: Record<string, string> = {};
  const batchName = text(errs, body?.['batchName'], 'batchName', 'Batch name', 100, true);
  const paperCode = text(errs, body?.['paperCode'], 'paperCode', 'Paper code', 50, false);
  done(errs);
  return { batchName: batchName!, paperCode };
}

export function parseFormat(body: Body): FormatInput {
  const errs: Record<string, string> = {};
  const maxWeightG = whole(errs, body?.['maxWeightG'], 'maxWeightG', 'Maximum weight', 1_000_000, true);
  const t = body?.['maxThicknessMm'];
  let maxThicknessMm: number | null = null;
  if (t !== undefined && t !== null) {
    if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) errs['maxThicknessMm'] = 'Maximum thickness must be a number above 0';
    else if (t >= 10000) errs['maxThicknessMm'] = 'Maximum thickness is too large';
    else if (Math.abs(Math.round(t * 100) / 100 - t) > 1e-9) errs['maxThicknessMm'] = 'Maximum thickness can have at most 2 decimal places';
    else maxThicknessMm = Math.round(t * 100) / 100;
  }
  const maxSheets = whole(errs, body?.['maxSheets'], 'maxSheets', 'Maximum sheets', 1_000_000, false);
  const maxLengthMm = size(errs, body?.['maxLengthMm'], 'maxLengthMm', 'Maximum length');
  const maxWidthMm = size(errs, body?.['maxWidthMm'], 'maxWidthMm', 'Maximum width');
  if (maxLengthMm !== null && maxWidthMm !== null && maxWidthMm > maxLengthMm) errs['maxWidthMm'] = 'Maximum width cannot be more than maximum length (length is the longer side)';
  done(errs);
  return { maxWeightG: maxWeightG!, maxThicknessMm, maxSheets, maxLengthMm: maxLengthMm!, maxWidthMm: maxWidthMm! };
}

/** The normalised text of a new anonymous addressee; the field must hold some letters or digits. */
export function parseAnonymous(body: Body): string {
  const errs: Record<string, string> = {};
  const raw = text(errs, body?.['text'], 'text', 'Addressee', 200, true);
  done(errs);
  const n = normaliseAnonymous(raw!);
  if (!/[A-Z0-9]/.test(n)) throw new ValidationError({ text: 'Addressee must contain letters or numbers' });
  return n;
}

export function parseInsertSize(body: Body): string {
  const errs: Record<string, string> = {};
  const name = text(errs, body?.['name'], 'name', 'Size', 30, true);
  done(errs);
  return name!;
}

/** The width and height of an insert size, in mm: each above 0 with at most 2 decimal places, or left empty. */
export function parseInsertSizeDims(body: Body): InsertSizeInput {
  const errs: Record<string, string> = {};
  const dim = (key: string, label: string): number | null => {
    const v = body?.[key];
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) { errs[key] = `${label} must be a number above 0`; return null; }
    if (v >= 100000) { errs[key] = `${label} is too large`; return null; }
    if (Math.abs(Math.round(v * 100) / 100 - v) > 1e-9) { errs[key] = `${label} can have at most 2 decimal places`; return null; }
    return Math.round(v * 100) / 100;
  };
  const widthMm = dim('widthMm', 'Width'), heightMm = dim('heightMm', 'Height');
  done(errs);
  return { widthMm, heightMm };
}

/** A bank holiday: a real calendar date as yyyy-mm-dd and a name. */
export function parseBankHoliday(body: Body): BankHolidayInput {
  const errs: Record<string, string> = {};
  const raw = typeof body?.['date'] === 'string' ? (body['date'] as string).trim() : '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) errs['date'] = 'Date must be a real day, as yyyy-mm-dd';
  else if (Number(raw.slice(0, 4)) < 2000 || Number(raw.slice(0, 4)) > 2100) errs['date'] = 'Date must be between 2000 and 2100';
  const name = text(errs, body?.['name'], 'name', 'Name', 100, true);
  done(errs);
  return { date: raw, name: name! };
}
