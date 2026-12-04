import { ValidationError } from '../errors.js';
import { MAX_DOCKET_CODES } from './types.js';

/** Batch codes from a list in a query string ("7001,7002") or a JSON body: whole numbers, no repeats, at most MAX_DOCKET_CODES. */
export function parseCodes(raw: unknown, field: string): number[] {
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const out: number[] = [];
  for (const item of items) {
    const s = String(item).trim();
    if (s === '') continue;
    if (!/^\d{1,15}$/.test(s) || Number(s) < 1) throw new ValidationError({ [field]: `"${s}" is not a batch code. A batch code is a whole number.` });
    const n = Number(s);
    if (!out.includes(n)) out.push(n);
  }
  if (out.length === 0) throw new ValidationError({ [field]: 'Give at least one batch code.' });
  if (out.length > MAX_DOCKET_CODES) throw new ValidationError({ [field]: `At most ${MAX_DOCKET_CODES} batches at a time.` });
  return out;
}

/** A calendar day written YYYY-MM-DD. */
export function parseDay(raw: unknown, field: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const ok = m !== null && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toISOString().slice(0, 10) === s;
  if (!ok) throw new ValidationError({ [field]: 'Give a date as YYYY-MM-DD.' });
  return s;
}

/** The body of "make dockets": the posting date and whether to e-mail them (default no). */
export function parseMake(body: unknown): { date: string; email: boolean } {
  const b = (body ?? {}) as Record<string, unknown>;
  const email = b['email'] ?? false;
  if (typeof email !== 'boolean') throw new ValidationError({ email: 'email must be true or false.' });
  return { date: parseDay(b['date'], 'date'), email };
}
