import type { IngestPack, MatchExclusionReason, ParsedPack } from './types.js';
import type { AccountConfig, ReferenceData } from './reference.js';
import { addressKey, isAnonymousAddressee, normalisePostcode } from './address.js';
import type { NormalisedAddress } from './types.js';

export function exclusionFor(pack: ParsedPack, address: NormalisedAddress, acct: AccountConfig, ref: ReferenceData): MatchExclusionReason | null {
  if (!acct.matchingEnabled) return 'MATCHING_DISABLED';
  if (address.hadNotice) return 'NOTICE_ENCLOSED';
  if (isAnonymousAddressee(pack, address, ref.anonymousAddressees)) return 'ANONYMOUS_ADDRESSEE';
  // Case does not matter, as with the address itself: the values are compared as upper case text
  if (acct.matchExclude.some((r) => pack.passthrough[r.key]?.toUpperCase() === r.value.toUpperCase())) return 'ACCOUNT_RULE';
  return null;
}

/** The values of the account's include keys, as upper case text so that case never keeps two letters apart. */
const includeValues = (p: IngestPack, acct: AccountConfig): string[] => acct.matchIncludeKeys.map((k) => `${k}=${(p.parsed.passthrough[k] ?? '').toUpperCase()}`);

/**
 * Key that decides whether two packs MAY share an envelope. Anything that is part of batch identity must be
 * part of this key too (a mailpiece lives in exactly one batch). The address hash includes the recipient,
 * so different people never share a key. Excluded packs get a unique key.
 */
export function matchKey(p: IngestPack, acct: AccountConfig): string {
  if (p.matchExclusion) return `X:${p.parsed.guid}`;
  const inc = includeValues(p, acct);
  return [
    // Packs from different sub-accounts never share an envelope, and never across invoicing accounts (the opt-in to relax the first is a later step).
    p.address.hash, p.customerCode, p.invoicingCode, p.accountCode, p.brand ?? '', p.parsed.options.envelopeCode,
    p.parsed.options.deliveryMethod, p.parsed.options.paper, p.batchingValue, ...inc,
  ].join('\u001f');
}

/** An envelope is specific when it has a brand or a reference; otherwise it is the customer's generic envelope. */
export function isSpecificEnvelope(p: IngestPack): boolean { return p.brand !== null || p.brandReference !== ''; }

/** The matchKey without the brand and the envelope: what a generic and a specific letter must still share to be put together. */
function baseMatchKey(p: IngestPack, acct: AccountConfig): string {
  const inc = includeValues(p, acct);
  return [p.address.hash, p.customerCode, p.invoicingCode, p.accountCode, p.parsed.options.deliveryMethod, p.parsed.options.paper, p.batchingValue, ...inc].join('\u001f');
}

/**
 * Group packs into mailpiece groups; asserts the GDPR invariant before returning.
 * A recipient's generic-envelope letters join their specific-envelope letters when there is exactly one specific envelope (by brand or
 * reference) for that recipient in the job; with two or more specific envelopes the generic letters stay in their own mailpiece.
 */
export function groupPacks(packs: IngestPack[], ref: ReferenceData): IngestPack[][] {
  const groups = new Map<string, IngestPack[]>();
  for (const p of packs) {
    const acct = ref.accounts.get(p.accountCode)!;
    const k = p.matchKey || matchKey(p, acct);
    const g = groups.get(k);
    if (g) g.push(p); else groups.set(k, [p]);
  }
  const byBase = new Map<string, { generic: string[]; specific: string[] }>();
  for (const [k, g] of groups) {
    const lead = g[0]!;
    if (lead.matchExclusion) continue;
    const base = baseMatchKey(lead, ref.accounts.get(lead.accountCode)!);
    const e = byBase.get(base) ?? byBase.set(base, { generic: [], specific: [] }).get(base)!;
    (isSpecificEnvelope(lead) ? e.specific : e.generic).push(k);
  }
  for (const { generic, specific } of byBase.values()) {
    if (specific.length !== 1) continue;
    const into = groups.get(specific[0]!)!;
    for (const k of generic) { into.push(...groups.get(k)!); groups.delete(k); }
  }
  const out = [...groups.values()];
  for (const g of out) assertSingleRecipient(g);
  return out;
}

/** Belt and braces: independent of the hash, verify every pack in a group has the identical addressee + address. */
export function assertSingleRecipient(g: IngestPack[]): void {
  if (g.length < 2) return;
  const sig = (p: IngestPack): string => addressKey(p.parsed.address.firstName, p.parsed.address.surname, p.address.lines, normalisePostcode(p.address.postcode), p.address.country);
  const s0 = sig(g[0]!);
  for (const p of g) {
    if (p.matchExclusion) throw new Error(`GDPR violation: excluded pack ${p.parsed.guid} grouped with others`);
    if (sig(p) !== s0) throw new Error(`GDPR violation: different recipients grouped (${g[0]!.parsed.guid} / ${p.parsed.guid})`);
  }
}
