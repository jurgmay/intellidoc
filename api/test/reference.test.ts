import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryCostingStore } from '../src/costing/memoryStore.js';
import { MemoryCustomerStore } from '../src/customers/memoryStore.js';
import { MemoryPostalStore } from '../src/postal/memoryStore.js';
import { MemoryReferenceStore } from '../src/reference/memoryStore.js';
import { MemoryRepriceStore } from '../src/reprice/memoryStore.js';
import { MemoryRecipientStore } from '../src/recipients/memoryStore.js';
import { MemoryReportStore } from '../src/reports/memoryStore.js';
import { MemorySettingsStore } from '../src/settings/store.js';
import { normaliseAnonymous } from '../src/reference/rules.js';
import { putVersioned } from './currentVersion.js';
import { currentVersion } from './currentVersion.js';

let app: FastifyInstance; let store: MemoryReferenceStore;
const put = (url: string, payload: unknown) => putVersioned(app, url, payload);
const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });
const get = (url: string) => app.inject({ method: 'GET', url });
beforeEach(async () => {
  store = new MemoryReferenceStore();
  app = await buildApp({ settings: new MemorySettingsStore(), customers: new MemoryCustomerStore(), costing: new MemoryCostingStore(), postal: new MemoryPostalStore(), reprice: new MemoryRepriceStore(),
    recipients: new MemoryRecipientStore(), reports: new MemoryReportStore(), reference: store });
});

describe('anonymous addressee normalisation', () => {
  it('matches what the import does to a line, then removes the spaces', () => {
    expect(normaliseAnonymous('The Occupier')).toBe('THEOCCUPIER');
    expect(normaliseAnonymous('  the-  occupier. ')).toBe('THEOCCUPIER');
    expect(normaliseAnonymous('Mr & Mrs Smith')).toBe('MRANDMRSSMITH');
    expect(normaliseAnonymous("The Home Owner's")).toBe('THEHOMEOWNERS');
  });
});

describe('papers', () => {
  it('lists them with what they are used by', async () => {
    const r = (await get('/api/reference/papers')).json().papers;
    expect(r.map((p: { name: string }) => p.name)).toEqual(['A4 Plain', 'A4 White']);
    expect(r.find((p: { name: string }) => p.name === 'A4 White').usedBy).toBe(3);
  });
  it('changes the batch name and code, and logs it', async () => {
    const r = await put('/api/reference/papers/2', { batchName: ' A4 WHITE ', paperCode: 'P-1' });
    expect(r.statusCode).toBe(204);
    expect(store.paperRows[1]).toMatchObject({ batchName: 'A4 WHITE', paperCode: 'P-1' });
    const h = (await get('/api/reference/history')).json().rows;
    expect(h[0].summary).toBe('Paper "A4 Plain": batch name A4 PLAIN -> A4 WHITE, paper code not set -> P-1');
  });
  it('logs nothing when nothing changed, and needs a batch name', async () => {
    await put('/api/reference/papers/1', { batchName: 'A4 WHITE', paperCode: null });
    expect(store.log).toHaveLength(0);
    const bad = await put('/api/reference/papers/1', { batchName: '  ' });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().errors.batchName).toContain('required');
  });
  it('deletes an unused paper but not one that is in use', async () => {
    expect((await app.inject({ method: 'DELETE', url: '/api/reference/papers/1' })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: '/api/reference/papers/2' })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: '/api/reference/papers/2' })).statusCode).toBe(404);
  });
});

