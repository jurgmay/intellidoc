import { createHash } from 'node:crypto';
import type { NormalisedAddress, ParsedPack } from './types.js';

const NOTICE = /^\s*IMPORTANT\s+NOTICE\s+ENCLOSED\s*$/i;

/**
 * Matching normalisation: upper-case, read "&" as AND, then delete everything except letters, digits and "/".
 * So case, spacing and punctuation never matter (ST DAVIDS HILL = ST DAVID'S HILL = ST DAVID’S HILL; "10 4" = "104").
 * "/" is kept because in Scotland it separates house and flat number: 25/4 (flat 4) must never equal 254.
 * Apostrophes are deleted, not turned into a space (DAVID'S -> DAVIDS).
 */
export function normaliseLine(s: string): string {
  return s
    .toUpperCase()
    .replace(/&/g, 'AND')
    .replace(/[\u02BC\u02B9]/g, '') // modifier-letter apostrophes are Unicode letters, so strip them explicitly
    .replace(/[^\p{L}\p{N}/]/gu, '');
}

/**
 * The text the address hash is made from: ONLY the recipient name and the address (name, every address line, postcode, country), normalised
 * and joined with nothing between them, as the FileMaker address hash does. Job, account, brand, envelope and passthrough values are NOT part
 * of it; they belong to the match key (matching.ts). Also used by the GDPR safety check so the two can never disagree.
 */
export function addressKey(firstName: string, surname: string, lines: readonly string[], postcode: string, country: string): string {
  return [firstName, surname, ...lines, postcode, country].map(normaliseLine).join('');
}

export function normalisePostcode(s: string): string {
  return s.toUpperCase().replace(/\s+/g, '');
}

/** The most the database holds for a postcode (intellidoc.address.postcode). */
export const MAX_POSTCODE_LENGTH = 12;

/** Where there is no postcode the XML carries the country's name in the Postcode attribute (UNITED ARAB EMIRATES): that is not a postcode. */
function isCountryName(postcode: string, country: string): boolean {
  const code = country.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return false;
  let name: string | undefined;
  try { name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code); } catch { return false; }
  return !!name && normalisePostcode(name) === normalisePostcode(postcode);
}

/**
 * Builds the address used for matching. The recipient (first/surname AND every addressee line)
 * is part of the hash, so two different people can never share a hash (GDPR rule).
 * The "IMPORTANT NOTICE ENCLOSED" line is dropped and only its presence recorded.
 */
export function normaliseAddress(pack: ParsedPack): NormalisedAddress {
  const a = pack.address;
  // Not a postcode: the country's name, or something too long to be one (a street line in the Postcode attribute, for a country with no postcodes).
  const tooLong = a.postcode.trim().toUpperCase().length > MAX_POSTCODE_LENGTH;
  const noPostcode = tooLong || isCountryName(a.postcode, a.country);
  const pc = noPostcode ? '' : normalisePostcode(a.postcode);
  let hadNotice = false;
  let lines = a.lines.map((l) => l.trim()).filter((l) => l.length > 0);
  lines = lines.filter((l) => {
    if (NOTICE.test(l)) { hadNotice = true; return false; }
    return true;
  });
  // The last line is normally the postcode; it is stored separately.
  const last = lines[lines.length - 1];
  if (last !== undefined && normalisePostcode(last) === pc) lines = lines.slice(0, -1);

  // A value that is not a postcode is not stored as one, but its text must not be lost: unless it is already one of the lines, it becomes the last line.
  if (tooLong && !lines.some((l) => normaliseLine(l) === normaliseLine(a.postcode))) lines = [...lines, a.postcode.trim()];

  const canonical = addressKey(a.firstName, a.surname, lines, pc, a.country);
  const hash = createHash('sha256').update(canonical, 'utf8').digest('hex');
  return { lines, postcode: noPostcode ? '' : a.postcode.trim().toUpperCase(), country: a.country.toLowerCase(), hash, hadNotice };
}

/** Anonymous addressees (THE OCCUPIER...) never merge. */
export function isAnonymousAddressee(pack: ParsedPack, address: NormalisedAddress, anonymous: ReadonlySet<string>): boolean {
  const squash = normaliseLine;
  const candidates = [squash(`${pack.address.firstName} ${pack.address.surname}`)];
  if (address.lines[0] !== undefined) candidates.push(squash(address.lines[0]));
  return candidates.some((c) => anonymous.has(c));
}
