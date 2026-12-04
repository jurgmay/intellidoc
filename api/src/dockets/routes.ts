import type { FastifyInstance } from 'fastify';
import { userOf } from '../settings/routes.js';
import type { DocketStore } from './types.js';
import { parseCodes } from './validate.js';

/** Docketing works on batch codes alone and shows no recipient data, so unlike the searches it is not limited to one account. */
export function docketRoutes(app: FastifyInstance, store: DocketStore): void {
  app.get('/api/dockets/batches', async (req) => store.lookup(parseCodes((req.query as Record<string, unknown>)['codes'], 'codes')));
  app.post('/api/dockets/confirm', async (req) => store.confirm(parseCodes((req.body as Record<string, unknown> | null)?.['codes'], 'codes'), userOf(req)));
}