describe('postal formats', () => {
  it('lists them smallest first', async () => {
    const f = (await get('/api/reference/postal-formats')).json().formats;
    expect(f.map((x: { name: string }) => x.name)).toEqual(['Letter', 'Large Letter', 'Small Parcel']);
  });
  it('changes the limits and logs it; the name and rank cannot be changed', async () => {
    const r = await put('/api/reference/postal-formats/1', { name: 'Hacked', rank: 9, maxWeightG: 120, maxThicknessMm: 6.5, maxSheets: null, maxLengthMm: 245, maxWidthMm: 170.5 });
    expect(r.statusCode).toBe(204);
    expect(store.formatRows[0]).toMatchObject({ name: 'Letter', rank: 1, maxWeightG: 120, maxThicknessMm: 6.5, maxSheets: null, maxLengthMm: 245, maxWidthMm: 170.5 });
    expect((await get('/api/reference/history')).json().rows[0].summary).toBe('Postal format "Letter": maximum weight 100g -> 120g, maximum thickness 5 -> 6.5 mm, maximum sheets 16 -> not set, maximum length 240 mm -> 245 mm, maximum width 165 mm -> 170.5 mm');
  });
  it('keeps the formats in order: a bigger one cannot take less than a smaller one', async () => {
    const low = await put('/api/reference/postal-formats/2', { maxWeightG: 90, maxThicknessMm: 25, maxSheets: 125, maxLengthMm: 353, maxWidthMm: 250 });
    expect(low.statusCode).toBe(422);
    expect(low.body).toContain('Letter');
    const high = await put('/api/reference/postal-formats/1', { maxWeightG: 800, maxThicknessMm: 5, maxSheets: 16, maxLengthMm: 240, maxWidthMm: 165 });
    expect(high.statusCode).toBe(422);
    expect(high.body).toContain('Large Letter');
    expect(store.log).toHaveLength(0);
  });
  it('keeps the sizes in order too, and every format must have a length and a width', async () => {
    const wide = await put('/api/reference/postal-formats/2', { maxWeightG: 750, maxThicknessMm: 25, maxSheets: 125, maxLengthMm: 239, maxWidthMm: 165 });
    expect(wide.statusCode).toBe(422); expect(wide.json().errors.maxLengthMm).toContain('Letter');
    const tall = await put('/api/reference/postal-formats/1', { maxWeightG: 100, maxThicknessMm: 5, maxSheets: 16, maxLengthMm: 300, maxWidthMm: 251 });
    expect(tall.statusCode).toBe(422); expect(tall.json().errors.maxWidthMm).toContain('Large Letter');
  });
  it('validates the numbers', async () => {
    const ok = { maxWeightG: 100, maxLengthMm: 240, maxWidthMm: 165 };
    expect((await put('/api/reference/postal-formats/1', ok)).statusCode).toBe(204);
    for (const body of [{ ...ok, maxWeightG: 0 }, { ...ok, maxWeightG: 1.5 }, { ...ok, maxThicknessMm: -1 }, { ...ok, maxThicknessMm: 1.234 }, { ...ok, maxSheets: 0 },
      { maxWeightG: 100 }, { ...ok, maxLengthMm: null }, { ...ok, maxWidthMm: undefined }, { ...ok, maxLengthMm: 0 }, { ...ok, maxWidthMm: -5 }, { ...ok, maxLengthMm: 240.123 }, { ...ok, maxLengthMm: 'wide' },
      { ...ok, maxLengthMm: 160, maxWidthMm: 165 }, {}]) {
      expect((await put('/api/reference/postal-formats/1', body)).statusCode, JSON.stringify(body)).toBe(422);
    }
  });
  it('404s an unknown format', async () => { expect((await put('/api/reference/postal-formats/99', { maxWeightG: 100, maxLengthMm: 240, maxWidthMm: 165 })).statusCode).toBe(404); });
});

describe('anonymous addressees', () => {
  it('adds a name in its normalised form and refuses a duplicate in another spelling', async () => {
    const r = await post('/api/reference/anonymous', { text: 'The Home-Owner' });
    expect(r.statusCode).toBe(201);
    expect(r.json().text).toBe('THEHOMEOWNER');
    expect((await get('/api/reference/anonymous')).json().names).toEqual(['THEHOMEOWNER', 'THEOCCUPIER', 'THERESIDENT']);
    expect((await post('/api/reference/anonymous', { text: 'the  occupier' })).statusCode).toBe(409);
    expect((await get('/api/reference/history')).json().rows[0].summary).toBe('Anonymous addressee THEHOMEOWNER added');
  });
  it('refuses empty text or text with no letters or digits', async () => {
    expect((await post('/api/reference/anonymous', { text: '  ' })).statusCode).toBe(422);
    expect((await post('/api/reference/anonymous', { text: '- . -' })).statusCode).toBe(422);
  });
  it('removes a name', async () => {
    expect((await app.inject({ method: 'DELETE', url: '/api/reference/anonymous/THEOCCUPIER' })).statusCode).toBe(204);
    expect((await get('/api/reference/anonymous')).json().names).toEqual(['THERESIDENT']);
    expect((await app.inject({ method: 'DELETE', url: '/api/reference/anonymous/NOBODY' })).statusCode).toBe(404);
  });
});

