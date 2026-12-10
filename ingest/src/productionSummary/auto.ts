import sql from 'mssql';
import { folderProblem, saveDocketFile } from '../dockets/files.js';
import type { Mailer } from '../mail.js';
import { summaryFileName, ukDateText, type ProductionSummary } from './data.js';
import { sendSummaryEmail } from './email.js';
import { daySelected } from './days.js';
import { renderProductionSummary } from './pdf.js';
import { loadProductionSummary } from './query.js';
import { loadSummarySettings, type SummarySettings } from './settings.js';

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

/** The UK date (YYYY-MM-DD), the minutes since midnight and the day of the week (0 Sunday to 6 Saturday) at a moment. */
export function ukClock(at: Date): { date: string; minutes: number; weekday: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  const date = `${p['year']}-${p['month']}-${p['day']}`;
  return { date, minutes: Number(p['hour']) * 60 + Number(p['minute']), weekday: new Date(`${date}T00:00:00Z`).getUTCDay() };
}

export interface SummaryDeps {
  settings(): Promise<SummarySettings>;
  isBankHoliday(date: string): Promise<boolean>;
  /** The report has already been made by the watcher for this mailing date. */
  alreadyMade(date: string): Promise<boolean>;
  load(date: string): Promise<ProductionSummary>;
  render(s: ProductionSummary): Promise<Uint8Array>;
  /** Saves the PDF in the folder (never half written) and returns the path. */
  save(folder: string, name: string, bytes: Uint8Array): Promise<string>;
  folderProblem(folder: string): Promise<string | null>;
  email(recipients: readonly string[], s: ProductionSummary, pdf: Uint8Array): ReturnType<typeof sendSummaryEmail>;
  /** Records that the report has been made for the date (before it is e-mailed, so a failure after this point can never send it twice). */
  record(date: string, r: { fileName: string | null; batches: number; mailpieces: number }): Promise<void>;
  markEmailed(date: string): Promise<void>;
  log: Log;
  now(): Date;
}

/**
 * Makes the production summary by itself when "Make the production summary automatically" is on (Settings): on each chosen day of the week, once the UK clock has reached the set time,
 * unless the day is a bank holiday and bank holidays are excluded. The report is for that day's mailing date. It saves the PDF in the folder and/or e-mails it. Call run() every minute.
 * Each date is made once: what it did is kept in production_summary_file, so a restart does not make it twice. If the watcher is not running at the set time it makes the report
 * when it next runs that day. The Reports page can make it again by hand at any time.
 */
export class ProductionSummaryScheduler {
  private running = false;
  private readonly said = new Set<string>();
  constructor(private readonly d: SummaryDeps) {}

  /** Writes a line once (the same key is never written again), so a problem that lasts does not fill the log every minute. */
  private once(key: string, level: 'info' | 'warn' | 'error', msg: string): void {
    if (this.said.has(key)) return;
    this.said.add(key); this.d.log(level, msg);
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try { await this.step(); } catch (e) { this.once(`error|${(e as Error).message}`, 'error', `Production summary: ${(e as Error).message}`); } finally { this.running = false; }
  }

  private async step(): Promise<void> {
    const s = await this.d.settings();
    if (!s.automatic) return;
    const uk = ukClock(this.d.now());
    if (!daySelected(s.days, uk.weekday)) return;
    if (uk.minutes < s.minutes) return;
    if (s.skipBankHolidays && await this.d.isBankHoliday(uk.date)) return;
    if (await this.d.alreadyMade(uk.date)) return;
    if (!s.folder && s.recipients.length === 0) { this.once(`nowhere|${uk.date}`, 'warn', 'The production summary is not made: neither a folder nor e-mail recipients are set (Settings, Production summary).'); return; }
    if (s.folder) {
      const problem = await this.d.folderProblem(s.folder);
      if (problem) { this.once(`folder|${uk.date}|${problem}`, 'error', `The production summary for ${ukDateText(uk.date)} is not made: ${problem}`); return; }
    }
    const summary = await this.d.load(uk.date);
    const pdf = await this.d.render(summary);
    const name = summaryFileName(uk.date);
    if (s.folder) await this.d.save(s.folder, name, pdf);
    await this.d.record(uk.date, { fileName: s.folder ? name : null, batches: summary.batches, mailpieces: summary.mailpieces });
    let note = '';
    if (s.recipients.length > 0) {
      const r = await this.d.email(s.recipients, summary, pdf);
      if (r.sent) await this.d.markEmailed(uk.date);
      note = r.sent ? `; e-mailed to ${[...r.to, ...r.cc].join(', ')}` : `; NOT e-mailed: ${r.error}`;
      if (!r.sent) this.d.log('error', `The production summary for ${ukDateText(uk.date)} was not e-mailed: ${r.error}`);
    }
    this.d.log('info', `Production summary for ${ukDateText(uk.date)}: ${summary.batches} batch(es), ${summary.mailpieces} mailpiece(s)${s.folder ? `; saved as ${name}` : ''}${note}`);
  }
}

/** The scheduler's dependencies, from the database. */
export function sqlSummaryDeps(pool: sql.ConnectionPool, mailer: Mailer, log: Log): SummaryDeps {
  const day = (date: string) => pool.request().input('d', sql.NVarChar(10), date);
  return {
    log, now: () => new Date(),
    settings: () => loadSummarySettings(pool),
    isBankHoliday: async (date) => (await day(date).query<{ n: number }>('SELECT COUNT(*) AS n FROM intellidoc.bank_holiday WHERE holiday_date = CONVERT(DATE, @d, 23)')).recordset[0]!.n > 0,
    alreadyMade: async (date) => (await day(date).query<{ n: number }>('SELECT COUNT(*) AS n FROM intellidoc.production_summary_file WHERE mailing_date = CONVERT(DATE, @d, 23)')).recordset[0]!.n > 0,
    load: (date) => loadProductionSummary(pool, date),
    render: (s) => renderProductionSummary(s),
    save: saveDocketFile,
    folderProblem: (folder) => folderProblem(folder, 'production summary folder'),
    email: (recipients, s, pdf) => sendSummaryEmail(mailer, recipients, s, pdf),
    record: async (date, r) => {
      await day(date).input('f', sql.NVarChar(260), r.fileName).input('b', sql.Int, r.batches).input('m', sql.Int, r.mailpieces).query(`
        IF NOT EXISTS (SELECT 1 FROM intellidoc.production_summary_file WHERE mailing_date = CONVERT(DATE, @d, 23))
          INSERT INTO intellidoc.production_summary_file (mailing_date, file_name, batches, mailpieces) VALUES (CONVERT(DATE, @d, 23), @f, @b, @m)`);
    },
    markEmailed: async (date) => { await day(date).query('UPDATE intellidoc.production_summary_file SET emailed_at = SYSUTCDATETIME() WHERE mailing_date = CONVERT(DATE, @d, 23)'); },
  };
}
