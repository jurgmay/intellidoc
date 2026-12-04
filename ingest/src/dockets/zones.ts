/**
 * The postal zone a mailpiece falls in, from the country code on its address. The docket counts mailpieces per zone: UK, Europe, rest of world, USA, and unknown
 * (no country on the address, or one that is not a country code).
 */
export type Zone = 'UK' | 'EUR' | 'ROW' | 'USA' | 'Unknown';
export const ZONES: readonly Zone[] = ['UK', 'EUR', 'ROW', 'USA', 'Unknown'];
export const ZONE_LABEL: Record<Zone, string> = { UK: 'UK', EUR: 'Europe', ROW: 'Rest of world', USA: 'USA', Unknown: 'Unknown' };

/** Great Britain plus the Crown dependencies, which the carriers price as UK mail. Northern Ireland is part of GB's code (GB). */
const UK = new Set(['GB', 'GG', 'JE', 'IM']);

/** The rest of Europe, as the carriers' Europe zone: the EU, EEA, Switzerland, the Balkans, Eastern Europe, Turkey and the small states. Edit here if a carrier draws it differently. */
const EUROPE = new Set([
  'AD', 'AL', 'AT', 'AX', 'BA', 'BE', 'BG', 'BY', 'CH', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FO', 'FR', 'GI', 'GR', 'HR', 'HU', 'IE', 'IS', 'IT', 'LI', 'LT', 'LU',
  'LV', 'MC', 'MD', 'ME', 'MK', 'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'RS', 'RU', 'SE', 'SI', 'SK', 'SM', 'TR', 'UA', 'VA', 'XK',
]);

/** Upper case two-letter code, or null when the value is empty or not a two-letter code. "UK" is accepted as GB because people write it. */
export function normaliseCountry(code: string | null | undefined): string | null {
  const c = (code ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return null;
  return c === 'UK' ? 'GB' : c;
}

export function zoneOf(code: string | null | undefined): Zone {
  const c = normaliseCountry(code);
  if (c === null) return 'Unknown';
  if (UK.has(c)) return 'UK';
  if (c === 'US') return 'USA';
  return EUROPE.has(c) ? 'EUR' : 'ROW';
}

/** The country's name in English ("Germany") for a code; the code itself when the runtime does not know it, "Unknown" for none. */
export function countryName(code: string | null | undefined): string {
  const c = normaliseCountry(code);
  if (c === null) return 'Unknown';
  try { return new Intl.DisplayNames('en', { type: 'region' }).of(c) ?? c; } catch { return c; }
}
