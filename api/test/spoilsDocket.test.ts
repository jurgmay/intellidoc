import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryCostingStore } from '../src/costing/memoryStore.js';
import { MemoryCustomerStore } from '../src/customers/memoryStore.js';
import { MemoryDocketMaker } from '../src/dockets/memoryMaker.js';
import { MemoryDocketStore } from '../src/dockets/memoryStore.js';
import { MemoryPostalStore } from '../src/postal/memoryStore.js';
import { MemoryRecipientStore } from '../src/recipients/memoryStore.js';
import { MemoryReferenceStore } from '../src/reference/memoryStore.js';
import { MemoryReportStore } from '../src/reports/memoryStore.js';
import { MemoryRepriceStore } from '../src/reprice/memoryStore.js';
import { MemorySettingsStore } from '../src/settings/store.js';

let app: FastifyInstance; let store: MemoryDocketStore; let maker: MemoryDocketMaker;
beforeEach(async () => {
  store = new MemoryDocketStore(); maker = new MemoryDocketMaker();
  const b = (code: number) => ({ batchId: code, batchCode: code, status: 'Docketed', customer: 'Acme', job: `job-${code}`, service: 'Royal Mail 2nd Class (Letter)', mailingDate: '2026-12-04', mailpieces: 100, docketedAt: '2026-12-04T10:00:00', jobStatus: 'Received', pdfError: null });
  store.batches = [b(1), b(2)];
  store.spoilsInfo.set(1, { running: false, output: { good: 98, bad: 2 }, spoilt: 2, runs: [{ runNumber: 1, mailpieces: 2, sequences: [5, 9], docketedAt: null, docketedBy: null }] });
  maker.spoilsOutcome.set(1, { problem: null, docketed: [{ runNumber: 1, mailpieces: 2 }], postingDate: '2026-12-04', withBatch: true, dataFiles: { files: [], problems: [] } });
  app = await buildApp({ settings: new MemorySettingsStore(), customers: new MemoryCustomerStore(), costing: new MemoryCostingStore(), postal: new MemoryPostalStore(), reprice: new MemoryRepriceStore(),
    recipients: new MemoryRecipientStore(), reports: new MemoryReportStore(), reference: new MemoryReferenceStore(), dockets: store, docketMaker: maker } as never);
});

describe('spoils status', () => {
  it('shows what the inserter said and the spoils runs, in the order asked, and lists unknown codes', async () => {
    const r = (await app.inject({ url: '/api/dockets/spoils?codes=2,1,99' })).json();
    expect(r.unknown).toEqual([99]);
    expect(r.batches.map((x: { batchCode: number }) => x.batchCode)).toEqual([2, 1]);
    expect(r.batches[1]).toMatchObject({ customer: 'Acme', output: { good: 98, bad: 2 }, spoilt: 2, runs: [{ runNumber: 1, sequences: [5, 9], docketedAt: null }] });
    expect(r.batches[0]).toMatchObject({ running: false, output: null, spoilt: null, runs: [] });
  });
  it('refuses codes that are not whole numbers', async () => expect((await app.inject({ url: '/api/dockets/spoils?codes=abc' })).statusCode).toBe(422));
});

describe('scanning the reprints', () => {
  it('dockets the spoils runs of each batch, says whose docket they are on, and records who scanned them', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/dockets/spoils/docket', payload: { codes: [1, 2] } });
    expect(res.statusCode).toBe(200);
    const { results } = res.json();
    expect(results[0]).toMatchObject({ batchCode: 1, problem: null, docketed: [{ runNumber: 1, mailpieces: 2 }], postingDate: '2026-12-04', withBatch: true });
    expect(results[1]).toMatchObject({ batchCode: 2, problem: 'Batch 2 has no spoils run.', docketed: [] });
    expect(maker.spoilsCalls.map(([c]) => c)).toEqual([1, 2]);
  });
  it('reports a failure of one batch without losing the others', async () => {
    const original = maker.docketSpoils.bind(maker);
    maker.docketSpoils = async (code, by) => { if (code === 1) throw new Error('database down'); return original(code, by); };
    const { results } = (await app.inject({ method: 'POST', url: '/api/dockets/spoils/docket', payload: { codes: [1, 2] } })).json();
    expect(results[0].problem).toMatch(/database down/);
    expect(results[1].problem).toBe('Batch 2 has no spoils run.');
  });
  it('refuses a body without codes', async () => expect((await app.inject({ method: 'POST', url: '/api/dockets/spoils/docket', payload: {} })).statusCode).toBe(422));
});
