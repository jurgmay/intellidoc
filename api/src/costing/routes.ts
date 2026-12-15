import type { FastifyInstance } from 'fastify';
import { parseRowVersion } from '../db/rowVersion.js';
import { NotFoundError } from '../errors.js';
import { userOf } from '../settings/routes.js';
import { defaultCostingPdf, priceListPdf } from '../../../ingest/src/costing/pdf.js';
import type { CostingStore } from './types.js';
import { parseCharge, parseDefaults, parseGroup, parseGroupName, parseMode, parseModel, parseNewCharge, parseNewModel, parseOrder } from './validate.js';

type Body = Record<string, unknown> | null;
type IdParams = { id: string };
function idOf(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new NotFoundError('Not found');
  return n;
}

export function costingRoutes(app: FastifyInstance, store: CostingStore): void {
  app.get('/api/costing/lookups', async () => store.lookups());

  // The Costing tab. Every change answers with the whole list, so the page shows what is now saved.
  app.get('/api/costing/setup', async () => store.setup());
  app.get('/api/costing/default.pdf', async (_req, reply) => {
    const now = new Date();
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="default-costing-model-${now.toISOString().slice(0, 10)}.pdf"`)
      .send(Buffer.from(await defaultCostingPdf(await store.setup(), now)));
  });
  app.post('/api/costing/groups', async (req, reply) => {
    await store.createGroup(parseGroupName(req.body as Body), userOf(req));
    return reply.code(201).send(await store.setup());
  });
  app.put<{ Params: IdParams }>('/api/costing/groups/:id', async (req) => {
    const { name, version } = parseGroup(req.body as Body);
    await store.renameGroup(idOf(req.params.id), name, version, userOf(req));
    return store.setup();
  });
  app.delete<{ Params: IdParams }>('/api/costing/groups/:id', async (req) => {
    await store.removeGroup(idOf(req.params.id), userOf(req));
    return store.setup();
  });
  app.post('/api/costing/charges', async (req, reply) => {
    await store.createCharge(parseNewCharge(req.body as Body), userOf(req));
    return reply.code(201).send(await store.setup());
  });
  app.put<{ Params: { code: string } }>('/api/costing/charges/:code', async (req) => {
    const { version, ...input } = parseCharge(req.body as Body);
    await store.updateCharge(req.params.code, input, version, userOf(req));
    return store.setup();
  });
  app.delete<{ Params: { code: string } }>('/api/costing/charges/:code', async (req) => {
    await store.removeCharge(req.params.code, userOf(req));
    return store.setup();
  });
  app.put('/api/costing/defaults', async (req) => {
    await store.saveDefaults(parseDefaults(req.body as Body), userOf(req));
    return store.setup();
  });
  app.put('/api/costing/order', async (req) => {
    await store.saveOrder(parseOrder(req.body as Body), userOf(req));
    return store.setup();
  });
  app.get<{ Params: IdParams }>('/api/customers/:id/costing', async (req) => store.overview(idOf(req.params.id)));
  app.put<{ Params: IdParams }>('/api/customers/:id/costing-mode', async (req) => {
    const id = idOf(req.params.id);
    await store.setMode(id, parseMode(req.body as Body), userOf(req));
    return store.overview(id);
  });
  app.post<{ Params: IdParams }>('/api/customers/:id/costing-models', async (req, reply) =>
    reply.code(201).send({ id: await store.create(idOf(req.params.id), parseNewModel(req.body as Body), userOf(req)) }));
  app.get<{ Params: IdParams }>('/api/costing-models/:id', async (req) => store.model(idOf(req.params.id)));
  // Anyone who can open a price list can export it: the PDF holds what the screen shows.
  app.get<{ Params: IdParams }>('/api/costing-models/:id/price-list.pdf', async (req, reply) => {
    const model = await store.model(idOf(req.params.id));
    const [customer, setup] = await Promise.all([store.customer(model.customerId), store.setup()]);
    const values = new Map(model.charges.map((c) => [c.code, c]));
    const pdf = await priceListPdf({
      customer, name: model.name, validFrom: model.validFrom, validTo: model.validTo, isActive: model.isActive, comments: model.comments,
      groups: setup.groups.map((g) => ({ name: g.name, charges: g.charges.map((c) => {
        const v = values.get(c.code);
        return { label: c.label, basis: c.basis, appliesWhen: c.appliesWhen, sellOnly: c.sellOnly, cost: v?.cost ?? 0, sellPrice: v?.sellPrice ?? 0, adjustment: v?.adjustment ?? 0 };
      }) })),
      envelopes: model.envelopes.map((e) => ({ label: `${e.stockCode ?? 'no code'} - ${e.description}${e.size ? ` (${e.size})` : ''}`, cost: e.cost, sellPrice: e.sellPrice, adjustment: e.adjustment, chargeable: e.chargeable })),
      postage: model.postage.map((p) => ({ label: p.label, cost: p.suggestedCost, sellPrice: p.suggestedSell, adjustment: p.adjustment })),
    }, new Date());
    const file = `price-list-${customer.code}-${model.name}.pdf`.replace(/[^A-Za-z0-9._-]+/g, '_');
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${file}"`).send(Buffer.from(pdf));
  });
  app.put<{ Params: IdParams }>('/api/costing-models/:id', async (req) => {
    const id = idOf(req.params.id);
    const known = new Set((await store.setup()).groups.flatMap((g) => g.charges.map((c) => c.code)));
    await store.update(id, { ...parseModel(req.body as Body, known), rowVersion: parseRowVersion((req.body as Body)?.['rowVersion']) }, userOf(req));
    return store.model(id);
  });
  app.delete<{ Params: IdParams }>('/api/costing-models/:id', async (req, reply) => {
    await store.remove(idOf(req.params.id), userOf(req));
    return reply.code(204).send();
  });
}
