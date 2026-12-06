import type { FastifyInstance } from 'fastify';
import { ConflictError } from '../errors.js';
import { userOf } from '../settings/routes.js';
import type { DataFilesOutcome, DocketMaker, DocketStore } from './types.js';
import { parseCodes, parseDay, parseHold, parseMake } from './validate.js';

/** Docketing works on batch codes alone and shows no recipient data, so unlike the searches it is not limited to one account. */
export function docketRoutes(app: FastifyInstance, store: DocketStore, maker?: DocketMaker): void {
  app.get('/api/dockets/pending', async () => ({ batches: await store.pending() }));
  app.get('/api/dockets/batches', async (req) => store.lookup(parseCodes((req.query as Record<string, unknown>)['codes'], 'codes')));
  app.post('/api/dockets/confirm', async (req) => {
    const by = userOf(req);
    const body = (req.body as Record<string, unknown> | null) ?? {};
    const codes = parseCodes(body['codes'], 'codes');
    const hold = parseHold(body['hold'], codes);
    // A batch docketed earlier with mailpieces left off is scanned again to docket those; every other batch is docketed as a whole.
    const looked = new Map((await store.lookup(codes)).batches.map((b) => [b.batchCode, b]));
    const releaseCodes = codes.filter((c) => { const b = looked.get(c); return b !== undefined && b.status === 'Docketed' && b.heldSequences.length > 0; });
    const outcome = await store.confirm(codes.filter((c) => !releaseCodes.includes(c)), by, hold);
    if (maker) {
      // The batches are docketed whatever happens to their data files; a problem with those is reported, not thrown.
      let dataFiles: DataFilesOutcome | undefined;
      if (outcome.docketed.length) dataFiles = await maker.dataFiles(outcome.docketed, by).catch((e: Error): DataFilesOutcome => ({ files: [], problems: [`The data files could not be made: ${e.message}`] }));
      for (const code of releaseCodes) {
        const r = await maker.docketHeld(code, by).catch((e: Error) => ({ batchCode: code, problem: `The mailpieces could not be docketed: ${e.message}`, docketed: [], postingDate: null, withBatch: false, dataFiles: { files: [], problems: [] } as DataFilesOutcome }));
        if (r.problem || r.docketed.length === 0) { outcome.refused.push({ code, reason: r.problem ?? 'Nothing was docketed.' }); continue; }
        outcome.released.push({ code, mailpieces: r.docketed.reduce((n, d) => n + d.mailpieces, 0), postingDate: r.postingDate, withBatch: r.withBatch });
        dataFiles = { files: [...(dataFiles?.files ?? []), ...r.dataFiles.files], problems: [...(dataFiles?.problems ?? []), ...r.dataFiles.problems] };
      }
      if (dataFiles) outcome.dataFiles = dataFiles;
    } else for (const code of releaseCodes) outcome.refused.push({ code, reason: 'The left-off mailpieces cannot be docketed here.' });
    return outcome;
  });
  app.get('/api/dockets/spoils', async (req) => store.spoils(parseCodes((req.query as Record<string, unknown>)['codes'], 'codes')));
  if (!maker) return;
  // Scanning the reprints of a batch: its spoils runs are docketed and go on the docket of today (see docs/mrdf-readback.md).
  app.post('/api/dockets/spoils/docket', async (req) => {
    const codes = parseCodes((req.body as Record<string, unknown> | null)?.['codes'], 'codes');
    const by = userOf(req);
    const results = [];
    for (const code of codes) results.push(await maker.docketSpoils(code, by).catch((e: Error) => ({ batchCode: code, problem: `The reprints could not be docketed: ${e.message}`, docketed: [], postingDate: null, withBatch: false, dataFiles: { files: [], problems: [] } })));
    return { results };
  });
  const making = new Set<string>();   // one request at a time for each day, so two people cannot write the same files together
  app.get('/api/dockets/files', async (req) => ({ files: await maker.files(parseDay((req.query as Record<string, unknown>)['date'], 'date')) }));
  app.post('/api/dockets/make', async (req) => {
    const { date, email } = parseMake(req.body);
    if (making.has(date)) throw new ConflictError(`The dockets for ${date} are already being made. Wait for that to finish.`);
    making.add(date);
    try { return await maker.make(date, email, userOf(req)).catch((e: Error) => { throw new ConflictError(e.message); }); } finally { making.delete(date); }
  });
}
