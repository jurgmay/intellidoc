import { describe, expect, it } from 'vitest';
import { parseEnvelopeText } from '../src/envelopeText.js';
import { choosePhysical, resolveReference } from '../src/physical.js';
import { fixtureReference } from '../src/fixtureReference.js';
import type { AccountConfig, EnvelopeOption } from '../src/reference.js';
import type { IngestPack } from '../src/types.js';

describe('parseEnvelopeText', () => {
  it('splits size, reference and brand', () => {
    expect(parseEnvelopeText('C4 envelope ref: Bristol office (Planning)')).toEqual({ size: 'C4', reference: 'Bristol office', brand: 'Planning' });
    expect(parseEnvelopeText('C5 Envelope ref: Remus')).toEqual({ size: 'C5', reference: 'Remus', brand: null });
    expect(parseEnvelopeText('C4 Envelope')).toEqual({ size: 'C4', reference: '', brand: null });
  });
  it('a bracket without "ref:" is a brand only when the account has that brand', () => {
    expect(parseEnvelopeText('C4 Envelope (Planning)', [], ['Planning']).brand).toBe('Planning');
    expect(parseEnvelopeText('C4 Envelope (1st Class)', [], ['Planning']).brand).toBeNull();
  });
  it('a configured reference containing brackets wins over the plain rule', () => {
    const t = parseEnvelopeText('C5 Envelope ref: Somerset Council (County Hall, Taunton) (Revs)', ['Somerset Council (County Hall, Taunton)'], ['Revs']);
    expect(t).toEqual({ size: 'C5', reference: 'Somerset Council (County Hall, Taunton)', brand: 'Revs' });
  });
});

describe('weight bands', () => {
  const ref = fixtureReference();
  const ll = (max: number, code: string): EnvelopeOption => ({ brand: null, reference: '', postalFormat: 'Large Letter', size: 'C4', stockCode: code, deliveryBand: '2nd Class', minWeightG: 0, maxWeightG: max });
  // overlapping "up to" bands, as imported (all start at 0), deliberately listed out of order
  const account: AccountConfig = {
    code: 'X', invoicingCode: 'X', customerCode: 'X', brands: [], batchingKey: null, matchingEnabled: false, matchIncludeKeys: [], matchExclude: [],
    envelopes: [ll(750, 'C4-REMUS'), ll(250, 'C4-REMUS'), ll(100, 'C4-REMUS'), ll(500, 'C4-REMUS'),
      { brand: null, reference: '', postalFormat: 'Letter', size: 'C5', stockCode: 'WH21518', deliveryBand: '2nd Class', minWeightG: 0, maxWeightG: 100 }],
  };
  const pack = (sheets: number): IngestPack => ({ sheets } as IngestPack);
  const pick = (sheets: number, inserts: { code: string; quantity: number }[] = []) =>
    choosePhysical([pack(sheets)], inserts, account, null, '', { code: 'C4-REMUS', value: 'C4 Envelope' }, '2nd Class', ref);

  it('chooses the smallest band that holds the weight, not the first that matches', () => {
    expect(pick(17).envelope.maxWeightG).toBe(250);                                 // 95.6 + 17 = 113 g
    const heavy = pick(1, [{ code: 'INSERT-HEAVY', quantity: 2 }]);                  // 5.6 + 240 + 17 = 263 g
    expect(heavy.postalFormat).toBe('Large Letter'); expect(heavy.envelope.maxWeightG).toBe(500);
  });
  it('a pack over 750 g becomes a small parcel, which this account has no envelope for -> falls back to the selection', () => {
    const p = pick(1, [{ code: 'INSERT-HEAVY', quantity: 7 }]);                      // ~862 g
    expect(p.fallback).toBe(true);
  });
});

