import type { FastifyInstance } from 'fastify';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { userOf } from '../settings/routes.js';
import type { ActivityDeps, ActivityResponse } from './types.js';

const RECENT_POOL = 500; // most finished rows looked at to find the times of the listed jobs

/** What the Activity screen shows: the inbox, what is running now, what finished lately, the newest jobs. Cheap enough to ask every few seconds. */
export function activityRoutes(app: FastifyInstance, { store, inbox, jobs, settings }: ActivityDeps): void {
  app.get('/api/activity', async (): Promise<ActivityResponse> => {
    const setting = await settings.read();
    const shown = typeof setting.activityRowsShown === 'number' && setting.activityRowsShown >= 1 ? Math.min(500, Math.floor(setting.activityRowsShown)) : 30;
    const [files, running, pool, jobRows, fileCustomers, priorities, collecting] = await Promise.all([inbox.list(), store.running(), store.recent(RECENT_POOL), jobs.list({ search: null, status: null, from: null, to: null, limit: 40 }), store.fileCustomers(), store.priorities(), store.collecting()]);
    // A finished job's start and duration come from the import and PDF check rows that made it, so keep those for every job listed
    // even when they are older than the rows shown (a batch of imports pushes them past the limit).
    const stem = (name: string): string => name.replace(/\.[^.]+$/, '').toLowerCase();
    const jobIds = new Set(jobRows.map((j) => j.id)), jobStems = new Set(jobRows.map((j) => j.baseName.toLowerCase()));
    const recent = [...pool.slice(0, shown), ...pool.slice(shown).filter((r) => r.state === 'Done' && (r.jobId !== null ? jobIds.has(r.jobId) : jobStems.has(stem(r.label))))];
    return { inbox: files, inboxUnavailable: await inbox.unavailable(), running, recent, jobs: jobRows, fileCustomers, autoCompose: setting.autoCompose === true, priorities, collecting };
  });

  /** The file stem from a request body: lower case, because the watcher and the print-file maker match stems without regard to case. */
  const stemOf = (body: unknown): string => {
    const v = (body as { baseName?: unknown } | null)?.baseName;
    if (typeof v !== 'string' || v.trim() === '' || v.length > 260) throw new ValidationError({ baseName: 'Give the file name without its extension (at most 260 characters).' });
    return v.trim().toLowerCase();
  };
  /** "Do next": moves a waiting job (or an inbox file) to the front of its queue. Something already running is not interrupted. */
  app.post('/api/activity/prioritise', async (req) => { await store.prioritise(stemOf(req.body)); return { ok: true }; });
  app.post('/api/activity/unprioritise', async (req) => { await store.unprioritise(stemOf(req.body)); return { ok: true }; });

  /** "Start now": a job waiting for more chunks is imported at the watcher's next pass instead of when its wait ends. Chunks still in the inbox are not part of it. */
  app.post('/api/activity/start-collecting', async (req) => {
    const v = (req.body as { key?: unknown } | null)?.key;
    if (typeof v !== 'string' || v.trim() === '' || v.length > 60) throw new ValidationError({ key: 'Say which waiting job to start.' });
    if (!(await store.startCollecting(v.trim()))) throw new ConflictError('That job is no longer waiting for chunks.');
    return { ok: true };
  });

  /** Deletes a job that is still waiting (no print files yet) with all its data. Administrators only (see ADMIN_ONLY); the files in the Processed folder are left alone. */
  app.post('/api/activity/delete-job', async (req) => {
    const v = (req.body as { jobId?: unknown } | null)?.jobId;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new ValidationError({ jobId: 'Say which job to delete.' });
    return { ok: true, ...(await store.deleteJob(v, userOf(req))) };
  });

  const failedRow = async (raw: string) => {
    const id = Number(raw);
    const row = Number.isInteger(id) && id > 0 ? await store.get(id) : null;
    if (!row) throw new NotFoundError('Activity row not found');
    if (row.state !== 'Failed') throw new ConflictError('Only a failed row can be retried or cleared.');
    return row;
  };
  /** Puts a failed import or PDF check back in the inbox for the watcher to take again, and takes the failed row off the list. (Print files are retried with the job's own compose route.) */
  app.post<{ Params: { id: string } }>('/api/activity/:id/retry', async (req) => {
    const row = await failedRow(req.params.id);
    if (row.kind === 'Print files') throw new ConflictError('Print files are retried by making them again for the job.');
    const why = await inbox.unavailable();
    if (why) throw new ConflictError(why);
    const restored = await inbox.restoreFailed(row.label, row.kind === 'Import');
    await store.dismiss(row.id);
    return { restored };
  });
  /** Takes a failed row off the list without doing anything else (used once its print files have been made again). */
  app.post<{ Params: { id: string } }>('/api/activity/:id/dismiss', async (req) => { const row = await failedRow(req.params.id); await store.dismiss(row.id); return { ok: true }; });
}
