import { BUILT_IN_CHARGES, type ChargeBasis, type ChargeCondition } from '../../../ingest/src/costing/types.js';
export { CHARGE_BASES, CHARGE_CONDITIONS, type ChargeBasis, type ChargeCondition } from '../../../ingest/src/costing/types.js';

/** The charges a new database starts with. The live list is in intellidoc.charge and is maintained on the Costing tab. */
export const CHARGES = BUILT_IN_CHARGES;
export type ChargeCode = string;

export type CostingMode = 'OWN' | 'INHERIT';
export interface AccountRef { id: number; code: string; name: string }
export interface ModelSummary {
  id: number; name: string; /** null: a draft with no dates (from the FileMaker import), never in force */ validFrom: string | null; validTo: string | null; isActive: boolean;
  /** Mailpieces that have been priced with it. */
  mailpieceCount: number;
}
export interface CostingOverview {
  customerId: number;
  /** The customer's own choice: its own price lists, or the nearest parent's. */
  mode: CostingMode;
  /** The sub-account takes all its settings from its parent, so the mode cannot be chosen. */
  inheritsAll: boolean;
  /** Where the prices come from when they are not this customer's own; otherwise null. */
  source: AccountRef | null;
  models: ModelSummary[];
  /** The source's models, read only, when the prices are inherited. */
  sourceModels: ModelSummary[];
  /** The model that prices today's mail, if there is one. */
  inForceId: number | null;
}
export interface ChargeValue { code: ChargeCode; label: string; group: string; sellOnly: boolean; cost: number; sellPrice: number; adjustment: number }
/** `chargeable` off: the customer pays nothing for this envelope. Its cost still counts; its sell price and adjustment are kept but not used. */
export interface EnvelopePrice { stockItemId: number; stockCode: string | null; description: string; size: string | null; cost: number; sellPrice: number; adjustment: number; chargeable: boolean }
export interface PostagePrice { postalRateId: number; label: string; format: string; suggestedCost: number | null; suggestedSell: number | null; adjustment: number }
export interface ModelDetail extends ModelSummary {
  /** Sent back with the save; the save is refused if the model has been changed since. */
  rowVersion: string;
  customerId: number; comments: string | null; copiedFrom: { id: number; name: string } | null;
  charges: ChargeValue[]; envelopes: EnvelopePrice[]; postage: PostagePrice[];
}
export interface ModelInput {
  /** Required when saving an existing model (the API refuses a save without it). */
  rowVersion?: string;
  name: string; validFrom: string | null; validTo: string | null; isActive: boolean; comments: string | null;
  charges: { code: ChargeCode; cost: number; sellPrice: number; adjustment: number }[];
  envelopes: { stockItemId: number; cost: number; sellPrice: number; adjustment: number; chargeable: boolean }[];
  postage: { postalRateId: number; adjustment: number }[];
}
export interface NewModelInput { name: string; validFrom: string; validTo: string | null; isActive: boolean; copyFromId: number | null }
export interface CostingLookups {
  envelopeStock: { id: number; code: string | null; description: string; size: string | null }[];
}

/* The Costing tab: the groups and charges every price list is made of, and the default costing model new price lists start from. */
export interface DefaultPrice { cost: number; sellPrice: number; adjustment: number }
export interface SetupCharge extends DefaultPrice {
  code: ChargeCode; label: string; basis: ChargeBasis; appliesWhen: ChargeCondition; sellOnly: boolean;
  /** One of the charges the system started with: it can be renamed and moved, but not deleted or counted differently. */
  builtIn: boolean;
  /** Sent back with a change to the charge or its default prices. Moving a charge does not change it. */
  version: number;
  /** Price lists that hold a price for it. */
  priceListCount: number;
  /** A mailpiece has been priced with it, so it cannot be deleted. */
  onPricedMail: boolean;
}
export interface SetupGroup { id: number; name: string; version: number; charges: SetupCharge[] }
export interface CostingSetup { groups: SetupGroup[] }
export interface ChargeInput { label: string; basis: ChargeBasis; appliesWhen: ChargeCondition; sellOnly: boolean }
export interface NewChargeInput extends ChargeInput { groupId: number }
export interface DefaultPriceInput extends DefaultPrice { code: ChargeCode; version: number }
/** Every group and every charge, in the order they should be shown. */
export interface OrderInput { groups: { id: number; charges: ChargeCode[] }[] }

export interface CostingStore {
  setup(): Promise<CostingSetup>;
  createGroup(name: string, by: string): Promise<number>;
  renameGroup(id: number, name: string, version: number, by: string): Promise<void>;
  /** Only an empty group can be deleted. */
  removeGroup(id: number, by: string): Promise<void>;
  createCharge(input: NewChargeInput, by: string): Promise<ChargeCode>;
  updateCharge(code: ChargeCode, input: ChargeInput, version: number, by: string): Promise<void>;
  /** Only an added charge that has never priced mail can be deleted. Its prices go from every price list. */
  removeCharge(code: ChargeCode, by: string): Promise<void>;
  saveDefaults(prices: DefaultPriceInput[], by: string): Promise<void>;
  saveOrder(order: OrderInput, by: string): Promise<void>;
  overview(customerId: number): Promise<CostingOverview>;
  setMode(customerId: number, mode: CostingMode, by: string): Promise<void>;
  model(id: number): Promise<ModelDetail>;
  /** Whose price lists these are, for the heading of an exported one. */
  customer(id: number): Promise<AccountRef>;
  create(customerId: number, input: NewModelInput, by: string): Promise<number>;
  update(id: number, input: ModelInput, by: string): Promise<void>;
  /** Only a model that has never priced a mailpiece can be deleted; others are switched off instead. */
  remove(id: number, by: string): Promise<void>;
  lookups(): Promise<CostingLookups>;
}
