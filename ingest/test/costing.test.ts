import { describe, expect, it } from 'vitest';
import { priceMailpiece } from '../src/costing/calculate.js';
import { BUILT_IN_CHARGES, type ChargeDef, type CostingModel, type EnvelopeRate, type PricingInput, type Rate } from '../src/costing/types.js';

const r = (cost: number, sellPrice: number, adjustment = 0): Rate => ({ cost, sellPrice, adjustment });
const env = (cost: number, sellPrice: number, adjustment = 0, chargeable = true): EnvelopeRate => ({ cost, sellPrice, adjustment, chargeable });
const model = (): CostingModel => ({
  id: 1, name: 'Standard', charges: BUILT_IN_CHARGES,
  rates: new Map<string, Rate>([
    ['HPOD', r(0.10, 0.20)], ['PROCESSING', r(0.05, 0.15)], ['PAPER_SHEET', r(0.01, 0.02)], ['COLOUR_PAGE', r(0.05, 0.10)], ['MONO_PAGE', r(0.02, 0.04, 0.01)],
    ['INSERT', r(0.03, 0.06)], ['HAND_ENCLOSING_SETUP', r(0.20, 0.40)], ['HAND_ENCLOSING_SHEET', r(0.05, 0.08)],
    ['MACHINE_ENCLOSING_SETUP', r(0.10, 0.20)], ['MACHINE_ENCLOSING_SHEET', r(0.02, 0.04)], ['ADDRESS_MATCHING', r(0.01, 0.03)], ['OVERSTICKERING', r(0.04, 0.09)],
    ['HAND_SMALL_BATCH_ADJUSTMENT', r(0, 0.50)], ['HAND_LETTER_ADJUSTMENT', r(0, 0.07)], ['ADJUSTMENT', r(0, 0.02)],
  ]),
  envelopes: new Map([[7, env(0.04, 0.08, 0.01)], [8, env(0.04, 0.08, 0.01, false)]]),
  postageAdjustments: new Map([[3, 0.05]]),
});
/** `sheets` is the mailpiece's own count; unless a test says otherwise it is one sheet to two pages in one pack. */
const input = (over: Partial<PricingInput> = {}): PricingInput => {
  const base = { packs: 1, colourPages: 0, monoPages: 2, blankPages: 0, inserts: 0, enclosing: 'Hand' as const, isOversticker: false, batchMailpieces: 50, smallBatchLimit: 20, postalFormat: 'Letter',
    isAddressMatching: false, envelopeStockItemId: 7 as number | null, postageRate: { id: 3, cost: 0.55, sellPrice: 0.70 } as PricingInput['postageRate'], ...over };
  return { sheets: Math.ceil((base.colourPages + base.monoPages + base.blankPages) / 2), ...base };
};
const line = (p: ReturnType<typeof priceMailpiece>, code: string) => p.lines.find((l) => l.code === code);

