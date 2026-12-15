import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { MemoryVersions, parseRowVersion } from '../db/rowVersion.js';
import { describeCostingMode, describeModelChange, describeModelCreated, describeModelRemoved, describeOrder } from './describe.js';
import { assertChargeChange, assertChargeNameFree, assertDeletable, assertGroupNameFree, assertSameSet, CHARGE_CHANGED, describeDefault, keptPrice } from './rules.js';
import { CHARGES, type AccountRef, type CostingLookups, type CostingMode, type CostingOverview, type CostingStore, type ModelDetail, type ModelInput, type ModelSummary, type NewModelInput, type ChargeInput, type CostingSetup, type DefaultPriceInput, type NewChargeInput, type OrderInput, type SetupCharge, type SetupGroup } from './types.js';

interface Cust extends AccountRef { mode: CostingMode; inheritsAll: boolean; parentId: number | null }
type Charge = Omit<SetupCharge, 'priceListCount' | 'onPricedMail'>;
type Group = Omit<SetupGroup, 'charges'> & { charges: Charge[] };
/** The groups and charges a new database starts with. */
function startingGroups(): Group[] {
  const groups: Group[] = [];
  for (const { group, ...c } of CHARGES) {
    let g = groups.find((x) => x.name === group);
    if (!g) { g = { id: groups.length + 1, name: group, version: 1, charges: [] }; groups.push(g); }
    g.charges.push({ ...c, builtIn: true, version: 1, cost: 0, sellPrice: 0, adjustment: 0 });
  }
  return groups;
}

interface Model { id: number; customerId: number; input: ModelInput; copiedFromId: number | null; mailpieceCount: number }

/** For tests and the stub server. Mirrors the rules the SQL store enforces. */
export class MemoryCostingStore implements CostingStore {
  private readonly v = new MemoryVersions();
  customers = new Map<number, Cust>();
  models = new Map<number, Model>();
  envelopeStock: CostingLookups['envelopeStock'] = [];
  postalRates: { id: number; label: string; format: string; cost: number | null; sell: number | null }[] = [];
  audit: { customerId: number; by: string; summary: string }[] = [];
  /** The Costing tab: groups and charges, in order. */
  groups: Group[] = startingGroups();
  /** Charge codes that are on a priced mailpiece. */
  onPricedMail = new Set<string>();
  private nextGroup = 100;
  private nextCharge = 1;
  today = (): string => new Date().toISOString().slice(0, 10);
  private next = 1;

  private cust(id: number): Cust { const c = this.customers.get(id); if (!c) throw new NotFoundError('Customer not found'); return c; }
  private mod(id: number): Model { const m = this.models.get(id); if (!m) throw new NotFoundError('Costing model not found'); return m; }
  private log(customerId: number, by: string, summary: string): void { this.audit.push({ customerId, by, summary }); }
  private summary(m: Model): ModelSummary { return { id: m.id, name: m.input.name, validFrom: m.input.validFrom, validTo: m.input.validTo, isActive: m.input.isActive, mailpieceCount: m.mailpieceCount }; }
  private modelsOf(customerId: number): ModelSummary[] {
    return [...this.models.values()].filter((m) => m.customerId === customerId).sort((a, b) => (b.input.validFrom ?? '').localeCompare(a.input.validFrom ?? '')).map((m) => this.summary(m));
  }
  /** The account whose models price this customer's mail. */
  private sourceOf(c: Cust): Cust {
    let cur = c;
    while ((cur.inheritsAll || cur.mode === 'INHERIT') && cur.parentId !== null && this.customers.has(cur.parentId)) cur = this.customers.get(cur.parentId)!;
    return cur;
  }

  private allCharges(): { g: Group; c: Charge }[] { return this.groups.flatMap((g) => g.charges.map((c) => ({ g, c }))); }
  private group(id: number): Group { const g = this.groups.find((x) => x.id === id); if (!g) throw new NotFoundError('Group not found'); return g; }
  private charge(code: string): { g: Group; c: Charge } { const f = this.allCharges().find((x) => x.c.code === code); if (!f) throw new NotFoundError('Charge not found'); return f; }
  private listsPricing(code: string): number { return [...this.models.values()].filter((m) => m.input.charges.some((c) => c.code === code && (c.cost || c.sellPrice || c.adjustment))).length; }
  private current(): CostingSetup {
    return { groups: this.groups.map((g) => ({ ...g, charges: g.charges.map((c) => ({ ...c, priceListCount: this.listsPricing(c.code), onPricedMail: this.onPricedMail.has(c.code) })) })) };
  }
  private note(by: string, summary: string): void { this.log(0, by, summary); }

