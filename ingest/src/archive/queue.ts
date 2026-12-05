/**
 * Sends the mailpieces of docketed batches to DocuWare. The watcher calls run() every minute; it does nothing unless "Archive in DocuWare" is on (Settings) and some batch is waiting.
 *
 * A batch is waiting when it is Docketed, was created in the last 7 days (the print files are kept for no longer), its customer archives mailpieces, and some of its mailpieces have not
 * been archived. For each such mailpiece the attempt is written down BEFORE it is sent, so a crash cannot lose the count, and a mailpiece with archived_at set is never sent again.
 * A failed mailpiece is tried again after a wait that doubles from 5 minutes to 4 hours. One reply lost after DocuWare stored the file is the one case that can store a letter twice.
 */
import sql from 'mssql';
import { buildIndexValues, DocuwareError, docuwareClientFor, loadDocuwareSettings, type CabinetField, type DocuwareClient, type DocuwareSettings } from './docuware.js';
import { archiveFileName, loadArchiveItems, mailpieceRef, PrintFileCutter, type ArchiveItem } from './items.js';

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

/** What has been done for a mailpiece so far. */
export interface ArchiveState { archived: boolean; attempts: number; lastAttemptAt: Date | null }

/** The wait before the next attempt (the same numbers are in the SQL of dueBatches) after `attempts` failed ones: 5 minutes, doubling, never more than 4 hours. */
export const retryDelayMs = (attempts: number): number => Math.min(5 * 2 ** Math.max(0, attempts - 1), 240) * 60_000;

export function isDue(s: ArchiveState | undefined, now: Date): boolean {
  if (!s) return true;
  if (s.archived) return false;
  return s.lastAttemptAt === null || now.getTime() - s.lastAttemptAt.getTime() >= retryDelayMs(s.attempts);
}

export interface QueueDeps {
  settings(): Promise<DocuwareSettings>;
  /** Batch codes with mailpieces still to archive, oldest first. */
  dueBatches(): Promise<number[]>;
  /** The mailpieces of a batch and what has been done for each. */
  batchItems(batchCode: number): Promise<{ skipped?: string; items: ArchiveItem[]; state: Map<number, ArchiveState> }>;
  /** Writes down an attempt about to be made. */
  begin(mailpieceId: number): Promise<void>;
  done(mailpieceId: number, documentId: string): Promise<void>;
  failed(mailpieceId: number, message: string): Promise<void>;
  cut(item: ArchiveItem): Promise<Uint8Array>;
  /** Called at the start of each run that has work, so print files opened by the last run are let go. */
  beginRun?(): void;
  client(s: DocuwareSettings): DocuwareClient;
  log: Log;
  now(): Date;
}

export interface QueueResult { archived: number; failed: number; /** Why the run stopped before it had tried everything due. */ stopped?: string }

/** At most this many mailpieces are sent in one run, so a big batch does not hold the watcher's minute for long. */
const MAX_PER_RUN = 100;

export class ArchiveQueue {
  private running = false;
  private readonly said = new Set<string>();
  constructor(private readonly d: QueueDeps) {}

  private once(key: string, level: 'info' | 'warn' | 'error', msg: string): void {
    if (this.said.has(key)) return;
    this.said.add(key); this.d.log(level, msg);
  }

  async run(): Promise<QueueResult | null> {
    if (this.running) return null;
    this.running = true;
    try { return await this.step(); }
    catch (e) { this.once(`error|${(e as Error).message}`, 'error', `DocuWare archive: ${(e as Error).message}`); return null; }
    finally { this.running = false; }
  }

  private async step(): Promise<QueueResult | null> {
    const s = await this.d.settings();
    if (!s.enabled) return null;
    const codes = await this.d.dueBatches();
    if (!codes.length) return null;
    this.d.beginRun?.();
    const now = this.d.now();
    const work: { code: number; item: ArchiveItem }[] = [];
    for (const code of codes) {
      const r = await this.d.batchItems(code);
      if (r.skipped) { this.once(`skip|${code}|${r.skipped}`, 'warn', `DocuWare archive: ${r.skipped}`); continue; }
      for (const item of r.items) if (isDue(r.state.get(item.mailpieceId), now)) work.push({ code, item });
      if (work.length >= MAX_PER_RUN) break;
    }
    if (!work.length) return null;

    let client: DocuwareClient; let cabinet: CabinetField[];
    try {
      client = this.d.client(s);
      cabinet = (await client.cabinet()).fields;
    } catch (e) {
      const msg = e instanceof DocuwareError ? e.message : (e as Error).message;
      this.once(`connect|${msg}`, 'error', `DocuWare archive: ${work.length} mailpiece(s) wait, but ${msg}`);
      return { archived: 0, failed: 0, stopped: msg };
    }
    const problems = buildIndexValues(work[0]!.item.fields, s.mapping, cabinet, s.fixed).problems;
    if (problems.length) {
      const msg = problems.join(' ');
      this.once(`mapping|${msg}`, 'error', `DocuWare archive stopped: ${msg} Fix the field names in Settings (DocuWare archive).`);
      return { archived: 0, failed: 0, stopped: msg };
    }

    const out: QueueResult = { archived: 0, failed: 0 };
    for (const { code, item } of work.slice(0, MAX_PER_RUN)) {
      const id = mailpieceRef(item.fields);
      await this.d.begin(item.mailpieceId);
      try {
        const bytes = await this.d.cut(item);
        const { values } = buildIndexValues(item.fields, s.mapping, cabinet, s.fixed);
        const up = await client.upload({ name: archiveFileName(item.fields), bytes }, values);
        await this.d.done(item.mailpieceId, up.documentId);
        out.archived++;
      } catch (e) {
        const msg = (e as Error).message;
        await this.d.failed(item.mailpieceId, msg);
        out.failed++;
        this.once(`fail|${code}|${msg.replace(id, '')}`, 'warn', `DocuWare archive: ${id} (batch ${code}) not archived: ${msg} It will be tried again.`);
        if (e instanceof DocuwareError && (e.kind === 'network' || e.kind === 'auth' || e.kind === 'config')) { out.stopped = msg; break; }
      }
    }
    if (out.archived > 0) this.d.log('info', `DocuWare archive: ${out.archived} mailpiece${out.archived === 1 ? '' : 's'} archived${out.failed ? `, ${out.failed} failed (will be tried again)` : ''}`);
    return out;
  }
}

