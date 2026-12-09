import type { FastifyInstance } from 'fastify';
import { ConflictError, NotFoundError } from '../errors.js';
import type { JobDeps } from './types.js';
import { parseCompose, parseJobQuery } from './validate.js';

function idOf(raw: string): number { const n = Number(raw); if (!Number.isInteger(n) || n < 1) throw new NotFoundError('Job not found'); return n; }

/** A to Z by customer name; a customer's own jobs newest first. (The store picks the newest jobs; this only orders them.) */
export const byCustomer = <T extends { customerName: string; id: number }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => a.customerName.localeCompare(b.customerName, 'en-GB', { sensitivity: 'base' }) || b.id - a.id);

export function jobRoutes(app: FastifyInstance, { store, composer }: JobDeps): void {
  const running = new Set<number>(); // a job is composed by one request at a time
  app.get('/api/jobs', async (req) => { const composeUnavailable = await composer.unavailable(); return { rows: byCustomer(await store.list(parseJobQuery(req.query as Record<string, string | undefined>))), canCompose: composeUnavailable === null, composeUnavailable }; });
  app.get<{ Params: { id: string } }>('/api/jobs/:id', async (req) => store.get(idOf(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/jobs/:id/compose', async (req) => {
    const id = idOf(req.params.id);
    const { onlyNew } = parseCompose(req.body);
    const why = await composer.unavailable();
    if (why) throw new ConflictError(why);
    const job = await store.get(id);
    if (job.status !== 'Received') throw new ConflictError(`Job ${id} is "${job.status}". Only a Received job (its PDF checked) can have print files made.`);
    if (running.has(id)) throw new ConflictError(`Print files for job ${id} are already being made. Wait for that to finish.`);
    running.add(id);
    try {
      return await composer.compose(id, onlyNew).catch((e: Error) => { throw new ConflictError(`Could not make the print files for job ${id}: ${e.message}`); });
    } finally { running.delete(id); }
  });
  app.post<{ Params: { id: string } }>('/api/jobs/:id/email-run-sheets', async (req) => {
    const id = idOf(req.params.id);
    const job = await store.get(id);
    if (job.batchCount === 0) throw new ConflictError(`Job ${id} has no batches, so there are no run sheets to send.`);
    const r = await composer.emailRunSheets(id).catch((e: Error) => { throw new ConflictError(`Could not e-mail the run sheets for job ${id}: ${e.message}`); });
    if (!r.sent) throw new ConflictError(r.error ?? 'The run sheets were not sent.');
    return r;
  });
  app.get<{ Params: { id: string } }>('/api/jobs/:id/run-sheets.pdf', async (req, reply) => {
    const id = idOf(req.params.id);
    const job = await store.get(id);
    if (job.batchCount === 0) throw new ConflictError(`Job ${id} has no batches, so there are no run sheets.`);
    const f = await composer.runSheetsPdf(id).catch((e: Error) => { throw new ConflictError(`Could not make the run sheets for job ${id}: ${e.message}`); });
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="${f.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'")}"`).send(Buffer.from(f.bytes));
  });
}