  async setup(): Promise<CostingSetup> { return structuredClone(this.current()); }
  async createGroup(name: string, by: string): Promise<number> {
    assertGroupNameFree(this.current(), name, null);
    const id = this.nextGroup++;
    this.groups.push({ id, name, version: 1, charges: [] });
    this.note(by, `Costing: added the group "${name}"`);
    return id;
  }
  async renameGroup(id: number, name: string, version: number, by: string): Promise<void> {
    const g = this.group(id);
    if (g.version !== version) throw new ConflictError(CHARGE_CHANGED);
    assertGroupNameFree(this.current(), name, id);
    if (g.name === name) return;
    this.note(by, `Costing: renamed the group "${g.name}" to "${name}"`);
    g.name = name; g.version++;
  }
  async removeGroup(id: number, by: string): Promise<void> {
    const g = this.group(id);
    if (g.charges.length) throw new ConflictError('Move or delete the charges in this group first.');
    this.groups = this.groups.filter((x) => x !== g);
    this.note(by, `Costing: deleted the group "${g.name}"`);
  }
  async createCharge(input: NewChargeInput, by: string): Promise<string> {
    const { groupId, ...fields } = input;
    const g = this.group(groupId);
    assertChargeNameFree(this.current(), fields.label, null);
    const code = `CUSTOM_${this.nextCharge++}`;
    g.charges.push({ ...fields, code, builtIn: false, version: 1, cost: 0, sellPrice: 0, adjustment: 0 });
    this.note(by, `Costing: added the charge "${fields.label}" to ${g.name}`);
    return code;
  }
  async updateCharge(code: string, input: ChargeInput, version: number, by: string): Promise<void> {
    const { c } = this.charge(code);
    if (c.version !== version) throw new ConflictError(CHARGE_CHANGED);
    assertChargeChange({ ...c, priceListCount: 0, onPricedMail: false }, input);
    assertChargeNameFree(this.current(), input.label, code);
    this.note(by, c.label === input.label ? `Costing: changed how "${c.label}" is charged` : `Costing: renamed "${c.label}" to "${input.label}"`);
    Object.assign(c, input, keptPrice(input, c), { version: c.version + 1 });
  }
  async removeCharge(code: string, by: string): Promise<void> {
    const { g, c } = this.charge(code);
    assertDeletable({ ...c, priceListCount: 0, onPricedMail: this.onPricedMail.has(code) });
    g.charges = g.charges.filter((x) => x !== c);
    for (const m of this.models.values()) m.input.charges = m.input.charges.filter((x) => x.code !== code);
    this.note(by, `Costing: deleted the charge "${c.label}"`);
  }
  async saveDefaults(prices: DefaultPriceInput[], by: string): Promise<void> {
    const found = prices.map((p) => ({ p, c: this.charge(p.code).c }));   // all or nothing
    if (found.some(({ p, c }) => p.version !== c.version)) throw new ConflictError(CHARGE_CHANGED);
    const lines: string[] = [];
    for (const { p, c } of found) {
      const next = keptPrice(c, p);
      const line = describeDefault(c.label, c, next);
      if (!line) continue;
      lines.push(line);
      Object.assign(c, next, { version: c.version + 1 });
    }
    if (lines.length) this.note(by, `Default costing model changed: ${lines.join('; ')}`);
  }
  async saveOrder(order: OrderInput, by: string): Promise<void> {
    assertSameSet(this.current(), order);
    const line = describeOrder(this.groups, order.groups);
    const charges = new Map(this.allCharges().map(({ c }) => [c.code, c]));
    this.groups = order.groups.map((o) => ({ ...this.group(o.id), charges: o.charges.map((code) => charges.get(code)!) }));
    if (line) this.note(by, line);
  }

  async customer(id: number): Promise<AccountRef> {
    const c = this.cust(id);
    return { id: c.id, code: c.code, name: c.name };
  }

  async overview(customerId: number): Promise<CostingOverview> {
    const c = this.cust(customerId); const src = this.sourceOf(c);
    const from = src.id === c.id ? null : { id: src.id, code: src.code, name: src.name };
    const day = this.today();
    const inForce = this.modelsOf(src.id).filter((m) => m.isActive && m.validFrom !== null && m.validFrom <= day && (m.validTo === null || m.validTo >= day))[0];
    return { customerId, mode: c.mode, inheritsAll: c.inheritsAll, source: from, models: this.modelsOf(c.id), sourceModels: from ? this.modelsOf(src.id) : [], inForceId: inForce?.id ?? null };
  }

  async setMode(customerId: number, mode: CostingMode, by: string): Promise<void> {
    const c = this.cust(customerId);
    if (c.inheritsAll) throw new ConflictError('This account takes all its settings from its parent, so it cannot choose its own costing.');
    if (mode === 'INHERIT' && c.parentId === null) throw new ValidationError({ mode: 'This customer has no parent to take prices from.' });
    if (c.mode === mode) return;
    this.log(customerId, by, describeCostingMode(c.mode, mode));
    c.mode = mode;
  }

