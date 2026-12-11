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
    expect(normaliseAddress(pack('peru', 'PE', ['x'])).postcode).toBe('');
    expect(normaliseAddress(pack('Peru', 'gb', ['x'])).postcode).toBe('PERU');   // another country's name is just text (short enough to store)
  });
  it('gives different hashes to different recipients at the same country', () => {
    const l = ['1402 Baynunah Tower', 'UNITED ARAB EMIRATES'];
    expect(normaliseAddress(pack('UNITED ARAB EMIRATES', 'ae', ['Dr A', ...l])).hash).not.toBe(normaliseAddress(pack('UNITED ARAB EMIRATES', 'ae', ['Dr B', ...l])).hash);
  });
});

describe('normaliseAddress postcode that is too long to be one', () => {
  const hongKong = ['Mr & Mrs Lui', 'Mr Aaron Shiu Wai Lui/Ms Sau Lan Ma', 'Flat B 7/F', 'Ming Kung Mans - Taikoo Shing', '22 Taikoo Shing Road', 'Hong Kong'];
  it('stores a blank postcode and keeps every line, when the Postcode is a street line that is already one of the lines', () => {
    const a = normaliseAddress(pack('22 Taikoo Shing Road', 'hk', hongKong));
    expect(a.postcode).toBe('');
    expect(a.lines).toEqual(hongKong);
  });
  it('matches the line whatever its case, spacing and punctuation, so it is not added a second time', () => {
    expect(normaliseAddress(pack('22  TAIKOO SHING ROAD.', 'hk', hongKong)).lines).toEqual(hongKong);
  });
  it('keeps the text as the last line when it is not one of the lines, so it is not lost', () => {
    const a = normaliseAddress(pack('Block 4 Taikoo Shing Estate', 'hk', ['Mr Lui', '1 Some Road', 'Hong Kong']));
    expect(a.postcode).toBe('');
    expect(a.lines).toEqual(['Mr Lui', '1 Some Road', 'Hong Kong', 'Block 4 Taikoo Shing Estate']);
  });
  it('never drops a real last line because of a postcode that was blanked', () => {
    const a = normaliseAddress(pack('22 Taikoo Shing Road', 'hk', ['Mr Lui', '1 Some Road', '22 Taikoo Shing Road']));
    expect(a.postcode).toBe('');
    expect(a.lines).toEqual(['Mr Lui', '1 Some Road', '22 Taikoo Shing Road']);   // the postcode line is only dropped when it is a real, stored postcode
  });
  it('allows a postcode of exactly 12 characters and blanks one of 13, and is not changed for ordinary postcodes', () => {
    expect(normaliseAddress(pack('abcd 1234 56', 'xx', ['x'])).postcode).toBe('ABCD 1234 56');
    expect(normaliseAddress(pack('abcd 1234 567', 'xx', ['x'])).postcode).toBe('');
    expect(normaliseAddress(pack('ab1 2cd', 'gb', ['A', 'AB1 2CD'])).postcode).toBe('AB1 2CD');
  });
  it('gives different hashes to different bad postcodes, since their text is part of the address', () => {
    const h = (pc: string) => normaliseAddress(pack(pc, 'hk', ['Mr Lui', 'Hong Kong'])).hash;
    expect(h('Block 4 Taikoo Shing Estate')).not.toBe(h('Block 5 Taikoo Shing Estate'));
  });
});
