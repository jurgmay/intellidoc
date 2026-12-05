import { FLAGS, type InsertInput, type ColourMode, type InheritMode, type SettingKey, type CustomerDetail, type CustomerDetailsInput, type EnvelopeInput, type FlagKey, type MatchRule, type SequenceRule } from './types.js';

/** Plain-English names for the account flags, shared by the audit log and (via the API) the screen. */
export const FLAG_LABELS: Record<FlagKey, string> = {
  isAddressMatching: 'Address matching', isArchiveMailpieces: 'Archive mailpieces', isCreateOutputFiles: 'Create output files',
  isSso: 'Uses SSO', isSameDayService: 'Same-day service',
  isUseMrdf: 'Use MRDF', isTesting: 'Testing', isDeleted: 'Deleted',
};

export const COLOUR_MODE_LABELS: Record<ColourMode, string> = {
  ORIGINAL: 'No change (as in the PDF)', FIRST_PACK_PAGE: 'First page of each pack in colour, the rest mono',
  FIRST_MAILPIECE_PAGE: 'First page of each mailpiece in colour, the rest mono', ALL_MONO: 'All mono',
};

const show = (v: string | null): string => (v === null || v === '' ? '(none)' : `"${v}"`);

/** One readable sentence per change to the customer record; empty when nothing changed. */
export function describeDetailsChange(old: CustomerDetail, next: CustomerDetailsInput, newParentCode: string | null, newPendingFrom: string | null, newInvoicingCode: string | null = null): string[] {
  const out: string[] = [];
  const text = (label: string, a: string | null, b: string | null): void => { if ((a ?? null) !== (b ?? null)) out.push(`${label}: ${show(a)} → ${show(b)}`); };
  text('Account code', old.code, next.code);
  text('Name', old.name, next.name);
  text('Job number', old.misJobNumber, next.misJobNumber);
  if (old.jobNumberRolloverDay !== next.jobNumberRolloverDay) out.push(`Job number rollover day: ${old.jobNumberRolloverDay} → ${next.jobNumberRolloverDay}`);
  if ((old.pendingJobNumber ?? null) !== (next.pendingJobNumber ?? null)) {
    out.push(`Pending job number: ${show(old.pendingJobNumber)} → ${show(next.pendingJobNumber)}${next.pendingJobNumber && newPendingFrom ? ` (takes effect ${newPendingFrom})` : ''}`);
  }
  text('Return address', old.returnAddress, next.returnAddress);
  text('Archive customer tag', old.archiveCustomerTag, next.archiveCustomerTag);
  text('Archive provider tag', old.archiveProviderTag, next.archiveProviderTag);
  text('Archive directory tag', old.archiveDirectoryTag, next.archiveDirectoryTag);
  text('Logo 1', old.logo1, next.logo1);
  text('Logo 2', old.logo2, next.logo2);
  if (old.recipientRetentionMonths !== next.recipientRetentionMonths) {
    const months = (v: number | null): string => (v === null ? 'the company setting' : `${v} month${v === 1 ? '' : 's'}`);
    out.push(`Recipient addresses kept for: ${months(old.recipientRetentionMonths)} → ${months(next.recipientRetentionMonths)}`);
  }
  if (old.colourMode !== next.colourMode) out.push(`Colour mode: ${COLOUR_MODE_LABELS[old.colourMode]} → ${COLOUR_MODE_LABELS[next.colourMode]}`);
  text('Parent', old.parent?.code ?? null, newParentCode);
  text('Invoicing account', old.invoicing?.code ?? null, newInvoicingCode);
  text('Batching key', old.batchingKey, next.batchingKey);
  text('Pack sequence key', old.packSequenceKey, next.packSequenceKey);
  for (const f of FLAGS) if (old.flags[f] !== next.flags[f]) out.push(`${FLAG_LABELS[f]}: ${old.flags[f] ? 'on' : 'off'} → ${next.flags[f] ? 'on' : 'off'}`);
  return out;
}