describe('the customer-selected envelope', () => {
  const ref = fixtureReference();
  ref.stock.set('WH03977', { code: 'WH03977', weightG: 8, thicknessMm: 0.2 });
  ref.stock.set('C5_ENVELOPE', { code: 'C5_ENVELOPE', weightG: 8, thicknessMm: 0.2 });
  const c5 = (code: string, reference: string, max = 100, brand: string | null = null): EnvelopeOption =>
    ({ brand, reference, postalFormat: 'Letter', size: 'C5', stockCode: code, deliveryBand: '2nd Class', minWeightG: 0, maxWeightG: max });
  const account = (envelopes: EnvelopeOption[]): AccountConfig =>
    ({ code: 'X', invoicingCode: 'X', customerCode: 'X', brands: [], batchingKey: null, matchingEnabled: false, matchIncludeKeys: [], matchExclude: [], envelopes });
  const pick = (a: AccountConfig, code: string, reference: string, brand: string | null = null) =>
    choosePhysical([{ sheets: 2 } as IngestPack], [], a, brand, reference, { code, value: 'C5 Envelope' }, '2nd Class', ref);

  it('wins a tie with another envelope that fits equally well, whatever order they are configured in', () => {
    const a = account([c5('C5_ENVELOPE', ''), c5('WH03977', '')]);
    expect(pick(a, 'WH03977', '').envelope.stockCode).toBe('WH03977');
    expect(pick(a, 'C5_ENVELOPE', '').envelope.stockCode).toBe('C5_ENVELOPE');
  });
  it('loses to an alternative in a lower weight band, which is a better fit', () => {
    const a = account([c5('WH03977', '', 250), c5('C5_ENVELOPE', '', 100)]);
    expect(pick(a, 'WH03977', '').envelope.stockCode).toBe('C5_ENVELOPE');
  });
  it('alternatives are limited to the reference', () => {
    const a = account([c5('C5_ENVELOPE', ''), c5('WH03977', "'Do Not Redirect'"), c5('OTHER', "'Do Not Redirect'", 250)]);
    ref.stock.set('OTHER', { code: 'OTHER', weightG: 8, thicknessMm: 0.2 });
    expect(pick(a, 'WH03977', "'Do Not Redirect'").envelope.stockCode).toBe('WH03977');
    expect(pick(a, 'OTHER', "'Do Not Redirect'").envelope.stockCode).toBe('WH03977'); // lower band, same reference; never the reference-less C5_ENVELOPE
  });
  it('alternatives are limited to the brand', () => {
    const a = account([c5('C5_ENVELOPE', '', 100, 'Other brand'), c5('WH03977', '', 250, 'Remus')]);
    expect(pick(a, 'WH03977', '', 'Remus').envelope.stockCode).toBe('WH03977');
  });
});

describe('resolveReference', () => {
  const env = (code: string, reference: string, band = '2nd Class', brand: string | null = null): EnvelopeOption =>
    ({ brand, reference, postalFormat: 'Letter', size: 'C5', stockCode: code, deliveryBand: band, maxWeightG: 100 });
  const account = (envelopes: EnvelopeOption[]): AccountConfig =>
    ({ code: 'X', invoicingCode: 'X', customerCode: 'X', brands: [], batchingKey: null, matchingEnabled: false, matchIncludeKeys: [], matchExclude: [], envelopes });
  const a = account([env('C5_ENVELOPE', ''), env('WH03977', "'Do Not Redirect'"), env('SHARED', 'A'), env('SHARED', 'B'), env('MIXED', ''), env('MIXED', 'A')]);

  it('uses the reference in the envelope text when there is one', () => {
    expect(resolveReference(a, null, 'Remus', 'WH03977', '2nd Class')).toBe('Remus');
  });
  it('otherwise takes the reference configured for the selected stock code', () => {
    expect(resolveReference(a, null, '', 'WH03977', '2nd Class')).toBe("'Do Not Redirect'");
    expect(resolveReference(a, null, '', 'C5_ENVELOPE', '2nd Class')).toBe('');
  });
  it('is blank when the code is ambiguous, unknown, or for another delivery band or brand', () => {
    expect(resolveReference(a, null, '', 'SHARED', '2nd Class')).toBe('');
    expect(resolveReference(a, null, '', 'MIXED', '2nd Class')).toBe('');
    expect(resolveReference(a, null, '', 'NOPE', '2nd Class')).toBe('');
    expect(resolveReference(a, null, '', 'WH03977', '1st Class')).toBe('');
    expect(resolveReference(a, 'Remus', '', 'WH03977', '2nd Class')).toBe('');
  });
});
