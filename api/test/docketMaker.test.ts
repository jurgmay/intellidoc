import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryCostingStore } from '../src/costing/memoryStore.js';
import { MemoryCustomerStore } from '../src/customers/memoryStore.js';
import { MemoryDocketMaker } from '../src/dockets/memoryMaker.js';
import { MemoryDocketStore } from '../src/dockets/memoryStore.js';
import { parseDay, parseMake } from '../src/dockets/validate.js';
import { MemoryPostalStore } from '../src/postal/memoryStore.js';
import { MemoryRecipientStore } from '../src/recipients/memoryStore.js';
import { MemoryReferenceStore } from '../src/reference/memoryStore.js';
import { MemoryReportStore } from '../src/reports/memoryStore.js';
import { MemoryRepriceStore } from '../src/reprice/memoryStore.js';
import { MemorySettingsStore } from '../src/settings/store.js';

let app: FastifyInstance; let maker: MemoryDocketMaker;
const deps = (extra: object) => ({ settings: new MemorySettingsStore(), customers: new MemoryCustomerStore(), costing: new MemoryCostingStore(), postal: new MemoryPostalStore(), reprice: new MemoryRepriceStore(),
  recipients: new MemoryRecipientStore(), reports: new MemoryReportStore(), reference: new MemoryReferenceStore(), dockets: new MemoryDocketStore(), ...extra }) as never;
beforeEach(async () => {
  maker = new MemoryDocketMaker();
  maker.outcome = { groups: [{ provider: 'Royal Mail', service: '2nd Class', batches: 2, mailpieces: 30, summaryFile: 'S.xlsx', internationalFiles: [], error: null, email: null }], dataFiles: { files: [], problems: [] } };
  maker.stored = [
    { id: 1, postingDate: '2026-12-04', kind: 'MailingSummary', provider: 'Royal Mail', service: '2nd Class', batchCode: null, fileName: 'S.xlsx', createdAt: '2026-12-04T17:00:00.000Z', createdBy: null, emailedAt: null },
    { id: 2, postingDate: '2026-12-03', kind: 'MailingSummary', provider: 'DPD', service: 'Next Day', batchCode: null, fileName: 'D.xlsx', createdAt: '2026-12-03T17:00:00.000Z', createdBy: 'sam', emailedAt: null },
  ];
  app = await buildApp(deps({ docketMaker: maker }));
});
const make = (payload: unknown) => app.inject({ method: 'POST', url: '/api/dockets/make', payload: payload as object });

describe('parseDay and parseMake', () => {
  it('accept a real day, and email true or false (default false)', () => {
    expect(parseDay(' 2026-12-04 ', 'date')).toBe('2026-12-04');
    expect(parseMake({ date: '2026-12-04' })).toEqual({ date: '2026-12-04', email: false });
    expect(parseMake({ date: '2026-12-04', email: true })).toEqual({ date: '2026-12-04', email: true });
  });
  it('refuse anything else', () => {
    for (const bad of [undefined, '', '04-12-2026', '2026-02-30', '2026-13-01', 20261204]) expect(() => parseDay(bad, 'date')).toThrow();
    expect(() => parseMake({ date: '2026-12-04', email: 'yes' })).toThrow();
    expect(() => parseMake(null)).toThrow();
  });
});

describe('GET /api/dockets/files', () => {
  it('lists the files made for a day', async () => {
    const r = await app.inject({ url: '/api/dockets/files?date=2026-12-04' });
    expect(r.statusCode).toBe(200);
    expect(r.json().files).toEqual([{ id: 1, kind: 'MailingSummary', provider: 'Royal Mail', service: '2nd Class', batchCode: null, fileName: 'S.xlsx', createdAt: '2026-12-04T17:00:00.000Z', createdBy: null, emailedAt: null }]);
    expect((await app.inject({ url: '/api/dockets/files?date=2026-12-09' })).json().files).toEqual([]);
  });
  it('needs a date', async () => {
    for (const url of ['/api/dockets/files', '/api/dockets/files?date=tomorrow']) {
      const r = await app.inject({ url }); expect(r.statusCode).toBe(422); expect(r.json().errors.date).toMatch(/YYYY-MM-DD/);
    }
  });
});