const SETTING_LABELS: Record<SettingKey, { name: string; noun: string }> = {
  envelopes: { name: 'Envelopes', noun: 'list' }, brands: { name: 'Brands', noun: 'list' }, matching: { name: 'Matching', noun: 'settings' },
  sequence: { name: 'Pack sequence', noun: 'settings' }, emails: { name: 'Notification e-mails', noun: 'list' }, inserts: { name: 'Inserts', noun: 'list' },
};
export const describeMode = (setting: SettingKey, from: InheritMode, to: InheritMode): string => {
  const { name, noun } = SETTING_LABELS[setting];
  const label: Record<InheritMode, string> = { OWN: `its own ${noun}`, INHERIT: `the parent's ${noun}`, EXTEND: `the parent's ${noun} plus its own` };
  return `${name}: ${label[from]} → ${label[to]}`;
};

export const describeEnvelope = (brand: string | null, band: string, rate: string, stock: string): string =>
  `${brand ?? 'any brand'} / ${band} / ${rate} / ${stock}`;

export const describeMatchRules = (rules: MatchRule[]): string =>
  rules.length === 0 ? 'none' : rules.map((r) => (r.isInclude ? `include ${r.key}` : `exclude ${r.key} = "${r.value}"`)).join('; ');

export const describeSequenceRules = (rules: SequenceRule[]): string =>
  rules.length === 0 ? 'none' : [...rules].sort((a, b) => a.number - b.number).map((r) => `${r.number}. ${r.value}`).join('; ');

export const describeEnvelopeInput = (e: EnvelopeInput): string => `band ${e.deliveryBand}, reference ${show(e.reference)}`;

export const describeBecameSubAccount = (parentCode: string, ownerCode: string): string => `Became a sub-account of ${parentCode}: settings now come from ${ownerCode}`;
export const describeBecameCustomer = (code: string, name: string): string => `Account ${code} "${name}" now holds its own settings, as a customer`;
export const describeSubAccountOf = (code: string, name: string): string => `Account ${code} "${name}" became a sub-account of this customer`;
export const describeLeftAsCustomer = (code: string, name: string): string => `Account ${code} "${name}" left, to hold its own settings as a customer`;
export const noChildCustomers = (names: string[]): string => `${names.length} customer${names.length === 1 ? ' is' : 's are'} placed under this one (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''}). Move ${names.length === 1 ? 'it' : 'them'} to another parent first.`;

export const describeInsert = (i: Pick<InsertInput, 'stockCode' | 'description'>): string => `${i.stockCode} – ${i.description}`;

/** What changed on an insert, one phrase per field; empty when nothing did. `brand` and `size` are the names, looked up by the caller. */
export function describeInsertChange(was: InsertInput, next: InsertInput, names: { was: { brand: string | null; size: string | null }; next: { brand: string | null; size: string | null } }): string[] {
  const out: string[] = [];
  const text = (label: string, a: string | number | null, b: string | number | null): void => { if ((a ?? null) !== (b ?? null)) out.push(`${label}: ${show(a === null ? null : String(a))} → ${show(b === null ? null : String(b))}`); };
  text('Stock code', was.stockCode, next.stockCode); text('Brand', names.was.brand, names.next.brand); text('Reference', was.reference, next.reference); text('Description', was.description, next.description);
  text('H-POD GUID', was.hpodGuid, next.hpodGuid); text('Size', names.was.size, names.next.size);
  text('Width (mm)', was.widthMm, next.widthMm); text('Height (mm)', was.heightMm, next.heightMm); text('Thickness (mm)', was.thicknessMm, next.thicknessMm); text('Weight (g)', was.weightG, next.weightG);
  if (was.isChargeable !== next.isChargeable) out.push(`Chargeable: ${was.isChargeable ? 'yes' : 'no'} → ${next.isChargeable ? 'yes' : 'no'}`);
  text('Cost', was.costPrice, next.costPrice); text('Sell price', was.sellPrice, next.sellPrice);
  const a = [...was.linkedIds].sort().join(','), b = [...next.linkedIds].sort().join(',');
  if (a !== b) out.push(`Linked inserts: ${was.linkedIds.length} → ${next.linkedIds.length}`);
  return out;
}