/** The queue against the database, the print files in `printDir` and DocuWare as set in the environment. */
export function sqlQueueDeps(pool: sql.ConnectionPool, printDir: string, log: Log, env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch): QueueDeps {
  let cutter = new PrintFileCutter(printDir);
  return {
    beginRun: () => { cutter = new PrintFileCutter(printDir); },
    settings: () => loadDocuwareSettings(pool),
    dueBatches: async () => (await pool.request().query<{ batch_code: number }>(`
      SELECT b.batch_code
      FROM intellidoc.batch AS b
      INNER JOIN intellidoc.v_account_owner AS v ON v.account_id = b.account_id
      INNER JOIN intellidoc.account AS o ON o.account_id = v.owner_account_id
      WHERE b.current_status = N'Docketed' AND o.is_archive_mailpieces = 1 AND b.created_at > DATEADD(DAY, -7, SYSUTCDATETIME())
        AND EXISTS (SELECT 1 FROM intellidoc.batch_file f WHERE f.batch_id = b.batch_id)
        AND EXISTS (SELECT 1 FROM intellidoc.mailpiece m LEFT JOIN intellidoc.mailpiece_archive a ON a.mailpiece_id = m.mailpiece_id
                    WHERE m.batch_id = b.batch_id AND m.is_cancelled = 0 AND m.sequence_number IS NOT NULL AND a.archived_at IS NULL
                      AND (a.last_attempt_at IS NULL OR a.last_attempt_at <= DATEADD(MINUTE, -(CASE WHEN a.attempts >= 7 THEN 240 ELSE CAST(5 * POWER(2.0, a.attempts - 1) AS INT) END), SYSUTCDATETIME())))
      ORDER BY b.created_at, b.batch_code`)).recordset.map((r) => Number(r.batch_code)),
    batchItems: async (code) => {
      const r = await loadArchiveItems(pool, code);
      const state = new Map<number, ArchiveState>();
      if (r.items.length) {
        const rows = (await pool.request().input('c', sql.BigInt, code).query<{ mailpiece_id: number; archived_at: Date | null; attempts: number; last_attempt_at: Date | null }>(`
          SELECT a.mailpiece_id, a.archived_at, a.attempts, a.last_attempt_at
          FROM intellidoc.mailpiece_archive AS a INNER JOIN intellidoc.mailpiece AS m ON m.mailpiece_id = a.mailpiece_id
          INNER JOIN intellidoc.batch AS b ON b.batch_id = m.batch_id WHERE b.batch_code = @c`)).recordset;
        for (const x of rows) state.set(Number(x.mailpiece_id), { archived: x.archived_at !== null, attempts: Number(x.attempts), lastAttemptAt: x.last_attempt_at });
      }
      return { ...(r.skipped ? { skipped: r.skipped } : {}), items: r.items, state };
    },
    begin: async (id) => { await pool.request().input('m', sql.BigInt, id).query(`
      MERGE intellidoc.mailpiece_archive AS t USING (SELECT @m AS mailpiece_id) AS s ON t.mailpiece_id = s.mailpiece_id
      WHEN MATCHED THEN UPDATE SET attempts = t.attempts + 1, last_attempt_at = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (mailpiece_id, attempts, last_attempt_at) VALUES (s.mailpiece_id, 1, SYSUTCDATETIME());`); },
    done: async (id, doc) => { await pool.request().input('m', sql.BigInt, id).input('d', sql.NVarChar(50), doc)
      .query(`UPDATE intellidoc.mailpiece_archive SET archived_at = SYSUTCDATETIME(), docuware_document_id = @d, last_error = NULL WHERE mailpiece_id = @m`); },
    failed: async (id, msg) => { await pool.request().input('m', sql.BigInt, id).input('e', sql.NVarChar(1000), msg.slice(0, 1000))
      .query(`UPDATE intellidoc.mailpiece_archive SET last_error = @e WHERE mailpiece_id = @m`); },
    cut: (item) => cutter.cut(item),
    client: (s) => docuwareClientFor(s, env, fetchFn),
    log, now: () => new Date(),
  };
}
