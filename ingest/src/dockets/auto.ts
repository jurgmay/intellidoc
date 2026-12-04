import sql from 'mssql';
import type { Mailer } from '../mail.js';
import { makeDockets, type MakeDocketsResult } from './make.js';
import { UK_DAY_SQL } from './query.js';
import { loadDocketSettings, type DocketSettings } from './settings.js';

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

/** The date (YYYY-MM-DD) and clock hour (0 to 23) in the UK at a moment. */
export function ukNow(at: Date): { date: string; hour: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p['year']}-${p['month']}-${p['day']}`, hour: Number(p['hour']) };
}

export interface SchedulerDeps {
  settings(): Promise<DocketSettings>;
  /** Not a weekend and not in the bank holiday table. */
  isWorkingDay(date: string): Promise<boolean>;
  /** The watcher has already made the mailing summaries for this posting date. */
  alreadyMade(date: string): Promise<boolean>;
  /** Batches docketed on the day, and how many of them were docketed after the watcher made the dockets. */
  docketed(date: string): Promise<{ total: number; afterMade: number }>;
  make(date: string, s: DocketSettings): Promise<MakeDocketsResult>;
  log: Log;
  now(): Date;
}

/**
 * Makes the postal dockets by itself, once on each working day: when "Make the postal dockets automatically" is on (Settings), the UK clock has reached the set hour, and some batch
 * has been docketed that day. Call run() every minute. What it did is kept in docket_file, so a restart does not make them twice. A batch docketed after the dockets were made is
 * not in them: it is reported in the log, and the dockets can be made again by hand.
 */
export class DocketScheduler {
  private running = false;
  private readonly said = new Set<string>();
  constructor(private readonly d: SchedulerDeps) {}

  /** Writes a line once (the same key is never written again), so a problem that lasts does not fill the log every minute. */
  private once(key: string, level: 'info' | 'warn' | 'error', msg: string): void {
    if (this.said.has(key)) return;
    this.said.add(key); this.d.log(level, msg);
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try { await this.step(); } catch (e) { this.once(`error|${(e as Error).message}`, 'error', `Postal dockets: ${(e as Error).message}`); } finally { this.running = false; }
  }

  private async step(): Promise<void> {
    const s = await this.d.settings();
    if (!s.automatic) return;
    const uk = ukNow(this.d.now());
    if (uk.hour < s.sendHour) return;
    if (!(await this.d.isWorkingDay(uk.date))) return;
    const done = await this.d.alreadyMade(uk.date);
    const count = await this.d.docketed(uk.date);
    if (done) {
      if (count.afterMade > 0) this.once(`late|${uk.date}|${count.afterMade}`, 'warn', `Postal dockets: ${count.afterMade} batch(es) were docketed after the dockets for ${uk.date} were made, so they are not in them. Make the dockets again on the Docketing page to include them.`);
      return;
    }
    if (count.total === 0) return;
    if (!s.folder) { this.once(`folder|${uk.date}`, 'warn', 'Postal dockets are not made: the postal dockets folder is not set (Settings, Postal docketing).'); return; }
    this.report(uk.date, await this.d.make(uk.date, s));
  }

  private report(date: string, r: MakeDocketsResult): void {
    if (r.problem) { this.once(`problem|${date}|${r.problem}`, 'error', `Postal dockets for ${date}: ${r.problem}`); return; }
    for (const g of r.groups) {
      const what = `${g.provider} - ${g.service} (${g.batches} batch${g.batches === 1 ? '' : 'es'}, ${g.mailpieces} mailpiece${g.mailpieces === 1 ? '' : 's'})`;
      if (g.error) { this.once(`group|${date}|${g.error}`, 'error', g.error); continue; }
      const mail = g.email === null ? '' : g.email.sent ? `; e-mailed to ${[...g.email.to, ...g.email.cc].join(', ')}` : `; NOT e-mailed: ${g.email.error}`;
      this.d.log(g.email && !g.email.sent ? 'error' : 'info', `Postal dockets for ${date}: ${g.summaryFile}${g.internationalFiles.length ? ` and ${g.internationalFiles.length} international docket(s)` : ''} for ${what}${mail}`);
    }
  }
}

/** The scheduler's dependencies, from the database. */
export function sqlSchedulerDeps(pool: sql.ConnectionPool, mailer: Mailer, log: Log): SchedulerDeps {
  const day = (date: string) => pool.request().input('d', sql.NVarChar(10), date);
  return {
    log, now: () => new Date(),
    settings: () => loadDocketSettings(pool),
    isWorkingDay: async (date) => (await day(date).query<{ ok: number }>(`
      SELECT CASE WHEN DATEDIFF(DAY, '19000101', CONVERT(DATE, @d, 23)) % 7 >= 5 OR EXISTS (SELECT 1 FROM intellidoc.bank_holiday WHERE holiday_date = CONVERT(DATE, @d, 23)) THEN 0 ELSE 1 END AS ok`)).recordset[0]!.ok === 1,
    alreadyMade: async (date) => (await day(date).query<{ n: number }>(`
      SELECT COUNT(*) AS n FROM intellidoc.docket_file WHERE kind = N'MailingSummary' AND posting_date = CONVERT(DATE, @d, 23) AND created_by IS NULL`)).recordset[0]!.n > 0,
    docketed: async (date) => {
      const r = (await day(date).query<{ total: number; after_made: number }>(`
        ${UK_DAY_SQL}
        DECLARE @made DATETIME2(0) = (SELECT MAX(created_at) FROM intellidoc.docket_file WHERE kind = N'MailingSummary' AND posting_date = @day AND created_by IS NULL);
        SELECT COUNT(DISTINCT x.batch_id) AS total, COUNT(DISTINCT CASE WHEN x.at > @made THEN x.batch_id END) AS after_made
        FROM (SELECT e.batch_id, e.occurred_at AS at FROM intellidoc.batch_event AS e WHERE e.event_type = N'Docketed' AND e.occurred_at >= @from AND e.occurred_at < @to
              UNION ALL
              SELECT sr.batch_id, sr.docketed_at FROM intellidoc.spoils_run AS sr WHERE sr.docketed_at >= @from AND sr.docketed_at < @to) AS x   -- a spoils run docketed on the day is on that day's docket
        INNER JOIN intellidoc.batch AS b ON b.batch_id = x.batch_id AND b.current_status <> N'Cancelled'`)).recordset[0]!;
      return { total: Number(r.total), afterMade: Number(r.after_made) };
    },
    make: (date, s) => makeDockets(pool, { postingDate: date, folder: s.folder, recipients: s.recipients, email: true, mailer, by: null }),
  };
}