  async model(id: number): Promise<ModelDetail> {
    const m = this.mod(id); const copied = m.copiedFromId === null ? null : this.models.get(m.copiedFromId);
    const ch = new Map(m.input.charges.map((c) => [c.code, c]));
    const adj = new Map(m.input.postage.map((p) => [p.postalRateId, p.adjustment]));
    return {
      ...this.summary(m), rowVersion: this.v.token('costing_model', id), customerId: m.customerId, comments: m.input.comments, copiedFrom: copied ? { id: copied.id, name: copied.input.name } : null,
      charges: this.allCharges().map(({ g, c }) => ({ code: c.code, label: c.label, group: g.name, sellOnly: c.sellOnly, cost: ch.get(c.code)?.cost ?? 0, sellPrice: ch.get(c.code)?.sellPrice ?? 0, adjustment: ch.get(c.code)?.adjustment ?? 0 })),
      envelopes: m.input.envelopes.map((e) => { const s = this.envelopeStock.find((x) => x.id === e.stockItemId); return { stockItemId: e.stockItemId, stockCode: s?.code ?? null, description: s?.description ?? '', size: s?.size ?? null, cost: e.cost, sellPrice: e.sellPrice, adjustment: e.adjustment, chargeable: e.chargeable }; }),
      postage: this.postalRates.map((r) => ({ postalRateId: r.id, label: r.label, format: r.format, suggestedCost: r.cost, suggestedSell: r.sell, adjustment: adj.get(r.id) ?? 0 })),
    };
  }

  private clash(customerId: number, validFrom: string | null, exceptId: number | null): void {
    if (validFrom !== null && [...this.models.values()].some((m) => m.customerId === customerId && m.id !== exceptId && m.input.validFrom === validFrom)) throw new ConflictError('This customer already has a costing model starting on that day.');
  }

  async create(customerId: number, input: NewModelInput, by: string): Promise<number> {
    this.cust(customerId); this.clash(customerId, input.validFrom, null);
    const src = input.copyFromId === null ? null : this.mod(input.copyFromId);
    const id = this.next++;
    // With nothing to copy, a new price list starts from the default costing model.
    const defaults = this.allCharges().map(({ c }) => ({ code: c.code, cost: c.cost, sellPrice: c.sellPrice, adjustment: c.adjustment })).filter((c) => c.cost || c.sellPrice || c.adjustment);
    const base: ModelInput = src ? structuredClone(src.input) : { name: '', validFrom: '', validTo: null, isActive: true, comments: null, charges: defaults, envelopes: [], postage: [] };
    this.models.set(id, { id, customerId, copiedFromId: src?.id ?? null, mailpieceCount: 0, input: { ...base, name: input.name, validFrom: input.validFrom, validTo: input.validTo, isActive: input.isActive } });
    this.log(customerId, by, describeModelCreated(input.name, src?.input.name ?? null, !src && defaults.length > 0));
    return id;
  }

  async update(id: number, input: ModelInput, by: string): Promise<void> {
    this.mod(id); this.v.check('costing_model', id, parseRowVersion(input.rowVersion));
    await this.doUpdate(id, input, by);
    this.v.bump('costing_model', id);
  }

  private async doUpdate(id: number, input: ModelInput, by: string): Promise<void> {
    const m = this.mod(id); this.clash(m.customerId, input.validFrom, id);
    const codes = new Set(this.allCharges().map(({ c }) => c.code));
    const unknown = input.charges.findIndex((c) => !codes.has(c.code));
    if (unknown >= 0) throw new ValidationError({ [`charges.${unknown}.code`]: 'Unknown charge' });
    const stockIds = new Set(this.envelopeStock.map((s) => s.id));
    const bad = input.envelopes.findIndex((e) => !stockIds.has(e.stockItemId));
    if (bad >= 0) throw new ValidationError({ [`envelopes.${bad}.stockItemId`]: 'That envelope does not exist' });
    const rateIds = new Set(this.postalRates.map((r) => r.id));
    const badRate = input.postage.findIndex((p) => !rateIds.has(p.postalRateId));
    if (badRate >= 0) throw new ValidationError({ [`postage.${badRate}.postalRateId`]: 'That postal rate does not exist' });
    const kept = { ...input, postage: input.postage.filter((p) => p.adjustment !== 0) };
    const line = describeModelChange(input.name, m.input, kept,
      (sid) => this.envelopeStock.find((s) => s.id === sid)?.code ?? String(sid), (rid) => this.postalRates.find((r) => r.id === rid)?.label ?? String(rid),
      (code) => this.allCharges().find((x) => x.c.code === code)?.c.label ?? code);
    m.input = kept;
    if (line) this.log(m.customerId, by, line);
  }

  async remove(id: number, by: string): Promise<void> {
    const m = this.mod(id);
    if (m.mailpieceCount > 0) throw new ConflictError(`This model has priced ${m.mailpieceCount} mailpiece${m.mailpieceCount === 1 ? '' : 's'}, so it cannot be deleted. Switch it off instead.`);
    if ([...this.models.values()].some((x) => x.copiedFromId === id)) { for (const x of this.models.values()) if (x.copiedFromId === id) x.copiedFromId = null; }
    this.models.delete(id);
    this.log(m.customerId, by, describeModelRemoved(m.input.name));
  }

  async lookups(): Promise<CostingLookups> { return { envelopeStock: this.envelopeStock }; }
}
