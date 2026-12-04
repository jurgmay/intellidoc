import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { FolderDocketFiles, MAX_DOCKET_ATTACHMENT } from '../src/audit/docketFiles.js';
import { MemoryAuditStore, type MemoryAudit } from '../src/audit/memoryStore.js';
import { parseAuditRequest } from '../src/audit/validate.js';
import { MemoryCostingStore } from '../src/costing/memoryStore.js';
import { MemoryCustomerStore } from '../src/customers/memoryStore.js';
import { MemoryPostalStore } from '../src/postal/memoryStore.js';
import { MemoryRecipientStore } from '../src/recipients/memoryStore.js';
import { MemoryReferenceStore } from '../src/reference/memoryStore.js';
import { MemoryReportStore } from '../src/reports/memoryStore.js';
import { MemoryRepriceStore } from '../src/reprice/memoryStore.js';
import { MemorySettingsStore } from '../src/settings/store.js';

const INTL = 'IntelliDoc International Docket - J1 - Parent - 7001 (10-01-2026).xlsx';
const mp = (mailpieceId: number, over: Partial<MemoryAudit> = {}): MemoryAudit => ({
  mailpieceId, ancestors: [1], addressLines: ['Mrs Anne Patel', '12 Mill Lane', 'Leeds'], postcode: 'LS1 4AB', isCancelled: false, producedAt: `2026-01-1${mailpieceId}T09:15:30Z`,
  job: { jobId: 9, name: 'job-9', xmlFile: 'job-9.xml', pdfFile: 'job-9.pdf', receivedAt: '2026-01-10T09:00:00Z', pdfReceivedAt: '2026-01-10T09:01:00Z' },
  batch: { batchCode: 7001, status: 'Docketed', createdAt: '2026-01-10T09:20:00Z', department: 'Machine enclosing', sequenceNumber: mailpieceId, files: [],
    events: [{ type: 'Created', at: '2026-01-10T09:20:00Z', by: null, note: null }, { type: 'Docketed', at: '2026-01-10T15:30:00Z', by: 'ops', note: null }] },
  service: { provider: 'Royal Mail', name: 'Tracked 48', format: 'Letter', tracked: true }, envelope: 'C5', weightG: 24, pageCount: 3, sheetCount: 2, submittedBy: { path: 'Parent', code: 'PAR' }, brand: null,
  packs: [], docket: { postingDate: '2026-01-10', files: [{ kind: 'InternationalDocket', fileName: INTL, madeAt: '2026-01-10T17:00:00Z' }, { kind: 'SignedForData', fileName: '7001 - Parent.csv', madeAt: '2026-01-10T15:31:00Z' }] },
  ...over,
});

let root: string; let settings: MemorySettingsStore; let store: MemoryAuditStore; let app: FastifyInstance;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'audit-dockets-'));
  for (const d of ['dockets', 'signed', 'tracked', 'recorded']) await mkdir(join(root, d));
  settings = new MemorySettingsStore();
  Object.assign(settings.values, { docketsFolder: join(root, 'dockets'), docketsSignedForFolder: join(root, 'signed'), docketsTrackedFolder: join(root, 'tracked'), docketsRecordedFolder: join(root, 'recorded') });
  await writeFile(join(root, 'dockets', INTL), 'xlsx bytes');
  await writeFile(join(root, 'signed', '7001 - Parent.csv'), 'Reference\r\n');
  store = new MemoryAuditStore();
  store.scopeList = [{ id: 1, label: 'Parent', isCustomer: true }];
  store.rows = [mp(1), mp(2)];
  app = await buildApp({ settings, customers: new MemoryCustomerStore(), costing: new MemoryCostingStore(), postal: new MemoryPostalStore(), reprice: new MemoryRepriceStore(), recipients: new MemoryRecipientStore(),
    reports: new MemoryReportStore(), reference: new MemoryReferenceStore(), audit: store, docketFileReader: new FolderDocketFiles(settings) });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const post = (body: object) => app.inject({ method: 'POST', url: '/api/reports/audit.pdf', payload: { accountId: 1, mailpieceIds: [1, 2], thumbnails: false, ...body } });
/** The names of the files attached to a PDF. */
async function attachments(bytes: Buffer): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict)?.lookupMaybe(PDFName.of('Names'), PDFArray);
  if (!names) return [];
  const out: string[] = [];
  for (let i = 0; i < names.size(); i += 2) { const n = names.lookup(i); out.push(n instanceof PDFString || n instanceof PDFHexString ? n.decodeText() : String(n)); }
  return out;
}

