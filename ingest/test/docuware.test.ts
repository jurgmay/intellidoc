import { describe, expect, it } from 'vitest';
import { buildIndexValues, DocuwareClient, DocuwareError, MAPPED_KEYS, organisationUrl, passthroughText, type DocuwareMapping } from '../src/archive/docuware.js';
import type { ArchiveFields } from '../src/archive/items.js';

const fields = (o: Partial<ArchiveFields> = {}): ArchiveFields => ({ customer: 'Acme', batchCode: 1234, sequenceNumber: 7, mailingDate: '2026-12-07', recipientName: 'Mr A Smith', addressLines: ['1 High St', 'Town'],
  postcode: 'AB1 2CD', country: null, postalService: '1st Class', postalFormat: 'Letter', weightBand: '0-100g', pageCount: 4, passthrough: { acct: '99', note: 'a b' }, ...o });
const mapping = (o: Partial<DocuwareMapping> = {}): DocuwareMapping => ({ ...Object.fromEntries(MAPPED_KEYS.map((k) => [k, ''])) as DocuwareMapping, ...o });
const fixed = { documentType: 'Mailpiece', documentStatus: 'Archived' };

describe('organisationUrl', () => {
  it('keeps the origin only', () => {
    expect(organisationUrl('https://x.docuware.cloud/DocuWare/Platform/')).toBe('https://x.docuware.cloud');
    expect(() => organisationUrl('x.docuware.cloud')).toThrow(DocuwareError);
    expect(() => organisationUrl('ftp://x')).toThrow(/https/);
  });
});

describe('buildIndexValues', () => {
  it('sends the fields that are named, typed by the cabinet field, in the order of MAPPED_KEYS, and leaves out empty values', () => {
    const cab = [['DOCUMENT_TYPE', 'Text'], ['RECIPIENT_NAME', 'Text'], ['ADDRESS_1', 'Text'], ['ADDRESS_2', 'Text'], ['ADDRESS_3', 'Text'], ['COUNTRY', 'Text'], ['MAILPIECE_ID', 'Text'], ['PAGE_COUNT', 'Numeric'],
      ['MAILING_DATE', 'Date'], ['METADATA', 'Memo']].map(([name, type]) => ({ name: name!, type: type! }));
    const r = buildIndexValues(fields(), mapping({ documentType: 'document_type', recipientName: 'RECIPIENT_NAME', address1: 'ADDRESS_1', address2: 'ADDRESS_2', address3: 'ADDRESS_3', country: 'COUNTRY',
      mailpieceId: 'MAILPIECE_ID', pageCount: 'PAGE_COUNT', mailingDate: 'MAILING_DATE', metadata: 'METADATA' }), cab, fixed);
    expect(r.problems).toEqual([]);
    expect(r.values).toEqual([
      { FieldName: 'DOCUMENT_TYPE', Item: 'Mailpiece', ItemElementName: 'String' },
      { FieldName: 'RECIPIENT_NAME', Item: 'Mr A Smith', ItemElementName: 'String' },
      { FieldName: 'ADDRESS_1', Item: '1 High St', ItemElementName: 'String' },
      { FieldName: 'ADDRESS_2', Item: 'Town', ItemElementName: 'String' },
      { FieldName: 'MAILPIECE_ID', Item: '1234-000007', ItemElementName: 'String' },
      { FieldName: 'PAGE_COUNT', Item: 4, ItemElementName: 'Int' },
      { FieldName: 'MAILING_DATE', Item: `/Date(${Date.UTC(2026, 11, 7)})/`, ItemElementName: 'Date' },
      { FieldName: 'METADATA', Item: 'acct=99\nnote=a b', ItemElementName: 'String' },
    ]);
    // no third address line and no country: nothing is sent for them
    expect(r.values.some((v) => v.FieldName === 'ADDRESS_3' || v.FieldName === 'COUNTRY')).toBe(false);
  });
  it('sends a number as text into a text field and the mailing date as text into a text field', () => {
    const r = buildIndexValues(fields(), mapping({ pageCount: 'PC', mailingDate: 'MD' }), [{ name: 'PC', type: 'Text' }, { name: 'MD', type: 'Text' }]);
    expect(r.values).toEqual([{ FieldName: 'PC', Item: '4', ItemElementName: 'String' }, { FieldName: 'MD', Item: '2026-12-07', ItemElementName: 'String' }]);
  });
  it('sends the document type and status only when their field names are set, and each of the three postal fields', () => {
    expect(buildIndexValues(fields(), mapping({ documentStatus: 'S' }), null, fixed).values).toEqual([{ FieldName: 'S', Item: 'Archived', ItemElementName: 'String' }]);
    expect(buildIndexValues(fields(), mapping(), null, fixed).values).toEqual([]);
    expect(buildIndexValues(fields({ postalFormat: null }), mapping({ postalService: 'A', postalFormat: 'B', weightBand: 'C' }), null).values.map((v) => [v.FieldName, v.Item])).toEqual([['A', '1st Class'], ['C', '0-100g']]);
  });
  it('reports a mapped name the cabinet does not have', () => {
    const r = buildIndexValues(fields(), mapping({ customer: 'NOPE', postcode: 'POSTCODE' }), [{ name: 'POSTCODE', type: 'Text' }]);
    expect(r.problems).toEqual(['The cabinet has no field called NOPE (set for customer).']);
    expect(r.values).toEqual([{ FieldName: 'POSTCODE', Item: 'AB1 2CD', ItemElementName: 'String' }]);
  });
  it('writes the passthrough values one pair to a line, leaving out empty values and line breaks', () => {
    expect(passthroughText({ a: '1', b: '', c: 'x\r\ny' })).toBe('a=1\nc=x y');
    expect(buildIndexValues(fields({ passthrough: {} }), mapping({ metadata: 'M' }), null).values).toEqual([]);
  });
});

