import type { ChargeBasis, ChargeCondition, CostingModel, PriceLine, Pricing, PricingInput, Rate } from './types.js';

const ZERO: Rate = { cost: 0, sellPrice: 0, adjustment: 0 };
const r4 = (n: number): number => Math.round((n + Number.EPSILON) * 10_000) / 10_000;

/** How many of a charge a mailpiece has. */
const QUANTITY: Record<ChargeBasis, (i: PricingInput) => number> = {
  MAILPIECE: () => 1,
  PACK: (i) => i.packs,
  MERGED_PACK: (i) => Math.max(0, i.packs - 1),
  SHEET: (i) => i.sheets,
  EXTRA_SHEET: (i) => Math.max(0, i.sheets - 1),
  PAGE: (i) => i.colourPages + i.monoPages + i.blankPages,
  COLOUR_PAGE: (i) => i.colourPages,
  MONO_PAGE: (i) => i.monoPages,
  BLANK_PAGE: (i) => i.blankPages,
  INSERT: (i) => i.inserts,
};
/** Whether a charge applies to a mailpiece. */
const APPLIES: Record<ChargeCondition, (i: PricingInput) => boolean> = {
  ALWAYS: () => true,
  MACHINE_ENCLOSED: (i) => i.enclosing === 'Machine',
  HAND_ENCLOSED: (i) => i.enclosing === 'Hand',
  SMALL_BATCH: (i) => i.batchMailpieces < i.smallBatchLimit,
  LETTER: (i) => i.postalFormat === 'Letter',
  LARGE_LETTER: (i) => i.postalFormat === 'Large Letter',
  OVERSTICKER: (i) => i.isOversticker,
  ADDRESS_MATCHING: (i) => i.isAddressMatching,
};

/**
 * Prices one mailpiece from a costing model: a line for each charge that applies, in the order set on the Costing tab, with the outer
 * envelope's line before the first sell-only adjustment. An outer envelope marked not chargeable keeps its cost but sells for nothing. Production lines add up to the production cost and sell price; postage is
 * kept apart. Unit sell price = the charge's sell price + its adjustment. Page counts are for the whole mailpiece; sheets
 * come from the mailpiece (see PricingInput.sheets), because a pack is printed on whole sheets. Every line is rounded to four decimal places before it is added, so totals are the sum of the
 * lines shown.
 */
export function priceMailpiece(model: CostingModel, input: PricingInput): Pricing {
  const lines: PriceLine[] = [];
  const warnings: string[] = [];
  const add = (code: string, text: string, quantity: number, r: Rate, sellOnly = false): void => {
    if (quantity === 0) return;
    const unitCost = sellOnly ? 0 : r.cost;
    const unitSell = r.sellPrice + (sellOnly ? 0 : r.adjustment);
    lines.push({ code, label: text, quantity, unitCost: r4(unitCost), unitSell: r4(unitSell), cost: r4(unitCost * quantity), sell: r4(unitSell * quantity) });
  };

  let envelopeDone = false;
  const envelope = (): void => {
    if (envelopeDone) return;
    envelopeDone = true;
    const e = input.envelopeStockItemId === null ? undefined : model.envelopes.get(input.envelopeStockItemId);
    if (!e) warnings.push('No price for the outer envelope in this costing model.');
    // An envelope that is not chargeable is still a cost to us, so its line stays; the customer pays nothing for it.
    else if (e.chargeable) add('ENVELOPE', 'Outer envelope', 1, e);
    else add('ENVELOPE', 'Outer envelope (not chargeable)', 1, { cost: e.cost, sellPrice: 0, adjustment: 0 });
  };
  for (const c of model.charges) {
    if (c.sellOnly) envelope();
    if (APPLIES[c.appliesWhen](input)) add(c.code, c.label, QUANTITY[c.basis](input), model.rates.get(c.code) ?? ZERO, c.sellOnly);
  }
  envelope();

  let postageCost = 0; let postageSell = 0;
  const p = input.postageRate;
  if (!p || p.cost === null || p.sellPrice === null) warnings.push('No postage rate with a price for this mailpiece.');
  else { postageCost = r4(p.cost); postageSell = r4(p.sellPrice + (model.postageAdjustments.get(p.id) ?? 0)); }

  const sum = (f: (l: PriceLine) => number): number => r4(lines.reduce((t, l) => t + f(l), 0));
  const productionCost = sum((l) => l.cost); const productionSell = sum((l) => l.sell);
  return { lines, productionCost, productionSell, postageCost, postageSell, totalCost: r4(productionCost + postageCost), totalSell: r4(productionSell + postageSell), warnings };
}