describe('POST /api/dockets/make', () => {
  it('makes the dockets for the day, without e-mail unless asked, naming who asked', async () => {
    const r = await make({ date: '2026-12-04' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ postingDate: '2026-12-04', groups: [{ provider: 'Royal Mail', service: '2nd Class', batches: 2, mailpieces: 30, summaryFile: 'S.xlsx' }] });
    await make({ date: '2026-12-03', email: true });
    expect(maker.calls).toEqual([['2026-12-04', false, 'system'], ['2026-12-03', true, 'system']]);
  });
  it('refuses a bad date or email value before making anything', async () => {
    expect((await make({ date: '4 Dec' })).statusCode).toBe(422);
    expect((await make({ date: '2026-12-04', email: 'yes' })).statusCode).toBe(422);
    expect((await make({})).statusCode).toBe(422);
    expect(maker.calls).toEqual([]);
  });
  it('gives a problem that stops it (no folder, for example) as a conflict with the words for the user', async () => {
    maker.error = 'The postal dockets folder is not set (Settings, Postal docketing).';
    const r = await make({ date: '2026-12-04' });
    expect(r.statusCode).toBe(409); expect(r.json().error).toBe('The postal dockets folder is not set (Settings, Postal docketing).');
  });
  it('makes one day at a time', async () => {
    let release!: () => void; let block = true;
    maker.make = (async (d: string) => { if (block) await new Promise<void>((res) => { release = res; }); return { postingDate: d, groups: [] }; }) as never;
    const first = make({ date: '2026-12-04' });
    await new Promise((r) => setTimeout(r, 20));
    const second = await make({ date: '2026-12-04' });
    expect(second.statusCode).toBe(409); expect(second.json().error).toMatch(/already being made/);
    block = false; release(); expect((await first).statusCode).toBe(200);
    expect((await make({ date: '2026-12-04' })).statusCode).toBe(200);
  });
  it('is not there when the app has no maker', async () => {
    const bare = await buildApp(deps({}));
    expect((await bare.inject({ method: 'POST', url: '/api/dockets/make', payload: { date: '2026-12-04' } })).statusCode).toBe(404);
    expect((await bare.inject({ url: '/api/dockets/files?date=2026-12-04' })).statusCode).toBe(404);
  });
});

describe('data files when batches are docketed', () => {
  const confirm = (codes: number[]) => app.inject({ method: 'POST', url: '/api/dockets/confirm', payload: { codes } });
  beforeEach(async () => {
    const store = new MemoryDocketStore();
    store.batches = [{ batchId: 1, batchCode: 7250, status: 'Enclosed', customer: 'Acme', job: 'J1', service: 'Royal Mail Signed For', mailingDate: '2026-12-04', mailpieces: 10, docketedAt: null, jobStatus: 'Received', pdfError: null }];
    app = await buildApp(deps({ docketMaker: maker, dockets: store }));
  });
  it('makes the data files of the batches just docketed, and returns what was made beside the outcome', async () => {
    maker.dataOutcome = { files: [{ kind: 'SignedForData', batchCode: 7250, fileName: '7250 - Acme.csv', mailpieces: 10 }], problems: [] };
    const r = (await confirm([7250])).json();
    expect(r.docketed).toEqual([7250]);
    expect(r.dataFiles).toEqual(maker.dataOutcome);
    expect(maker.dataCalls).toEqual([[[7250], expect.any(String)]]);
  });
  it('does not ask for data files when nothing was docketed', async () => {
    const r = (await confirm([1234])).json();
    expect(r.docketed).toEqual([]);
    expect(r.dataFiles).toBeUndefined();
    expect(maker.dataCalls).toEqual([]);
  });
  it('still dockets the batch when the data files fail, and says so', async () => {
    maker.dataError = 'disk full';
    const res = await confirm([7250]);
    expect(res.statusCode).toBe(200);
    expect(res.json().docketed).toEqual([7250]);
    expect(res.json().dataFiles).toEqual({ files: [], problems: ['The data files could not be made: disk full'] });
  });
  it('is the plain outcome when the app has no maker', async () => {
    const store = new MemoryDocketStore();
    store.batches = [{ batchId: 1, batchCode: 7250, status: 'Enclosed', customer: 'Acme', job: 'J1', service: 'Royal Mail Signed For', mailingDate: '2026-12-04', mailpieces: 10, docketedAt: null, jobStatus: 'Received', pdfError: null }];
    app = await buildApp(deps({ dockets: store }));
    expect((await confirm([7250])).json()).toEqual({ docketed: [7250], refused: [], held: [], released: [] });
  });
  it('also makes them again when the dockets of a day are made again', async () => {
    maker.outcome = { groups: [], dataFiles: { files: [{ kind: 'TrackedData', batchCode: 7250, fileName: '7250 - Acme.csv', mailpieces: 10 }], problems: [] } };
    const r = (await app.inject({ method: 'POST', url: '/api/dockets/make', payload: { date: '2026-12-04', email: false } })).json();
    expect(r.dataFiles.files).toHaveLength(1);
  });
});