describe('reading the docket files back', () => {
  const reader = () => new FolderDocketFiles(settings);
  it('reads each kind from the folder of its kind', async () => {
    await writeFile(join(root, 'tracked', 'T.csv'), 'tracked'); await writeFile(join(root, 'recorded', 'R.csv'), 'recorded');
    const text = async (kind: string, name: string) => { const b = await reader().read(kind, name); return b && Buffer.from(b).toString(); };
    expect(await text('InternationalDocket', INTL)).toBe('xlsx bytes');   // international dockets are in the dockets folder
    expect(await text('MailingSummary', INTL)).toBeNull();   // the mailing summary is never read for a report: it lists other customers' batches
    expect(await text('SignedForData', '7001 - Parent.csv')).toBe('Reference\r\n');
    expect(await text('TrackedData', 'T.csv')).toBe('tracked');
    expect(await text('RecordedData', 'R.csv')).toBe('recorded');
    expect(await text('TrackedData', '7001 - Parent.csv')).toBeNull();   // it is in the signed for folder, not this one
  });
  it('gives null for a file that is gone, a folder that is not set, a kind it does not know, or something that is not a file', async () => {
    expect(await reader().read('InternationalDocket', 'gone.xlsx')).toBeNull();
    settings.values['docketsTrackedFolder'] = '  ';
    expect(await reader().read('TrackedData', 'T.csv')).toBeNull();
    expect(await reader().read('Other', INTL)).toBeNull();
    await mkdir(join(root, 'dockets', 'sub'));
    expect(await reader().read('InternationalDocket', 'sub')).toBeNull();
  });
  it('only ever reads a name inside the folder, never a path', async () => {
    await writeFile(join(root, 'secret.txt'), 'secret');
    for (const bad of ['../secret.txt', '..\\secret.txt', `${root}/secret.txt`, 'sub/../../secret.txt', '..', '.', '']) expect(await reader().read('InternationalDocket', bad)).toBeNull();
  });
  it('will not attach a file over the size limit', async () => {
    await writeFile(join(root, 'dockets', 'big.xlsx'), Buffer.alloc(MAX_DOCKET_ATTACHMENT + 1));
    await writeFile(join(root, 'dockets', 'edge.xlsx'), Buffer.alloc(MAX_DOCKET_ATTACHMENT));
    expect(await reader().read('InternationalDocket', 'big.xlsx')).toBeNull();
    expect((await reader().read('InternationalDocket', 'edge.xlsx'))!.length).toBe(MAX_DOCKET_ATTACHMENT);
  });
});

describe('the docket in the audit report', () => {
  it('attaches the docket files, once each however many mailpieces share them', async () => {
    const r = await post({});
    expect(r.statusCode).toBe(200);
    expect((await attachments(r.rawPayload)).sort()).toEqual(['7001 - Parent.csv', INTL].sort());
  });
  it('attaches nothing when asked to leave the dockets out, and when the request does not say, attaches them', async () => {
    expect(await attachments((await post({ dockets: false })).rawPayload)).toEqual([]);
    expect((await attachments((await post({})).rawPayload)).length).toBe(2);
  });
  it('still makes the report when a docket file is no longer there, and attaches the rest', async () => {
    await rm(join(root, 'dockets', INTL));
    const r = await post({});
    expect(r.statusCode).toBe(200);
    expect(await attachments(r.rawPayload)).toEqual(['7001 - Parent.csv']);
  });
  it('makes the same pages with the dockets as without, since the attachments do not add pages', async () => {
    const pages = async (b: Buffer) => (await PDFDocument.load(b)).getPageCount();
    expect(await pages((await post({})).rawPayload)).toBe(await pages((await post({ dockets: false })).rawPayload));
  });
  it('names a file by its kind when two files have the same name', async () => {
    await writeFile(join(root, 'tracked', '7001 - Parent.csv'), 'tracked');
    store.rows = [mp(1, { docket: { postingDate: '2026-01-10', files: [
      { kind: 'SignedForData', fileName: '7001 - Parent.csv', madeAt: '2026-01-10T15:31:00Z' }, { kind: 'TrackedData', fileName: '7001 - Parent.csv', madeAt: '2026-01-10T15:31:00Z' }] } })];
    expect((await attachments((await post({ mailpieceIds: [1] })).rawPayload)).sort()).toEqual(['7001 - Parent.csv', 'Tracked data - 7001 - Parent.csv']);
  });
  it('makes the report for mailpieces that are not docketed, or whose day has no docket file', async () => {
    store.rows = [mp(1, { docket: null }), mp(2, { batch: null, docket: null }), mp(3, { docket: { postingDate: '2026-01-10', files: [] } })];
    const r = await post({ mailpieceIds: [1, 2, 3] });
    expect(r.statusCode).toBe(200);
    expect(await attachments(r.rawPayload)).toEqual([]);
  });
  it('attaches nothing, and still works, in an app that cannot read the docket folders', async () => {
    const bare = await buildApp({ settings, customers: new MemoryCustomerStore(), costing: new MemoryCostingStore(), postal: new MemoryPostalStore(), reprice: new MemoryRepriceStore(), recipients: new MemoryRecipientStore(),
      reports: new MemoryReportStore(), reference: new MemoryReferenceStore(), audit: store });
    const r = await bare.inject({ method: 'POST', url: '/api/reports/audit.pdf', payload: { accountId: 1, mailpieceIds: [1, 2], thumbnails: false } });
    expect(r.statusCode).toBe(200);
    expect(await attachments(r.rawPayload)).toEqual([]);
  });
});

describe('the request', () => {
  it('has the dockets on unless it says false', () => {
    expect(parseAuditRequest({ accountId: 1, mailpieceIds: [1] }).dockets).toBe(true);
    expect(parseAuditRequest({ accountId: 1, mailpieceIds: [1], dockets: false }).dockets).toBe(false);
    expect(parseAuditRequest({ accountId: 1, mailpieceIds: [1], dockets: true }).dockets).toBe(true);
  });
});
