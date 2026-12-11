import sql from 'mssql';

/** Told how far a long step has got: how many of how many (total null when not known) and what it is doing. */
export type Progress = (done: number, total: number | null, detail: string) => void;

const clockUk = (d: Date): string => d.toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export type ActivityKind = 'Import' | 'PDF check' | 'Print files';
export type ActivityState = 'Running' | 'Done' | 'Failed' | 'Abandoned';

/** Where progress goes. The real one writes intellidoc.activity; the Activity screen reads it. */
export interface ActivityLog {
  /** `meta.bytes` is the size of the file the work is about; `withPdf` says a PDF is read as part of it. Both feed the queue's time estimate. */
  start(kind: ActivityKind, label: string, jobId?: number | null, total?: number | null, meta?: { bytes?: number | null; withPdf?: boolean }): Promise<number | null>;
  step(id: number | null, done: number, total: number | null, detail: string): Promise<void>;
  finish(id: number | null, state: 'Done' | 'Failed', detail?: string): Promise<void>;
  /**
   * Like `start` for the print files of one job, but only when no other run of that job is live (a Running row that has reported progress in the last
   * STALE_AFTER_MINUTES). `busy` then says who and since when, and no row is started. The check and the insert are one step, so two programs (the watcher
   * and the web app, or two watchers on one database) cannot both get in. Optional: a log that does not keep track just starts the work.
   */
  startExclusive?(kind: ActivityKind, label: string, jobId: number, total?: number | null, meta?: { bytes?: number | null; withPdf?: boolean }): Promise<{ id: number | null; busy: string | null }>;
  /** Forget a row that turned out to be nothing (e.g. a lone PDF no job was waiting for). */
  drop(id: number | null): Promise<void>;
}

/** A Running row that has not been updated for this long was left by a program that stopped (see `tidy`), so it does not count as live. */
export const STALE_AFTER_MINUTES = 10;

/** Records nothing (the default when no database is wanted for it). */
export const noActivity: ActivityLog = { start: async () => null, step: async () => undefined, finish: async () => undefined, drop: async () => undefined };

/**
 * Writes progress to intellidoc.activity. It never throws and never waits for long: progress is a convenience, so a failure to record it (the database
 * is busy, the table is missing in an old database) must not stop the work it describes. Errors go to `onError` once per run of failures.
 */
