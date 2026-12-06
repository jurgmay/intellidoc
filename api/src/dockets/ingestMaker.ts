import type sql from 'mssql';
import { connectPool } from '../../../ingest/src/mssql/connect.js';
import { SettingsMailer, type Mailer } from '../../../ingest/src/mail.js';
import { secretBoxFromEnv } from '../settings/secret.js';
import { makeDataFilesForCodes, makeDataFilesForDay, makeDataFilesForSpoilsRuns } from '../../../ingest/src/dockets/datafile.js';
import { listDocketFiles } from '../../../ingest/src/dockets/files.js';
import { makeDockets } from '../../../ingest/src/dockets/make.js';
import { changePostage, loadPostageOptions } from '../../../ingest/src/dockets/postage.js';
import { docketSpoilsRuns } from '../../../ingest/src/spoils/docket.js';
import { loadDocketSettings, type DocketSettings } from '../../../ingest/src/dockets/settings.js';
import type { DataFilesOutcome, DocketFileInfo, DocketMaker, MakeDocketsOutcome, PostageChange, PostageProvider, SpoilsDocketResult } from './types.js';

const foldersOf = (s: DocketSettings) => ({ signedFor: s.signedForFolder, tracked: s.trackedFolder, recorded: s.recordedFolder });

/**
 * Makes the postal dockets with the same code as the watcher. The folder and the recipients come from Settings (Postal docketing); the mail server too (Email settings). The API needs write access to the dockets folder.
 */
export class IngestDocketMaker implements DocketMaker {
  private readonly mailer: Mailer;
  constructor(private readonly connectionString: string, env: Record<string, string | undefined> = process.env, mailer?: Mailer) {
    this.mailer = mailer ?? new SettingsMailer(() => this.db(), secretBoxFromEnv(env));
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
    const dataFiles = await makeDataFilesForDay(pool, postingDate, { folders: foldersOf(s), by });
    return { postingDate: r.postingDate, groups: r.groups, dataFiles };
  }
  async dataFiles(codes: number[], by: string): Promise<DataFilesOutcome> {
    const pool = await this.db();
    return makeDataFilesForCodes(pool, codes, { folders: foldersOf(await loadDocketSettings(pool)), by });
  }
  async docketSpoils(batchCode: number, by: string): Promise<SpoilsDocketResult> {
    const pool = await this.db();
    const none = { batchCode, docketed: [], postingDate: null, withBatch: false, dataFiles: { files: [], problems: [] } };
    const r = await docketSpoilsRuns(pool, { batchCode, by });
    if (r.problem || !r.docketed) return { ...none, problem: r.problem ?? 'Nothing was docketed.' };
    // the runs are docketed whatever happens to their data files; a problem with those is reported, not thrown
    const dataFiles = await makeDataFilesForSpoilsRuns(pool, r.docketed.map((d) => d.spoilsRunId), { folders: foldersOf(await loadDocketSettings(pool)), by })
      .catch((e: Error): DataFilesOutcome => ({ files: [], problems: [`The data files could not be made: ${e.message}`] }));
    return { batchCode, problem: null, docketed: r.docketed.map(({ runNumber, mailpieces }) => ({ runNumber, mailpieces })), postingDate: r.postingDate ?? null, withBatch: r.withBatch ?? false, dataFiles };
  }
  async docketHeld(batchCode: number, by: string): Promise<SpoilsDocketResult> {
    const pool = await this.db();
    const none = { batchCode, docketed: [], postingDate: null, withBatch: false, dataFiles: { files: [], problems: [] } };
    const r = await docketSpoilsRuns(pool, { batchCode, by, kind: 'Held' });
    if (r.problem || !r.docketed) return { ...none, problem: r.problem ?? 'Nothing was docketed.' };
    const dataFiles = await makeDataFilesForSpoilsRuns(pool, r.docketed.map((d) => d.spoilsRunId), { folders: foldersOf(await loadDocketSettings(pool)), by })
      .catch((e: Error): DataFilesOutcome => ({ files: [], problems: [`The data files could not be made: ${e.message}`] }));
    return { batchCode, problem: null, docketed: r.docketed.map(({ runNumber, mailpieces }) => ({ runNumber, mailpieces })), postingDate: r.postingDate ?? null, withBatch: r.withBatch ?? false, dataFiles };
  }
  async postageOptions(): Promise<PostageProvider[]> { return loadPostageOptions(await this.db()); }
  async changePostage(batchCode: number, changes: PostageChange[], by: string): Promise<{ problem?: string; changed?: number; warnings?: string[] }> {
    return changePostage(await this.db(), { batchCode, changes, by });
  }
  async files(postingDate: string): Promise<DocketFileInfo[]> {
    return (await listDocketFiles(await this.db(), postingDate)).map(({ postingDate: _d, ...f }) => f);
  }
}
