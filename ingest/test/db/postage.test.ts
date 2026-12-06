import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { ingest } from '../../src/ingest.js';
import { loadReferenceData } from '../../src/mssql/reference.js';
import { MssqlRepository } from '../../src/mssql/repository.js';
import { loadDataBatches } from '../../src/dockets/datafile.js';
import { loadDocketRows } from '../../src/dockets/query.js';
import { changePostage, loadPostageOptions } from '../../src/dockets/postage.js';
import { buildXml, FakePdf } from '../helpers.js';
import { connect, hasDb, resetAndSeed } from './setup.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
describe.skipIf(!hasDb)('changing the postage of mailpieces (migration 0029)', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let batchId: number; let batchCode: number; let ownServiceId: number; let newServiceId: number; let rateId: number; let futureRateId: number;
  const run = (text: string) => pool.request().query(text);
  const num = async (text: string): Promise<number> => Number(Object.values((await run(text)).recordset[0] as Record<string, unknown>)[0]);

  beforeAll(async () => {
    pool = await connect(); await resetAndSeed(pool);
    const { xml, pages } = buildXml([
      { first: 'Ann', surname: 'Patel', lines: ['Ann Patel', '1 High Street', 'Town', 'AB1 2CD'] },
      { first: 'Bea', surname: 'Patel', lines: ['Bea Patel', '2 High Street', 'Town', 'AB1 2CD'] },
      { first: 'Cy', surname: 'Patel', lines: ['Cy Patel', '3 High Street', 'Town', 'AB1 2CD'] },
    ]);
    await ingest(xml, 'job-postage.xml', 'job-postage.pdf', { ref: await loadReferenceData(pool), pdf: new FakePdf(pages), repo: new MssqlRepository(pool) });
    const r = (await run(`SELECT TOP 1 batch_id, batch_code, postal_service_id FROM intellidoc.batch ORDER BY batch_id`)).recordset[0];
    batchId = Number(r.batch_id); batchCode = Number(r.batch_code); ownServiceId = Number(r.postal_service_id);
    await run(`WITH n AS (SELECT sequence_number, ROW_NUMBER() OVER (ORDER BY mailpiece_id) AS r FROM intellidoc.mailpiece WHERE batch_id = ${batchId}) UPDATE n SET sequence_number = r`);
    await run(`UPDATE intellidoc.postal_service SET is_signed_for = 1 WHERE postal_service_id = ${ownServiceId}`);
    const provider = await num(`INSERT INTO intellidoc.postal_provider (name) OUTPUT inserted.postal_provider_id VALUES (N'TestPost')`);
    newServiceId = await num(`INSERT INTO intellidoc.postal_service (postal_provider_id, postal_format_id, name, is_signed_for) OUTPUT inserted.postal_service_id
      SELECT ${provider}, postal_format_id, N'Special', 1 FROM intellidoc.postal_service WHERE postal_service_id = ${ownServiceId}`);
    rateId = await num(`INSERT INTO intellidoc.postal_rate (postal_service_id, min_weight_g, max_weight_g, valid_from) OUTPUT inserted.postal_rate_id VALUES (${newServiceId}, 0, 100, '2000-01-01')`);
    futureRateId = await num(`INSERT INTO intellidoc.postal_rate (postal_service_id, min_weight_g, max_weight_g, valid_from) OUTPUT inserted.postal_rate_id VALUES (${newServiceId}, 101, 250, '2999-01-01')`);
  });
  afterAll(async () => { await pool?.close(); });

  it('offers the bands in force today, and not one that starts later', async () => {
    const opts = await loadPostageOptions(pool);
    const svc = opts.find((p) => p.name === 'TestPost')!.services.find((s) => s.id === newServiceId)!;
    expect(svc.bands).toEqual([{ rateId, minG: 0, maxG: 100 }]);
  });

  it('refuses what cannot be changed, and changes nothing', async () => {
    expect((await changePostage(pool, { batchCode, changes: [{ sequences: [99], rateId }], by: 'sam@example.com' })).problem).toBe(`Batch ${batchCode} has no mailpiece 99.`);
    expect((await changePostage(pool, { batchCode, changes: [{ sequences: [1], rateId: futureRateId }], by: 'sam@example.com' })).problem).toMatch(/is not in force today/);
    expect((await changePostage(pool, { batchCode, changes: [{ sequences: [1], rateId }, { sequences: [1, 2], rateId }], by: 'sam@example.com' })).problem).toMatch(/more than one postage change/);
    expect(await num(`SELECT COUNT(*) FROM intellidoc.mailpiece WHERE batch_id = ${batchId} AND postal_service_id IS NOT NULL`)).toBe(0);
  });

  it('moves the named mailpieces to the band and its service, writes the audit log, and leaves the others', async () => {
    const r = await changePostage(pool, { batchCode, changes: [{ sequences: [2], rateId }], by: 'sam@example.com' });
    expect(r.problem).toBeUndefined(); expect(r.changed).toBe(1); expect(Array.isArray(r.warnings)).toBe(true);
    const m = (await run(`SELECT sequence_number AS s, postal_service_id AS svc, postal_rate_id AS rate FROM intellidoc.mailpiece WHERE batch_id = ${batchId} ORDER BY sequence_number`)).recordset;
    expect(m.map((x) => [x.s, x.svc === null ? null : Number(x.svc), x.rate === null ? null : Number(x.rate)])).toEqual([[1, null, expect.anything()], [2, newServiceId, rateId], [3, null, expect.anything()]]);
    const log = (await run(`SELECT changed_by, summary FROM intellidoc.audit_log WHERE entity = N'batch' AND entity_id = ${batchId}`)).recordset;
    expect(log).toHaveLength(1); expect(log[0].summary).toContain('TestPost Special');
  });

  it('puts the changed mailpieces on the docket and in the data files under their own service', async () => {
    await run(`INSERT INTO intellidoc.batch_event (batch_id, event_type, occurred_at, recorded_by) VALUES (${batchId}, N'Docketed', '2026-07-01 11:00:00', N'test')`);
    await run(`UPDATE intellidoc.batch SET current_status = N'Docketed' WHERE batch_id = ${batchId}`);
    const rows = await loadDocketRows(pool, '2026-07-01');
    expect(rows.map((x) => [x.serviceId, x.mailpieces]).sort()).toEqual([[newServiceId, 1], [ownServiceId, 2]].sort());
    const data = await loadDataBatches(pool, { day: '2026-07-01' });
    expect(data.map((b) => [b.serviceId, b.mailpieces.map((m) => m.number)]).sort()).toEqual([[newServiceId, [2]], [ownServiceId, [1, 3]]].sort());
  });

  it('will not change the postage of a batch that has been docketed', async () => {
    expect((await changePostage(pool, { batchCode, changes: [{ sequences: [1], rateId }], by: 'sam@example.com' })).problem).toMatch(/has been docketed/);
  });
});
