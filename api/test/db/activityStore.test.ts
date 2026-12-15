import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sql from 'mssql';
import { assertScratchDatabase } from '../../../ingest/src/mssql/devDb.js';
import { connect as connectIngest, resetAndSeed } from '../../../ingest/test/db/setup.js';
import { ingest } from '../../../ingest/src/ingest.js';
import { loadReferenceData } from '../../../ingest/src/mssql/reference.js';
import { MssqlRepository } from '../../../ingest/src/mssql/repository.js';
import { buildXml, FakePdf } from '../../../ingest/test/helpers.js';
import { MssqlActivityStore } from '../../src/activity/mssqlStore.js';
import { ConflictError, NotFoundError } from '../../src/errors.js';

/** Runs against the scratch database named in INTELLIDOC_TEST_DB. It DROPS and recreates the intellidoc schema. */
const cs = process.env['INTELLIDOC_TEST_DB'];
describe.skipIf(!cs)('MssqlActivityStore', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let ipool: Awaited<ReturnType<typeof connectIngest>>; let store: MssqlActivityStore;
  beforeAll(async () => {
    pool = new sql.ConnectionPool(cs!); await pool.connect();
    await assertScratchDatabase(pool, /test|scratch|tmp/i);
    ipool = await connectIngest(); await resetAndSeed(ipool); store = new MssqlActivityStore(pool);
  });
  afterAll(async () => { await pool?.close(); await ipool?.close(); });
  const add = (kind: string, label: string, state: string, o: { bytes?: number; pdf?: boolean; seconds?: number; staleMinutes?: number } = {}) => pool.request()
    .input('k', kind).input('l', label).input('s', state).input('b', sql.BigInt, o.bytes ?? null).input('p', sql.Bit, o.pdf ?? false).input('sec', sql.Int, o.seconds ?? 0).input('st', sql.Int, o.staleMinutes ?? 0)
    .query(`INSERT INTO intellidoc.activity (kind, label, state, bytes, with_pdf, step_done, step_total, started_at, updated_at, finished_at)
            VALUES (@k, @l, @s, @b, @p, 2, 5, DATEADD(SECOND, -@sec, SYSUTCDATETIME()), DATEADD(MINUTE, -@st, SYSUTCDATETIME()), CASE WHEN @s = N'Running' THEN NULL ELSE SYSUTCDATETIME() END)`);

  it('lists what is running (flagging work that has stopped moving) and what finished, newest first', async () => {
    await add('Print files', 'Job 1', 'Running'); await add('Import', 'stuck.xml', 'Running', { staleMinutes: 30 });
    await add('Import', 'a.xml', 'Done'); await add('Import', 'b.xml', 'Failed');
    const running = await store.running();
    expect(running.map((r) => [r.label, r.stalled])).toEqual([['Job 1', false], ['stuck.xml', true]]);
    expect(running[0]).toMatchObject({ done: 2, total: 5, kind: 'Print files', bytes: null, withPdf: false });
    expect((await store.recent(10)).map((r) => r.label)).toEqual(['b.xml', 'a.xml']);
  });
  it('finds a row by number, and dismisses only a failed one', async () => {
    await add('Import', 'retry-me.xml', 'Failed'); await add('Import', 'leave-me.xml', 'Done');
    const all = await store.recent(50);
    const bad = all.find((r) => r.label === 'retry-me.xml')!, ok = all.find((r) => r.label === 'leave-me.xml')!;
    expect(await store.get(bad.id)).toMatchObject({ label: 'retry-me.xml', state: 'Failed' });
    expect(await store.get(999999)).toBeNull();
    await store.dismiss(bad.id); await store.dismiss(ok.id);
    expect((await store.get(bad.id))!.state).toBe('Abandoned');
    expect((await store.get(ok.id))!.state).toBe('Done');
  });
  it('lists jobs waiting for chunks with the size of their PDFs, and Start now asks for one once', async () => {
    await pool.request().query(`DELETE FROM intellidoc.collecting_start; DELETE FROM intellidoc.job_collecting;
      INSERT INTO intellidoc.job_collecting (collect_key, label, chunk_count, last_chunk_at, closes_at, pdf_bytes)
      VALUES (N'acme', N'Acme Ltd', 3, SYSUTCDATETIME(), DATEADD(MINUTE, 5, SYSUTCDATETIME()), 4000000000), (N'beta', N'Beta', 1, SYSUTCDATETIME(), DATEADD(MINUTE, 3, SYSUTCDATETIME()), NULL)`);
    expect((await store.collecting()).map((c) => [c.key, c.pdfBytes, c.starting])).toEqual([['beta', null, false], ['acme', 4_000_000_000, false]]);
    expect(await store.startCollecting('acme')).toBe(true);
    expect(await store.startCollecting('acme')).toBe(true);                    // again: no second row, no error
    expect(await store.startCollecting('nobody')).toBe(false);
    expect((await store.collecting()).map((c) => [c.key, c.starting])).toEqual([['beta', false], ['acme', true]]);
    expect(Number((await pool.request().query('SELECT COUNT(*) AS n FROM intellidoc.collecting_start')).recordset[0].n)).toBe(1);
  });

  it('deletes a waiting job and everything made from it, leaves other jobs alone, and writes the audit log', async () => {
    const ref = await loadReferenceData(ipool); const repo = new MssqlRepository(ipool);
    const person = (first: string, surname: string) => ({ first, surname, lines: [`${first} ${surname}`, '1 High Street', 'Town', 'AB1 2CD'] });
    for (const base of ['del-me', 'keep-me']) {
      const { xml, pages } = buildXml([person('Ann', base), person('Bob', base)]);
      await ingest(xml, `${base}.xml`, `${base}.pdf`, { ref, pdf: new FakePdf(pages), repo });
    }
    const idOf = async (base: string) => Number((await pool.request().query(`SELECT job_id AS n FROM intellidoc.job WHERE base_name = N'${base}'`)).recordset[0].n);
    const count = async (table: string, id: number) => Number((await pool.request().query(`SELECT COUNT(*) AS n FROM intellidoc.${table} WHERE job_id = ${id}`)).recordset[0].n);
    const del = await idOf('del-me'), keep = await idOf('keep-me');
    await pool.request().query(`INSERT INTO intellidoc.priority_work (base_name) VALUES (N'del-me'); INSERT INTO intellidoc.activity (kind, label, job_id, state, started_at, updated_at) VALUES (N'Print files', N'Job ${del}', ${del}, N'Failed', SYSUTCDATETIME(), SYSUTCDATETIME())`);

    const r = await store.deleteJob(del, 'admin@example.com');
    expect(r).toMatchObject({ baseName: 'del-me', packs: 2 });
    expect(r.mailpieces).toBeGreaterThan(0);
    for (const t of ['job', 'pack', 'mailpiece', 'batch']) expect(await count(t, del)).toBe(0);
    expect(await count('pack', keep)).toBe(2);
    expect(await count('mailpiece', keep)).toBeGreaterThan(0);
    expect(Number((await pool.request().query(`SELECT COUNT(*) AS n FROM intellidoc.priority_work WHERE base_name = N'del-me'`)).recordset[0].n)).toBe(0);
    expect(Number((await pool.request().query(`SELECT COUNT(*) AS n FROM intellidoc.activity WHERE job_id = ${del} AND state = N'Failed'`)).recordset[0].n)).toBe(0);
    expect((await pool.request().query(`SELECT changed_by, summary FROM intellidoc.audit_log WHERE entity = N'job' AND entity_id = ${del}`)).recordset).toHaveLength(1);
    await expect(store.deleteJob(del, 'admin@example.com')).rejects.toBeInstanceOf(NotFoundError);

    // a job with print files, or one being worked on, is refused and nothing is deleted
    await pool.request().query(`INSERT INTO intellidoc.batch_file (batch_id, segment_number, file_name, mailpiece_count, page_count) SELECT TOP 1 batch_id, 1, N'x.pdf', 1, 1 FROM intellidoc.batch WHERE job_id = ${keep}`);
    await expect(store.deleteJob(keep, 'admin@example.com')).rejects.toBeInstanceOf(ConflictError);
    expect(await count('pack', keep)).toBe(2);
    await pool.request().query(`DELETE f FROM intellidoc.batch_file f INNER JOIN intellidoc.batch b ON b.batch_id = f.batch_id WHERE b.job_id = ${keep}`);
    await pool.request().query(`INSERT INTO intellidoc.activity (kind, label, job_id, state, started_at, updated_at) VALUES (N'Print files', N'Job ${keep}', ${keep}, N'Running', SYSUTCDATETIME(), SYSUTCDATETIME())`);
    await expect(store.deleteJob(keep, 'admin@example.com')).rejects.toBeInstanceOf(ConflictError);
    expect(await count('pack', keep)).toBe(2);
  });
});