export class DbActivity implements ActivityLog {
  private failing = false;
  constructor(private readonly pool: sql.ConnectionPool, private readonly onError: (message: string) => void = () => undefined) {}
  private async safely<T>(f: () => Promise<T>, fallback: T): Promise<T> {
    try { const r = await f(); this.failing = false; return r; }
    catch (e) { if (!this.failing) this.onError(`Could not record progress: ${(e as Error).message}`); this.failing = true; return fallback; }
  }
  start(kind: ActivityKind, label: string, jobId: number | null = null, total: number | null = null, meta: { bytes?: number | null; withPdf?: boolean } = {}): Promise<number | null> {
    return this.safely(async () => (await this.pool.request().input('k', sql.NVarChar(20), kind).input('l', sql.NVarChar(300), label.slice(0, 300)).input('j', sql.BigInt, jobId).input('t', sql.Int, total)
      .input('b', sql.BigInt, meta.bytes ?? null).input('w', sql.Bit, meta.withPdf ?? false)
      .query<{ id: number }>(`INSERT INTO intellidoc.activity (kind, label, job_id, state, step_done, step_total, bytes, with_pdf) OUTPUT INSERTED.activity_id AS id VALUES (@k, @l, @j, N'Running', 0, @t, @b, @w)`)).recordset[0]!.id, null);
  }
  async startExclusive(kind: ActivityKind, label: string, jobId: number, total: number | null = null, meta: { bytes?: number | null; withPdf?: boolean } = {}): Promise<{ id: number | null; busy: string | null }> {
    // If the check itself cannot be made (the table is missing, the database is down) the work goes ahead unrecorded, as `start` does: progress is a convenience.
    return this.safely<{ id: number | null; busy: string | null }>(async () => {
      const tx = new sql.Transaction(this.pool);
      await tx.begin();
      try {
        // One lock per job, held until this transaction ends, so the look and the insert below cannot interleave with another program's.
        const got = (await new sql.Request(tx).input('r', sql.NVarChar(255), `intellidoc.print_files.${jobId}`)
          .query<{ rc: number }>(`DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @r, @LockMode = N'Exclusive', @LockOwner = N'Transaction', @LockTimeout = 5000; SELECT @rc AS rc`)).recordset[0]!.rc;
        if (got < 0) { await tx.rollback(); return { id: null, busy: 'another run is just starting it' }; }
        const live = (await new sql.Request(tx).input('j', sql.BigInt, jobId).input('m', sql.Int, STALE_AFTER_MINUTES)
          .query<{ started_at: Date; updated_at: Date }>(`SELECT TOP (1) started_at, updated_at FROM intellidoc.activity WHERE kind = N'Print files' AND job_id = @j AND state = N'Running' AND updated_at >= DATEADD(MINUTE, -@m, SYSUTCDATETIME()) ORDER BY activity_id`)).recordset[0];
        if (live) { await tx.rollback(); return { id: null, busy: `another run has been making them since ${clockUk(live.started_at)} (last progress ${clockUk(live.updated_at)})` }; }
        const id = (await new sql.Request(tx).input('k', sql.NVarChar(20), kind).input('l', sql.NVarChar(300), label.slice(0, 300)).input('j', sql.BigInt, jobId).input('t', sql.Int, total)
          .input('b', sql.BigInt, meta.bytes ?? null).input('w', sql.Bit, meta.withPdf ?? false)
          .query<{ id: number }>(`INSERT INTO intellidoc.activity (kind, label, job_id, state, step_done, step_total, bytes, with_pdf) OUTPUT INSERTED.activity_id AS id VALUES (@k, @l, @j, N'Running', 0, @t, @b, @w)`)).recordset[0]!.id;
        await tx.commit();
        return { id, busy: null };
      } catch (e) { try { await tx.rollback(); } catch { /* already rolled back */ } throw e; }
    }, { id: null, busy: null });
  }
  async step(id: number | null, done: number, total: number | null, detail: string): Promise<void> {
    if (id === null) return;
    await this.safely(() => this.pool.request().input('i', sql.BigInt, id).input('d', sql.Int, done).input('t', sql.Int, total).input('x', sql.NVarChar(500), detail.slice(0, 500))
      .query('UPDATE intellidoc.activity SET step_done = @d, step_total = @t, detail = @x, updated_at = SYSUTCDATETIME() WHERE activity_id = @i'), undefined);
  }
  async finish(id: number | null, state: 'Done' | 'Failed', detail?: string): Promise<void> {
    if (id === null) return;
    await this.safely(() => this.pool.request().input('i', sql.BigInt, id).input('s', sql.NVarChar(20), state).input('x', sql.NVarChar(500), detail?.slice(0, 500) ?? null)
      .query('UPDATE intellidoc.activity SET state = @s, detail = COALESCE(@x, detail), finished_at = SYSUTCDATETIME(), updated_at = SYSUTCDATETIME() WHERE activity_id = @i'), undefined);
  }
  async drop(id: number | null): Promise<void> {
    if (id === null) return;
    await this.safely(() => this.pool.request().input('i', sql.BigInt, id).query('DELETE FROM intellidoc.activity WHERE activity_id = @i'), undefined);
  }
  /** At start-up: anything Running that has not moved for 10 minutes was left by a program that stopped, and old finished rows are cleared. */
  async tidy(keepDays = 7): Promise<void> {
    await this.safely(() => this.pool.request().input('d', sql.Int, keepDays).query(`
      UPDATE intellidoc.activity SET state = N'Abandoned', finished_at = SYSUTCDATETIME() WHERE state = N'Running' AND updated_at < DATEADD(MINUTE, -10, SYSUTCDATETIME());
      DELETE FROM intellidoc.activity WHERE state <> N'Running' AND COALESCE(finished_at, updated_at) < DATEADD(DAY, -@d, SYSUTCDATETIME());`), undefined);
  }
}