describe('priceMailpiece', () => {
  it('prices a hand-enclosed letter line by line, with the unit adjustments and postage kept apart', () => {
    const p = priceMailpiece(model(), input({ packs: 2, colourPages: 2, monoPages: 4, inserts: 1, isAddressMatching: true }));
    expect(p.lines.map((l) => [l.code, l.quantity, l.cost, l.sell])).toEqual([
      ['HPOD', 1, 0.10, 0.20], ['PROCESSING', 1, 0.05, 0.15], ['ADDRESS_MATCHING', 1, 0.01, 0.03], ['PAPER_SHEET', 3, 0.03, 0.06], ['COLOUR_PAGE', 2, 0.10, 0.20], ['MONO_PAGE', 4, 0.08, 0.20],
      ['INSERT', 1, 0.03, 0.06], ['HAND_ENCLOSING_SETUP', 1, 0.20, 0.40], ['HAND_ENCLOSING_SHEET', 2, 0.10, 0.16], ['BAGGING', 1, 0, 0],
      ['ENVELOPE', 1, 0.04, 0.09], ['ADJUSTMENT', 1, 0, 0.02], ['HAND_LETTER_ADJUSTMENT', 1, 0, 0.07],
    ]);
    expect(p).toMatchObject({ productionCost: 0.74, productionSell: 1.64, postageCost: 0.55, postageSell: 0.75, totalCost: 1.29, totalSell: 2.39, warnings: [] });
    expect(line(p, 'MONO_PAGE')).toMatchObject({ unitCost: 0.02, unitSell: 0.05 }); // sell price 0.04 + adjustment 0.01
    expect(line(p, 'ENVELOPE')).toMatchObject({ unitSell: 0.09 });
  });

  it('machine enclosing, oversticker, small batch and large letter; empty charges are skipped', () => {
    const p = priceMailpiece(model(), input({ monoPages: 1, blankPages: 1, enclosing: 'Machine', isOversticker: true, batchMailpieces: 10, postalFormat: 'Large Letter' }));
    expect(p.lines.map((l) => l.code)).toEqual(['HPOD', 'PROCESSING', 'PAPER_SHEET', 'MONO_PAGE', 'BLANK_PAGE', 'MACHINE_ENCLOSING_SETUP', 'BAGGING', 'OVERSTICKERING',
      'ENVELOPE', 'ADJUSTMENT', 'HAND_SMALL_BATCH_ADJUSTMENT', 'HAND_LARGE_LETTER_ADJUSTMENT']); // no inserts, no extra sheet, no letter adjustment
    expect(p).toMatchObject({ productionCost: 0.36, productionSell: 1.32 });
  });

  it('a sheet is two pages, an odd page takes a whole sheet, and a mailpiece without pages never gets a negative enclosing charge', () => {
    expect(line(priceMailpiece(model(), input({ monoPages: 3 })), 'PAPER_SHEET')).toMatchObject({ quantity: 2 });
    expect(line(priceMailpiece(model(), input({ monoPages: 3 })), 'HAND_ENCLOSING_SHEET')).toMatchObject({ quantity: 1, cost: 0.05 });
    const none = priceMailpiece(model(), input({ monoPages: 0 }));
    expect(line(none, 'PAPER_SHEET')).toBeUndefined();
    expect(line(none, 'HAND_ENCLOSING_SHEET')).toBeUndefined();
  });

  it('address matching is charged only when the customer has it on, once for each pack after the first', () => {
    expect(line(priceMailpiece(model(), input({ packs: 4 })), 'ADDRESS_MATCHING')).toBeUndefined();
    expect(line(priceMailpiece(model(), input({ packs: 4, isAddressMatching: true })), 'ADDRESS_MATCHING')).toMatchObject({ quantity: 3, sell: 0.09 });
    expect(line(priceMailpiece(model(), input({ packs: 1, isAddressMatching: true })), 'ADDRESS_MATCHING')).toBeUndefined();
  });

  it('the small batch adjustment starts below the limit', () => {
    expect(line(priceMailpiece(model(), input({ batchMailpieces: 19 })), 'HAND_SMALL_BATCH_ADJUSTMENT')).toBeDefined();
    expect(line(priceMailpiece(model(), input({ batchMailpieces: 20 })), 'HAND_SMALL_BATCH_ADJUSTMENT')).toBeUndefined();
  });
  it('the small batch limit is the Settings value, and 0 turns the adjustment off', () => {
    expect(line(priceMailpiece(model(), input({ batchMailpieces: 19, smallBatchLimit: 10 })), 'HAND_SMALL_BATCH_ADJUSTMENT')).toBeUndefined();
    expect(line(priceMailpiece(model(), input({ batchMailpieces: 9, smallBatchLimit: 10 })), 'HAND_SMALL_BATCH_ADJUSTMENT')).toBeDefined();
    expect(line(priceMailpiece(model(), input({ batchMailpieces: 1, smallBatchLimit: 0 })), 'HAND_SMALL_BATCH_ADJUSTMENT')).toBeUndefined();
  });

  it('warns, and leaves the part out, when there is no postage rate or no envelope price', () => {
    const noPost = priceMailpiece(model(), input({ postageRate: null }));
    expect(noPost).toMatchObject({ postageCost: 0, postageSell: 0 });
    expect(noPost.warnings).toEqual(['No postage rate with a price for this mailpiece.']);
    expect(priceMailpiece(model(), input({ postageRate: { id: 3, cost: null, sellPrice: 0.7 } })).warnings).toHaveLength(1);
    const noEnv = priceMailpiece(model(), input({ envelopeStockItemId: 99 }));
    expect(line(noEnv, 'ENVELOPE')).toBeUndefined();
    expect(noEnv.warnings).toEqual(['No price for the outer envelope in this costing model.']);
    expect(priceMailpiece(model(), input({ envelopeStockItemId: null })).warnings).toHaveLength(1);
  });

  it('an envelope that is not chargeable keeps its cost and sells for nothing, adjustment included', () => {
    const on = priceMailpiece(model(), input({ envelopeStockItemId: 7 }));
    const off = priceMailpiece(model(), input({ envelopeStockItemId: 8 }));
    expect(line(on, 'ENVELOPE')).toMatchObject({ label: 'Outer envelope', unitCost: 0.04, unitSell: 0.09, cost: 0.04, sell: 0.09 });
    expect(line(off, 'ENVELOPE')).toMatchObject({ label: 'Outer envelope (not chargeable)', quantity: 1, unitCost: 0.04, unitSell: 0, cost: 0.04, sell: 0 });
    expect(off.warnings).toEqual([]);
    // only the envelope's sell price differs: the cost, the other lines and the postage are the same
    expect(off.productionCost).toBe(on.productionCost);
    expect(off.productionSell).toBe(Math.round((on.productionSell - 0.09) * 1e4) / 1e4);
    expect(off.postageSell).toBe(on.postageSell);
  });

  it('a postage rate with no adjustment in the model is charged at its suggested sell price', () => {
    expect(priceMailpiece(model(), input({ postageRate: { id: 4, cost: 0.55, sellPrice: 0.70 } }))).toMatchObject({ postageCost: 0.55, postageSell: 0.7 });
  });

  it('rounds each line to four decimal places so the totals are the sum of the lines', () => {
    const m = model(); m.rates.set('MONO_PAGE', r(0.012345, 0.033333));
    const p = priceMailpiece(m, input({ monoPages: 3 }));
    expect(line(p, 'MONO_PAGE')).toMatchObject({ unitCost: 0.0123, cost: 0.037, sell: 0.1 });
    expect(p.productionSell).toBe(Math.round(p.lines.reduce((t, l) => t + l.sell, 0) * 10_000) / 10_000);
  });

  it('bills the sheets the mailpiece prints on, not half its pages: each pack is printed on whole sheets', () => {
    // two packs of 3 pages: 6 pages, but 2 + 2 = 4 sheets, because the composer pads each odd pack with a blank page (billed as 2 blank pages)
    const p = priceMailpiece(model(), input({ packs: 2, monoPages: 6, blankPages: 2, sheets: 4 }));
    expect(line(p, 'PAPER_SHEET')).toMatchObject({ quantity: 4, cost: 0.04, sell: 0.08 });
    expect(line(p, 'HAND_ENCLOSING_SHEET')).toMatchObject({ quantity: 3 });   // every sheet after the first
    expect(line(p, 'MONO_PAGE')).toMatchObject({ quantity: 6 });
    expect(line(p, 'BLANK_PAGE')).toMatchObject({ quantity: 2 });
  });
  it('bills a sheet a page for a pack that is not duplex', () => {
    expect(line(priceMailpiece(model(), input({ monoPages: 3, sheets: 3 })), 'PAPER_SHEET')).toMatchObject({ quantity: 3 });
  });
});

