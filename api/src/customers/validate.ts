import { ValidationError } from '../errors.js';
import { parseEmails } from '../settings/catalogue.js';
import { COLOUR_MODES, INHERIT_MODES, SETTINGS, type InheritMode, type SettingKey, FLAGS, type ColourMode, type CustomerDetailsInput, type EnvelopeInput, type InsertInput, type FlagKey, type MatchRule, type SequenceRule } from './types.js';

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
type Body = Record<string, unknown> | null | undefined;

function text(errs: Record<string, string>, body: Body, field: string, label: string, max: number, required: boolean): string | null {
  const raw = body?.[field];
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    if (required) errs[field] = `${label} is required`;
    return null;
  }
  if (typeof raw !== 'string') { errs[field] = `${label} must be text`; return null; }
  const t = raw.trim();
  if (t.length > max) { errs[field] = `${label} can be at most ${max} characters`; return null; }
  return t;
}
const done = (errs: Record<string, string>): void => { if (Object.keys(errs).length) throw new ValidationError(errs); };

export function parseNewAccount(body: Body): { code: string; name: string } {
  const errs: Record<string, string> = {};
  const code = text(errs, body, 'code', 'Account code', 100, true);
  const name = text(errs, body, 'name', 'Name', 200, true);
  done(errs);
  return { code: code!, name: name! };
}

export function parseAccountUpdate(body: Body): { code: string; name: string; isDeleted: boolean } {
  const errs: Record<string, string> = {};
  const base = parseNewAccountSafe(body, errs);
  const del = body?.['isDeleted'];
  if (typeof del !== 'boolean') errs['isDeleted'] = 'Deleted must be on or off';
  done(errs);
  return { ...base, isDeleted: del as boolean };
}
function parseNewAccountSafe(body: Body, errs: Record<string, string>): { code: string; name: string } {
  return { code: text(errs, body, 'code', 'Account code', 100, true) ?? '', name: text(errs, body, 'name', 'Name', 200, true) ?? '' };
}

export function parseDetails(body: Body): Omit<CustomerDetailsInput, 'rowVersion'> {
  const errs: Record<string, string> = {};
  const code = text(errs, body, 'code', 'Account code', 100, true);
  const name = text(errs, body, 'name', 'Name', 200, true);
  const misJobNumber = text(errs, body, 'misJobNumber', 'Job number', 50, false);
  if (body?.['pendingJobNumber'] === undefined) errs['pendingJobNumber'] = 'Pending job number must be given (use null for none)';
  const day = body?.['jobNumberRolloverDay'];
  if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 28) errs['jobNumberRolloverDay'] = 'The rollover day must be a whole number from 1 to 28';
  const pendingJobNumber = text(errs, body, 'pendingJobNumber', 'Pending job number', 50, false);
  const returnAddress = text(errs, body, 'returnAddress', 'Return address', 500, false);
  const archiveCustomerTag = text(errs, body, 'archiveCustomerTag', 'Archive customer tag', 100, false);
  const archiveProviderTag = text(errs, body, 'archiveProviderTag', 'Archive provider tag', 100, false);
  const archiveDirectoryTag = text(errs, body, 'archiveDirectoryTag', 'Archive directory tag', 100, false);
  const logo1 = text(errs, body, 'logo1', 'Logo 1', 8, false);
  const logo2 = text(errs, body, 'logo2', 'Logo 2', 8, false);
  const rry = body?.['recipientRetentionMonths'] ?? null;
  if (rry !== null && (typeof rry !== 'number' || !Number.isInteger(rry) || rry < 1 || rry > 600)) errs['recipientRetentionMonths'] = 'Months to keep recipient addresses must be a whole number from 1 to 600, or empty to use the company setting';
  const cm = body?.['colourMode'];
  if (!COLOUR_MODES.includes(cm as ColourMode)) errs['colourMode'] = 'Choose how the colour is printed';
  const batchingKey = text(errs, body, 'batchingKey', 'Batching key', 100, false);
  const packSequenceKey = text(errs, body, 'packSequenceKey', 'Pack sequence key', 100, false);
  const pid = body?.['parentId'];
  let parentId: number | null = null;
  if (pid === undefined) errs['parentId'] = 'Parent must be given (use null for none)';
  else if (pid !== null) { if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1) errs['parentId'] = 'Parent is not valid'; else parentId = pid; }
  const iid = body?.['invoicingAccountId'];
  let invoicingAccountId: number | null = null;
  if (iid === undefined) errs['invoicingAccountId'] = 'Invoicing account must be given (use null for the customer itself)';
  else if (iid !== null) { if (typeof iid !== 'number' || !Number.isInteger(iid) || iid < 1) errs['invoicingAccountId'] = 'Invoicing account is not valid'; else invoicingAccountId = iid; }
  const flagsRaw = (body?.['flags'] ?? {}) as Record<string, unknown>;
  const flags = {} as Record<FlagKey, boolean>;
  for (const f of FLAGS) {
    if (typeof flagsRaw[f] !== 'boolean') errs[`flags.${f}`] = `${f} must be on or off`;
    flags[f] = flagsRaw[f] === true;
  }
  done(errs);
  return { code: code!, name: name!, misJobNumber, pendingJobNumber, jobNumberRolloverDay: day as number, returnAddress, archiveCustomerTag, archiveProviderTag, archiveDirectoryTag, logo1, logo2, recipientRetentionMonths: rry as number | null, colourMode: cm as ColourMode, flags, batchingKey, packSequenceKey, parentId, invoicingAccountId };
}

