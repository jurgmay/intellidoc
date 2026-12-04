/**
 * A client for the DocuWare Platform REST API (DocuWare Cloud), and the mapping from a mailpiece's archive fields to the cabinet's index fields.
 *
 * Signing in: the organisation's identity service is found at /DocuWare/Platform/Home/IdentityServiceInfo, its OpenID configuration gives the token address, and a
 * service user signs in there with the password grant. The token lasts about an hour; it is kept until a minute before it ends and fetched again when DocuWare answers 401.
 * Uploading: one multipart POST to the cabinet's Documents address, a JSON part with the index fields first and the PDF second.
 *
 * It uses `fetch` only, so a fake one stands in for tests. Nothing here logs: the password and the token never leave the request.
 * NOTE: written from DocuWare's published documentation and not yet run against a live cabinet; npm run archive:docuware-test is how that is checked.
 */
import type sql from 'mssql';
import type { ArchiveFields } from './items.js';

export interface DocuwareConfig { url: string; cabinetId: string; username: string; password: string }

export class DocuwareError extends Error {
  constructor(message: string, readonly kind: 'config' | 'network' | 'auth' | 'cabinet' | 'upload', readonly status?: number) { super(message); }
}

/** One index field of the cabinet: its database name, DocuWare's type for it, and its length for text when DocuWare says. */
export interface CabinetField { name: string; type: string; length?: number }

/** One index value as DocuWare takes it in an upload. */
export interface IndexValue { FieldName: string; Item: string | number | null; ItemElementName: 'String' | 'Int' | 'Decimal' | 'Date' | 'DateTime' }