type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown };
function fakeDocuware(over: { tokenStatus?: number; uploadStatuses?: number[]; cabinetStatus?: number } = {}) {
  const calls: Call[] = []; let tokens = 0; const uploads = [...(over.uploadStatuses ?? [200])];
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>));
    calls.push({ url, method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: init.body } : {}) });
    if (url.endsWith('/DocuWare/Platform/Home/IdentityServiceInfo')) return json(200, { IdentityServiceUrl: 'https://x.docuware.cloud/DocuWare/Identity' });
    if (url.endsWith('/.well-known/openid-configuration')) return json(200, { token_endpoint: 'https://x.docuware.cloud/DocuWare/Identity/connect/token' });
    if (url.endsWith('/connect/token')) { tokens++; return over.tokenStatus && over.tokenStatus !== 200 ? json(over.tokenStatus, { error: 'invalid_grant', error_description: 'bad user' }) : json(200, { access_token: `tok${tokens}`, expires_in: 3600 }); }
    if (url.endsWith('/Documents')) { const st = uploads.length > 1 ? uploads.shift()! : uploads[0]!; return st === 200 ? json(200, { Id: 4711 }) : json(st, { Message: 'no' }); }
    if (url.includes('/FileCabinets/')) return over.cabinetStatus ? json(over.cabinetStatus, {}) : json(200, { Name: 'Mailpieces', Fields: [{ DBFieldName: 'POSTCODE', DWFieldType: 'Text', Length: 20 }, { DBFieldName: 'DWSTOREDATE', DWFieldType: 'DateTime', SystemField: true }] });
    return json(404, {});
  }) as unknown as typeof fetch;
  return { fetchFn, calls, tokens: () => tokens };
}
const cfg = { url: 'https://x.docuware.cloud/', cabinetId: 'cab-1', username: 'svc', password: 'pw' };

