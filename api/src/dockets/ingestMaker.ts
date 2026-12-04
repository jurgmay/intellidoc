import type sql from 'mssql';
import { connectPool } from '../../../ingest/src/mssql/connect.js';
import { LogMailer, smtpFromEnv, SmtpMailer, type Mailer } from '../../../ingest/src/mail.js';
import { listDocketFiles } from '../../../ingest/src/dockets/files.js';
import { makeDockets } from '../../../ingest/src/dockets/make.js';
import { loadDocketSettings } from '../../../ingest/src/dockets/settings.js';
import type { DocketFileInfo, DocketMaker, MakeDocketsOutcome } from './types.js';

/**
 * Makes the postal dockets with the same code as the watcher. The folder and the recipients come from Settings (Postal docketing); the mail server from the SMTP_* lines of the API's
 * .env file, as for the run sheet e-mail. The API needs write access to the dockets folder.
 */
export class IngestDocketMaker implements DocketMaker {
  private readonly mailer: Mailer;
  constructor(private readonly connectionString: string, env: Record<string, string | undefined> = process.env, mailer?: Mailer) {
    this.mailer = mailer ?? (() => { try { const c = smtpFromEnv(env); if (c) return new SmtpMailer(c); } catch (e) { console.error(`SMTP settings ignored: ${(e as Error).message}`); } return new LogMailer((_l, m) => console.log(m)); })();
  }
  private poolPromise: Promise<sql.ConnectionPool> | null = null;
  /** The maker's own pool, made by the ingest code's copy of the driver (see connectPool). */
  private db(): Promise<sql.ConnectionPool> {
    this.poolPromise ??= connectPool(this.connectionString).catch((e) => { this.poolPromise = null; throw e; });
    return this.poolPromise;
  }
  async make(postingDate: string, email: boolean, by: string): Promise<MakeDocketsOutcome> {
    const pool = await this.db();
    const s = await loadDocketSettings(pool);
    const r = await makeDockets(pool, { postingDate, folder: s.folder, recipients: s.recipients, email, mailer: this.mailer, by });
    if (r.problem) throw new Error(r.problem);
    return { postingDate: r.postingDate, groups: r.groups };
  }
  async files(postingDate: string): Promise<DocketFileInfo[]> {
    return (await listDocketFiles(await this.db(), postingDate)).map(({ postingDate: _d, ...f }) => f);
  }
}