describe('mailpieces left off a docket', () => {
  const confirm = (payload: object) => app.inject({ method: 'POST', url: '/api/dockets/confirm', payload });
  let store: MemoryDocketStore;
  beforeEach(async () => {
    store = new MemoryDocketStore();
    store.batches = [
      { batchId: 1, batchCode: 7250, status: 'Enclosed', customer: 'Acme', job: 'J1', service: 'Royal Mail Signed For', mailingDate: '2026-12-04', mailpieces: 10, docketedAt: null, jobStatus: 'Received', pdfError: null },
      { batchId: 2, batchCode: 7251, status: 'Docketed', customer: 'Acme', job: 'J2', service: 'Royal Mail 2nd Class', mailingDate: '2026-12-03', mailpieces: 10, docketedAt: '2026-12-03T15:00:00', jobStatus: 'Received', pdfError: null, held: [3, 4, 5, 9] },
    ];
    app = await buildApp(deps({ docketMaker: maker, dockets: store }));
  });
  it('dockets the batch and holds back the mailpieces named', async () => {
    const r = (await confirm({ codes: [7250], hold: { 7250: [2, 7, 7] } })).json();
    expect(r.docketed).toEqual([7250]);
    expect(r.held).toEqual([{ code: 7250, mailpieces: 2 }]);
    expect(store.batches[0]!.held).toEqual([2, 7]);
  });
  it('refuses a batch whose named mailpiece is not there, and leaves it undocketed', async () => {
    const r = (await confirm({ codes: [7250], hold: { 7250: [11] } })).json();
    expect(r.docketed).toEqual([]);
    expect(r.refused).toEqual([{ code: 7250, reason: 'Batch 7250 has no mailpiece 11.' }]);
    expect(store.batches[0]!.status).toBe('Enclosed');
  });
  it('refuses to leave every mailpiece off', async () => {
    const r = (await confirm({ codes: [7250], hold: { 7250: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] } })).json();
    expect(r.refused[0].reason).toMatch(/Every mailpiece of batch 7250 would be left off/);
  });
  it('rejects a hold for a batch not being docketed, and sequence numbers that are not whole numbers', async () => {
    expect((await confirm({ codes: [7250], hold: { 9999: [1] } })).statusCode).toBe(422);
    expect((await confirm({ codes: [7250], hold: { 7250: [0] } })).statusCode).toBe(422);
    expect((await confirm({ codes: [7250], hold: { 7250: ['a'] } })).statusCode).toBe(422);
  });
  it('shows a docketed batch with mailpieces left off as waiting, ready to be docketed again', async () => {
    const pending = (await app.inject({ url: '/api/dockets/pending' })).json().batches as { batchCode: number; heldSequences: number[]; canDocket: boolean; warning: string }[];
    const b = pending.find((x) => x.batchCode === 7251)!;
    expect(b).toMatchObject({ heldSequences: [3, 4, 5, 9], canDocket: true });
    expect(b.warning).toBe('Docketed on 03/12/2026 without mailpieces 3-5, 9; docketing now puts them on today\'s docket.');
  });
  it('scanning that batch again dockets the mailpieces left off through the maker, and adds their data files to the outcome', async () => {
    maker.heldOutcome.set(7251, { problem: null, docketed: [{ runNumber: 1, mailpieces: 4 }], postingDate: '2026-12-06', withBatch: false, dataFiles: { files: [{ kind: 'SignedForData', batchCode: 7251, fileName: '7251 - Acme.csv', mailpieces: 4 }], problems: [] } });
    const r = (await confirm({ codes: [7251] })).json();
    expect(maker.heldCalls).toEqual([[7251, expect.any(String)]]);
    expect(r.docketed).toEqual([]);
    expect(r.released).toEqual([{ code: 7251, mailpieces: 4, postingDate: '2026-12-06', withBatch: false }]);
    expect(r.dataFiles.files).toHaveLength(1);
  });
  it('reports a problem from the maker as a refusal', async () => {
    const r = (await confirm({ codes: [7251] })).json();
    expect(r.released).toEqual([]);
    expect(r.refused).toEqual([{ code: 7251, reason: 'Batch 7251 has no mailpieces left off its docket.' }]);
  });
});

