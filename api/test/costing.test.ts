import { PDFDocument } from 'pdf-lib';
import type { FastifyInstance } from 'fastify';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryRepriceStore } from '../src/reprice/memoryStore.js';
import { MemoryPostalStore } from '../src/postal/memoryStore.js';
import { MemoryCostingStore } from '../src/costing/memoryStore.js';
import { describeModelChange } from '../src/costing/describe.js';
import { CHARGES } from '../src/costing/types.js';
import { MemoryCustomerStore } from '../src/customers/memoryStore.js';
import { MemoryRecipientStore } from '../src/recipients/memoryStore.js';
import { MemoryReportStore } from '../src/reports/memoryStore.js';
import { MemoryReferenceStore } from '../src/reference/memoryStore.js';
import { MemorySettingsStore } from '../src/settings/store.js';
import { putVersioned } from './currentVersion.js';
import { currentVersion } from './currentVersion.js';

let app: FastifyInstance; let store: MemoryCostingStore;
const ODEVO = 1; const HIGH = 2; const SUB = 3; const TOP = 4;

beforeEach(async () => {
  store = new MemoryCostingStore(); store.today = () => '2026-11-21';
  store.customers.set(ODEVO, { id: ODEVO, code: 'ODEVO', name: 'Odevo', mode: 'OWN', inheritsAll: false, parentId: null });
  store.customers.set(HIGH, { id: HIGH, code: 'HIGH', name: 'Highline', mode: 'INHERIT', inheritsAll: false, parentId: ODEVO });
  store.customers.set(SUB, { id: SUB, code: 'SUB', name: 'Sub', mode: 'OWN', inheritsAll: true, parentId: ODEVO });
  store.customers.set(TOP, { id: TOP, code: 'TOP', name: 'Top', mode: 'OWN', inheritsAll: false, parentId: null });
  store.envelopeStock = [{ id: 10, code: 'C5', description: 'C5 window', size: 'C5' }, { id: 11, code: 'C4', description: 'C4 window', size: 'C4' }];
  store.postalRates = [{ id: 1, label: 'RM 2nd letter', format: 'Letter', cost: 0.6, sell: 0.65 }, { id: 2, label: 'RM 1st letter', format: 'Letter', cost: 0.8, sell: 0.9 }];
  app = await buildApp({ settings: new MemorySettingsStore(), customers: new MemoryCustomerStore(), costing: store, postal: new MemoryPostalStore(), reprice: new MemoryRepriceStore(), recipients: new MemoryRecipientStore(), reports: new MemoryReportStore(), reference: new MemoryReferenceStore() });
});
const body = (over: Record<string, unknown> = {}) => ({ name: '2026', validFrom: '2026-01-01', validTo: null, isActive: true, copyFromId: null, ...over });
const post = (customer: number, b: unknown) => app.inject({ method: 'POST', url: `/api/customers/${customer}/costing-models`, payload: b as object });
const put = (id: number, b: unknown) => putVersioned(app, `/api/costing-models/${id}`, b);
const full = (over: Record<string, unknown> = {}) => ({
  name: '2026', validFrom: '2026-01-01', validTo: null, isActive: true, comments: null,
  charges: [{ code: 'HPOD', cost: 0.1, sellPrice: 0.2, adjustment: 0 }, { code: 'MONO_PAGE', cost: 0.02, sellPrice: 0.04, adjustment: 0.005 }],
  envelopes: [{ stockItemId: 10, cost: 0.02, sellPrice: 0.04, adjustment: 0 }], postage: [{ postalRateId: 1, adjustment: 0.05 }, { postalRateId: 2, adjustment: 0 }], ...over,
});

