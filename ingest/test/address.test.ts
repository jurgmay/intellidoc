import { describe, expect, it } from 'vitest';
import { normaliseAddress } from '../src/address.js';
import type { ParsedPack } from '../src/types.js';

const pack = (postcode: string, country: string, lines: string[]): ParsedPack => ({ address: { firstName: 'A', surname: 'Chayeb', postcode, country, lines } }) as unknown as ParsedPack;

describe('normaliseAddress postcode', () => {
  it('keeps a real postcode, and drops it from the lines when it is the last one', () => {
    const a = normaliseAddress(pack('ab1 2cd', 'gb', ['A Smith', '1 High Street', 'AB1 2CD']));
    expect(a.postcode).toBe('AB1 2CD');
    expect(a.lines).toEqual(['A Smith', '1 High Street']);
  });
  it('stores a blank postcode, and keeps the country line, when the Postcode is the name of the country', () => {
    const a = normaliseAddress(pack('UNITED ARAB EMIRATES', 'ae', ['Dr A El Chayeb', '1402 Baynunah Tower', 'Corniche Street', 'Hastings', 'UNITED ARAB EMIRATES']));
    expect(a.postcode).toBe('');
    expect(a.lines).toEqual(['Dr A El Chayeb', '1402 Baynunah Tower', 'Corniche Street', 'Hastings', 'UNITED ARAB EMIRATES']);
  });
  it('matches the country name whatever its case and spacing, and only for that country', () => {
    expect(normaliseAddress(pack('united  arab emirates', 'AE', ['x'])).postcode).toBe('');
    expect(normaliseAddress(pack('UNITED ARAB EMIRATES', 'gb', ['x'])).postcode).toBe('UNITED ARAB EMIRATES');
  });
  it('gives different hashes to different recipients at the same country', () => {
    const l = ['1402 Baynunah Tower', 'UNITED ARAB EMIRATES'];
    expect(normaliseAddress(pack('UNITED ARAB EMIRATES', 'ae', ['Dr A', ...l])).hash).not.toBe(normaliseAddress(pack('UNITED ARAB EMIRATES', 'ae', ['Dr B', ...l])).hash);
  });
});
