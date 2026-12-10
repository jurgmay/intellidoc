import { docketRecipients, longDate } from '../dockets/email.js';
import type { Mailer } from '../mail.js';
import { summaryFileName, ukDateText, type ProductionSummary } from './data.js';

const RULE = '='.repeat(60);
const n = (v: number): string => v.toLocaleString('en-GB');

/** The subject and plain-text body of the e-mail that carries the report. */
export function buildSummaryEmail(s: ProductionSummary): { subject: string; text: string; attachmentName: string } {
  const customers = new Set(s.groups.map((g) => g.customer)).size;
  const lines = ['PRODUCTION SUMMARY', RULE, '', `Mailing date: ${longDate(s.mailingDate)}`, `Customers: ${n(customers)}`, `Batches: ${n(s.batches)}`, `Mailpieces: ${n(s.mailpieces)}`, ''];
  if (s.batches === 0) lines.push('No batches are due to be mailed on this date.', '');
  lines.push(RULE, '', 'The report is attached.', '');
  return { subject: `IntelliDoc Production Summary - ${ukDateText(s.mailingDate)}`, text: lines.join('\n'), attachmentName: summaryFileName(s.mailingDate) };
}

export interface SummaryEmailResult { sent: boolean; to: string[]; cc: string[]; error: string | null }

/** E-mails the report. A problem the user can fix (no mail server, a refusal) comes back as { sent: false, error } rather than being thrown. */
export async function sendSummaryEmail(mailer: Mailer, recipients: readonly string[], s: ProductionSummary, pdf: Uint8Array): Promise<SummaryEmailResult> {
  const fail = (error: string, extra: Partial<SummaryEmailResult> = {}): SummaryEmailResult => ({ sent: false, to: [], cc: [], error, ...extra });
  const unavailable = mailer.unavailable ? await mailer.unavailable() : mailer.configured === false ? 'No mail server is set up (Settings, Email settings), so nothing can be e-mailed.' : null;
  if (unavailable) return fail(unavailable);
  const { to, cc } = docketRecipients(recipients);
  if (to.length === 0) return fail('No production summary e-mail recipients are set (Settings, Production summary).');
  const mail = buildSummaryEmail(s);
  try { await mailer.send(to, mail.subject, mail.text, { cc, attachments: [{ filename: mail.attachmentName, content: pdf, contentType: 'application/pdf' }] }); }
  catch (e) { return fail(`The mail server refused it: ${(e as Error).message}`, { to, cc }); }
  return { sent: true, to, cc, error: null };
}