describe('costing models', () => {
  it('lists a customer’s models, newest first, and says which one prices today', async () => {
    await post(ODEVO, body({ name: '2025', validFrom: '2025-01-01', validTo: '2025-12-31' }));
    await post(ODEVO, body());
    const o = (await app.inject({ method: 'GET', url: `/api/customers/${ODEVO}/costing` })).json();
    expect(o.models.map((m: { name: string }) => m.name)).toEqual(['2026', '2025']);
    expect(o).toMatchObject({ mode: 'OWN', source: null, inForceId: 2 });
  });
  it('a model that is switched off or finished does not price today’s mail', async () => {
    await post(ODEVO, body({ isActive: false }));
    await post(ODEVO, body({ name: 'Ended', validFrom: '2025-01-01', validTo: '2025-12-31' }));
    expect((await app.inject({ method: 'GET', url: `/api/customers/${ODEVO}/costing` })).json().inForceId).toBeNull();
  });
  it('a new model can be copied, with every price', async () => {
    const a = (await post(ODEVO, body())).json().id;
    await put(a, full());
    const b = (await post(ODEVO, body({ name: '2027', validFrom: '2027-01-01', copyFromId: a }))).json().id;
    const m = (await app.inject({ method: 'GET', url: `/api/costing-models/${b}` })).json();
    expect(m).toMatchObject({ name: '2027', validFrom: '2027-01-01', copiedFrom: { id: a, name: '2026' } });
    expect(m.charges.find((c: { code: string }) => c.code === 'MONO_PAGE')).toMatchObject({ cost: 0.02, sellPrice: 0.04, adjustment: 0.005 });
    expect(m.envelopes).toHaveLength(1);
    expect(m.postage.find((p: { postalRateId: number }) => p.postalRateId === 1).adjustment).toBe(0.05);
  });
  it('exports a price list as a PDF named for the customer and the list', async () => {
    store.postalRates[0]!.label = 'Royal Mail – 2nd Class (Letter), up to 100g';
    const id = (await post(ODEVO, body({ name: '2026 prices / April' }))).json().id;
    await put(id, full({ name: '2026 prices / April', comments: 'Agreed in January →\nsecond line' }));
    const res = await app.inject({ method: 'GET', url: `/api/costing-models/${id}/price-list.pdf` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('inline; filename="price-list-ODEVO-2026_prices_April.pdf"');
    expect((await PDFDocument.load(res.rawPayload)).getTitle()).toBe('Odevo - 2026 prices / April');
    expect((await app.inject({ method: 'GET', url: '/api/costing-models/999/price-list.pdf' })).statusCode).toBe(404);
  });
  it('shows every charge in order, with zero for the ones that are not set', async () => {
    const id = (await post(ODEVO, body())).json().id;
    const m = (await app.inject({ method: 'GET', url: `/api/costing-models/${id}` })).json();
    expect(m.charges.map((c: { code: string }) => c.code)).toEqual(CHARGES.map((c) => c.code));
    expect(m.charges.every((c: { cost: number; sellPrice: number }) => c.cost === 0 && c.sellPrice === 0)).toBe(true);
  });
  it('a draft with no dates can be kept, never prices mail, and needs a first day before it is switched on', async () => {
    const a = (await post(ODEVO, body())).json().id; const b = (await post(ODEVO, body({ name: 'Other', validFrom: '2027-01-01' }))).json().id;
    expect((await put(a, full({ name: 'Draft A', validFrom: null, isActive: false }))).statusCode).toBe(200);
    expect((await put(b, full({ name: 'Draft B', validFrom: null, isActive: false }))).statusCode).toBe(200);   // two drafts do not clash
    const o = (await app.inject({ method: 'GET', url: `/api/customers/${ODEVO}/costing` })).json();
    expect(o.models.map((m: { validFrom: string | null }) => m.validFrom)).toEqual([null, null]);
    expect(o.inForceId).toBeNull();
    const switchOn = await put(a, full({ name: 'Draft A', validFrom: null, isActive: true }));
    expect(switchOn.statusCode).toBe(422);
    expect(JSON.stringify(switchOn.json())).toMatch(/first day before switching it on/);
    expect((await put(a, full({ name: 'Draft A', validFrom: null, validTo: '2026-12-31', isActive: false }))).statusCode).toBe(422);
    expect((await put(a, full({ name: 'Draft A', validFrom: '2026-02-01', isActive: true }))).statusCode).toBe(200);
  });
  it('a new model still needs a first day', async () => {
    expect((await post(ODEVO, body({ validFrom: null }))).statusCode).toBe(422);
  });
  it('two models cannot start on the same day', async () => {
    await post(ODEVO, body());
    const r = await post(ODEVO, body({ name: 'Again' }));
    expect(r.statusCode).toBe(409);
    expect((await post(TOP, body())).statusCode).toBe(201); // another customer can
  });
  it('checks the details: name, dates, copy source', async () => {
    const r = await post(ODEVO, body({ name: ' ', validFrom: '2026-02-30', validTo: '2025-01-01' }));
    expect(r.statusCode).toBe(422);
    expect(Object.keys(r.json().errors)).toEqual(expect.arrayContaining(['name', 'validFrom']));
    const r2 = await post(ODEVO, body({ validTo: '2025-12-31' }));
    expect(r2.json().errors.validTo).toMatch(/before/);
    expect((await post(ODEVO, body({ validFrom: '2030-01-01', copyFromId: 999 }))).statusCode).toBe(404);
  });
  it('saves charges, envelope prices and postage adjustments, and drops zero postage adjustments', async () => {
    const id = (await post(ODEVO, body())).json().id;
    const r = await put(id, full({ comments: 'Agreed in January' }));
    expect(r.statusCode).toBe(200);
    expect(r.json().comments).toBe('Agreed in January');
    expect(r.json().charges.find((c: { code: string }) => c.code === 'HPOD')).toMatchObject({ cost: 0.1, sellPrice: 0.2 });
    expect(r.json().envelopes[0]).toMatchObject({ stockItemId: 10, stockCode: 'C5', sellPrice: 0.04 });
    expect(store.models.get(id)!.input.postage).toEqual([{ postalRateId: 1, adjustment: 0.05 }]);
  });
  it('an envelope is chargeable unless it is saved as not chargeable', async () => {
    const id = (await post(ODEVO, body())).json().id;
    const env = (extra: Record<string, unknown>) => full({ envelopes: [{ stockItemId: 10, cost: 0.02, sellPrice: 0.04, adjustment: 0, ...extra }] });
    expect((await put(id, env({}))).json().envelopes[0].chargeable).toBe(true);
    expect((await put(id, env({ chargeable: false }))).json().envelopes[0].chargeable).toBe(false);
    expect(store.audit.at(-1)!.summary).toMatch(/chargeable yes → no/);
    expect((await put(id, env({ chargeable: 'no' }))).json().errors['envelopes.0.chargeable']).toMatch(/yes or no/);
  });
  it('rejects prices that make no sense, naming the field', async () => {
    const id = (await post(ODEVO, body())).json().id;
    const r = await put(id, full({
      charges: [{ code: 'HPOD', cost: -1, sellPrice: 0.12345, adjustment: 0 }, { code: 'HPOD', cost: 0, sellPrice: 0, adjustment: 0 }, { code: 'GEO', cost: 0, sellPrice: 0, adjustment: 0 }, { code: 'BAGGING', cost: 'x', sellPrice: 0, adjustment: -0.5 }],
      envelopes: [{ stockItemId: 10, cost: 0, sellPrice: 0, adjustment: 0 }, { stockItemId: 10, cost: 0, sellPrice: 0, adjustment: 0 }, { stockItemId: 99, cost: 0, sellPrice: 0, adjustment: 0 }],
    }));
    expect(r.statusCode).toBe(422);
    const e = r.json().errors;
    expect(e['charges.0.cost']).toMatch(/negative/);
    expect(e['charges.0.sellPrice']).toMatch(/4 decimal/);
    expect(e['charges.1.code']).toMatch(/once/);
    expect(e['charges.2.code']).toMatch(/Unknown/);
    expect(e['charges.3.cost']).toMatch(/number/);
    expect(e['charges.3.adjustment']).toBeUndefined(); // an adjustment can be negative
    expect(e['envelopes.1.stockItemId']).toMatch(/once/);
  });
  it('rejects an envelope or postal rate that does not exist', async () => {
    const id = (await post(ODEVO, body())).json().id;
    const r = await put(id, full({ envelopes: [{ stockItemId: 99, cost: 0, sellPrice: 0, adjustment: 0 }] }));
    expect(r.statusCode).toBe(422);
    expect(r.json().errors['envelopes.0.stockItemId']).toMatch(/does not exist/);
    expect((await put(id, full({ postage: [{ postalRateId: 77, adjustment: 1 }] }))).json().errors['postage.0.postalRateId']).toMatch(/does not exist/);
  });
  it('moving a model onto another model’s start day is refused', async () => {
    await post(ODEVO, body());
    const b = (await post(ODEVO, body({ name: 'Later', validFrom: '2027-01-01' }))).json().id;
    expect((await put(b, full({ name: 'Later', validFrom: '2026-01-01' }))).statusCode).toBe(409);
  });
  it('a model that has priced mail cannot be deleted; an unused one can', async () => {
    const used = (await post(ODEVO, body())).json().id; store.models.get(used)!.mailpieceCount = 3;
    const free = (await post(ODEVO, body({ name: 'Free', validFrom: '2027-01-01' }))).json().id;
    const r = await app.inject({ method: 'DELETE', url: `/api/costing-models/${used}` });
    expect(r.statusCode).toBe(409); expect(r.json().error).toMatch(/3 mailpieces/);
    expect((await app.inject({ method: 'DELETE', url: `/api/costing-models/${free}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/api/costing-models/${free}` })).statusCode).toBe(404);
  });
  it('deleting the model another was copied from keeps the copy', async () => {
    const a = (await post(ODEVO, body())).json().id;
    const b = (await post(ODEVO, body({ name: 'Copy', validFrom: '2027-01-01', copyFromId: a }))).json().id;
    await app.inject({ method: 'DELETE', url: `/api/costing-models/${a}` });
    expect((await app.inject({ method: 'GET', url: `/api/costing-models/${b}` })).json().copiedFrom).toBeNull();
  });
});

describe('costing mode and inheriting', () => {
  it('a customer that inherits shows its source and the source’s models, read only', async () => {
    await post(ODEVO, body());
    const o = (await app.inject({ method: 'GET', url: `/api/customers/${HIGH}/costing` })).json();
    expect(o).toMatchObject({ mode: 'INHERIT', source: { id: ODEVO, code: 'ODEVO' }, inForceId: 1 });
    expect(o.models).toEqual([]);
    expect(o.sourceModels).toHaveLength(1);
  });
  it('a customer can switch between its own prices and its parent’s, and the change is logged', async () => {
    const put = (id: number, mode: string) => app.inject({ method: 'PUT', url: `/api/customers/${id}/costing-mode`, payload: { mode } });
    expect((await put(HIGH, 'OWN')).json()).toMatchObject({ mode: 'OWN', source: null });
    expect((await put(HIGH, 'INHERIT')).json().source).toMatchObject({ code: 'ODEVO' });
    expect(store.audit.map((a) => a.summary)).toEqual(['Costing: parent’s prices → own prices', 'Costing: own prices → parent’s prices']);
    expect((await put(HIGH, 'SIDEWAYS')).statusCode).toBe(422);
  });
  it('a customer with no parent cannot take its parent’s prices; a sub-account cannot choose', async () => {
    const put = (id: number, mode: string) => app.inject({ method: 'PUT', url: `/api/customers/${id}/costing-mode`, payload: { mode } });
    expect((await put(TOP, 'INHERIT')).statusCode).toBe(422);
    expect((await put(SUB, 'OWN')).statusCode).toBe(409);
    expect((await app.inject({ method: 'GET', url: `/api/customers/${SUB}/costing` })).json()).toMatchObject({ inheritsAll: true, source: { id: ODEVO } });
  });
  it('an unknown customer is a 404', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/customers/99/costing' })).statusCode).toBe(404);
  });
});

describe('what the change log says', () => {
  it('names each price that changed, before and after', async () => {
    const id = (await post(ODEVO, body())).json().id;
    await put(id, full());
    await put(id, full({ name: '2026 revised', charges: [{ code: 'HPOD', cost: 0.1, sellPrice: 0.25, adjustment: 0 }, { code: 'MONO_PAGE', cost: 0.02, sellPrice: 0.04, adjustment: 0.005 }], postage: [{ postalRateId: 1, adjustment: 0.1 }] }));
    const line = store.audit.at(-1)!.summary;
    expect(line).toContain('name "2026" → "2026 revised"');
    expect(line).toContain('H-POD processing: sell 0.2 → 0.25');
    expect(line).toContain('postage RM 2nd letter: adjustment 0.05 → 0.1');
    expect(line).not.toContain('Mono page');
  });
  it('says nothing when nothing changed', async () => {
    const id = (await post(ODEVO, body())).json().id;
    await put(id, full());
    const n = store.audit.length;
    await put(id, full());
    expect(store.audit).toHaveLength(n);
    expect(describeModelChange('x', full() as never, full() as never, String, String, String)).toBeNull();
  });
});

describe('two people editing the same costing model', () => {
  it('refuses a save made against an older version, or with none', async () => {
    const id = (await post(ODEVO, body())).json().id;
    const url = `/api/costing-models/${id}`;
    const payload = full();
    const v1 = await currentVersion(app, url);
    expect((await app.inject({ method: 'PUT', url, payload: { ...payload, rowVersion: v1 } })).statusCode).toBe(200);
    expect(await currentVersion(app, url)).not.toBe(v1);
      const stale = await app.inject({ method: 'PUT', url, payload: { ...payload, rowVersion: v1 } });
      expect(stale.statusCode, url).toBe(409);
      expect(stale.json().error, url).toMatch(/Someone else has changed this/);
      const missing = await app.inject({ method: 'PUT', url, payload });
      expect(missing.statusCode, url).toBe(422);
      expect(missing.json().errors.rowVersion, url).toBeTruthy();
      const malformed = await app.inject({ method: 'PUT', url, payload: { ...payload, rowVersion: 'abc' } });
      expect(malformed.statusCode, url).toBe(422);
  });
});

describe('the Costing page', () => {
  type C = { code: string; label: string; version: number; cost: number; sellPrice: number; adjustment: number; builtIn: boolean; priceListCount: number };
  type G = { id: number; name: string; version: number; charges: C[] };
  const setup = async (): Promise<G[]> => (await app.inject({ method: 'GET', url: '/api/costing/setup' })).json().groups;
  const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, ...(payload ? { payload } : {}) });
  const chargeOf = async (code: string): Promise<C> => (await setup()).flatMap((g) => g.charges).find((c) => c.code === code)!;
  const order = (groups: G[]) => ({ groups: groups.map((g) => ({ id: g.id, charges: g.charges.map((c) => c.code) })) });
  const price = async (code: string, cost: number, sellPrice: number, adjustment = 0) => send('PUT', '/api/costing/defaults', { prices: [{ code, version: (await chargeOf(code)).version, cost, sellPrice, adjustment }] });
  const addCharge = async (label: string, over: object = {}): Promise<C> => {
    const groups = (await send('POST', '/api/costing/charges', { groupId: (await setup())[0]!.id, label, basis: 'SHEET', appliesWhen: 'ALWAYS', sellOnly: false, ...over })).json().groups as G[];
    return groups.flatMap((g) => g.charges).find((c) => c.label === label)!;
  };

  it('exports the default costing model as a PDF, over as many pages as it needs', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/costing/default.pdf' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toMatch(/default-costing-model-\d{4}-\d{2}-\d{2}\.pdf/);
    const pages = (await PDFDocument.load(res.rawPayload)).getPageCount();
    // a name with no spaces to break at, and characters the font does not have, must not stop it
    for (let i = 0; i < 25; i++) await addCharge(`${'W'.repeat(80)} → ✓ ${i}`);
    const bigger = await app.inject({ method: 'GET', url: '/api/costing/default.pdf' });
    expect((await PDFDocument.load(bigger.rawPayload)).getPageCount()).toBeGreaterThan(pages);
  });

  it('starts with the standard groups and charges', async () => {
    const groups = await setup();
    expect(groups.map((g) => g.name)).toEqual(['Print', 'Enclosing and inserts', 'Adjustments']);
    expect(groups.flatMap((g) => g.charges.map((c) => c.code))).toEqual(CHARGES.map((c) => c.code));
  });

  it('creates, renames and deletes groups, keeping names unique and full groups', async () => {
    const made = await send('POST', '/api/costing/groups', { name: ' Inserts ' });
    expect(made.statusCode).toBe(201);
    const g = (made.json().groups as G[]).at(-1)!;
    expect(g).toMatchObject({ name: 'Inserts', charges: [] });
    expect((await send('POST', '/api/costing/groups', { name: 'print' })).json().errors.name).toMatch(/already/);
    expect((await send('PUT', `/api/costing/groups/${g.id}`, { name: 'Extras', version: g.version })).statusCode).toBe(200);
    expect((await send('PUT', `/api/costing/groups/${g.id}`, { name: 'Old', version: g.version })).statusCode).toBe(409);
    expect((await send('DELETE', `/api/costing/groups/${(await setup())[0]!.id}`)).statusCode).toBe(409);
    expect((await send('DELETE', `/api/costing/groups/${g.id}`)).statusCode).toBe(200);
    expect((await setup()).map((x) => x.name)).not.toContain('Extras');
  });

  it('adds a charge, and it appears in every price list at zero', async () => {
    const list = (await post(ODEVO, body())).json().id;
    const c = await addCharge('Folding');
    expect((await setup())[0]!.charges.at(-1)).toMatchObject({ code: c.code, label: 'Folding', builtIn: false });
    const m = (await app.inject({ method: 'GET', url: `/api/costing-models/${list}` })).json();
    expect(m.charges.find((x: { code: string }) => x.code === c.code)).toMatchObject({ label: 'Folding', group: 'Print', sellOnly: false, cost: 0, sellPrice: 0 });
    expect((await send('POST', '/api/costing/charges', { groupId: 1, label: 'folding', basis: 'SHEET', appliesWhen: 'ALWAYS', sellOnly: false })).statusCode).toBe(422);
    expect((await send('POST', '/api/costing/charges', { groupId: 1, label: 'X', basis: 'WEEK', appliesWhen: 'ALWAYS', sellOnly: false })).json().errors.basis).toBeTruthy();
  });

  it('starts every new price list from the default costing model, but leaves existing lists and copies alone', async () => {
    const before = (await post(ODEVO, body({ name: 'Before' }))).json().id;
    expect((await price('MONO_PAGE', 0.02, 0.05, 0.01)).statusCode).toBe(200);
    const after = (await post(TOP, body({ name: 'After' }))).json().id;
    const mono = async (id: number) => (await app.inject({ method: 'GET', url: `/api/costing-models/${id}` })).json().charges.find((c: { code: string }) => c.code === 'MONO_PAGE');
    expect(await mono(after)).toMatchObject({ cost: 0.02, sellPrice: 0.05, adjustment: 0.01 });
    expect(await mono(before)).toMatchObject({ cost: 0, sellPrice: 0 });
    const copy = (await post(ODEVO, body({ name: 'Copy', validFrom: '2027-01-01', copyFromId: before }))).json().id;
    expect(await mono(copy)).toMatchObject({ sellPrice: 0 });
    expect(store.audit.map((a) => a.summary)).toContain('Created costing model "After" (from the default costing model)');
  });

  it('refuses default prices read before someone else changed them, and writes none of them', async () => {
    const hpod = await chargeOf('HPOD'); const mono = await chargeOf('MONO_PAGE');
    await price('MONO_PAGE', 1, 2);
    const res = await send('PUT', '/api/costing/defaults', { prices: [
      { code: 'HPOD', version: hpod.version, cost: 5, sellPrice: 5, adjustment: 0 }, { code: 'MONO_PAGE', version: mono.version, cost: 9, sellPrice: 9, adjustment: 0 }] });
    expect(res.statusCode).toBe(409);
    expect(await chargeOf('HPOD')).toMatchObject({ sellPrice: 0 });
    expect(await chargeOf('MONO_PAGE')).toMatchObject({ sellPrice: 2 });
  });

  it('saves a new order of groups and charges, moving a charge between groups', async () => {
    const groups = await setup();
    const [print, enclosing, adjust] = groups as [G, G, G];
    const moved = { ...enclosing, charges: [print.charges[0]!, ...enclosing.charges] };
    const res = await send('PUT', '/api/costing/order', order([adjust, moved, { ...print, charges: print.charges.slice(1) }]));
    expect(res.statusCode).toBe(200);
    const now = await setup();
    expect(now.map((g) => g.name)).toEqual(['Adjustments', 'Enclosing and inserts', 'Print']);
    expect(now[1]!.charges[0]!.code).toBe('HPOD');
    expect(store.audit.at(-1)!.summary).toBe('Costing: moved "H-POD processing" to Enclosing and inserts');
    // moving does not make someone else's price change stale
    expect((await chargeOf('HPOD')).version).toBe(print.charges[0]!.version);
  });

  it('refuses an order that leaves out a charge added since', async () => {
    const stale = order(await setup());
    await addCharge('Late');
    expect((await send('PUT', '/api/costing/order', stale)).statusCode).toBe(409);
  });

  it('renames a standard charge but will not change how it is counted or delete it', async () => {
    const c = await chargeOf('BAGGING');
    const as = (over: object) => send('PUT', '/api/costing/charges/BAGGING', { label: 'Bagging', basis: 'MAILPIECE', appliesWhen: 'ALWAYS', sellOnly: false, version: c.version, ...over });
    expect((await as({ basis: 'SHEET' })).statusCode).toBe(409);
    expect((await as({ label: 'Poly bag' })).statusCode).toBe(200);
    expect((await send('DELETE', '/api/costing/charges/BAGGING')).statusCode).toBe(409);
  });

  it('deletes an added charge from every price list, unless it has been charged on mail', async () => {
    const c = await addCharge('Folding');
    await price(c.code, 0.1, 0.2);
    const list = (await post(ODEVO, body())).json().id;
    expect((await chargeOf(c.code)).priceListCount).toBe(1);
    store.onPricedMail.add(c.code);
    expect((await send('DELETE', `/api/costing/charges/${c.code}`)).statusCode).toBe(409);
    store.onPricedMail.clear();
    expect((await send('DELETE', `/api/costing/charges/${c.code}`)).statusCode).toBe(200);
    expect(store.models.get(list)!.input.charges.map((x) => x.code)).not.toContain(c.code);
  });

  it('refuses a price list that names a charge that does not exist', async () => {
    const id = (await post(ODEVO, body())).json().id;
    expect((await put(id, full({ charges: [{ code: 'NOPE', cost: 1, sellPrice: 1, adjustment: 0 }] }))).json().errors['charges.0.code']).toBe('Unknown charge');
  });
});
