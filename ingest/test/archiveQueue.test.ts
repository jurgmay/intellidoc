import { describe, expect, it } from 'vitest';
import { ArchiveQueue, isDue, retryDelayMs, type ArchiveState, type QueueDeps } from '../src/archive/queue.js';
import { DocuwareError, MAPPED_KEYS, type DocuwareClient, type DocuwareMapping, type DocuwareSettings } from '../src/archive/docuware.js';
import type { ArchiveItem } from '../src/archive/items.js';

const mapping = { ...Object.fromEntries(MAPPED_KEYS.map((k) => [k, ''])), mailpieceId: 'MAILPIECE_ID', postcode: 'POSTCODE' } as DocuwareMapping;
const settings = (o: Partial<DocuwareSettings> = {}): DocuwareSettings => ({ enabled: true, url: 'https://x.docuware.cloud', cabinetId: 'cab', mapping, fixed: { documentType: '', documentStatus: '' }, ...o });
const item = (id: number, seq: number, code = 100): ArchiveItem => ({ mailpieceId: id, fileName: 'f.pdf', firstPage: 3, lastPage: 4, fields: { customer: 'Acme', batchCode: code, sequenceNumber: seq, mailingDate: '2026-12-07',
  recipientName: 'A', addressLines: [], postcode: 'AB1 2CD', country: null, postalService: null, postalFormat: null, weightBand: null, pageCount: 2, passthrough: {} } });
const NOW = new Date('2026-12-05T12:00:00Z');

function harness(over: { settings?: DocuwareSettings; batches?: Record<number, { items: ArchiveItem[]; state?: Map<number, ArchiveState>; skipped?: string }>; uploadFails?: Record<string, Error>; cabinetFails?: Error; cabinet?: { name: string; type: string }[] } = {}) {
  const events: string[] = []; const logs: string[] = [];
  const batches = over.batches ?? { 100: { items: [item(1, 1), item(2, 2)] } };
  const client = {
    cabinet: async () => { if (over.cabinetFails) throw over.cabinetFails; return { name: 'IntelliDoc', fields: over.cabinet ?? [{ name: 'MAILPIECE_ID', type: 'Text' }, { name: 'POSTCODE', type: 'Text' }] }; },
    upload: async (f: { name: string }) => { events.push(`upload ${f.name}`); const e = over.uploadFails?.[f.name]; if (e) throw e; return { documentId: `doc-${f.name}` }; },
  } as unknown as DocuwareClient;
  const deps: QueueDeps = {
    settings: async () => over.settings ?? settings(),
    dueBatches: async () => Object.keys(batches).map(Number),
    batchItems: async (c) => { const b = batches[c]!; return { ...(b.skipped ? { skipped: b.skipped } : {}), items: b.items, state: b.state ?? new Map() }; },
    begin: async (id) => { events.push(`begin ${id}`); },
    done: async (id, d) => { events.push(`done ${id} ${d}`); },
    failed: async (id, m) => { events.push(`failed ${id} ${m}`); },
    cut: async () => new Uint8Array([1]),
    client: () => client, log: (l, m) => logs.push(`${l}: ${m}`), now: () => NOW,
  };
  return { q: new ArchiveQueue(deps), events, logs };
}

describe('retry timing', () => {
  it('waits 5 minutes after the first failure, doubling, never more than 4 hours', () => {
    expect([1, 2, 3, 4, 7, 8, 20].map((n) => retryDelayMs(n) / 60_000)).toEqual([5, 10, 20, 40, 240, 240, 240]);
  });
  it('is due when never tried, or when the wait has passed, and never when archived', () => {
    const at = (min: number): Date => new Date(NOW.getTime() - min * 60_000);
    expect(isDue(undefined, NOW)).toBe(true);
    expect(isDue({ archived: false, attempts: 1, lastAttemptAt: at(4) }, NOW)).toBe(false);
    expect(isDue({ archived: false, attempts: 1, lastAttemptAt: at(5) }, NOW)).toBe(true);
    expect(isDue({ archived: false, attempts: 3, lastAttemptAt: at(19) }, NOW)).toBe(false);
    expect(isDue({ archived: true, attempts: 1, lastAttemptAt: at(999) }, NOW)).toBe(false);
  });
});