export function parseBrandName(body: Body): string {
  const errs: Record<string, string> = {};
  const name = text(errs, body, 'name', 'Brand name', 200, true);
  done(errs);
  return name!;
}

export function parseInheritance(body: Body): { setting: SettingKey; mode: InheritMode } {
  const st = body?.['setting']; const m = body?.['mode'];
  if (typeof st !== 'string' || !(SETTINGS as readonly string[]).includes(st)) throw new ValidationError({ setting: `Setting must be one of ${SETTINGS.join(', ')}` });
  if (typeof m !== 'string' || !(INHERIT_MODES as readonly string[]).includes(m)) throw new ValidationError({ mode: 'Mode must be OWN, INHERIT or EXTEND' });
  return { setting: st as SettingKey, mode: m as InheritMode };
}

export function parseEnvelope(body: Body): EnvelopeInput {
  const errs: Record<string, string> = {};
  const deliveryBand = text(errs, body, 'deliveryBand', 'Delivery band', 50, true);
  const reference = text(errs, body, 'reference', 'Reference', 100, false);
  const externalName = text(errs, body, 'externalName', 'External name', 200, false);
  const int = (field: string, label: string, required: boolean): number | null => {
    const v = body?.[field];
    if (v === null || v === undefined) { if (required) errs[field] = `${label} is required`; return null; }
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) { errs[field] = `${label} is not valid`; return null; }
    return v;
  };
  const brandId = int('brandId', 'Brand', false);
  const postalRateId = int('postalRateId', 'Postal service and weight band', true);
  const stockItemId = int('stockItemId', 'Envelope', true);
  const over = body?.['isOversticker'];
  if (typeof over !== 'boolean') errs['isOversticker'] = 'Oversticker must be on or off';
  done(errs);
  return { brandId, deliveryBand: deliveryBand!, postalRateId: postalRateId!, stockItemId: stockItemId!, reference, externalName, isOversticker: over as boolean };
}

export function parseMatchRules(body: Body): MatchRule[] {
  const list = body?.['rules'];
  if (!Array.isArray(list)) throw new ValidationError({ rules: 'Expected { "rules": [ ... ] }' });
  const errs: Record<string, string> = {};
  const out: MatchRule[] = [];
  list.forEach((r: Record<string, unknown>, i) => {
    const key = typeof r?.['key'] === 'string' ? r['key'].trim() : '';
    const value = typeof r?.['value'] === 'string' && r['value'].trim() !== '' ? r['value'].trim() : null;
    const isInclude = r?.['isInclude'];
    if (typeof isInclude !== 'boolean') errs[`rules.${i}`] = `Rule ${i + 1}: choose include or exclude`;
    else if (!key) errs[`rules.${i}`] = `Rule ${i + 1}: the passthrough key is required`;
    else if (key.length > 100) errs[`rules.${i}`] = `Rule ${i + 1}: the key can be at most 100 characters`;
    else if (!isInclude && value === null) errs[`rules.${i}`] = `Rule ${i + 1}: an exclude rule needs the value that excludes a pack`;
    else if (value !== null && value.length > 400) errs[`rules.${i}`] = `Rule ${i + 1}: the value can be at most 400 characters`;
    else out.push({ isInclude: isInclude as boolean, key, value: isInclude ? null : value });
  });
  done(errs);
  return out;
}

