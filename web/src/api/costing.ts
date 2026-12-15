import { api } from './client';

export type ChargeCode = string;
export type CostingMode = 'OWN' | 'INHERIT';
export interface AccountRef { id: number; code: string; name: string }
export interface ModelSummary { id: number; name: string; validFrom: string | null; validTo: string | null; isActive: boolean; mailpieceCount: number }
export interface CostingOverview {
  customerId: number; mode: CostingMode; inheritsAll: boolean; source: AccountRef | null;
  models: ModelSummary[]; sourceModels: ModelSummary[]; inForceId: number | null;
}
export interface ChargeValue { code: ChargeCode; label: string; group: string; sellOnly: boolean; cost: number; sellPrice: number; adjustment: number }
export interface EnvelopePrice { stockItemId: number; stockCode: string | null; description: string; size: string | null; cost: number; sellPrice: number; adjustment: number; chargeable: boolean }
export interface PostagePrice { postalRateId: number; label: string; format: string; suggestedCost: number | null; suggestedSell: number | null; adjustment: number }
export interface ModelDetail extends ModelSummary {
  customerId: number; rowVersion: string; comments: string | null; copiedFrom: { id: number; name: string } | null;
  charges: ChargeValue[]; envelopes: EnvelopePrice[]; postage: PostagePrice[];
}
export interface ModelInput {
  rowVersion: string;
  name: string; validFrom: string | null; validTo: string | null; isActive: boolean; comments: string | null;
  charges: { code: ChargeCode; cost: number; sellPrice: number; adjustment: number }[];
  envelopes: { stockItemId: number; cost: number; sellPrice: number; adjustment: number; chargeable: boolean }[];
  postage: { postalRateId: number; adjustment: number }[];
}
export interface NewModelInput { name: string; validFrom: string; validTo: string | null; isActive: boolean; copyFromId: number | null }
export interface CostingLookups { envelopeStock: { id: number; code: string | null; description: string; size: string | null }[] }

export const getCosting = (customerId: number) => api<CostingOverview>(`/api/customers/${customerId}/costing`);
export const setCostingMode = (customerId: number, mode: CostingMode) => api<CostingOverview>(`/api/customers/${customerId}/costing-mode`, { method: 'PUT', body: { mode } });
export const createModel = (customerId: number, body: NewModelInput) => api<{ id: number }>(`/api/customers/${customerId}/costing-models`, { method: 'POST', body });
export const getModel = (id: number) => api<ModelDetail>(`/api/costing-models/${id}`);
export const saveModel = (id: number, body: ModelInput) => api<ModelDetail>(`/api/costing-models/${id}`, { method: 'PUT', body });
export const deleteModel = (id: number) => api<unknown>(`/api/costing-models/${id}`, { method: 'DELETE' });
export const getCostingLookups = () => api<CostingLookups>('/api/costing/lookups');

export interface RepriceInput { from: string | null; to: string | null; overwrite: boolean }
export interface RepricePreview { inScope: number; alreadyPriced: number; wouldPrice: number; noModel: number; unknownColours: number }
export interface RepriceResult { priced: number; noModel: number; unknownColours: number }
export const previewReprice = (customerId: number, body: RepriceInput) => api<RepricePreview>(`/api/customers/${customerId}/reprice/preview`, { method: 'POST', body });
export const runReprice = (customerId: number, body: RepriceInput) => api<RepriceResult>(`/api/customers/${customerId}/reprice`, { method: 'POST', body });

/* The Costing tab: the groups and charges every price list is made of, and the default costing model new price lists start from. */
export type ChargeBasis = 'MAILPIECE' | 'PACK' | 'MERGED_PACK' | 'SHEET' | 'EXTRA_SHEET' | 'PAGE' | 'COLOUR_PAGE' | 'MONO_PAGE' | 'BLANK_PAGE' | 'INSERT';
export type ChargeCondition = 'ALWAYS' | 'MACHINE_ENCLOSED' | 'HAND_ENCLOSED' | 'SMALL_BATCH' | 'LETTER' | 'LARGE_LETTER' | 'OVERSTICKER' | 'ADDRESS_MATCHING';
export interface DefaultPrice { cost: number; sellPrice: number; adjustment: number }
export interface SetupCharge extends DefaultPrice {
  code: ChargeCode; label: string; basis: ChargeBasis; appliesWhen: ChargeCondition; sellOnly: boolean; builtIn: boolean; version: number; priceListCount: number; onPricedMail: boolean;
}
export interface SetupGroup { id: number; name: string; version: number; charges: SetupCharge[] }
export interface CostingSetup { groups: SetupGroup[] }
export interface ChargeInput { label: string; basis: ChargeBasis; appliesWhen: ChargeCondition; sellOnly: boolean }
export interface OrderInput { groups: { id: number; charges: ChargeCode[] }[] }

/** The saved default costing model as a PDF. */
export const defaultCostingPdfUrl = '/api/costing/default.pdf';
/** A customer's price list as a PDF. */
export const priceListPdfUrl = (id: number) => `/api/costing-models/${id}/price-list.pdf`;
export const getSetup = () => api<CostingSetup>('/api/costing/setup');
export const createGroup = (name: string) => api<CostingSetup>('/api/costing/groups', { method: 'POST', body: { name } });
export const renameGroup = (id: number, name: string, version: number) => api<CostingSetup>(`/api/costing/groups/${id}`, { method: 'PUT', body: { name, version } });
export const deleteGroup = (id: number) => api<CostingSetup>(`/api/costing/groups/${id}`, { method: 'DELETE' });
export const createCharge = (groupId: number, input: ChargeInput) => api<CostingSetup>('/api/costing/charges', { method: 'POST', body: { ...input, groupId } });
export const updateCharge = (code: ChargeCode, input: ChargeInput, version: number) => api<CostingSetup>(`/api/costing/charges/${code}`, { method: 'PUT', body: { ...input, version } });
export const deleteCharge = (code: ChargeCode) => api<CostingSetup>(`/api/costing/charges/${code}`, { method: 'DELETE' });
export const saveDefaults = (prices: (DefaultPrice & { code: ChargeCode; version: number })[]) => api<CostingSetup>('/api/costing/defaults', { method: 'PUT', body: { prices } });
export const saveOrder = (order: OrderInput) => api<CostingSetup>('/api/costing/order', { method: 'PUT', body: order });
