import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryCostingStore } from '../src/costing/memoryStore.js';
import { MemoryCustomerStore } from '../src/customers/memoryStore.js';
import { MemoryDocketStore, type MemoryDocketBatch } from '../src/dockets/memoryStore.js';
import { docketVerdict } from '../src/dockets/rules.js';
import { MemoryPostalStore } from '../src/postal/memoryStore.js';
import { MemoryRecipientStore } from '../src/recipients/memoryStore.js';
import { MemoryReferenceStore } from '../src/reference/memoryStore.js';
import { MemoryReportStore } from '../src/reports/memoryStore.js';
import { MemoryRepriceStore } from '../src/reprice/memoryStore.js';
import { MemorySettingsStore } from '../src/settings/store.js';

const batch = (code: number, over: Partial<MemoryDocketBatch> = {}): MemoryDocketBatch => ({ batchId: code, batchCode: code, status: 'Enclosed', customer: 'Acme', job: `job-${code}`, service: 'Royal Mail 2nd Class (Letter)',
  mailingDate: '2026-12-04', mailpieces: 10, docketedAt: null, jobStatus: 'Received', pdfError: null, ...over });

let app: FastifyInstance; let store: MemoryDocketStore;
beforeEach(async () => {
  store = new MemoryDocketStore();
  store.batches = [batch(1), batch(2, { status: 'Printed' }), batch(3, { status: 'Docketed', docketedAt: '2026-12-03T15:40:00' }), batch(4, { status: 'Cancelled' }), batch(5, { jobStatus: 'Awaiting PDF' }),
    batch(6, { jobStatus: 'PDF Rejected', pdfError: 'page count differs' }), batch(7, { mailingDate: '2026-12-07' })];
  app = await buildApp({ settings: new MemorySettingsStore(), customers: new MemoryCustomerStore(), costing: new MemoryCostingStore(), postal: new MemoryPostalStore(), reprice: new MemoryRepriceStore(),
    recipients: new MemoryRecipientStore(), reports: new MemoryReportStore(), reference: new MemoryReferenceStore(), dockets: store } as never);
});
const look = (codes: string) => app.inject({ url: `/api/dockets/batches?codes=${codes}` });
const confirm = (codes: unknown) => app.inject({ method: 'POST', url: '/api/dockets/confirm', payload: { codes } as object });

describe('GET /api/dockets/pending', () => {
  it('lists the batches not docketed or cancelled whose PDF has arrived, oldest mailing date first', async () => {
    const res = await app.inject({ url: '/api/dockets/pending' });
    expect(res.statusCode).toBe(200);
    const codes = (res.json().batches as { batchCode: number }[]).map((b) => b.batchCode);
    expect(codes).toEqual([1, 2, 7]);   // 3 is docketed, 4 cancelled, 5 and 6 have no usable PDF; 7 is dated later
    expect(res.json().batches[0]).toMatchObject({ batchCode: 1, canDocket: true });
  });
});

describe('docketVerdict', () => {
  const base = { status: 'Enclosed', jobStatus: 'Received', pdfError: null, docketedAt: null, mailingDate: '2026-12-04', today: '2026-12-04' };
  it('lets an enclosed batch through with nothing to say', () => expect(docketVerdict(base)).toEqual({ canDocket: true, reason: null, warning: null }));
  it('refuses a docketed batch and says when', () => expect(docketVerdict({ ...base, status: 'Docketed', docketedAt: '2026-12-03T15:40:00' }).reason).toBe('Already docketed on 03/12/2026.'));
  it('refuses a cancelled batch, and one whose PDF has not arrived or was rejected', () => {
    expect(docketVerdict({ ...base, status: 'Cancelled' }).canDocket).toBe(false);
    expect(docketVerdict({ ...base, jobStatus: 'Awaiting PDF' }).reason).toBe('Waiting for the PDF of its job.');
    expect(docketVerdict({ ...base, jobStatus: 'PDF Rejected', pdfError: 'bad' }).reason).toBe('The PDF of its job was rejected (bad).');
  });
  it('allows a batch not yet enclosed, or due later, with a warning', () => {
    expect(docketVerdict({ ...base, status: 'Created' })).toMatchObject({ canDocket: true, warning: 'It has not been recorded as enclosed (status Created).' });
    expect(docketVerdict({ ...base, mailingDate: '2026-12-07' }).warning).toBe('Its mailing date is 07/12/2026, later than today.');
  });
});

describe('looking batches up', () => {
  it('returns each batch in the order asked, with whether it can be docketed and why not, and lists unknown codes', async () => {
    const r = (await look('2,1,3,4,5,6,99')).json();
    expect(r.batches.map((b: { batchCode: number }) => b.batchCode)).toEqual([2, 1, 3, 4, 5, 6]);
    expect(r.unknown).toEqual([99]);
    const by = (c: number) => r.batches.find((b: { batchCode: number }) => b.batchCode === c);
    expect(by(1)).toMatchObject({ canDocket: true, reason: null, warning: null, customer: 'Acme', mailpieces: 10 });
    expect(by(2)).toMatchObject({ canDocket: true, warning: expect.stringContaining('not been recorded as enclosed') });
    expect(by(3)).toMatchObject({ canDocket: false, reason: 'Already docketed on 03/12/2026.' });
    expect(by(5).reason).toBe('Waiting for the PDF of its job.');
    expect(by(6).reason).toBe('The PDF of its job was rejected (page count differs).');
  });
  it('refuses codes that are not whole numbers, none, or more than 200', async () => {
    expect((await look('abc')).statusCode).toBe(422);
    expect((await look('1,-2')).statusCode).toBe(422);
    expect((await look('')).statusCode).toBe(422);
    expect((await look(Array.from({ length: 201 }, (_, i) => i + 1).join(','))).statusCode).toBe(422);
  });
  it('ignores a code given twice', async () => expect((await look('1,1')).json().batches).toHaveLength(1));
});

describe('confirming', () => {
  it('dockets the ones that can be, refuses the rest with the reason, and records who did it', async () => {
    const r = (await confirm([1, 2, 3, 5, 99])).json();
    expect(r.docketed).toEqual([1, 2]);
    expect(r.refused).toEqual([{ code: 3, reason: 'Already docketed on 03/12/2026.' }, { code: 5, reason: 'Waiting for the PDF of its job.' }, { code: 99, reason: 'No batch has this code.' }]);
    expect(store.batches.filter((b) => b.status === 'Docketed').map((b) => b.batchCode)).toEqual([1, 2, 3]);
    expect(store.events).toEqual([[1, 'system'], [2, 'system']]);
  });
  it('refuses a second confirm of the same batch', async () => {
    await confirm([1]);
    expect((await confirm([1])).json()).toMatchObject({ docketed: [], refused: [{ code: 1 }] });
  });
  it('refuses a body without codes', async () => {
    expect((await confirm([])).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/api/dockets/confirm', payload: {} as object })).statusCode).toBe(422);
  });
});