describe('DocuwareClient', () => {
  it('signs in with the password grant at the token address its identity service gives, and keeps the token until near its end', async () => {
    const f = fakeDocuware(); let now = 0;
    const c = new DocuwareClient(cfg, f.fetchFn, () => now);
    expect(await c.token()).toBe('tok1'); expect(await c.token()).toBe('tok1');
    const t = f.calls.find((x) => x.url.endsWith('/connect/token'))!;
    expect(t.method).toBe('POST');
    expect(Object.fromEntries(new URLSearchParams(String(t.body)))).toEqual({ grant_type: 'password', scope: 'docuware.platform', client_id: 'docuware.platform.net.client', username: 'svc', password: 'pw' });
    now = 3_600_000 - 30_000; expect(await c.token()).toBe('tok2');
  });
  it('says why a sign-in was refused, without the password', async () => {
    const c = new DocuwareClient(cfg, fakeDocuware({ tokenStatus: 400 }).fetchFn);
    const e = await c.token().catch((x: DocuwareError) => x);
    expect(e).toBeInstanceOf(DocuwareError); expect((e as DocuwareError).kind).toBe('auth'); expect((e as Error).message).toContain('bad user'); expect((e as Error).message).not.toContain('pw');
  });
  it('lists the cabinet’s own index fields', async () => {
    const f = fakeDocuware(); const c = new DocuwareClient(cfg, f.fetchFn);
    expect(await c.cabinet()).toEqual({ name: 'Mailpieces', fields: [{ name: 'POSTCODE', type: 'Text', length: 20 }] });
    expect(f.calls.at(-1)!.url).toBe('https://x.docuware.cloud/DocuWare/Platform/FileCabinets/cab-1');
    expect(f.calls.at(-1)!.headers['Authorization']).toBe('Bearer tok1');
    await expect(new DocuwareClient(cfg, fakeDocuware({ cabinetStatus: 404 }).fetchFn).cabinet()).rejects.toThrow(/no file cabinet/);
  });
  it('uploads a PDF as multipart: the index values as JSON first, then the file', async () => {
    const f = fakeDocuware(); const c = new DocuwareClient(cfg, f.fetchFn);
    const r = await c.upload({ name: '1234 - 000007.pdf', bytes: Buffer.from('%PDF-1.7 test') }, [{ FieldName: 'POSTCODE', Item: 'AB1 2CD', ItemElementName: 'String' }]);
    expect(r).toEqual({ documentId: '4711' });
    const up = f.calls.find((x) => x.url.endsWith('/Documents'))!;
    expect(up.method).toBe('POST'); expect(up.headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
    const text = Buffer.from(up.body as Buffer).toString('latin1');
    expect(text.indexOf('name="document"')).toBeLessThan(text.indexOf('name="file"'));
    expect(text).toContain('{"Fields":[{"FieldName":"POSTCODE","Item":"AB1 2CD","ItemElementName":"String"}]}');
    expect(text).toContain('filename="1234 - 000007.pdf"'); expect(text).toContain('Content-Type: application/pdf'); expect(text).toContain('%PDF-1.7 test');
  });
  it('signs in again once when DocuWare says 401, and reports a refusal with what DocuWare said', async () => {
    const f = fakeDocuware({ uploadStatuses: [401, 200] }); const c = new DocuwareClient(cfg, f.fetchFn);
    await c.upload({ name: 'a.pdf', bytes: Buffer.from('x') }, []);
    expect(f.tokens()).toBe(2);
    const bad = new DocuwareClient(cfg, fakeDocuware({ uploadStatuses: [400] }).fetchFn);
    const e = await bad.upload({ name: 'a.pdf', bytes: Buffer.from('x') }, []).catch((x: DocuwareError) => x);
    expect((e as DocuwareError).kind).toBe('upload'); expect((e as DocuwareError).status).toBe(400); expect((e as Error).message).toContain('a.pdf');
  });
  it('turns a network failure into a DocuwareError and refuses to start without its settings', async () => {
    const down = (async () => { throw new Error('ENOTFOUND'); }) as unknown as typeof fetch;
    await expect(new DocuwareClient(cfg, down).token()).rejects.toMatchObject({ kind: 'network' });
    expect(() => new DocuwareClient({ ...cfg, url: '' }, down)).toThrow(/organisation address/);
    expect(() => new DocuwareClient({ ...cfg, cabinetId: ' ' }, down)).toThrow(/cabinet ID/);
    expect(() => new DocuwareClient({ ...cfg, password: '' }, down)).toThrow(/service user name and password/);
  });
});
