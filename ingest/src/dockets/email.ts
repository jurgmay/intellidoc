import type { DocketGroup } from './data.js';
import { dmy } from './workbook.js';

const RULE = '='.repeat(60);
const n = (v: number): string => v.toLocaleString('en-GB');

/** "Friday 4 December 2026" for 2026-12-04. */
export function longDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const at = new Date(Date.UTC(y, m - 1, d));
  const part = (o: Intl.DateTimeFormatOptions): string => at.toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
  return `${part({ weekday: 'long' })} ${d} ${part({ month: 'long' })} ${y}`;
}

/** The subject and plain-text body of the e-mail for one provider and service: what is on the docket, and the names of the files attached. */
export function buildDocketEmail(g: DocketGroup, postingDate: string, attachmentNames: string[]): { subject: string; text: string } {
  const lines: string[] = [`${g.provider} - ${g.service}`.toUpperCase(), RULE, '', `Posting date: ${longDate(postingDate)}`, `Batches: ${n(g.batches.length)}`, `Mailpieces: ${n(g.total.mailpieces)}`, ''];
  for (const b of g.batches) lines.push(`${b.jobNumber ? `${b.jobNumber} - ` : ''}${b.accountName} - batch ${b.batchCode}: ${n(b.mailpieces)} mailpiece${b.mailpieces === 1 ? '' : 's'}${b.isInternational ? ' (international)' : ''}`);
  lines.push('', RULE, '', 'Attached:', ...attachmentNames.map((a) => `  ${a}`), '');
  return { subject: `IntelliDoc Summary - ${g.provider} - ${g.service} (${dmy(postingDate)})`, text: lines.join('\n') };
}

/** Who gets it: the first address is the To and the others are Cc. */
export function docketRecipients(all: readonly string[]): { to: string[]; cc: string[] } {
  const seen = new Set<string>(); const uniq = all.filter((e) => { const k = e.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  return { to: uniq.slice(0, 1), cc: uniq.slice(1) };
}
