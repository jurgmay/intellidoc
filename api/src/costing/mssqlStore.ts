import { randomBytes } from 'node:crypto';
import sql from 'mssql';
import { assertCurrent, parseRowVersion, rowVersionToken } from '../db/rowVersion.js';
import { transactionAs } from '../db/transaction.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { describeCostingMode, describeModelChange, describeModelCreated, describeModelRemoved, describeOrder } from './describe.js';
import { assertChargeChange, assertChargeNameFree, assertDeletable, assertGroupNameFree, assertSameSet, CHARGE_CHANGED, describeDefault, keptPrice } from './rules.js';
import { type AccountRef, type ChargeCode, type CostingLookups, type CostingMode, type CostingOverview, type CostingStore, type ModelDetail, type ModelInput, type ModelSummary, type NewModelInput, type ChargeInput, type CostingSetup, type DefaultPriceInput, type NewChargeInput, type OrderInput, type SetupCharge, type SetupGroup } from './types.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>;
const isDuplicate = (e: unknown): boolean => { const n = (e as { number?: number }).number; return n === 2627 || n === 2601; };
const rateLabel = (r: R): string => `${r.provider} – ${r.service} (${r.format}), ${r.min_weight_g <= 1 ? 'up to ' : `${r.min_weight_g}–`}${r.max_weight_g}g`;
const day = (d: Date | string | null): string | null => (d === null ? null : typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
const num = (v: unknown): number => Number(v);
const CLASH = 'This customer already has a costing model starting on that day.';

/** The SQL behind the Costing tab. Anything written here also writes its audit line (on the customer's history) in the same transaction. */
export class MssqlCostingStore implements CostingStore {
  constructor(private readonly pool: sql.ConnectionPool) {}

  private async tx<T>(by: string, fn: (t: sql.Transaction) => Promise<T>): Promise<T> { return transactionAs(this.pool, by, fn); }
  private req(t?: sql.Transaction): sql.Request { return t ? new sql.Request(t) : this.pool.request(); }
  private async audit(t: sql.Transaction, customerId: number, by: string, summary: string): Promise<void> {
    await this.req(t).input('c', sql.BigInt, customerId).input('by', sql.NVarChar(200), by).input('s', sql.NVarChar(1000), summary.slice(0, 1000))
      .query(`INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary) VALUES (@by, N'customer', @c, @s)`);
  }

  /** The groups and charges in the order they are shown. With a transaction the rows stay locked until it ends, so a change is made to what was read. */
  private async current(t?: sql.Transaction): Promise<CostingSetup> {
    const lock = t ? ' WITH (UPDLOCK, HOLDLOCK)' : '';
    const groups = (await this.req(t).query(`SELECT charge_group_id AS id, name, version FROM intellidoc.charge_group${lock} ORDER BY sort_order, charge_group_id`)).recordset as R[];
    const charges = (await this.req(t).query(`
      SELECT c.charge_code, c.label, c.charge_group_id, c.basis, c.applies_when, c.is_sell_only, c.is_built_in, c.version, c.default_cost, c.default_sell_price, c.default_adjustment,
             (SELECT COUNT(*) FROM intellidoc.costing_model_rate AS r WHERE r.charge_code = c.charge_code AND (r.cost <> 0 OR r.sell_price <> 0 OR r.adjustment <> 0)) AS lists,
             CASE WHEN EXISTS (SELECT 1 FROM intellidoc.mailpiece_price_line AS l WHERE l.charge_code = c.charge_code) THEN 1 ELSE 0 END AS on_mail
      FROM intellidoc.charge AS c${lock} WHERE c.charge_group_id IS NOT NULL ORDER BY c.sort_order, c.charge_code`)).recordset as R[];
    const charge = (r: R): SetupCharge => ({
      code: r.charge_code, label: r.label, basis: r.basis, appliesWhen: r.applies_when, sellOnly: !!r.is_sell_only, builtIn: !!r.is_built_in, version: r.version,
      cost: num(r.default_cost), sellPrice: num(r.default_sell_price), adjustment: num(r.default_adjustment), priceListCount: r.lists, onPricedMail: !!r.on_mail,
    });
    return { groups: groups.map((g): SetupGroup => ({ id: g.id, name: g.name, version: g.version, charges: charges.filter((c) => c.charge_group_id === g.id).map(charge) })) };
  }
  private async note(t: sql.Transaction, by: string, summary: string): Promise<void> {
    await this.req(t).input('by', sql.NVarChar(200), by).input('s', sql.NVarChar(1000), summary.slice(0, 1000))
      .query(`INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary) VALUES (@by, N'costing', 0, @s)`);
  }
  private static group(setup: CostingSetup, id: number): SetupGroup {
    const g = setup.groups.find((x) => x.id === id);
    if (!g) throw new NotFoundError('Group not found');
    return g;
  }
  private static charge(setup: CostingSetup, code: string): SetupCharge {
    const c = setup.groups.flatMap((g) => g.charges).find((x) => x.code === code);
    if (!c) throw new NotFoundError('Charge not found');
    return c;
  }

  async setup(): Promise<CostingSetup> { return this.current(); }

  async customer(id: number): Promise<AccountRef> {
    const r = (await this.req().input('a', sql.Int, id).query('SELECT account_id AS id, account_code AS code, name FROM intellidoc.account WHERE account_id = @a')).recordset[0] as R | undefined;
    if (!r) throw new NotFoundError('Customer not found');
    return { id: r.id, code: r.code, name: r.name };
  }

  async createGroup(name: string, by: string): Promise<number> {
    return this.tx(by, async (t) => {
      assertGroupNameFree(await this.current(t), name, null);
      const id = (await this.req(t).input('n', sql.NVarChar(50), name).query(`
        INSERT INTO intellidoc.charge_group (name, sort_order) OUTPUT INSERTED.charge_group_id AS id
        SELECT @n, COALESCE(MAX(sort_order), 0) + 1 FROM intellidoc.charge_group`)).recordset[0].id as number;
      await this.note(t, by, `Costing: added the group "${name}"`);
      return id;
    });
  }

  async renameGroup(id: number, name: string, version: number, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const setup = await this.current(t);
      const g = MssqlCostingStore.group(setup, id);
      if (g.version !== version) throw new ConflictError(CHARGE_CHANGED);
      assertGroupNameFree(setup, name, id);
      if (g.name === name) return;
      await this.req(t).input('g', sql.Int, id).input('n', sql.NVarChar(50), name).query('UPDATE intellidoc.charge_group SET name = @n, version = version + 1 WHERE charge_group_id = @g');
      await this.note(t, by, `Costing: renamed the group "${g.name}" to "${name}"`);
    });
  }

  async removeGroup(id: number, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const g = MssqlCostingStore.group(await this.current(t), id);
      if (g.charges.length) throw new ConflictError('Move or delete the charges in this group first.');
      await this.req(t).input('g', sql.Int, id).query('DELETE FROM intellidoc.charge_group WHERE charge_group_id = @g');
      await this.note(t, by, `Costing: deleted the group "${g.name}"`);
    });
  }

  async createCharge(input: NewChargeInput, by: string): Promise<ChargeCode> {
    return this.tx(by, async (t) => {
      const setup = await this.current(t);
      const g = MssqlCostingStore.group(setup, input.groupId);
      assertChargeNameFree(setup, input.label, null);
      const code = `CUSTOM_${randomBytes(8).toString('hex').toUpperCase()}`;
      await this.req(t).input('c', sql.NVarChar(50), code).input('l', sql.NVarChar(100), input.label).input('g', sql.Int, input.groupId)
        .input('b', sql.NVarChar(20), input.basis).input('w', sql.NVarChar(20), input.appliesWhen).input('s', sql.Bit, input.sellOnly).query(`
        INSERT INTO intellidoc.charge (charge_code, label, charge_group_id, basis, applies_when, is_sell_only, sort_order)
        SELECT @c, @l, @g, @b, @w, @s, COALESCE(MAX(sort_order), 0) + 1 FROM intellidoc.charge`);
      await this.note(t, by, `Costing: added the charge "${input.label}" to ${g.name}`);
      return code;
    });
  }

  async updateCharge(code: ChargeCode, input: ChargeInput, version: number, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const setup = await this.current(t);
      const c = MssqlCostingStore.charge(setup, code);
      if (c.version !== version) throw new ConflictError(CHARGE_CHANGED);
      assertChargeChange(c, input);
      assertChargeNameFree(setup, input.label, code);
      const kept = keptPrice(input, c);
      await this.req(t).input('c', sql.NVarChar(50), code).input('l', sql.NVarChar(100), input.label).input('b', sql.NVarChar(20), input.basis)
        .input('w', sql.NVarChar(20), input.appliesWhen).input('s', sql.Bit, input.sellOnly).input('dc', sql.Decimal(12, 4), kept.cost).input('da', sql.Decimal(12, 4), kept.adjustment).query(`
        UPDATE intellidoc.charge SET label = @l, basis = @b, applies_when = @w, is_sell_only = @s, default_cost = @dc, default_adjustment = @da, version = version + 1 WHERE charge_code = @c`);
      await this.note(t, by, c.label === input.label ? `Costing: changed how "${c.label}" is charged` : `Costing: renamed "${c.label}" to "${input.label}"`);
    });
  }

  async removeCharge(code: ChargeCode, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const c = MssqlCostingStore.charge(await this.current(t), code);
      assertDeletable(c);
      await this.req(t).input('c', sql.NVarChar(50), code).query('DELETE FROM intellidoc.costing_model_rate WHERE charge_code = @c');
      await this.req(t).input('c', sql.NVarChar(50), code).query('DELETE FROM intellidoc.charge WHERE charge_code = @c');
      await this.note(t, by, `Costing: deleted the charge "${c.label}"`);
    });
  }

  async saveDefaults(prices: DefaultPriceInput[], by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const setup = await this.current(t);
      const lines: string[] = [];
      for (const p of prices) {
        const c = MssqlCostingStore.charge(setup, p.code);
        if (c.version !== p.version) throw new ConflictError(CHARGE_CHANGED);   // the transaction undoes the ones already written
        const next = keptPrice(c, p);
        const line = describeDefault(c.label, c, next);
        if (!line) continue;
        lines.push(line);
        await this.req(t).input('c', sql.NVarChar(50), p.code).input('dc', sql.Decimal(12, 4), next.cost).input('ds', sql.Decimal(12, 4), next.sellPrice).input('da', sql.Decimal(12, 4), next.adjustment)
          .query('UPDATE intellidoc.charge SET default_cost = @dc, default_sell_price = @ds, default_adjustment = @da, version = version + 1 WHERE charge_code = @c');
      }
      if (lines.length) await this.note(t, by, `Default costing model changed: ${lines.join('; ')}`);
    });
  }

  async saveOrder(order: OrderInput, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const setup = await this.current(t);
      assertSameSet(setup, order);
      const line = describeOrder(setup.groups, order.groups);
      if (!line) return;
      const groups = order.groups.map((g, i) => ({ id: g.id, n: i + 1 }));
      const charges = order.groups.flatMap((g) => g.charges.map((code) => ({ code, g: g.id }))).map((c, i) => ({ ...c, n: i + 1 }));
      await this.req(t).input('j', sql.NVarChar(sql.MAX), JSON.stringify(groups)).query(`
        UPDATE g SET sort_order = j.n FROM intellidoc.charge_group AS g JOIN OPENJSON(@j) WITH (id INT '$.id', n INT '$.n') AS j ON j.id = g.charge_group_id`);
      await this.req(t).input('j', sql.NVarChar(sql.MAX), JSON.stringify(charges)).query(`
        UPDATE c SET charge_group_id = j.g, sort_order = j.n FROM intellidoc.charge AS c
        JOIN OPENJSON(@j) WITH (code NVARCHAR(50) '$.code', g INT '$.g', n INT '$.n') AS j ON j.code = c.charge_code`);
      await this.note(t, by, line);
    });
  }

  private async summaries(accountId: number): Promise<ModelSummary[]> {
    const rows = (await this.pool.request().input('a', sql.Int, accountId).query(`
      SELECT m.costing_model_id AS id, m.name, m.valid_from, m.valid_to, m.is_active,
             (SELECT COUNT(*) FROM intellidoc.mailpiece AS p WHERE p.costing_model_id = m.costing_model_id) AS used
      FROM intellidoc.costing_model AS m WHERE m.account_id = @a ORDER BY m.valid_from DESC`)).recordset as R[];
    return rows.map((r) => ({ id: r.id, name: r.name, validFrom: day(r.valid_from), validTo: day(r.valid_to), isActive: !!r.is_active, mailpieceCount: r.used }));
  }

  async overview(customerId: number): Promise<CostingOverview> {
    const acct = (await this.pool.request().input('a', sql.Int, customerId).query(`
      SELECT a.account_id, a.inherits_settings, a.costing_mode,
             (SELECT TOP 1 s.source_account_id FROM intellidoc.v_account_setting_source AS s WHERE s.account_id = a.account_id AND s.setting = N'costing' ORDER BY s.depth) AS source_id
      FROM intellidoc.account AS a WHERE a.account_id = @a`)).recordset[0] as R | undefined;
    if (!acct) throw new NotFoundError('Customer not found');
    let source = null; let sourceModels: ModelSummary[] = []; let sourceId: number = customerId;
    if (acct.source_id && acct.source_id !== customerId) {
      const s = (await this.pool.request().input('a', sql.Int, acct.source_id).query('SELECT account_id AS id, account_code AS code, name FROM intellidoc.account WHERE account_id = @a')).recordset[0] as R;
      source = { id: s.id as number, code: s.code as string, name: s.name as string }; sourceId = s.id; sourceModels = await this.summaries(s.id);
    }
    const inForce = (await this.pool.request().input('a', sql.Int, sourceId).query(`
      SELECT TOP 1 costing_model_id AS id FROM intellidoc.costing_model
      WHERE account_id = @a AND is_active = 1 AND valid_from <= CAST(SYSUTCDATETIME() AS DATE) AND (valid_to IS NULL OR valid_to >= CAST(SYSUTCDATETIME() AS DATE))
      ORDER BY valid_from DESC`)).recordset[0] as R | undefined;
    return { customerId, mode: acct.costing_mode as CostingMode, inheritsAll: !!acct.inherits_settings, source, models: await this.summaries(customerId), sourceModels, inForceId: inForce?.id ?? null };
  }

  async setMode(customerId: number, mode: CostingMode, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const a = (await this.req(t).input('a', sql.Int, customerId).query('SELECT inherits_settings, costing_mode, parent_account_id FROM intellidoc.account WHERE account_id = @a')).recordset[0] as R | undefined;
      if (!a) throw new NotFoundError('Customer not found');
      if (a.inherits_settings) throw new ConflictError('This account takes all its settings from its parent, so it cannot choose its own costing.');
      if (mode === 'INHERIT' && a.parent_account_id === null) throw new ValidationError({ mode: 'This customer has no parent to take prices from.' });
      if (a.costing_mode === mode) return;
      await this.req(t).input('a', sql.Int, customerId).input('m', sql.NVarChar(10), mode).query('UPDATE intellidoc.account SET costing_mode = @m WHERE account_id = @a');
      await this.audit(t, customerId, by, describeCostingMode(a.costing_mode, mode));
    });
  }

  private async input(id: number, t?: sql.Transaction): Promise<{ detail: ModelInput; customerId: number } | null> {
    const h = (await this.req(t).input('m', sql.Int, id).query('SELECT account_id, name, valid_from, valid_to, is_active, comments FROM intellidoc.costing_model WHERE costing_model_id = @m')).recordset[0] as R | undefined;
    if (!h) return null;
    const rates = (await this.req(t).input('m', sql.Int, id).query('SELECT charge_code, cost, sell_price, adjustment FROM intellidoc.costing_model_rate WHERE costing_model_id = @m')).recordset as R[];
    const envs = (await this.req(t).input('m', sql.Int, id).query('SELECT stock_item_id, cost, sell_price, adjustment, is_chargeable FROM intellidoc.costing_model_envelope WHERE costing_model_id = @m')).recordset as R[];
    const post = (await this.req(t).input('m', sql.Int, id).query('SELECT postal_rate_id, adjustment FROM intellidoc.costing_model_postage WHERE costing_model_id = @m')).recordset as R[];
    return {
      customerId: h.account_id,
      detail: {
        name: h.name, validFrom: day(h.valid_from), validTo: day(h.valid_to), isActive: !!h.is_active, comments: h.comments,
        charges: rates.map((r) => ({ code: r.charge_code as ChargeCode, cost: num(r.cost), sellPrice: num(r.sell_price), adjustment: num(r.adjustment) })),
        envelopes: envs.map((r) => ({ stockItemId: r.stock_item_id, cost: num(r.cost), sellPrice: num(r.sell_price), adjustment: num(r.adjustment), chargeable: !!r.is_chargeable })),
        postage: post.map((r) => ({ postalRateId: r.postal_rate_id, adjustment: num(r.adjustment) })),
      },
    };
  }

  async model(id: number): Promise<ModelDetail> {
    const cur = await this.input(id);
    if (!cur) throw new NotFoundError('Costing model not found');
    const meta = (await this.pool.request().input('m', sql.Int, id).query(`
      SELECT m.row_version, m.copied_from_id, c.name AS copied_name, (SELECT COUNT(*) FROM intellidoc.mailpiece AS p WHERE p.costing_model_id = m.costing_model_id) AS used
      FROM intellidoc.costing_model AS m LEFT JOIN intellidoc.costing_model AS c ON c.costing_model_id = m.copied_from_id WHERE m.costing_model_id = @m`)).recordset[0] as R;
    const envs = (await this.pool.request().input('m', sql.Int, id).query(`
      SELECT e.stock_item_id, s.stock_code, s.description, z.code AS size, e.cost, e.sell_price, e.adjustment, e.is_chargeable
      FROM intellidoc.costing_model_envelope AS e INNER JOIN intellidoc.stock_item AS s ON s.stock_item_id = e.stock_item_id
      LEFT JOIN intellidoc.envelope_size AS z ON z.envelope_size_id = s.envelope_size_id WHERE e.costing_model_id = @m ORDER BY s.description`)).recordset as R[];
    const rates = (await this.pool.request().input('m', sql.Int, id).query(`
      SELECT r.postal_rate_id, pp.name AS provider, ps.name AS service, pf.name AS format, r.min_weight_g, r.max_weight_g, r.cost, r.sell_price, COALESCE(cp.adjustment, 0) AS adjustment
      FROM intellidoc.postal_rate AS r
      JOIN intellidoc.postal_service AS ps ON ps.postal_service_id = r.postal_service_id
      JOIN intellidoc.postal_provider AS pp ON pp.postal_provider_id = ps.postal_provider_id
      JOIN intellidoc.postal_format AS pf ON pf.postal_format_id = ps.postal_format_id
      LEFT JOIN intellidoc.costing_model_postage AS cp ON cp.postal_rate_id = r.postal_rate_id AND cp.costing_model_id = @m
      WHERE cp.postal_rate_id IS NOT NULL
         OR (r.valid_from <= CAST(SYSUTCDATETIME() AS DATE) AND (r.valid_to IS NULL OR r.valid_to >= CAST(SYSUTCDATETIME() AS DATE)))
      ORDER BY pp.name, ps.name, pf.rank_order, r.max_weight_g`)).recordset as R[];
    const ch = new Map(cur.detail.charges.map((c) => [c.code, c]));
    const setup = await this.current();
    return {
      id, name: cur.detail.name, validFrom: cur.detail.validFrom, validTo: cur.detail.validTo, isActive: cur.detail.isActive, mailpieceCount: meta.used,
      rowVersion: rowVersionToken(meta.row_version), customerId: cur.customerId, comments: cur.detail.comments, copiedFrom: meta.copied_from_id ? { id: meta.copied_from_id, name: meta.copied_name } : null,
      charges: setup.groups.flatMap((g) => g.charges.map((c) => ({ g, c }))).map(({ g, c }) => ({ code: c.code, label: c.label, group: g.name, sellOnly: c.sellOnly, cost: ch.get(c.code)?.cost ?? 0, sellPrice: ch.get(c.code)?.sellPrice ?? 0, adjustment: ch.get(c.code)?.adjustment ?? 0 })),
      envelopes: envs.map((r) => ({ stockItemId: r.stock_item_id, stockCode: r.stock_code, description: r.description, size: r.size, cost: num(r.cost), sellPrice: num(r.sell_price), adjustment: num(r.adjustment), chargeable: !!r.is_chargeable })),
      postage: rates.map((r) => ({ postalRateId: r.postal_rate_id, label: rateLabel(r), format: r.format, suggestedCost: r.cost === null ? null : num(r.cost), suggestedSell: r.sell_price === null ? null : num(r.sell_price), adjustment: num(r.adjustment) })),
    };
  }

  async create(customerId: number, input: NewModelInput, by: string): Promise<number> {
    try {
      return await this.tx(by, async (t) => {
        const owner = (await this.req(t).input('a', sql.Int, customerId).query('SELECT account_id FROM intellidoc.account WHERE account_id = @a')).recordset[0];
        if (!owner) throw new NotFoundError('Customer not found');
        let copyName: string | null = null;
        if (input.copyFromId !== null) {
          const c = (await this.req(t).input('m', sql.Int, input.copyFromId).query('SELECT name FROM intellidoc.costing_model WHERE costing_model_id = @m')).recordset[0] as R | undefined;
          if (!c) throw new ValidationError({ copyFromId: 'The model to copy no longer exists' });
          copyName = c.name;
        }
        const id = (await this.req(t).input('a', sql.Int, customerId).input('n', sql.NVarChar(200), input.name).input('f', sql.Date, input.validFrom).input('to', sql.Date, input.validTo)
          .input('act', sql.Bit, input.isActive).input('cp', sql.Int, input.copyFromId).query(`
          INSERT INTO intellidoc.costing_model (account_id, name, valid_from, valid_to, is_active, copied_from_id)
          OUTPUT INSERTED.costing_model_id AS id VALUES (@a, @n, @f, @to, @act, @cp)`)).recordset[0].id as number;
        let fromDefault = false;
        if (input.copyFromId === null) {
          // With nothing to copy, a new price list starts from the default costing model.
          fromDefault = ((await this.req(t).input('new', sql.Int, id).query(`
            INSERT INTO intellidoc.costing_model_rate (costing_model_id, charge_code, cost, sell_price, adjustment)
            SELECT @new, charge_code, default_cost, default_sell_price, default_adjustment FROM intellidoc.charge
            WHERE charge_group_id IS NOT NULL AND (default_cost <> 0 OR default_sell_price <> 0 OR default_adjustment <> 0)`)).rowsAffected[0] ?? 0) > 0;
        } else {
          const q = (text: string) => this.req(t).input('new', sql.Int, id).input('old', sql.Int, input.copyFromId).query(text);
          await q('INSERT INTO intellidoc.costing_model_rate (costing_model_id, charge_code, cost, sell_price, adjustment) SELECT @new, charge_code, cost, sell_price, adjustment FROM intellidoc.costing_model_rate WHERE costing_model_id = @old');
          await q('INSERT INTO intellidoc.costing_model_envelope (costing_model_id, stock_item_id, cost, sell_price, adjustment, is_chargeable) SELECT @new, stock_item_id, cost, sell_price, adjustment, is_chargeable FROM intellidoc.costing_model_envelope WHERE costing_model_id = @old');
          await q('INSERT INTO intellidoc.costing_model_postage (costing_model_id, postal_rate_id, adjustment) SELECT @new, postal_rate_id, adjustment FROM intellidoc.costing_model_postage WHERE costing_model_id = @old');
        }
        await this.audit(t, customerId, by, describeModelCreated(input.name, copyName, fromDefault));
        return id;
      });
    } catch (e) { if (isDuplicate(e)) throw new ConflictError(CLASH); throw e; }
  }

  async update(id: number, input: ModelInput, by: string): Promise<void> {
    try {
      const rowVersion = parseRowVersion(input.rowVersion);
      await this.tx(by, async (t) => {
        await assertCurrent(t, 'costing_model', 'costing_model_id', id, rowVersion, 'Costing model');
        const before = await this.input(id, t);
        if (!before) throw new NotFoundError('Costing model not found');
        const setup = await this.current(t);
        const labels = new Map(setup.groups.flatMap((g) => g.charges.map((c) => [c.code, c.label] as const)));
        const unknown = input.charges.findIndex((c) => !labels.has(c.code));
        if (unknown >= 0) throw new ValidationError({ [`charges.${unknown}.code`]: 'Unknown charge' });
        const kept = { ...input, postage: input.postage.filter((p) => p.adjustment !== 0) };
        const stockIds = kept.envelopes.map((e) => e.stockItemId); const rateIds = kept.postage.map((p) => p.postalRateId);
        const names = (await this.req(t).input('s', sql.NVarChar(sql.MAX), JSON.stringify(stockIds)).input('r', sql.NVarChar(sql.MAX), JSON.stringify(rateIds)).query(`
          SELECT N'S' AS k, s.stock_item_id AS id, COALESCE(s.stock_code, s.description) AS name FROM intellidoc.stock_item AS s WHERE s.stock_item_id IN (SELECT CAST(value AS INT) FROM OPENJSON(@s))
          UNION ALL SELECT N'R', r.postal_rate_id, CONCAT(ps.name, N' ', r.max_weight_g, N'g') FROM intellidoc.postal_rate AS r JOIN intellidoc.postal_service AS ps ON ps.postal_service_id = r.postal_service_id
          WHERE r.postal_rate_id IN (SELECT CAST(value AS INT) FROM OPENJSON(@r))`)).recordset as R[];
        const nameOf = (k: string) => new Map(names.filter((n) => n.k === k).map((n) => [n.id as number, n.name as string]));
        const sn = nameOf('S'); const rn = nameOf('R');
        const missingStock = kept.envelopes.findIndex((e) => !sn.has(e.stockItemId));
        if (missingStock >= 0) throw new ValidationError({ [`envelopes.${missingStock}.stockItemId`]: 'That envelope does not exist' });
        const missingRate = kept.postage.findIndex((p) => !rn.has(p.postalRateId));
        if (missingRate >= 0) throw new ValidationError({ [`postage.${missingRate}.postalRateId`]: 'That postal rate does not exist' });

        await this.req(t).input('m', sql.Int, id).input('n', sql.NVarChar(200), kept.name).input('f', sql.Date, kept.validFrom).input('to', sql.Date, kept.validTo)
          .input('act', sql.Bit, kept.isActive).input('c', sql.NVarChar(1000), kept.comments)
          .query('UPDATE intellidoc.costing_model SET name = @n, valid_from = @f, valid_to = @to, is_active = @act, comments = @c WHERE costing_model_id = @m');
        const del = (table: string) => this.req(t).input('m', sql.Int, id).query(`DELETE FROM intellidoc.${table} WHERE costing_model_id = @m`);
        await del('costing_model_rate'); await del('costing_model_envelope'); await del('costing_model_postage');
        const json = (v: unknown) => JSON.stringify(v);
        if (kept.charges.length) await this.req(t).input('m', sql.Int, id).input('j', sql.NVarChar(sql.MAX), json(kept.charges)).query(`
          INSERT INTO intellidoc.costing_model_rate (costing_model_id, charge_code, cost, sell_price, adjustment)
          SELECT @m, code, cost, sellPrice, adjustment FROM OPENJSON(@j) WITH (code NVARCHAR(50) '$.code', cost DECIMAL(12,4) '$.cost', sellPrice DECIMAL(12,4) '$.sellPrice', adjustment DECIMAL(12,4) '$.adjustment')`);
        if (kept.envelopes.length) await this.req(t).input('m', sql.Int, id).input('j', sql.NVarChar(sql.MAX), json(kept.envelopes)).query(`
          INSERT INTO intellidoc.costing_model_envelope (costing_model_id, stock_item_id, cost, sell_price, adjustment, is_chargeable)
          SELECT @m, stockItemId, cost, sellPrice, adjustment, chargeable FROM OPENJSON(@j) WITH (stockItemId INT '$.stockItemId', cost DECIMAL(12,4) '$.cost', sellPrice DECIMAL(12,4) '$.sellPrice', adjustment DECIMAL(12,4) '$.adjustment', chargeable BIT '$.chargeable')`);
        if (kept.postage.length) await this.req(t).input('m', sql.Int, id).input('j', sql.NVarChar(sql.MAX), json(kept.postage)).query(`
          INSERT INTO intellidoc.costing_model_postage (costing_model_id, postal_rate_id, adjustment)
          SELECT @m, postalRateId, adjustment FROM OPENJSON(@j) WITH (postalRateId INT '$.postalRateId', adjustment DECIMAL(12,4) '$.adjustment')`);
        const line = describeModelChange(kept.name, before.detail, kept, (s) => sn.get(s) ?? String(s), (r) => rn.get(r) ?? String(r), (code) => labels.get(code) ?? code);
        if (line) await this.audit(t, before.customerId, by, line);
      });
    } catch (e) { if (isDuplicate(e)) throw new ConflictError(CLASH); throw e; }
  }

  async remove(id: number, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const m = (await this.req(t).input('m', sql.Int, id).query(`
        SELECT account_id, name FROM intellidoc.costing_model WHERE costing_model_id = @m`)).recordset[0] as R | undefined;
      if (!m) throw new NotFoundError('Costing model not found');
      const used = (await this.req(t).input('m', sql.Int, id).query('SELECT COUNT(*) AS n FROM intellidoc.mailpiece WHERE costing_model_id = @m')).recordset[0].n as number;
      if (used > 0) throw new ConflictError(`This model has priced ${used} mailpiece${used === 1 ? '' : 's'}, so it cannot be deleted. Switch it off instead.`);
      for (const table of ['costing_model_rate', 'costing_model_envelope', 'costing_model_postage']) await this.req(t).input('m', sql.Int, id).query(`DELETE FROM intellidoc.${table} WHERE costing_model_id = @m`);
      await this.req(t).input('m', sql.Int, id).query('UPDATE intellidoc.costing_model SET copied_from_id = NULL WHERE copied_from_id = @m');
      await this.req(t).input('m', sql.Int, id).query('DELETE FROM intellidoc.costing_model WHERE costing_model_id = @m');
      await this.audit(t, m.account_id, by, describeModelRemoved(m.name));
    });
  }

  async lookups(): Promise<CostingLookups> {
    const stock = (await this.pool.request().query(`SELECT s.stock_item_id, s.stock_code, s.description, z.code AS size FROM intellidoc.stock_item s LEFT JOIN intellidoc.envelope_size z ON z.envelope_size_id = s.envelope_size_id
      WHERE s.is_envelope = 1 AND s.is_active = 1 ORDER BY s.description`)).recordset as R[];
    return { envelopeStock: stock.map((r) => ({ id: r.stock_item_id, code: r.stock_code, description: r.description, size: r.size })) };
  }
}
