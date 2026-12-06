import { describe, expect, it } from 'vitest';
import { formatSequences, parseSequences } from './sequences';

describe('parseSequences', () => {
  it('reads numbers and ranges, in order, without repeats', () => {
    expect(parseSequences('12, 40-45 301;7 12')).toEqual({ sequences: [7, 12, 40, 41, 42, 43, 44, 45, 301], error: null });
  });
  it('is empty for nothing', () => expect(parseSequences('  ')).toEqual({ sequences: [], error: null }));
  it('says what is wrong', () => {
    expect(parseSequences('12, x').error).toBe('"x" is not a sequence number or a range such as 40-45.');
    expect(parseSequences('0').error).toBe('Sequence numbers start at 1.');
    expect(parseSequences('9-3').error).toMatch(/runs backwards/);
    expect(parseSequences('1-6000').error).toMatch(/At most 5000/);
  });
});

describe('formatSequences', () => {
  it('writes runs of three or more as ranges', () => expect(formatSequences([9, 1, 2, 3, 5, 6])).toBe('1-3, 5, 6, 9'));
});
