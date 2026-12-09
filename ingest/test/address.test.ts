import { describe, expect, it } from 'vitest';
import { normaliseAddress } from '../src/address.js';
import type { ParsedPack } from '../src/types.js';

const pack = (postcode: string, country: string, lines: string[]): ParsedPack => ({ address: { firstName: 'A', surname: 'Chayeb', postcode, country, lines } }) as unknown as ParsedPack;

describe('normaliseAddress punctuation and spacing', () => {
  const hashOf = (line: string): string => normaliseAddress(pack('EX4 4DW', 'gb', ['A Smith', line, 'EXETER', 'EX4 4DW'])).hash;
  it('gives the same hash whatever the apostrophe, spacing, case or punctuation', () => {
    const base = hashOf('71 ST DAVIDS HILL');
    for (const v of ["71 ST DAVID'S HILL", '71 ST DAVID’S HILL', '71 ST DAVIDʼS HILL', '71 ST DAVID`S HILL', '71 St David´s Hill', '  71  st   davids hill ', '71 ST. DAVIDS HILL,']) {
      expect(hashOf(v), v).toBe(base);
    }
  });
  it('still gives different hashes to genuinely different addresses', () => {
    expect(hashOf('71 ST DAVIDS HILL')).not.toBe(hashOf('72 ST DAVIDS HILL'));
    expect(hashOf('71 ST DAVIDS HILL')).not.toBe(hashOf('71 ST DAVIDS ROAD'));
  });
  it('keeps a slash (25/4 flat 4) but ignores spaces: 25/4 != 254, "10 4" = "104"', () => {
    expect(hashOf('25/4 High St')).not.toBe(hashOf('254 High St'));
    expect(hashOf('25/4 High St')).toBe(hashOf('25 / 4 HIGH ST'));
    expect(hashOf('10 4 High St')).toBe(hashOf('104 High St'));
  });
  it('treats the names the same way (O\'BRIEN = OBRIEN)', () => {
    const h = (surname: string): string => normaliseAddress({ address: { firstName: 'A', surname, postcode: 'EX4 4DW', country: 'gb', lines: ['1 High St', 'EX4 4DW'] } } as unknown as ParsedPack).hash;
    expect(h("O'Brien")).toBe(h('OBRIEN'));
  });
});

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
