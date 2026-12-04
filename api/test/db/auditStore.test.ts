import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sql from 'mssql';
import { assertScratchDatabase } from '../../../ingest/src/mssql/devDb.js';
import { connect as connectIngest, resetAndSeed } from '../../../ingest/test/db/setup.js';
import { ingest } from '../../../ingest/src/ingest.js';
import { loadReferenceData } from '../../../ingest/src/mssql/reference.js';
import { MssqlRepository } from '../../../ingest/src/mssql/repository.js';
import { buildXml, FakePdf } from '../../../ingest/test/helpers.js';
import { NotFoundError } from '../../src/errors.js';
import { MssqlAuditStore } from '../../src/audit/mssqlStore.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
const cs = process.env['INTELLIDOC_TEST_DB'];
describe.skipIf(!cs)('MssqlAuditStore', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let ipool: Awaited<ReturnType<typeof connectIngest>>; let store: MssqlAuditStore;
  let customer: number; let child: number; let other: number; let ids: number[];
  const id = async (code: string): Promise<number> => (await pool.request().query(`SELECT account_id AS n FROM intellidoc.account WHERE account_code = N'${code}'`)).recordset[0].n;

  beforeAll(async () => {
    pool = new sql.ConnectionPool(cs!); await pool.connect();
    await assertScratchDatabase(pool, /test|scratch|tmp/i);
    ipool = await connectIngest(); await resetAndSeed(ipool); store = new MssqlAuditStore(pool);
    const { xml, pages } = buildXml([
      { first: 'Ann', surname: 'Patel', lines: ['Ann Patel', '1 High Street', 'Town', 'AB1 2CD'], passthrough: { 'Tenant Reference': 'T-1001' } },
      { first: 'Zed', surname: 'Quinn', lines: ['Zed Quinn', '3 High Street', 'Town', 'AB1 2CD'] },
    ]);
    await ingest(xml, 'job-audit.xml', 'job-audit.pdf', { ref: await loadReferenceData(ipool), pdf: new FakePdf(pages), repo: new MssqlRepository(ipool) });
    customer = await id('FEXCO_CUSTOMER'); const sub = await id('FEXCO');
    child = (await pool.request().query(`INSERT INTO intellidoc.account (account_code, name, parent_account_id, inherits_settings) OUTPUT INSERTED.account_id AS n VALUES (N'FEXCO_CHILD3', N'Child', ${sub}, 1)`)).recordset[0].n;
    other = (await pool.request().query(`INSERT INTO intellidoc.account (account_code, name) OUTPUT INSERTED.account_id AS n VALUES (N'AUDIT_OTHER', N'Other customer')`)).recordset[0].n;
    ids = (await pool.request().query('SELECT mailpiece_id AS n FROM intellidoc.mailpiece ORDER BY mailpiece_id')).recordset.map((r) => Number(r.n));
    await pool.request().query(`UPDATE m SET submitting_account_id = ${child} FROM intellidoc.mailpiece m JOIN intellidoc.pack p ON p.mailpiece_id = m.mailpiece_id JOIN intellidoc.address_line l ON l.address_id = p.address_id AND l.line_no = 1 WHERE l.text = N'Zed Quinn'`);
  });
  afterAll(async () => { await pool?.close(); await ipool?.close(); });

  it('returns everything recorded about each mailpiece, in the order asked for', async () => {
    const r = await store.details(customer, [...ids].reverse());
    expect(r.rows.map((m) => m.mailpieceId)).toEqual([...ids].reverse());
    const ann = r.rows.find((m) => m.addressLines[0] === 'Ann Patel')!;
    expect(ann).toMatchObject({ postcode: 'AB1 2CD', isCancelled: false, job: { name: 'job-audit', xmlFile: 'job-audit.xml', pdfFile: 'job-audit.pdf' } });
    expect(ann.producedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(ann.job.receivedAt).toMatch(/Z$/);
    expect(ann.packs).toHaveLength(1);
    expect(ann.packs[0]).toMatchObject({ position: 1, references: { 'Tenant Reference': 'T-1001' } });
    expect(ann.packs[0]!.packGuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(ann.packs[0]!.jobGuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(ann.packs[0]!.ownerUser).toBe('u');
    expect(ann.batch?.events[0]?.type).toBe('Created');
    expect(ann.batch?.events[0]?.at).toMatch(/Z$/);
    expect(ann.submittedBy.path.length).toBeGreaterThan(0);
  });

  it('leaves out mailpieces outside the account searched, and 404s for an unknown account', async () => {
    const inChild = await store.details(child, ids);
    expect(inChild.rows.map((m) => m.addressLines[0])).toEqual(['Zed Quinn']);
    expect((await store.details(other, ids)).rows).toEqual([]);
    await expect(store.details(999999, ids)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('has no docket for a batch that has not been docketed, and the docket files of the UK posting day for one that has', async () => {
    const run = (text: string) => pool.request().query(text);
    const ann = (await store.details(customer, ids)).rows.find((m) => m.addressLines[0] === 'Ann Patel')!;
    expect(ann.docket).toBeNull();
    const batchId = (await run(`SELECT batch_id AS n FROM intellidoc.mailpiece WHERE mailpiece_id = ${ann.mailpieceId}`)).recordset[0].n;
    const svc = (await run(`SELECT b.postal_service_id AS s, ps.postal_provider_id AS p FROM intellidoc.batch b JOIN intellidoc.postal_service ps ON ps.postal_service_id = b.postal_service_id WHERE b.batch_id = ${batchId}`)).recordset[0];
    const other = (await run(`SELECT TOP 1 postal_service_id AS s FROM intellidoc.postal_service WHERE postal_service_id <> ${svc.s} AND LOWER(name) <> (SELECT LOWER(name) FROM intellidoc.postal_service WHERE postal_service_id = ${svc.s})`)).recordset[0];
    // docketed at 23:30 UTC on 1 July: 00:30 on 2 July in British Summer Time
    await run(`INSERT INTO intellidoc.batch_event (batch_id, event_type, occurred_at, recorded_by) VALUES (${batchId}, N'Docketed', '2026-07-01 23:30:00', N'test')`);
    const file = (kind: string, day: string, name: string, batch: number | null, service: number | null) =>
      run(`INSERT INTO intellidoc.docket_file (kind, posting_date, postal_provider_id, postal_service_id, batch_id, file_name, created_by) VALUES (N'${kind}', '${day}', ${service === null ? 'NULL' : svc.p}, ${service ?? 'NULL'}, ${batch ?? 'NULL'}, N'${name}', N'test')`);
    await file('MailingSummary', '2026-07-02', 'summary-this-service.xlsx', null, svc.s);
    await file('InternationalDocket', '2026-07-02', 'international-this-batch.xlsx', batchId, svc.s);
    await file('SignedForData', '2026-07-02', 'data-this-batch.csv', batchId, svc.s);
    await file('MailingSummary', '2026-07-01', 'summary-wrong-day.xlsx', null, svc.s);                  // the day in UTC, not the UK day
    const anotherBatch = (await run(`SELECT TOP 1 batch_id AS n FROM intellidoc.batch WHERE batch_id <> ${batchId}`)).recordset[0]?.n;
    if (anotherBatch) await file('SignedForData', '2026-07-02', 'data-another-batch.csv', anotherBatch, svc.s);   // a different batch's own file
    await file('SignedForData', '2026-07-02', 'data-no-batch.csv', null, svc.s);                         // a data file with no batch is not this one's
    if (other) await file('MailingSummary', '2026-07-02', 'summary-other-service.xlsx', null, other.s);  // a different provider and service
    const d = (await store.details(customer, ids)).rows.find((m) => m.mailpieceId === ann.mailpieceId)!.docket;
    expect(d?.postingDate).toBe('2026-07-02');
    expect(d?.files.map((f) => `${f.kind}:${f.fileName}`).sort()).toEqual(['InternationalDocket:international-this-batch.xlsx', 'MailingSummary:summary-this-service.xlsx', 'SignedForData:data-this-batch.csv']);
    expect(d?.files[0]?.madeAt).toMatch(/Z$/);
    // a docketed batch with no docket files still says when it was posted
    await run(`DELETE FROM intellidoc.docket_file WHERE file_name LIKE N'%-this-%'`);
    expect((await store.details(customer, ids)).rows.find((m) => m.mailpieceId === ann.mailpieceId)!.docket).toEqual({ postingDate: '2026-07-02', files: [] });
  });
});
