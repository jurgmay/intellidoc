import sql from 'mssql';
import { longTimeout } from '../mssql/devDb.js';
import { LogMailer, SmtpMailer, smtpFromEnv, type Mailer } from '../mail.js';
import { ukNow } from './auto.js';
import { DATA_KIND_LABEL, makeDataFilesForDay } from './datafile.js';
import { makeDockets } from './make.js';
import { assertIsoDate } from './query.js';
import { loadDocketSettings } from './settings.js';

/**
 * Makes the postal dockets by hand for a posting date (default today, UK time): the mailing summary for each postal provider and service and an international docket for each
 * international batch, from the batches docketed that day. Nothing about the batches changes, so it can be run again.
 *   npm run dockets -- --date 2026-12-04            make the files in the postal dockets folder (Settings)
 *   npm run dockets -- --date 2026-12-04 --email    and e-mail them (one message for each provider and service) to the docket recipients (Settings)
 *   npm run dockets -- --folder C:\temp\dockets     save somewhere else
 * Reads INTELLIDOC_DB (dockets:env reads it from .env). The e-mail uses SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS and SMTP_FROM.
 */
const cs = process.env['INTELLIDOC_DB'];
if (!cs) { console.error('Set INTELLIDOC_DB first'); process.exit(2); }
const args = process.argv.slice(2);
const value = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const email = args.includes('--email');
let date: string;
try { date = assertIsoDate(value('--date') ?? ukNow(new Date()).date); } catch (e) { console.error((e as Error).message); process.exit(2); }

const pool = new sql.ConnectionPool(longTimeout(cs));
await pool.connect();
try {
  const settings = await loadDocketSettings(pool);
  const smtp = smtpFromEnv(process.env);
  const mailer: Mailer = smtp ? new SmtpMailer(smtp) : new LogMailer((_l, m) => console.log(m));
  const by = process.env['USERNAME'] ?? process.env['USER'] ?? 'command line';
  const r = await makeDockets(pool, { postingDate: date, folder: value('--folder') ?? settings.folder, recipients: settings.recipients, email, mailer, by });
  if (r.problem) { console.error(r.problem); process.exitCode = 1; }
  else if (r.groups.length === 0) console.log(`No batches were docketed on ${date}.`);
  for (const g of r.groups) {
    if (g.error) { console.error(g.error); process.exitCode = 1; continue; }
    console.log(`${g.provider} - ${g.service}: ${g.batches} batch(es), ${g.mailpieces} mailpiece(s) -> ${g.summaryFile}${g.internationalFiles.length ? ` + ${g.internationalFiles.length} international docket(s)` : ''}`);
    if (g.email) { console.log(g.email.sent ? `  e-mailed to ${[...g.email.to, ...g.email.cc].join(', ')}` : `  NOT e-mailed: ${g.email.error}`); if (!g.email.sent) process.exitCode = 1; }
  }
  // the signed for, tracked and recorded data files of the same batches are made again too (they go in their own folders, from Settings)
  const d = await makeDataFilesForDay(pool, date, { folders: { signedFor: settings.signedForFolder, tracked: settings.trackedFolder, recorded: settings.recordedFolder }, by });
  for (const f of d.files) console.log(`${DATA_KIND_LABEL[f.kind]} data: ${f.fileName} (${f.mailpieces} mailpiece(s))`);
  for (const p of d.problems) { console.error(p); process.exitCode = 1; }
} finally { await pool.close(); }