/** The origin of the organisation address ("https://x.docuware.cloud/DocuWare/Platform" becomes "https://x.docuware.cloud"). */
export function organisationUrl(url: string): string {
  let u: URL;
  try { u = new URL(url.trim()); } catch { throw new DocuwareError('The DocuWare organisation address is not a web address.', 'config'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new DocuwareError('The DocuWare organisation address must start https://.', 'config');
  return u.origin;
}

const FORM = 'application/x-www-form-urlencoded';

export class DocuwareClient {
  private cached: { token: string; expires: number } | null = null;
  private tokenUrl: string | null = null;
  private readonly org: string;
  constructor(private readonly cfg: DocuwareConfig, private readonly fetchFn: typeof fetch = fetch, private readonly now: () => number = Date.now) {
    if (!cfg.url.trim()) throw new DocuwareError('The DocuWare organisation address is not set (Settings, DocuWare archive).', 'config');
    if (!cfg.cabinetId.trim()) throw new DocuwareError('The DocuWare file cabinet ID is not set (Settings, DocuWare archive).', 'config');
    if (!cfg.username || !cfg.password) throw new DocuwareError('DOCUWARE_USERNAME and DOCUWARE_PASSWORD are not set in the environment.', 'config');
    this.org = organisationUrl(cfg.url);
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try { return await this.fetchFn(url, { ...init, signal: init.signal ?? AbortSignal.timeout(60_000) }); }
    catch (e) { throw new DocuwareError(`Could not reach DocuWare (${new URL(url).host}): ${(e as Error).message}`, 'network'); }
  }

  /** The address tokens are fetched from. */
  private async tokenEndpoint(): Promise<string> {
    if (this.tokenUrl) return this.tokenUrl;
    const info = await this.send(`${this.org}/DocuWare/Platform/Home/IdentityServiceInfo`, { headers: { Accept: 'application/json' } });
    if (!info.ok) throw new DocuwareError(`DocuWare did not give its sign-in address (HTTP ${info.status}). Check the organisation address.`, 'auth', info.status);
    const identity = ((await info.json().catch(() => ({}))) as { IdentityServiceUrl?: string }).IdentityServiceUrl;
    if (!identity) throw new DocuwareError('DocuWare did not give its sign-in address. Check the organisation address.', 'auth');
    const conf = await this.send(`${identity.replace(/\/+$/, '')}/.well-known/openid-configuration`, { headers: { Accept: 'application/json' } });
    const endpoint = conf.ok ? ((await conf.json().catch(() => ({}))) as { token_endpoint?: string }).token_endpoint : undefined;
    if (!endpoint) throw new DocuwareError(`DocuWare did not give its token address (HTTP ${conf.status}).`, 'auth', conf.status);
    this.tokenUrl = endpoint;
    return endpoint;
  }

  /** A bearer token, signing in when there is none or it is about to end. */
  async token(force = false): Promise<string> {
    if (!force && this.cached && this.cached.expires - 60_000 > this.now()) return this.cached.token;
    const endpoint = await this.tokenEndpoint();
    const body = new URLSearchParams({ grant_type: 'password', scope: 'docuware.platform', client_id: 'docuware.platform.net.client', username: this.cfg.username, password: this.cfg.password });
    const r = await this.send(endpoint, { method: 'POST', headers: { 'Content-Type': FORM, Accept: 'application/json' }, body: body.toString() });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (!r.ok || !j.access_token) {
      const why = j.error_description ?? j.error ?? `HTTP ${r.status}`;
      throw new DocuwareError(`DocuWare refused the sign-in: ${why}. Check DOCUWARE_USERNAME and DOCUWARE_PASSWORD.`, 'auth', r.status);
    }
    this.cached = { token: j.access_token, expires: this.now() + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  /** Calls DocuWare with the token; once more with a fresh token when the first answer is 401. */
  private async authed(url: string, make: (token: string) => RequestInit): Promise<Response> {
    let r = await this.send(url, make(await this.token()));
    if (r.status === 401) r = await this.send(url, make(await this.token(true)));
    return r;
  }

  private cabinetUrl(): string { return `${this.org}/DocuWare/Platform/FileCabinets/${encodeURIComponent(this.cfg.cabinetId.trim())}`; }

  /** The cabinet's name and its index fields. */
  async cabinet(): Promise<{ name: string; fields: CabinetField[] }> {
    const r = await this.authed(this.cabinetUrl(), (t) => ({ headers: { Authorization: `Bearer ${t}`, Accept: 'application/json' } }));
    if (r.status === 404) throw new DocuwareError('DocuWare has no file cabinet with that ID, or the service user cannot see it.', 'cabinet', 404);
    if (!r.ok) throw new DocuwareError(`DocuWare would not give the file cabinet (HTTP ${r.status}).`, 'cabinet', r.status);
    const j = (await r.json().catch(() => ({}))) as { Name?: string; Fields?: { DBFieldName?: string; DWFieldType?: string; Length?: number; SystemField?: boolean }[] };
    const fields = (j.Fields ?? []).filter((f) => f.DBFieldName && !f.SystemField).map((f) => ({ name: f.DBFieldName!, type: f.DWFieldType ?? 'Text', ...(f.Length ? { length: f.Length } : {}) }));
    return { name: j.Name ?? '', fields };
  }

  /** Stores one PDF in the cabinet with its index values; gives the new document's ID. */
  async upload(file: { name: string; bytes: Uint8Array }, values: IndexValue[]): Promise<{ documentId: string }> {
    const boundary = `----intellidoc${this.now().toString(16)}${Math.random().toString(16).slice(2)}`;
    const nl = '\r\n';
    const safeName = file.name.replace(/["\r\n\\]/g, '_');
    const body = Buffer.concat([
      Buffer.from(`--${boundary}${nl}Content-Disposition: form-data; name="document"${nl}Content-Type: application/json${nl}${nl}${JSON.stringify({ Fields: values })}${nl}`),
      Buffer.from(`--${boundary}${nl}Content-Disposition: form-data; name="file"; filename="${safeName}"${nl}Content-Type: application/pdf${nl}${nl}`),
      Buffer.from(file.bytes), Buffer.from(`${nl}--${boundary}--${nl}`),
    ]);
    const r = await this.authed(`${this.cabinetUrl()}/Documents`, (t) => ({ method: 'POST', headers: { Authorization: `Bearer ${t}`, Accept: 'application/json', 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body }));
    if (!r.ok) {
      const text = (await r.text().catch(() => '')).slice(0, 400);
      throw new DocuwareError(`DocuWare refused ${file.name} (HTTP ${r.status}): ${text}`, 'upload', r.status);
    }
    const j = (await r.json().catch(() => ({}))) as { Id?: number | string };
    if (j.Id === undefined || j.Id === null) throw new DocuwareError(`DocuWare accepted ${file.name} but gave no document ID.`, 'upload', r.status);
    return { documentId: String(j.Id) };
  }
}

/** Which cabinet field each piece of information goes in; an empty name means it is not sent. */
export type DocuwareMapping = Record<keyof FieldMapKeys, string>;
interface FieldMapKeys { customer: 1; customerTag: 1; providerTag: 1; directoryTag: 1; batchCode: 1; sequenceNumber: 1; reference: 1; job: 1; mailingDate: 1; recipientName: 1; addressLine1: 1; postcode: 1; country: 1; passthrough: 1 }
export const MAPPED_KEYS = ['customer', 'customerTag', 'providerTag', 'directoryTag', 'batchCode', 'sequenceNumber', 'reference', 'job', 'mailingDate', 'recipientName', 'addressLine1', 'postcode', 'country', 'passthrough'] as const;

/** The passthrough values as the cabinet's one text field takes them: key=value, one pair to a line. */
export const passthroughText = (p: Record<string, string>): string => Object.entries(p).filter(([, v]) => v !== '').map(([k, v]) => `${k}=${v.replace(/\r?\n/g, ' ')}`).join('\n');

/** The value of each piece of information, as text; null when there is none (nothing is sent for it). */
function valueOf(key: (typeof MAPPED_KEYS)[number], f: ArchiveFields): string | number | null {
  switch (key) {
    case 'batchCode': return f.batchCode;
    case 'sequenceNumber': return f.sequenceNumber;
    case 'passthrough': { const t = passthroughText(f.passthrough); return t === '' ? null : t; }
    default: { const v = f[key]; return v === null || v === undefined || v === '' ? null : v; }
  }
}

/** DocuWare writes a date as /Date(milliseconds)/ in UTC. */
const dwDate = (ymd: string): string => `/Date(${Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)))})/`;

export interface MappingResult { values: IndexValue[]; /** Things to tell the user: a mapped field the cabinet does not have. */ problems: string[] }

/**
 * The index values for one mailpiece. A field with no name set is left out, and so is a value that is empty. A mapped name the cabinet does not have is reported (and left out) when the cabinet's fields are
 * given. The type of each value follows the cabinet's field: numbers go in numeric fields as numbers and as text in text fields, the mailing date in a date field as a date.
 */
export function buildIndexValues(f: ArchiveFields, mapping: DocuwareMapping, cabinet: CabinetField[] | null): MappingResult {
  const values: IndexValue[] = []; const problems: string[] = [];
  const byName = cabinet ? new Map(cabinet.map((c) => [c.name.toUpperCase(), c])) : null;
  for (const key of MAPPED_KEYS) {
    const name = mapping[key].trim();
    if (!name) continue;
    const field = byName?.get(name.toUpperCase());
    if (byName && !field) { problems.push(`The cabinet has no field called ${name} (set for ${key}).`); continue; }
    const v = valueOf(key, f);
    if (v === null) continue;
    const type = field?.type ?? 'Text';
    const fieldName = field?.name ?? name;
    if (key === 'mailingDate' && (type === 'Date' || type === 'DateTime')) { values.push({ FieldName: fieldName, Item: dwDate(String(v)), ItemElementName: type }); continue; }
    if (typeof v === 'number' && (type === 'Numeric' || type === 'Int')) { values.push({ FieldName: fieldName, Item: v, ItemElementName: 'Int' }); continue; }
    if (typeof v === 'number' && type === 'Decimal') { values.push({ FieldName: fieldName, Item: v, ItemElementName: 'Decimal' }); continue; }
    values.push({ FieldName: fieldName, Item: String(v), ItemElementName: 'String' });
  }
  return { values, problems };
}

export interface DocuwareSettings { enabled: boolean; url: string; cabinetId: string; mapping: DocuwareMapping }

export async function loadDocuwareSettings(pool: sql.ConnectionPool): Promise<DocuwareSettings> {
  const r = (await pool.request().query<Record<string, string | boolean>>(`
    SELECT docuware_enabled, docuware_url, docuware_cabinet_id, docuware_field_customer, docuware_field_customer_tag, docuware_field_provider_tag, docuware_field_directory_tag,
           docuware_field_batch_code, docuware_field_sequence_number, docuware_field_reference, docuware_field_job, docuware_field_mailing_date, docuware_field_recipient_name,
           docuware_field_address_line1, docuware_field_postcode, docuware_field_country, docuware_field_passthrough
    FROM intellidoc.settings WHERE settings_id = 1`)).recordset[0];
  if (!r) throw new Error('intellidoc.settings has no row');
  const s = (c: string): string => String(r[c] ?? '').trim();
  return { enabled: Boolean(r['docuware_enabled']), url: s('docuware_url'), cabinetId: s('docuware_cabinet_id'), mapping: {
    customer: s('docuware_field_customer'), customerTag: s('docuware_field_customer_tag'), providerTag: s('docuware_field_provider_tag'), directoryTag: s('docuware_field_directory_tag'),
    batchCode: s('docuware_field_batch_code'), sequenceNumber: s('docuware_field_sequence_number'), reference: s('docuware_field_reference'), job: s('docuware_field_job'),
    mailingDate: s('docuware_field_mailing_date'), recipientName: s('docuware_field_recipient_name'), addressLine1: s('docuware_field_address_line1'), postcode: s('docuware_field_postcode'),
    country: s('docuware_field_country'), passthrough: s('docuware_field_passthrough') } };
}

/** The client for the settings and the sign-in in the environment. */
export function docuwareClientFor(s: DocuwareSettings, env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch): DocuwareClient {
  return new DocuwareClient({ url: s.url, cabinetId: s.cabinetId, username: env['DOCUWARE_USERNAME'] ?? '', password: env['DOCUWARE_PASSWORD'] ?? '' }, fetchFn);
}