describe('insert sizes', () => {
  it('lists, adds and removes sizes, and keeps a size that inserts use', async () => {
    const list = async () => (await get('/api/reference/insert-sizes')).json().sizes as { id: number; name: string; usedBy: number }[];
    expect((await list()).map((z) => z.name)).toEqual(['A4', 'DL']);
    const added = await post('/api/reference/insert-sizes', { name: 'A5' });
    expect(added.statusCode).toBe(201);
    expect((await post('/api/reference/insert-sizes', { name: 'a5' })).statusCode).toBe(409);
    expect((await post('/api/reference/insert-sizes', { name: ' ' })).statusCode).toBe(422);
    expect((await app.inject({ method: 'DELETE', url: '/api/reference/insert-sizes/1' })).statusCode).toBe(409); // A4 is used
    expect((await app.inject({ method: 'DELETE', url: `/api/reference/insert-sizes/${added.json().id}` })).statusCode).toBe(204);
    expect((await list()).map((z) => z.name)).toEqual(['A4', 'DL']);
    expect((await get('/api/reference/history')).json().rows.map((r: { summary: string }) => r.summary)).toEqual(expect.arrayContaining(['Insert size A5 added', 'Insert size A5 removed']));
  });
  it('keeps a width and height for each size, which can be changed or cleared and are audited', async () => {
    const list = async () => (await get('/api/reference/insert-sizes')).json().sizes as { id: number; name: string; widthMm: number | null; heightMm: number | null }[];
    expect((await list()).find((z) => z.name === 'A4')).toMatchObject({ widthMm: 210, heightMm: 297 });
    expect((await list()).find((z) => z.name === 'DL')).toMatchObject({ widthMm: null, heightMm: null });
    expect((await put('/api/reference/insert-sizes/2', { widthMm: 99, heightMm: 210 })).statusCode).toBe(204);
    expect((await list()).find((z) => z.name === 'DL')).toMatchObject({ widthMm: 99, heightMm: 210 });
    expect((await put('/api/reference/insert-sizes/2', { widthMm: 99.5, heightMm: null })).statusCode).toBe(204);
    expect((await list()).find((z) => z.name === 'DL')).toMatchObject({ widthMm: 99.5, heightMm: null });
    expect((await get('/api/reference/history')).json().rows.map((r: { summary: string }) => r.summary)).toEqual(expect.arrayContaining(['Insert size DL: width (none) -> 99 mm, height (none) -> 210 mm', 'Insert size DL: width 99 mm -> 99.5 mm, height 210 mm -> (none)']));
    const before = (await get('/api/reference/history')).json().rows.length;
    expect((await put('/api/reference/insert-sizes/2', { widthMm: 99.5, heightMm: null })).statusCode).toBe(204);   // no change: nothing audited
    expect((await get('/api/reference/history')).json().rows.length).toBe(before);
  });
  it('refuses a width or height that is not a positive number with at most 2 decimals, and an unknown size', async () => {
    const bad = await put('/api/reference/insert-sizes/1', { widthMm: 0, heightMm: -3 });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().errors).toMatchObject({ widthMm: 'Width must be a number above 0', heightMm: 'Height must be a number above 0' });
    expect((await put('/api/reference/insert-sizes/1', { widthMm: 10.123, heightMm: 5 })).json().errors.widthMm).toMatch(/2 decimal/);
    expect((await put('/api/reference/insert-sizes/1', { widthMm: '10', heightMm: 5 })).statusCode).toBe(422);
    expect((await put('/api/reference/insert-sizes/99', { widthMm: 1, heightMm: 1 })).statusCode).toBe(404);
  });
});

describe('two people editing the same list entry', () => {
  it('refuses a save made against an older version, or with none, for papers and insert sizes', async () => {
    const cases: [string, Record<string, unknown>][] = [['/api/reference/papers/1', { batchName: 'A4 WHITE', paperCode: 'P1' }], ['/api/reference/insert-sizes/1', { widthMm: 200, heightMm: 290 }]];
    for (const [url, payload] of cases) {
      const v1 = await currentVersion(app, url);
      expect((await app.inject({ method: 'PUT', url, payload: { ...payload, rowVersion: v1 } })).statusCode, url).toBe(204);
      expect(await currentVersion(app, url), url).not.toBe(v1);
      const stale = await app.inject({ method: 'PUT', url, payload: { ...payload, rowVersion: v1 } });
      expect(stale.statusCode, url).toBe(409);
      expect(stale.json().error, url).toMatch(/Someone else has changed this/);
      const missing = await app.inject({ method: 'PUT', url, payload });
      expect(missing.statusCode, url).toBe(422);
      expect(missing.json().errors.rowVersion, url).toBeTruthy();
      const malformed = await app.inject({ method: 'PUT', url, payload: { ...payload, rowVersion: 'abc' } });
      expect(malformed.statusCode, url).toBe(422);
    }
  });
});

describe('bank holidays', () => {
  it('lists them oldest first, adds one with its name, and refuses a day that is already there', async () => {
    const r = await post('/api/reference/bank-holidays', { date: '2027-01-01', name: "New Year's Day" });
    expect(r.statusCode).toBe(201);
    expect((await get('/api/reference/bank-holidays')).json().holidays.map((h: { date: string }) => h.date)).toEqual(['2026-12-25', '2026-12-28', '2027-01-01']);
    expect((await post('/api/reference/bank-holidays', { date: '2027-01-01', name: 'Again' })).statusCode).toBe(409);
    expect((await get('/api/reference/history')).json().rows[0].summary).toBe("Bank holiday 2027-01-01 (New Year's Day) added");
  });
  it('refuses a date that is not a real day, and a missing name', async () => {
    for (const date of ['2027-02-30', '01/01/2027', '', '1999-01-01']) expect((await post('/api/reference/bank-holidays', { date, name: 'X' })).statusCode).toBe(422);
    expect((await post('/api/reference/bank-holidays', { date: '2027-01-01', name: ' ' })).statusCode).toBe(422);
  });
  it('removes one, and answers 404 for one that is not there or is not a date', async () => {
    expect((await app.inject({ method: 'DELETE', url: '/api/reference/bank-holidays/2026-12-25' })).statusCode).toBe(204);
    expect((await get('/api/reference/bank-holidays')).json().holidays).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: '/api/reference/bank-holidays/2026-12-25' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: '/api/reference/bank-holidays/nonsense' })).statusCode).toBe(404);
  });
});