export function parseSequenceRules(body: Body): SequenceRule[] {
  const list = body?.['rules'];
  if (!Array.isArray(list)) throw new ValidationError({ rules: 'Expected { "rules": [ ... ] }' });
  const errs: Record<string, string> = {};
  const out: SequenceRule[] = [];
  const seen = new Set<string>();
  list.forEach((r: Record<string, unknown>, i) => {
    const value = typeof r?.['value'] === 'string' ? r['value'].trim() : '';
    const number = r?.['number'];
    if (!value) errs[`rules.${i}`] = `Row ${i + 1}: the value is required`;
    else if (value.length > 400) errs[`rules.${i}`] = `Row ${i + 1}: the value can be at most 400 characters`;
    else if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) errs[`rules.${i}`] = `Row ${i + 1}: the position must be a whole number of 1 or more`;
    else if (seen.has(value.toLowerCase())) errs[`rules.${i}`] = `Row ${i + 1}: "${value}" is listed twice`;
    else { seen.add(value.toLowerCase()); out.push({ value, number }); }
  });
  done(errs);
  return out;
}

export function parseEmailList(body: Body): string[] {
  const list = body?.['emails'];
  if (!Array.isArray(list) || list.some((e) => typeof e !== 'string')) throw new ValidationError({ emails: 'Expected { "emails": [ ... ] }' });
  const all = (list as string[]).flatMap((e) => parseEmails(e));
  const bad = all.filter((e) => !EMAIL.test(e));
  if (bad.length) throw new ValidationError({ emails: `Not an e-mail address: ${bad.join(', ')}` });
  const seen = new Set<string>();
  return all.filter((e) => { const k = e.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseInsert(body: Body): InsertInput {
  const errs: Record<string, string> = {};
  const stockCode = text(errs, body, 'stockCode', 'Stock code', 50, true);
  const description = text(errs, body, 'description', 'Description', 300, true);
  const reference = text(errs, body, 'reference', 'Reference', 200, false);
  let hpodGuid = text(errs, body, 'hpodGuid', 'H-POD GUID', 36, false);
  if (hpodGuid !== null && !GUID.test(hpodGuid)) { errs['hpodGuid'] = 'H-POD GUID must look like 3f2b8c1e-5d4a-4e7b-9a10-2c6d8e0f1a23'; hpodGuid = null; }
  const id = (field: string, label: string): number | null => {
    const v = body?.[field];
    if (v === null || v === undefined) return null;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) { errs[field] = `${label} is not valid`; return null; }
    return v;
  };
  const num = (field: string, label: string, max: number, dp: number, required: boolean): number | null => {
    const v = body?.[field];
    if (v === null || v === undefined || v === '') { if (required) errs[field] = `${label} is required`; return null; }
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) { errs[field] = `${label} must be a number from 0 to ${max}`; return null; }
    return Math.round(v * 10 ** dp) / 10 ** dp;
  };
  const brandId = id('brandId', 'Brand'); const insertSizeId = id('insertSizeId', 'Size');
  const widthMm = num('widthMm', 'Width', 9999, 2, false); const heightMm = num('heightMm', 'Height', 9999, 2, false);
  const thicknessMm = num('thicknessMm', 'Thickness', 9999, 2, true); const weightG = num('weightG', 'Weight', 999999, 2, true);
  const costPrice = num('costPrice', 'Cost', 999999, 4, false); const sellPrice = num('sellPrice', 'Sell price', 999999, 4, false);
  const chargeable = body?.['isChargeable'];
  if (typeof chargeable !== 'boolean') errs['isChargeable'] = 'Chargeable must be yes or no';
  const linked = body?.['linkedIds'] ?? [];
  let linkedIds: number[] = [];
  if (!Array.isArray(linked) || linked.some((x) => typeof x !== 'number' || !Number.isInteger(x) || x < 1)) errs['linkedIds'] = 'Linked inserts are not valid';
  else linkedIds = [...new Set(linked as number[])];
  done(errs);
  return { stockCode: stockCode!, brandId, reference, description: description!, hpodGuid: hpodGuid ? hpodGuid.toLowerCase() : null, insertSizeId, widthMm, heightMm, thicknessMm: thicknessMm!, weightG: weightG!, isChargeable: chargeable as boolean, costPrice, sellPrice, linkedIds };
}