describe('charges added on the Costing page', () => {
  const charge = (code: string, over: Partial<ChargeDef>): ChargeDef => ({ code, label: code, basis: 'MAILPIECE', appliesWhen: 'ALWAYS', sellOnly: false, ...over });
  const priced = (charges: ChargeDef[], over: Partial<PricingInput> = {}) =>
    priceMailpiece({ ...model(), charges, rates: new Map(charges.map((c) => [c.code, r(0.1, 0.3, 0.05)])) }, input(over));

  it('are counted by what they are charged per', () => {
    const p = priced([charge('A', { basis: 'PAGE' }), charge('B', { basis: 'PACK' }), charge('C', { basis: 'SHEET' }), charge('D', { basis: 'INSERT' })],
      { colourPages: 2, monoPages: 3, blankPages: 1, packs: 2, sheets: 3, inserts: 0 });
    expect(p.lines.filter((l) => l.code !== 'ENVELOPE').map((l) => [l.code, l.quantity])).toEqual([['A', 6], ['B', 2], ['C', 3]]);
    expect(line(p, 'A')).toMatchObject({ unitCost: 0.1, unitSell: 0.35, cost: 0.6, sell: 2.1 });
  });
  it('are left off a mailpiece they do not apply to', () => {
    const charges = [charge('LARGE', { appliesWhen: 'LARGE_LETTER' }), charge('MACHINE', { appliesWhen: 'MACHINE_ENCLOSED' })];
    expect(priced(charges).lines.map((l) => l.code)).toEqual(['ENVELOPE']);
    expect(priced(charges, { postalFormat: 'Large Letter', enclosing: 'Machine' }).lines.map((l) => l.code)).toEqual(['LARGE', 'MACHINE', 'ENVELOPE']);
  });
  it('follow the order of the list, with the envelope before the first sell-only adjustment', () => {
    const p = priced([charge('Z', {}), charge('OFF', { sellOnly: true }), charge('A', {})]);
    expect(p.lines.map((l) => l.code)).toEqual(['Z', 'ENVELOPE', 'OFF', 'A']);
    expect(line(p, 'OFF')).toMatchObject({ unitCost: 0, unitSell: 0.3 });
  });
});