describe('changing postage when batches are docketed', () => {
  const confirm = (payload: object) => app.inject({ method: 'POST', url: '/api/dockets/confirm', payload });
  let store: MemoryDocketStore;
  beforeEach(async () => {
    store = new MemoryDocketStore();
    store.batches = [
      { batchId: 1, batchCode: 7250, status: 'Enclosed', customer: 'Acme', job: 'J1', service: 'Royal Mail 2nd Class (Letter)', mailingDate: '2026-12-04', mailpieces: 10, docketedAt: null, jobStatus: 'Received', pdfError: null },
      { batchId: 3, batchCode: 7252, status: 'Cancelled', customer: 'Acme', job: 'J3', service: 'Royal Mail 2nd Class (Letter)', mailingDate: '2026-12-04', mailpieces: 10, docketedAt: null, jobStatus: 'Received', pdfError: null },
    ];
    app = await buildApp(deps({ docketMaker: maker, dockets: store }));
  });
  it('offers the providers, services and bands in force', async () => {
    maker.postage = [{ id: 1, name: 'Royal Mail', services: [{ id: 5, name: '1st Class', format: 'Letter', bands: [{ rateId: 51, minG: 0, maxG: 100 }, { rateId: 52, minG: 101, maxG: 250 }] }] }];
    expect((await app.inject({ url: '/api/dockets/postage-options' })).json()).toEqual({ providers: maker.postage });
  });
  it('is not offered when the app has no maker', async () => {
    const bare = await buildApp(deps({}));
    expect((await bare.inject({ url: '/api/dockets/postage-options' })).statusCode).toBe(404);
  });
  it('changes the postage first, then dockets the batch, and says what was changed', async () => {
    maker.changeOutcome.set(7250, { changed: 3, warnings: ['1 of the 3 changed mailpieces could not be priced again.'] });
    const r = (await confirm({ codes: [7250], changes: { 7250: [{ sequences: [4, 5, 9], rateId: 52 }] } })).json();
    expect(maker.changeCalls).toEqual([[7250, [{ sequences: [4, 5, 9], rateId: 52 }], expect.any(String)]]);
    expect(r.docketed).toEqual([7250]);
    expect(r.changed).toEqual([{ code: 7250, mailpieces: 3, warnings: ['1 of the 3 changed mailpieces could not be priced again.'] }]);
  });
  it('leaves the batch undocketed when the change cannot be made', async () => {
    maker.changeOutcome.set(7250, { problem: 'Mailpiece 99 does not exist.' });
    const r = (await confirm({ codes: [7250], changes: { 7250: [{ sequences: [99], rateId: 52 }] } })).json();
    expect(r.docketed).toEqual([]);
    expect(r.refused).toEqual([{ code: 7250, reason: 'Mailpiece 99 does not exist.' }]);
    expect(store.batches[0]!.status).toBe('Enclosed');
  });
  it('does not change the postage of a batch that cannot be docketed', async () => {
    const r = (await confirm({ codes: [7252], changes: { 7252: [{ sequences: [1], rateId: 52 }] } })).json();
    expect(maker.changeCalls).toEqual([]);
    expect(r.refused[0].reason).toBe('The batch was cancelled.');
  });
  it('rejects changes that are not well formed', async () => {
    for (const changes of [{ 7250: [{ sequences: [], rateId: 1 }] }, { 7250: [{ sequences: [1] }] }, { 7250: [{ sequences: ['a'], rateId: 1 }] }, { 9999: [{ sequences: [1], rateId: 1 }] }, [1]]) {
      expect((await confirm({ codes: [7250], changes })).statusCode).toBe(422);
    }
  });
});

