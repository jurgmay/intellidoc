import { describe, expect, it } from 'vitest';
import { sequenceFor } from '../src/reference.js';

describe('sequenceFor', () => {
  const rules = new Map([['Arrears', 2], ['Final Notice', 1]]);
  it('ignores case in either direction', () => {
    expect(sequenceFor(rules, 'Arrears')).toBe(2);
    expect(sequenceFor(rules, 'ARREARS')).toBe(2);
    expect(sequenceFor(rules, 'final notice')).toBe(1);
    expect(sequenceFor(new Map([['ARREARS', 4]]), 'arrears')).toBe(4);
  });
  it('is not fuzzy: spacing and spelling still matter', () => {
    expect(sequenceFor(rules, 'Final  Notice')).toBeUndefined();
    expect(sequenceFor(rules, 'Arrear')).toBeUndefined();
  });
  it('has no answer without a value', () => { expect(sequenceFor(rules, undefined)).toBeUndefined(); });
});
