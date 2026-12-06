import { ValidationError } from '../errors.js';
import { MAX_DOCKET_CODES, type PostageChange } from './types.js';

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

/** The most mailpieces that can be left off in one confirm. */
export const MAX_HELD = 5000;

/** The `hold` of a confirm: batch code to the sequence numbers of mailpieces to leave off its docket. Only batches in `codes` can have any. */
export function parseHold(raw: unknown, codes: readonly number[]): Record<number, number[]> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError({ hold: 'hold must list sequence numbers for each batch code.' });
  const out: Record<number, number[]> = {}; let total = 0;
  for (const [k, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{1,15}$/.test(k) || !codes.includes(Number(k))) throw new ValidationError({ hold: `"${k}" is not one of the batches being docketed.` });
    if (!Array.isArray(list)) throw new ValidationError({ hold: `The mailpieces for batch ${k} must be a list of sequence numbers.` });
    const seqs: number[] = [];
    for (const item of list) {
      if (typeof item !== 'number' || !Number.isInteger(item) || item < 1 || item > 2_000_000_000) throw new ValidationError({ hold: `"${String(item)}" is not a mailpiece sequence number. A sequence number is a whole number from 1.` });
      if (!seqs.includes(item)) seqs.push(item);
    }
    total += seqs.length;
    if (seqs.length) out[Number(k)] = seqs;
  }
  if (total > MAX_HELD) throw new ValidationError({ hold: `At most ${MAX_HELD} mailpieces can be left off at a time.` });
  return out;
}

/** The `changes` of a confirm: for batches being docketed, which mailpieces (by sequence number) move to which weight band (a postal rate). */
export function parseChanges(raw: unknown, codes: readonly number[]): Record<number, PostageChange[]> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError({ changes: 'changes must list the postage changes for each batch code.' });
  const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2_000_000_000;
  const out: Record<number, PostageChange[]> = {}; let total = 0;
  for (const [k, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{1,15}$/.test(k) || !codes.includes(Number(k))) throw new ValidationError({ changes: `"${k}" is not one of the batches being docketed.` });
    if (!Array.isArray(list)) throw new ValidationError({ changes: `The changes for batch ${k} must be a list.` });
    const changes: PostageChange[] = [];
    for (const item of list) {
      const c = (item ?? {}) as Record<string, unknown>;
      if (!whole(c['rateId'])) throw new ValidationError({ changes: `A change for batch ${k} has no weight band.` });
      if (!Array.isArray(c['sequences']) || c['sequences'].length === 0 || !c['sequences'].every(whole)) throw new ValidationError({ changes: `A change for batch ${k} must name mailpieces by sequence number (whole numbers from 1).` });
      const sequences = [...new Set(c['sequences'] as number[])];
      total += sequences.length;
      changes.push({ sequences, rateId: c['rateId'] });
    }
    if (changes.length) out[Number(k)] = changes;
  }
  if (total > MAX_HELD) throw new ValidationError({ changes: `At most ${MAX_HELD} mailpieces can be changed at a time.` });
  return out;
}
