import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sql from 'mssql';
import { assertScratchDatabase, resetAndSeed } from '../../../ingest/src/mssql/devDb.js';
import { MssqlCustomerStore } from '../../src/customers/mssqlStore.js';
import { FLAGS, type EnvelopeInput, type InsertInput } from '../../src/customers/types.js';
import { ConflictError, NotFoundError, ValidationError } from '../../src/errors.js';
import { versionOf, withCurrentVersions, type LooseCustomerStore } from './versioned.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
const cs = process.env['INTELLIDOC_TEST_DB'];
describe.skipIf(!cs)('MssqlCustomerStore', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let store: LooseCustomerStore;
  let rateId: number; let envelopeId: number; let otherStockId: number;
  beforeAll(async () => {
    pool = new sql.ConnectionPool(cs!); await pool.connect();
    await assertScratchDatabase(pool, /test|scratch|tmp/i);
    await resetAndSeed(pool); store = withCurrentVersions(new MssqlCustomerStore(pool), pool);
    const lk = await store.lookups();
    rateId = lk.postalRates[0]!.id; envelopeId = lk.envelopeStock[0]!.id;
    otherStockId = (await pool.request().query(`INSERT INTO intellidoc.stock_item (description, is_envelope, is_insert) OUTPUT INSERTED.stock_item_id AS id VALUES (N'A leaflet', 0, 1)`)).recordset[0].id;
  });
  afterAll(async () => { await pool?.close(); });
  const env = (over: Partial<EnvelopeInput> = {}): EnvelopeInput => ({ brandId: null, deliveryBand: '2nd Class', postalRateId: rateId, stockItemId: envelopeId, reference: null, externalName: null, isOversticker: false, ...over });
  const flags = (over: Record<string, boolean> = {}) => ({ ...Object.fromEntries(FLAGS.map((f) => [f, false])), ...over }) as Record<(typeof FLAGS)[number], boolean>;

  it('lists the seeded customers but not their sub-accounts', async () => {
    const rows = await store.list('', false);
    expect(rows.map((r) => r.code)).toContain('FEXCO_CUSTOMER');
    expect(rows.every((r) => !['FEXCO'].includes(r.code))).toBe(true);
    expect((await store.list('fexco', false)).length).toBeGreaterThan(0);
    expect(await store.list('100%_[x', false)).toEqual([]); // LIKE wildcards are escaped
  });

  it('creates a customer, rejects a duplicate code, and records history', async () => {
    const id = await store.create({ code: 'NEWCO', name: 'New Co' }, 'tester');
    await expect(store.create({ code: 'newco', name: 'Again' }, 'tester')).rejects.toBeInstanceOf(ConflictError);
    expect((await store.history(id, 10))[0]).toMatchObject({ changedBy: 'tester', summary: 'Created customer NEWCO "New Co"' });
  });

  it('saves details, creates passthrough keys by name, and describes the changes', async () => {
    const id = await store.create({ code: 'DET', name: 'Details Co' }, 'tester');
    await store.updateDetails(id, { code: 'DET', name: 'Details Co', misJobNumber: '777', pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: 'DETCO', archiveProviderTag: 'IRON', archiveDirectoryTag: 'det/dir', logo1: 'LOGO1', logo2: null, recipientRetentionMonths: null, returnAddress: 'PO Box 1', colourMode: 'FIRST_PACK_PAGE' as const, batchingKey: 'Brand New Key', packSequenceKey: 'Department', parentId: null, flags: flags({ isAddressMatching: true, isSso: true }) }, 'tester');
    const d = await store.get(id);
    expect(d).toMatchObject({ misJobNumber: '777', pendingJobNumber: null, jobNumberRolloverDay: 1, invoicing: null, archiveCustomerTag: 'DETCO', archiveProviderTag: 'IRON', archiveDirectoryTag: 'det/dir', logo1: 'LOGO1', logo2: null, recipientRetentionMonths: null, returnAddress: 'PO Box 1', colourMode: 'FIRST_PACK_PAGE', batchingKey: 'Brand New Key', packSequenceKey: 'Department', flags: { isAddressMatching: true, isSso: true, isTesting: false } });
    expect((await store.lookups()).passthroughKeys).toContain('Brand New Key');
    const lines = (await store.history(id, 20)).map((h) => h.summary);
    expect(lines).toEqual(expect.arrayContaining(['Address matching: off → on', 'Uses SSO: off → on', 'Job number: (none) → "777"', 'Logo 1: (none) → "LOGO1"', 'Archive customer tag: (none) → "DETCO"']));
    await expect(store.get(999999)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('sub-accounts share the account code space with customers, and are not customers themselves', async () => {
    const id = await store.create({ code: 'PARENT', name: 'Parent' }, 'tester');
    const sub = await store.addAccount(id, { code: 'PARENT-1', name: 'Sub one' }, 'tester');
    await expect(store.addAccount(id, { code: 'PARENT', name: 'Clash' }, 'tester')).rejects.toBeInstanceOf(ConflictError);
    await expect(store.get(sub)).rejects.toBeInstanceOf(NotFoundError);
    await expect(store.addBrand(sub, 'Nope', 'tester')).rejects.toBeInstanceOf(NotFoundError);
    await store.updateAccount(sub, { code: 'PARENT-1', name: 'Sub one', isDeleted: true }, 'tester');
    expect((await store.get(id)).accounts).toEqual([{ id: sub, code: 'PARENT-1', name: 'Sub one', isDeleted: true, rowVersion: expect.stringMatching(/^0x[0-9A-F]{16}$/) }]);
  });

  it('one tree: sub-accounts at any depth belong to the customer that holds the settings', async () => {
    const id = await store.create({ code: 'TREE', name: 'Tree' }, 'tester');
    const sub = await store.addAccount(id, { code: 'TREE-1', name: 'Level one' }, 'tester');
    // a sub-account two levels down, as the importer would create it (parent is another sub-account, still inheriting)
    await pool.request().input('p', sub).query(`INSERT INTO intellidoc.account (account_code, name, parent_account_id, inherits_settings) VALUES (N'TREE-2', N'Level two', @p, 1)`);
    const owners = (await pool.request().query(`SELECT a.account_code AS code, o.account_code AS owner FROM intellidoc.v_account_owner v JOIN intellidoc.account a ON a.account_id = v.account_id JOIN intellidoc.account o ON o.account_id = v.owner_account_id WHERE a.account_code LIKE N'TREE%' ORDER BY a.account_code`)).recordset;
    expect(owners).toEqual([{ code: 'TREE', owner: 'TREE' }, { code: 'TREE-1', owner: 'TREE' }, { code: 'TREE-2', owner: 'TREE' }]);
    expect((await store.get(id)).accounts.map((a) => a.code)).toEqual(['TREE-1', 'TREE-2']);
    expect((await store.list('TREE', false)).find((c) => c.code === 'TREE')!.accountCount).toBe(2);
  });

  it('invoicing account: must be the customer or an ancestor, and defaults to the customer itself', async () => {
    const top = await store.create({ code: 'INV-TOP', name: 'Inv top' }, 'tester');
    const mid = await store.create({ code: 'INV-MID', name: 'Inv mid' }, 'tester');
    const other = await store.create({ code: 'INV-OTHER', name: 'Inv other' }, 'tester');
    const flags = (await store.get(mid)).flags;
    const input = (parentId: number | null, invoicingAccountId: number | null) => ({ code: 'INV-MID', name: 'Inv mid', misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId, flags });
    expect((await store.get(mid)).invoicing).toBeNull();
    expect((await store.get(mid)).invoicingOptions.map((o) => o.code)).toEqual(['INV-MID']);
    await store.updateDetails(mid, input(top, top), 'tester');
    const d = await store.get(mid);
    expect(d.invoicing?.code).toBe('INV-TOP');
    expect(d.invoicingOptions.map((o) => o.code)).toEqual(['INV-MID', 'INV-TOP']);
    expect((await store.history(mid, 5))[0]!.summary).toBe('Invoicing account: (none) → "INV-TOP"');
    await expect(store.updateDetails(mid, input(top, other), 'tester')).rejects.toBeInstanceOf(ValidationError);
    // moving it away from the invoicing account without clearing the choice is refused
    await expect(store.updateDetails(mid, input(null, top), 'tester')).rejects.toBeInstanceOf(ValidationError);
    await store.updateDetails(mid, input(null, null), 'tester');
    expect((await store.get(mid)).invoicing).toBeNull();
  });

  it('an account can only inherit settings from a parent', async () => {
    await expect(pool.request().query(`INSERT INTO intellidoc.account (account_code, name, inherits_settings) VALUES (N'NO-PARENT', N'No parent', 1)`)).rejects.toThrow(/ck_account_inherits/);
  });

  it('a customer becomes a sub-account of its parent and back, keeping its own settings and taking its accounts along', async () => {
    const top = await store.create({ code: 'SA-TOP', name: 'Sub top' }, 'tester');
    const kid = await store.create({ code: 'SA-KID', name: 'Sub kid' }, 'tester');
    await expect(store.makeSubAccount(kid, 'tester')).rejects.toBeInstanceOf(ValidationError); // no parent yet
    const kidSub = await store.addAccount(kid, { code: 'SA-KID-1', name: 'Kid account' }, 'tester');
    await store.addBrand(kid, 'Kid brand', 'tester');
    const flags = (await store.get(kid)).flags;
    await store.updateDetails(kid, { code: 'SA-KID', name: 'Sub kid', misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId: top, flags }, 'tester');
    const grand = await store.create({ code: 'SA-GRAND', name: 'Sub grand' }, 'tester');
    await store.updateDetails(grand, { code: 'SA-GRAND', name: 'Sub grand', misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId: kid, flags }, 'tester');
    await expect(store.makeSubAccount(kid, 'tester')).rejects.toThrow(/1 customer is placed under this one \(Sub grand\)/); // a customer is placed under it
    await store.updateDetails(grand, { code: 'SA-GRAND', name: 'Sub grand', misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId: null, flags }, 'tester');

    await store.makeSubAccount(kid, 'tester');
    await expect(store.get(kid)).rejects.toBeInstanceOf(NotFoundError);                              // no longer a customer
    expect((await store.list('SA-', false)).map((r) => r.code)).toEqual(expect.not.arrayContaining(['SA-KID']));
    expect((await store.get(top)).accounts.map((a) => a.code)).toEqual(['SA-KID', 'SA-KID-1']);       // its accounts moved up with it
    const owners = (await pool.request().query(`SELECT a.account_code AS code, o.account_code AS owner FROM intellidoc.v_account_owner v JOIN intellidoc.account a ON a.account_id = v.account_id JOIN intellidoc.account o ON o.account_id = v.owner_account_id WHERE a.account_code LIKE N'SA-KID%' ORDER BY a.account_code`)).recordset;
    expect(owners).toEqual([{ code: 'SA-KID', owner: 'SA-TOP' }, { code: 'SA-KID-1', owner: 'SA-TOP' }]);
    const inv = (await pool.request().input('a', kid).query('SELECT invoicing_account_id AS i FROM intellidoc.v_account_invoicing WHERE account_id = @a')).recordset[0];
    expect(inv.i).toBe(top);                                                                         // invoiced with the parent unless set otherwise
    expect((await store.history(kid, 1))[0]!.summary).toBe('Became a sub-account of SA-TOP: settings now come from SA-TOP');
    expect((await store.history(top, 1))[0]!.summary).toBe('Account SA-KID "Sub kid" became a sub-account of this customer');

    await expect(store.makeCustomer(top, 'tester')).rejects.toBeInstanceOf(NotFoundError);            // a customer is not an account
    await store.makeCustomer(kid, 'tester');
    const back = await store.get(kid);
    expect(back.brands.map((b) => b.name)).toEqual(['Kid brand']);                                    // its own settings were kept
    expect(back.accounts.map((a) => a.id)).toEqual([kidSub]);                                         // and its own account came back
    expect((await store.get(top)).accounts).toEqual([]);
    expect((await store.history(kid, 1))[0]!.summary).toBe('Account SA-KID "Sub kid" now holds its own settings, as a customer');
    // a sub-account that was never a customer can be given its own settings too
    await store.makeCustomer(kidSub, 'tester');
    expect((await store.get(kidSub)).parent).toMatchObject({ id: kid });
    await expect(store.makeCustomer(99999999, 'tester')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('brands: unique per customer, cannot be deleted while an envelope setting uses them', async () => {
    const id = await store.create({ code: 'BR', name: 'Brands' }, 'tester');
    const b = await store.addBrand(id, 'Home', 'tester');
    await expect(store.addBrand(id, 'HOME', 'tester')).rejects.toBeInstanceOf(ConflictError);
    await store.renameBrand(b, 'House', 'tester');
    const e = await store.addEnvelope(id, env({ brandId: b }), 'tester');
    await expect(store.deleteBrand(b, 'tester')).rejects.toBeInstanceOf(ConflictError);
    expect((await store.get(id)).brands[0]).toMatchObject({ name: 'House', usage: 1 });
    await store.deleteEnvelope(e, 'tester');
    await store.deleteBrand(b, 'tester'); // the removed (soft-deleted) setting lets go of the brand
    expect((await store.get(id)).brands).toEqual([]);
  });

  it('envelopes: stock must be an envelope, brand must be the customer’s, duplicates refused, removed ones can be re-added', async () => {
    const id = await store.create({ code: 'EN', name: 'Envelopes' }, 'tester');
    const other = await store.create({ code: 'EN2', name: 'Other' }, 'tester');
    const foreign = await store.addBrand(other, 'Theirs', 'tester');
    await expect(store.addEnvelope(id, env({ stockItemId: otherStockId }), 'tester')).rejects.toBeInstanceOf(ValidationError);
    await expect(store.addEnvelope(id, env({ brandId: foreign }), 'tester')).rejects.toBeInstanceOf(ValidationError);
    const first = await store.addEnvelope(id, env({ reference: 'R1', externalName: 'Ext', isOversticker: true }), 'tester');
    await expect(store.addEnvelope(id, env({ reference: 'R1' }), 'tester')).rejects.toBeInstanceOf(ConflictError);
    await store.addEnvelope(id, env({ reference: 'R2' }), 'tester');
    const got = (await store.get(id)).envelopes.find((x) => x.id === first)!;
    expect(got).toMatchObject({ deliveryBand: '2nd Class', reference: 'R1', externalName: 'Ext', isOversticker: true, brandName: null });
    expect(got.rateLabel).toMatch(/g$/);
    await store.updateEnvelope(first, env({ reference: 'R3' }), 'tester');
    await store.deleteEnvelope(first, 'tester');
    await store.addEnvelope(id, env({ reference: 'R3' }), 'tester');
    await expect(store.updateEnvelope(first, env(), 'tester')).rejects.toBeInstanceOf(NotFoundError);
    expect((await store.get(id)).envelopes).toHaveLength(2);
  });

  it('envelope inheritance: INHERIT and EXTEND read the parent list, a nearer entry wins, and it needs a parent', async () => {
    const top = await store.create({ code: 'EI-TOP', name: 'Env top' }, 'tester');
    const kid = await store.create({ code: 'EI-KID', name: 'Env kid' }, 'tester');
    await store.addEnvelope(top, env({ reference: 'A' }), 'tester');
    await store.addEnvelope(top, env({ reference: 'B' }), 'tester');
    await expect(store.setMode(kid, 'envelopes', 'INHERIT', 'tester')).rejects.toBeInstanceOf(ValidationError);
    const flags = (await store.get(kid)).flags;
    const setParent = (p: number | null) => store.updateDetails(kid, { code: 'EI-KID', name: 'Env kid', misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId: p, flags }, 'tester');
    await setParent(top);
    await store.setMode(kid, 'envelopes', 'INHERIT', 'tester');
    let d = await store.get(kid);
    expect(d.modes.envelopes).toBe('INHERIT');
    expect(d.inheritedEnvelopes.map((e) => e.reference).sort()).toEqual(['A', 'B']);
    expect(d.inheritedEnvelopes[0]!.from).toMatchObject({ id: top, code: 'EI-TOP' });
    await store.setMode(kid, 'envelopes', 'EXTEND', 'tester');
    await store.addEnvelope(kid, env({ reference: 'A' }), 'tester'); // same key as the parent's A: replaces it
    await store.addEnvelope(kid, env({ reference: 'C' }), 'tester');
    d = await store.get(kid);
    expect(d.envelopes.map((e) => e.reference).sort()).toEqual(['A', 'C']);
    expect(d.inheritedEnvelopes.map((e) => e.reference)).toEqual(['B']);
    expect((await store.history(kid, 10)).map((h) => h.summary)).toContain("Envelopes: the parent's list → the parent's list plus its own");
    // removing the parent puts it back on its own list
    await setParent(null);
    expect((await store.get(kid)).modes.envelopes).toBe('OWN');
  });

  it('brands, matching, pack sequence and e-mails: INHERIT and EXTEND read the parent, a nearer entry wins, single values come from the nearest source', async () => {
    const top = await store.create({ code: 'SG-TOP', name: 'Sg top' }, 'tester');
    const kid = await store.create({ code: 'SG-KID', name: 'Sg kid' }, 'tester');
    await store.addBrand(top, 'Home', 'tester'); await store.addBrand(top, 'Business', 'tester');
    await store.setMatchRules(top, [{ isInclude: true, key: 'Department', value: null }, { isInclude: false, key: 'Doc Type', value: 'Final Demand' }], 'tester');
    await store.setSequenceRules(top, [{ value: 'Bill', number: 1 }, { value: 'Reminder', number: 2 }], 'tester');
    await store.setEmails(top, ['print@sg.example', 'ops@sg.example'], 'tester');
    const topFlags = (await store.get(top)).flags;
    const detailsOf = (id: number, code: string, name: string, parentId: number | null, over: Partial<{ batchingKey: string | null; packSequenceKey: string | null }> = {}, fl = (undefined as unknown as typeof topFlags)) =>
      ({ code, name, misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId, flags: fl ?? topFlags, ...over });
    await store.updateDetails(top, detailsOf(top, 'SG-TOP', 'Sg top', null, { batchingKey: 'Department', packSequenceKey: 'Doc Type' }, { ...topFlags, isAddressMatching: true }), 'tester');
    await expect(store.setMode(kid, 'brands', 'INHERIT', 'tester')).rejects.toBeInstanceOf(ValidationError); // no parent yet
    await store.updateDetails(kid, detailsOf(kid, 'SG-KID', 'Sg kid', top), 'tester');
    for (const g of ['brands', 'matching', 'sequence', 'emails'] as const) await store.setMode(kid, g, 'INHERIT', 'tester');
    let d = await store.get(kid);
    expect(d.modes).toEqual({ envelopes: 'OWN', brands: 'INHERIT', matching: 'INHERIT', sequence: 'INHERIT', emails: 'INHERIT', inserts: 'OWN' });
    expect(d.brands).toEqual([]);
    expect(d.inherited.brands.map((b) => b.name).sort()).toEqual(['Business', 'Home']);
    expect(d.inherited.brands[0]!.from).toMatchObject({ id: top, code: 'SG-TOP' });
    expect(d.inherited.matchRules).toHaveLength(2);
    expect(d.inherited.sequenceRules.map((r) => r.value)).toEqual(['Bill', 'Reminder']);
    expect(d.inherited.emails.map((e) => e.email).sort()).toEqual(['ops@sg.example', 'print@sg.example']);
    expect(d.inherited.matching).toMatchObject({ isAddressMatching: true, batchingKey: 'Department', from: { code: 'SG-TOP' } });
    expect(d.inherited.sequence).toMatchObject({ key: 'Doc Type', from: { code: 'SG-TOP' } });
    // EXTEND: its own entries replace the parent's with the same key; the single values are its own again
    for (const g of ['brands', 'matching', 'sequence', 'emails'] as const) await store.setMode(kid, g, 'EXTEND', 'tester');
    await store.addBrand(kid, 'home', 'tester'); await store.addBrand(kid, 'Extra', 'tester');
    await store.setSequenceRules(kid, [{ value: 'Reminder', number: 5 }], 'tester');
    await store.setEmails(kid, ['PRINT@sg.example'], 'tester');
    await store.setMatchRules(kid, [{ isInclude: true, key: 'Department', value: null }], 'tester');
    d = await store.get(kid);
    expect(d.inherited.brands.map((b) => b.name)).toEqual(['Business']);
    expect(d.inherited.sequenceRules.map((r) => r.value)).toEqual(['Bill']);
    expect(d.inherited.emails.map((e) => e.email)).toEqual(['ops@sg.example']);
    expect(d.inherited.matchRules).toEqual([expect.objectContaining({ isInclude: false, key: 'Doc Type' })]);
    expect(d.inherited.matching).toBeNull(); expect(d.inherited.sequence).toBeNull();
    expect((await store.history(kid, 30)).map((h) => h.summary)).toEqual(expect.arrayContaining(["Brands: its own list → the parent's list", "Matching: the parent's settings → the parent's settings plus its own"]));
    // removing the parent puts every group back on its own
    await store.updateDetails(kid, detailsOf(kid, 'SG-KID', 'Sg kid', null), 'tester');
    d = await store.get(kid);
    expect(d.modes).toEqual({ envelopes: 'OWN', brands: 'OWN', matching: 'OWN', sequence: 'OWN', emails: 'OWN', inserts: 'OWN' });
    expect(d.inherited).toEqual({ brands: [], matchRules: [], sequenceRules: [], emails: [], matching: null, sequence: null });
  });

  it('match rules, pack sequence and e-mails are replaced as a list and audited', async () => {
    const id = await store.create({ code: 'LST', name: 'Lists' }, 'tester');
    await store.setMatchRules(id, [{ isInclude: true, key: 'Department', value: null }, { isInclude: false, key: 'Doc Type', value: 'Final Demand' }], 'tester');
    await store.setSequenceRules(id, [{ value: 'Arrears', number: 2 }, { value: 'Bill', number: 1 }], 'tester');
    await store.setEmails(id, ['a@x.com', 'b@x.com'], 'tester');
    let d = await store.get(id);
    expect(d.matchRules).toEqual([{ isInclude: true, key: 'Department', value: null }, { isInclude: false, key: 'Doc Type', value: 'Final Demand' }]);
    expect(d.sequenceRules).toEqual([{ value: 'Bill', number: 1 }, { value: 'Arrears', number: 2 }]);
    expect(d.emails).toEqual(['a@x.com', 'b@x.com']);
    await store.setMatchRules(id, [], 'tester'); await store.setEmails(id, [], 'tester');
    d = await store.get(id);
    expect(d.matchRules).toEqual([]); expect(d.emails).toEqual([]);
    const lines = (await store.history(id, 20)).map((h) => h.summary);
    expect(lines).toEqual(expect.arrayContaining(['Pack sequence: none → 1. Bill; 2. Arrears', 'Notification e-mails: a@x.com, b@x.com → none']));
  });

  it('hierarchy: parent and children are shown, loops are refused, and the child keeps its own settings', async () => {
    const parent = await store.create({ code: 'HPARENT', name: 'Hier Parent' }, 'tester');
    const child = await store.create({ code: 'HCHILD', name: 'Hier Child' }, 'tester');
    const grand = await store.create({ code: 'HGRAND', name: 'Hier Grandchild' }, 'tester');
    const input = (code: string, name: string, parentId: number | null) => ({ code, name, misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId, flags: flags({ isAddressMatching: true }) });
    await store.updateDetails(child, input('HCHILD', 'Hier Child', parent), 'tester');
    await store.updateDetails(grand, input('HGRAND', 'Hier Grandchild', child), 'tester');
    expect((await store.get(child)).parent).toMatchObject({ id: parent, code: 'HPARENT' });
    expect((await store.get(parent)).children.map((c) => c.code)).toEqual(['HCHILD']);
    expect((await store.list('Hier', false)).find((r) => r.id === grand)).toMatchObject({ parentId: child, parentCode: 'HCHILD' });
    await expect(store.updateDetails(parent, input('HPARENT', 'Hier Parent', grand), 'tester')).rejects.toBeInstanceOf(ValidationError);
    await expect(store.updateDetails(parent, input('HPARENT', 'Hier Parent', parent), 'tester')).rejects.toBeInstanceOf(ValidationError);
    await expect(store.updateDetails(parent, input('HPARENT', 'Hier Parent', 999999), 'tester')).rejects.toBeInstanceOf(ValidationError);
    const sub = await store.addAccount(parent, { code: 'HPARENT-SUB', name: 'A sub-account' }, 'tester');
    await expect(store.updateDetails(parent, input('HPARENT', 'Hier Parent', sub), 'tester')).rejects.toBeInstanceOf(ValidationError); // a sub-account is not a customer
    expect((await store.history(child, 5)).map((h) => h.summary)).toContain('Parent: (none) → "HPARENT"');
    expect((await store.lookups()).customers.map((c) => c.code)).toEqual(expect.arrayContaining(['HPARENT', 'HCHILD']));
    await store.updateDetails(child, input('HCHILD', 'Hier Child', null), 'tester');
    expect((await store.get(parent)).children).toEqual([]);
  });

  it('pending job number: starts on the 1st of next month, moves on its date, and keeps its date when untouched', async () => {
    const id = await store.create({ code: 'PEND', name: 'Pending Co' }, 'tester');
    const input = (pending: string | null) => ({ code: 'PEND', name: 'Pending Co', misJobNumber: '100', pendingJobNumber: pending, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId: null, flags: flags() });
    await store.updateDetails(id, input('101'), 'tester');
    const first = (await store.get(id)).pendingFrom!;
    expect(first).toMatch(/^\d{4}-\d{2}-01$/);
    const todayLondon = (await pool.request().query(`SELECT CONVERT(CHAR(10), CAST(SYSDATETIMEOFFSET() AT TIME ZONE 'GMT Standard Time' AS DATE), 23) AS d`)).recordset[0].d as string;
    expect(first > todayLondon).toBe(true);
    await store.updateDetails(id, input('101'), 'tester');
    expect((await store.get(id)).pendingFrom).toBe(first);
    expect(await store.applyDuePending()).toBe(0);
    await pool.request().input('i', id).query(`UPDATE intellidoc.account SET pending_job_number_from = '2020-01-01' WHERE account_id = @i`);
    expect(await store.applyDuePending()).toBeGreaterThanOrEqual(1);
    expect(await store.get(id)).toMatchObject({ misJobNumber: '101', pendingJobNumber: null, pendingFrom: null });
    expect((await store.history(id, 5))[0]).toMatchObject({ changedBy: 'system', summary: 'Job number: "100" → "101" (the pending job number took effect)' });
    await store.updateDetails(id, input('102'), 'tester');
    await store.updateDetails(id, input(null), 'tester');
    expect(await store.get(id)).toMatchObject({ pendingJobNumber: null, pendingFrom: null });
  });

  it('rollover day: a pending number starts on the next occurrence of the day, and the day is limited to 1-28', async () => {
    const id = await store.create({ code: 'ROLL', name: 'Roll Co' }, 'tester');
    const input = (day: number, pending: string | null) => ({ code: 'ROLL', name: 'Roll Co', misJobNumber: '100', pendingJobNumber: pending, jobNumberRolloverDay: day, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId: null, flags: flags() });
    const todayLondon = (await pool.request().query(`SELECT CONVERT(CHAR(10), CAST(SYSDATETIMEOFFSET() AT TIME ZONE 'GMT Standard Time' AS DATE), 23) AS d`)).recordset[0].d as string;
    await store.updateDetails(id, input(21, '101'), 'tester');
    const d21 = (await store.get(id)).pendingFrom!;
    expect(d21.endsWith('-21')).toBe(true);
    expect(d21 > todayLondon).toBe(true);
    expect(Date.parse(d21) - Date.parse(todayLondon)).toBeLessThanOrEqual(31 * 86_400_000); // within a month
    await store.updateDetails(id, input(21, '101'), 'tester');
    expect((await store.get(id)).pendingFrom).toBe(d21); // untouched
    await store.updateDetails(id, input(1, '101'), 'tester'); // changing the day moves the start date
    expect((await store.get(id)).pendingFrom!.endsWith('-01')).toBe(true);
    expect((await store.get(id)).jobNumberRolloverDay).toBe(1);
    expect((await store.history(id, 10)).map((h) => h.summary)).toEqual(expect.arrayContaining(['Job number rollover day: 1 → 21', 'Job number rollover day: 21 → 1']));
    await expect(pool.request().input('i', id).query('UPDATE intellidoc.account SET job_number_rollover_day = 29 WHERE account_id = @i')).rejects.toThrow(/ck_account_rollday/);
    await expect(pool.request().input('i', id).query('UPDATE intellidoc.account SET job_number_rollover_day = 0 WHERE account_id = @i')).rejects.toThrow(/ck_account_rollday/);
  });

  it('a failed change leaves no half-written history', async () => {
    const id = await store.create({ code: 'ATOM', name: 'Atomic' }, 'tester');
    const before = (await store.history(id, 50)).length;
    await expect(store.updateDetails(id, { code: 'FEXCO_CUSTOMER', name: 'Atomic', misJobNumber: '1', pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId: null, flags: flags() }, 'tester')).rejects.toBeInstanceOf(ConflictError);
    expect((await store.history(id, 50)).length).toBe(before);
    expect((await store.get(id)).misJobNumber).toBeNull();
  });
  it('inserts: add, edit, link, retire and inherit, with the margin worked out and each change audited', async () => {
    const sizeId = (await store.lookups()).insertSizes[0]!.id;
    const ins = (over: Partial<InsertInput> = {}): InsertInput => ({ stockCode: 'INS-1', brandId: null, reference: null, description: 'Spring leaflet', hpodGuid: null, insertSizeId: sizeId, widthMm: 210, heightMm: 297, thicknessMm: 0.1, weightG: 5, isChargeable: true, costPrice: 0.04, sellPrice: 0.1, linkedIds: [], ...over });
    const parent = await store.create({ code: 'INSPAR', name: 'Insert Parent' }, 'tester');
    const id = await store.addInsert(parent, ins(), 'tester');
    expect((await store.get(parent)).inserts[0]).toMatchObject({ id, stockCode: 'INS-1', margin: 0.06, sizeName: (await store.lookups()).insertSizes[0]!.name, isChargeable: true, linkedIds: [], parent: null });
    await expect(store.addInsert(parent, ins(), 'tester')).rejects.toBeInstanceOf(ConflictError); // stock code in use
    const guid = '3f2b8c1e-5d4a-4e7b-9a10-2c6d8e0f1a23';
    const reply = await store.addInsert(parent, ins({ stockCode: 'INS-2', description: 'Reply envelope', hpodGuid: guid }), 'tester');
    await expect(store.addInsert(parent, ins({ stockCode: 'INS-3', hpodGuid: guid.toUpperCase() }), 'tester')).rejects.toBeInstanceOf(ConflictError);
    await store.updateInsert(id, ins({ sellPrice: 0.12, linkedIds: [reply] }), 'tester');
    const rows = (await store.get(parent)).inserts;
    expect(rows.find((r) => r.id === id)).toMatchObject({ margin: 0.08, linkedIds: [reply] });
    expect(rows.find((r) => r.id === reply)).toMatchObject({ hpodGuid: guid, parent: { id, stockCode: 'INS-1' } });
    await expect(store.updateInsert(reply, ins({ stockCode: 'INS-2', linkedIds: [id] }), 'tester')).rejects.toBeInstanceOf(ValidationError); // a linked insert cannot have links of its own
    // a child customer that extends its parent's inserts sees them read only; its own are separate
    const child = await store.create({ code: 'INSCHILD', name: 'Insert Child' }, 'tester');
    const input = (code: string, name: string, parentId: number | null) => ({ code, name, misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId, flags: flags({ isAddressMatching: true }) });
    await store.updateDetails(child, input('INSCHILD', 'Insert Child', parent), 'tester');
    expect((await store.get(child)).inheritedInserts).toEqual([]);
    await store.setMode(child, 'inserts', 'EXTEND', 'tester');
    await store.addInsert(child, ins({ stockCode: 'INS-OWN', description: 'Own leaflet' }), 'tester');
    const kid = await store.get(child);
    expect(kid.inserts.map((r) => r.stockCode)).toEqual(['INS-OWN']);
    expect(kid.inheritedInserts.map((r) => `${r.stockCode} from ${r.from.code}`).sort()).toEqual(['INS-1 from INSPAR', 'INS-2 from INSPAR']);
    expect(kid.inheritedInserts.find((r) => r.stockCode === 'INS-1')!.linkedIds).toEqual([reply]);
    await expect(store.updateInsert(id, ins({ linkedIds: [(await store.get(child)).inserts[0]!.id] }), 'tester')).rejects.toBeInstanceOf(ValidationError); // another customer's insert
    await store.deleteInsert(id, 'tester');
    const after = (await store.get(parent)).inserts;
    expect(after.map((r) => r.id)).toEqual([reply]);
    expect(after[0]!.parent).toBeNull();
    const lines = (await store.history(parent, 20)).map((h) => h.summary);
    expect(lines).toEqual(expect.arrayContaining(['Added insert: INS-1 – Spring leaflet', 'Removed insert: INS-1 – Spring leaflet']));
    await expect(store.deleteInsert(id, 'tester')).rejects.toBeInstanceOf(NotFoundError);
  });
  it('records who created and who last changed a customer, and does not leave the name on the connection', async () => {
    const id = await store.create({ code: 'WHO', name: 'Who Co' }, 'ann@latcham.co.uk');
    const read = async () => (await pool.request().input('id', sql.Int, id).query('SELECT created_by, updated_by, updated_at, CAST(row_version AS BIGINT) AS v FROM intellidoc.account WHERE account_id = @id')).recordset[0];
    const first = await read();
    expect(first.created_by).toBe('ann@latcham.co.uk');
    await store.updateDetails(id, { code: 'WHO', name: 'Who Co Ltd', misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'FIRST_PACK_PAGE' as const, batchingKey: null, packSequenceKey: null, parentId: null, flags: flags() }, 'bob@latcham.co.uk');
    const second = await read();
    expect(second.created_by).toBe('ann@latcham.co.uk');
    expect(second.updated_by).toBe('bob@latcham.co.uk');
    expect(second.updated_at).toBeInstanceOf(Date);
    expect(BigInt(String(second.v))).toBeGreaterThan(BigInt(String(first.v)));
    // a change made outside the API, on whatever connection the pool hands out, is not attributed to the last API user
    for (let i = 0; i < 5; i++) {
      const row = (await pool.request().query(`SELECT CONVERT(NVARCHAR(200), SESSION_CONTEXT(N'actor')) AS actor`)).recordset[0];
      expect(row.actor).toBeNull();
    }
  });
  it('refuses a save made against an out-of-date version, or without one', async () => {
    const id = await store.create({ code: 'STALE', name: 'Stale Co' }, 'ann');
    const old = await versionOf(pool, 'account', 'account_id', id);
    const input = { code: 'STALE', name: 'Stale Co 2', misJobNumber: null, pendingJobNumber: null, jobNumberRolloverDay: 1, invoicingAccountId: null, archiveCustomerTag: null, archiveProviderTag: null, archiveDirectoryTag: null, logo1: null, logo2: null, recipientRetentionMonths: null, returnAddress: null, colourMode: 'ORIGINAL' as const, batchingKey: null, packSequenceKey: null, parentId: null, flags: flags() };
    await store.updateDetails(id, { ...input, rowVersion: old }, 'ann');
    await expect(store.updateDetails(id, { ...input, name: 'Stale Co 3', rowVersion: old }, 'bob')).rejects.toBeInstanceOf(ConflictError);
    expect((await store.get(id)).name).toBe('Stale Co 2');
    await expect(store.updateDetails(id, { ...input, rowVersion: 'nonsense' }, 'bob')).rejects.toBeInstanceOf(ValidationError);
    const brand = await store.addBrand(id, 'Old name', 'ann');
    const brandOld = await versionOf(pool, 'brand', 'brand_id', brand);
    await store.renameBrand(brand, 'New name', 'ann');
    await expect(store.renameBrand(brand, 'Another', 'bob', brandOld)).rejects.toBeInstanceOf(ConflictError);
  });
});
