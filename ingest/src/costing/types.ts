/** How a charge is counted on a mailpiece. The same values are checked by the database (ck_charge_basis). */
export const CHARGE_BASES = ['MAILPIECE', 'PACK', 'MERGED_PACK', 'SHEET', 'EXTRA_SHEET', 'PAGE', 'COLOUR_PAGE', 'MONO_PAGE', 'BLANK_PAGE', 'INSERT'] as const;
export type ChargeBasis = (typeof CHARGE_BASES)[number];
/** The mailpieces a charge applies to. The same values are checked by the database (ck_charge_applies). */
export const CHARGE_CONDITIONS = ['ALWAYS', 'MACHINE_ENCLOSED', 'HAND_ENCLOSED', 'SMALL_BATCH', 'LETTER', 'LARGE_LETTER', 'OVERSTICKER', 'ADDRESS_MATCHING'] as const;
export type ChargeCondition = (typeof CHARGE_CONDITIONS)[number];

/** A charge as pricing needs it. The list is kept in intellidoc.charge and maintained on the Costing tab. */
export interface ChargeDef {
  code: string; label: string; basis: ChargeBasis; appliesWhen: ChargeCondition;
  /** A sell price only: it costs nothing and is not itself adjusted. */
  sellOnly: boolean;
}

const def = <C extends string>(code: C, label: string, group: string, basis: ChargeBasis = 'MAILPIECE', appliesWhen: ChargeCondition = 'ALWAYS', sellOnly = false) =>
  ({ code, label, group, basis, appliesWhen, sellOnly });
const PRINT = 'Print'; const ENCLOSING = 'Enclosing and inserts'; const ADJUST = 'Adjustments';
/**
 * The charges every database starts with (migrations 0006 and 0037), with the group and order they start in. They can be renamed and moved on the
 * Costing tab, but how they are counted is fixed and they cannot be deleted; a database test fails if this list and a new database differ.
 */
export const BUILT_IN_CHARGES = [
  def('HPOD', 'H-POD processing', PRINT),
  def('PROCESSING', 'Processing', PRINT),
  def('ADDRESS_MATCHING', 'Address matching (per merged pack)', PRINT, 'MERGED_PACK', 'ADDRESS_MATCHING'),
  def('PAPER_SHEET', 'Paper (per sheet)', PRINT, 'SHEET'),
  def('COLOUR_PAGE', 'Colour page', PRINT, 'COLOUR_PAGE'),
  def('MONO_PAGE', 'Mono page', PRINT, 'MONO_PAGE'),
  def('BLANK_PAGE', 'Blank page', PRINT, 'BLANK_PAGE'),
  def('INSERT', 'Insert (each)', ENCLOSING, 'INSERT'),
  def('MACHINE_ENCLOSING_SETUP', 'Machine enclosing: setup', ENCLOSING, 'MAILPIECE', 'MACHINE_ENCLOSED'),
  def('MACHINE_ENCLOSING_SHEET', 'Machine enclosing: each extra sheet', ENCLOSING, 'EXTRA_SHEET', 'MACHINE_ENCLOSED'),
  def('HAND_ENCLOSING_SETUP', 'Hand enclosing: setup', ENCLOSING, 'MAILPIECE', 'HAND_ENCLOSED'),
  def('HAND_ENCLOSING_SHEET', 'Hand enclosing: each extra sheet', ENCLOSING, 'EXTRA_SHEET', 'HAND_ENCLOSED'),
  def('BAGGING', 'Bagging', ENCLOSING),
  def('OVERSTICKERING', 'Overstickering', ENCLOSING, 'MAILPIECE', 'OVERSTICKER'),
  def('ADJUSTMENT', 'General adjustment (sell price only)', ADJUST, 'MAILPIECE', 'ALWAYS', true),
  def('HAND_SMALL_BATCH_ADJUSTMENT', 'Small batch adjustment (sell price only)', ADJUST, 'MAILPIECE', 'SMALL_BATCH', true),
  def('HAND_LETTER_ADJUSTMENT', 'Letter format adjustment (sell price only)', ADJUST, 'MAILPIECE', 'LETTER', true),
  def('HAND_LARGE_LETTER_ADJUSTMENT', 'Large letter format adjustment (sell price only)', ADJUST, 'MAILPIECE', 'LARGE_LETTER', true),
] as const;
export type BuiltInChargeCode = (typeof BUILT_IN_CHARGES)[number]['code'];

export interface Rate { cost: number; sellPrice: number; adjustment: number }
/** An outer envelope's price. When it is not chargeable the customer pays nothing for it: the cost still counts, the sell price and adjustment do not. */
export interface EnvelopeRate extends Rate { chargeable: boolean }

/** One costing model, as loaded for pricing. */
export interface CostingModel {
  id: number;
  name: string;
  /** Every charge, in the order set on the Costing tab. */
  charges: readonly ChargeDef[];
  /** By charge code. A charge that is missing from the model costs nothing. */
  rates: Map<string, Rate>;
  /** Outer envelope price by stock item id. */
  envelopes: Map<number, EnvelopeRate>;
  /** Adjustment to the suggested sell price of a postage rate, by postal rate id. */
  postageAdjustments: Map<number, number>;
}

/** Everything about a mailpiece that the price depends on. */
export interface PricingInput {
  /** Packs merged into the mailpiece. */
  packs: number;
  colourPages: number; monoPages: number;
  /** Blank pages as printed: blank in the incoming PDF, plus the one the composer adds after a pack with an odd number of pages. */
  blankPages: number;
  /**
   * Sheets the mailpiece prints on: the mailpiece's own sheet count, the one that decided its weight and envelope. Each pack is
   * printed on whole sheets (the composer pads an odd pack with a blank page), and a pack that is not duplex takes a sheet a page, so
   * this is not simply half the pages.
   */
  sheets: number;
  inserts: number;
  enclosing: 'Machine' | 'Hand';
  isOversticker: boolean;
  /** Mailpieces in the batch (small batches carry an adjustment). */
  batchMailpieces: number;
  /** A batch of fewer mailpieces than this is a small batch (the Settings value). */
  smallBatchLimit: number;
  postalFormat: string;
  /** The customer has address matching on. */
  isAddressMatching: boolean;
  envelopeStockItemId: number | null;
  /** The postal rate chosen for the mailpiece: its cost and suggested sell price. Null when no rate fits. */
  postageRate: { id: number; cost: number | null; sellPrice: number | null } | null;
}

export interface PriceLine { code: string; label: string; quantity: number; unitCost: number; unitSell: number; cost: number; sell: number }
export interface Pricing {
  lines: PriceLine[];
  productionCost: number; productionSell: number;
  postageCost: number; postageSell: number;
  totalCost: number; totalSell: number;
  /** Things that stopped part of the price being worked out (no postage rate, no envelope price). The price is then incomplete. */
  warnings: string[];
}
