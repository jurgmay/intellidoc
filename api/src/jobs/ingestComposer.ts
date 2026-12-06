import { basename } from 'node:path';
import type sql from 'mssql';
import { connectPool } from '../../../ingest/src/mssql/connect.js';
import { composeJob } from '../../../ingest/src/compose/job.js';
import { GhostscriptGrey } from '../../../ingest/src/compose/grey.js';
import { SettingsMailer, type Mailer } from '../../../ingest/src/mail.js';
import { secretBoxFromEnv } from '../settings/secret.js';
import { emailRunSheets, jobRunSheetsPdf, loadJobEmailSummary, buildRunSheetEmail } from '../../../ingest/src/runsheet/email.js';
import { DbActivity } from '../../../ingest/src/activity.js';
import { runtimeProvider, type RuntimeProvider } from '../settings/runtime.js';
import type { ComposeOutcome, JobComposer, RunSheetEmailOutcome } from './types.js';

/**
 * Makes print files with the same code as the watcher. The folders (the watcher's Processed folder holds the customers' PDFs; the Out folder gets the print files;
 * the Bluecrest Input folder gets the MRDF files) and the Ghostscript program come from the Settings screen, read again every few seconds. The old WATCH_DIR,
 * COMPOSE_OUT_DIR, MRDF_OUT_DIR and GS_PATH in the API's .env are used only for what Settings leaves empty. The run sheet e-mail uses the mail server in Settings (Email settings).
 */
export class IngestJobComposer implements JobComposer {
  private readonly mailer: Mailer;
  private readonly runtime: RuntimeProvider;
  constructor(private readonly connectionString: string, env: Record<string, string | undefined> = process.env, mailer?: Mailer, runtime?: RuntimeProvider) {
    this.mailer = mailer ?? new SettingsMailer(() => this.db(), secretBoxFromEnv(env));
    this.runtime = runtime ?? runtimeProvider(connectionString, env, 5000, () => this.db());
  }
  private poolPromise: Promise<sql.ConnectionPool> | null = null;
  /** The composer's own pool, made by the ingest code's copy of the driver (see connectPool). */
  private db(): Promise<sql.ConnectionPool> {
    this.poolPromise ??= connectPool(this.connectionString).catch((e) => { this.poolPromise = null; throw e; });
    return this.poolPromise;
  }
  async unavailable(): Promise<string | null> {
    const v = await this.runtime();
    if (!v.folders) return v.why;
    if (!v.folders.outDir) return "The 'Out' folder is not set (Settings, IntelliDoc folders), so there is nowhere to put the print files.";
    return null;
  }
  async compose(jobId: number, onlyNew: boolean): Promise<ComposeOutcome> {
    let runSheetEmail: RunSheetEmailOutcome | null = null;
    const pool = await this.db();
    const f = (await this.runtime()).folders!;   // unavailable() was checked by the route
    const batches = await composeJob({ pool, activity: new DbActivity(pool), jobId, pdfDir: f.processed, outDir: f.outDir!, mrdfDir: f.mrdfDir, grey: new GhostscriptGrey((await this.runtime()).gs), onlyNew,
      mailer: this.mailer, onRunSheetEmail: (r) => { runSheetEmail = { sent: r.sent, to: r.to, cc: r.cc, testMode: r.testMode, error: r.error }; } });
    return { batches: batches.map((b) => ({ batchCode: b.batchCode, files: b.files.map((f) => basename(f)), mrdfFile: b.mrdfFile ? basename(b.mrdfFile) : null, skipped: b.skipped ?? null })), runSheetEmail };
  }
  async emailRunSheets(jobId: number): Promise<RunSheetEmailOutcome> {
    const r = await emailRunSheets(await this.db(), jobId, this.mailer);
    return { sent: r.sent, to: r.to, cc: r.cc, testMode: r.testMode, error: r.error };
  }
  async runSheetsPdf(jobId: number): Promise<{ fileName: string; bytes: Uint8Array }> {
    const pool = await this.db();
    const [bytes, summary] = await Promise.all([jobRunSheetsPdf(pool, jobId), loadJobEmailSummary(pool, jobId)]);
    return { fileName: buildRunSheetEmail(summary).attachmentName, bytes };
  }
}
