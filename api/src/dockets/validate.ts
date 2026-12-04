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