describe('ArchiveQueue', () => {
  it('writes each attempt down before sending it, then records the document', async () => {
    const h = harness();
    expect(await h.q.run()).toEqual({ archived: 2, failed: 0 });
    expect(h.events).toEqual(['begin 1', 'upload 100-000001.pdf', 'done 1 doc-100-000001.pdf', 'begin 2', 'upload 100-000002.pdf', 'done 2 doc-100-000002.pdf']);
    expect(h.logs).toEqual(['info: DocuWare archive: 2 mailpieces archived']);
  });
  it('does nothing when switched off or nothing is waiting', async () => {
    const off = harness({ settings: settings({ enabled: false }) });
    expect(await off.q.run()).toBeNull(); expect(off.events).toEqual([]);
    const none = harness({ batches: {} });
    expect(await none.q.run()).toBeNull();
  });
  it('skips mailpieces already archived and ones still waiting out a retry delay', async () => {
    const state = new Map<number, ArchiveState>([[1, { archived: true, attempts: 1, lastAttemptAt: NOW }], [2, { archived: false, attempts: 1, lastAttemptAt: new Date(NOW.getTime() - 60_000) }]]);
    const h = harness({ batches: { 100: { items: [item(1, 1), item(2, 2), item(3, 3)], state } } });
    expect(await h.q.run()).toEqual({ archived: 1, failed: 0 });
    expect(h.events.filter((e) => e.startsWith('upload'))).toEqual(['upload 100-000003.pdf']);
  });
  it('records a refusal, goes on with the next mailpiece and says it once', async () => {
    const h = harness({ uploadFails: { '100-000001.pdf': new DocuwareError('DocuWare refused 100-000001.pdf (HTTP 400): no', 'upload', 400) } });
    expect(await h.q.run()).toEqual({ archived: 1, failed: 1 });
    expect(h.events).toContain('failed 1 DocuWare refused 100-000001.pdf (HTTP 400): no');
    expect(h.events).toContain('done 2 doc-100-000002.pdf');
    expect(h.logs.filter((l) => l.startsWith('warn'))).toHaveLength(1);
  });
  it('stops at a network failure instead of failing every mailpiece', async () => {
    const h = harness({ uploadFails: { '100-000001.pdf': new DocuwareError('Could not reach DocuWare', 'network') } });
    const r = await h.q.run();
    expect(r).toEqual({ archived: 0, failed: 1, stopped: 'Could not reach DocuWare' });
    expect(h.events.some((e) => e.startsWith('begin 2'))).toBe(false);
  });
  it('writes nothing down when it cannot sign in, and says so once', async () => {
    const h = harness({ cabinetFails: new DocuwareError('DocuWare refused the sign-in: bad', 'auth') });
    expect((await h.q.run())?.stopped).toMatch(/refused the sign-in/);
    await h.q.run();
    expect(h.events).toEqual([]);
    expect(h.logs).toHaveLength(1); expect(h.logs[0]).toContain('2 mailpiece(s) wait');
  });
  it('stops when a field name in Settings is not in the cabinet, before touching any mailpiece', async () => {
    const h = harness({ cabinet: [{ name: 'POSTCODE', type: 'Text' }] });
    expect((await h.q.run())?.stopped).toMatch(/no field called MAILPIECE_ID/);
    expect(h.events).toEqual([]);
    expect(h.logs[0]).toContain('Fix the field names in Settings');
  });
  it('reports a batch it cannot list and carries on with the rest', async () => {
    const h = harness({ batches: { 100: { items: [], skipped: 'Batch 100 has no print files yet.' }, 101: { items: [item(9, 1, 101)] } } });
    expect(await h.q.run()).toEqual({ archived: 1, failed: 0 });
    expect(h.logs[0]).toBe('warn: DocuWare archive: Batch 100 has no print files yet.');
  });
  it('sends at most 100 mailpieces in one run', async () => {
    const items = Array.from({ length: 130 }, (_, i) => item(i + 1, i + 1));
    const h = harness({ batches: { 100: { items } } });
    expect(await h.q.run()).toEqual({ archived: 100, failed: 0 });
  });
});
