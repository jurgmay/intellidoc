import sql from 'mssql';
import type { Mailer } from '../mail.js';
import { buildGroups, type DocketGroup } from './data.js';
import { buildDocketEmail, docketRecipients } from './email.js';
import { folderProblem, markDocketFilesEmailed, recordDocketFile, saveDocketFile } from './files.js';
import { assertIsoDate, loadDocketRows } from './query.js';
import { internationalFileName, internationalWorkbook, summaryFileName, summaryWorkbook } from './workbook.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface MakeDocketsOptions {
  /** The UK day, YYYY-MM-DD: the dockets cover the batches docketed on it. */
  postingDate: string;
  folder: string;
  recipients: string[];
  /** Send one e-mail for each provider and service. Off makes the files and records them only. */
  email: boolean;
  mailer: Mailer;
  /** Who asked (a user name), or null for the watcher. */
  by: string | null;
}
export interface MadeEmail { sent: boolean; to: string[]; cc: string[]; error: string | null }
export interface MadeGroup {
  provider: string; service: string; batches: number; mailpieces: number;
  summaryFile: string | null; internationalFiles: string[];
  /** Why the files could not be made; null when they were. */
  error: string | null;
  /** What happened to the e-mail; null when none was asked for or the files failed. */
  email: MadeEmail | null;
}
export interface MakeDocketsResult {
  postingDate: string; groups: MadeGroup[];
  /** A problem with the whole run (no folder, for example), in words for the user; null otherwise. */
  problem: string | null;
}

/**
 * Makes the postal dockets for a posting date: for each postal provider and service one mailing summary, and an international docket for each international batch, saved in the
 * folder and recorded in docket_file; then, when asked, one e-mail for each provider and service with its files attached. It does not change any batch, so it can be run again for
 * any day (the files are replaced). A problem the user can fix comes back in the result instead of being thrown.
 */
export async function makeDockets(pool: sql.ConnectionPool, o: MakeDocketsOptions): Promise<MakeDocketsResult> {
  const postingDate = assertIsoDate(o.postingDate);
  const result: MakeDocketsResult = { postingDate, groups: [], problem: null };
  const bad = await folderProblem(o.folder);
  if (bad) return { ...result, problem: bad };
  const groups = buildGroups(await loadDocketRows(pool, postingDate));
  for (const g of groups) result.groups.push(await makeGroup(pool, g, postingDate, o));
  return result;
}

async function makeGroup(pool: sql.ConnectionPool, g: DocketGroup, postingDate: string, o: MakeDocketsOptions): Promise<MadeGroup> {
  const made: MadeGroup = { provider: g.provider, service: g.service, batches: g.batches.length, mailpieces: g.total.mailpieces, summaryFile: null, internationalFiles: [], error: null, email: null };
  const attachments: { filename: string; content: Uint8Array; contentType: string }[] = [];
  const ids: number[] = [];
  try {
    const summary = await summaryWorkbook(g, postingDate);
    const name = summaryFileName(g.provider, g.service, postingDate);
    await saveDocketFile(o.folder, name, summary);
    ids.push(await recordDocketFile(pool, { kind: 'MailingSummary', postingDate, providerId: g.providerId, serviceId: g.serviceId, batchId: null, fileName: name, by: o.by }));
    made.summaryFile = name; attachments.push({ filename: name, content: summary, contentType: XLSX });
    for (const b of g.batches.filter((x) => x.isInternational)) {
      const bytes = await internationalWorkbook(b, g, postingDate);
      const iname = internationalFileName(b, postingDate);
      await saveDocketFile(o.folder, iname, bytes);
      ids.push(await recordDocketFile(pool, { kind: 'InternationalDocket', postingDate, providerId: g.providerId, serviceId: g.serviceId, batchId: b.batchId, fileName: iname, by: o.by }));
      made.internationalFiles.push(iname); attachments.push({ filename: iname, content: bytes, contentType: XLSX });
    }
  } catch (e) { made.error = `The dockets for ${g.provider} - ${g.service} could not be made: ${(e as Error).message}`; return made; }
  if (!o.email) return made;
  made.email = await sendGroupEmail(pool, g, postingDate, o, attachments, ids);
  return made;
}

async function sendGroupEmail(pool: sql.ConnectionPool, g: DocketGroup, postingDate: string, o: MakeDocketsOptions, attachments: { filename: string; content: Uint8Array; contentType: string }[], ids: number[]): Promise<MadeEmail> {
  const fail = (error: string, extra: Partial<MadeEmail> = {}): MadeEmail => ({ sent: false, to: [], cc: [], error, ...extra });
  const unavailable = o.mailer.unavailable ? await o.mailer.unavailable() : o.mailer.configured === false ? 'No mail server is set up (Settings, Email settings), so nothing can be e-mailed.' : null;
  if (unavailable) return fail(unavailable);
  const { to, cc } = docketRecipients(o.recipients);
  if (to.length === 0) return fail('No docket e-mail recipients are set (Settings, Postal docketing).');
  const mail = buildDocketEmail(g, postingDate, attachments.map((a) => a.filename));
  try { await o.mailer.send(to, mail.subject, mail.text, { cc, attachments }); } catch (e) { return fail(`The mail server refused it: ${(e as Error).message}`, { to, cc }); }
  await markDocketFilesEmailed(pool, ids);
  return { sent: true, to, cc, error: null };
}
