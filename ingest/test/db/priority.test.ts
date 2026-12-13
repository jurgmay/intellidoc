import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { connect, hasDb, resetAndSeed } from './setup.js';
import { MssqlRepository } from '../../src/mssql/repository.js';
import { loadReferenceData } from '../../src/mssql/reference.js';
import { ingest } from '../../src/ingest.js';
import { jobsToCompose } from '../../src/compose/db.js';
import { clearPriorityForJob, loadPriorities, tidyPriorities } from '../../src/mssql/priority.js';
import { buildXml, FakePdf, type PackSpec } from '../helpers.js';

/** Against a REAL scratch SQL Server database (INTELLIDOC_TEST_DB); see setup.ts. */
describe.skipIf(!hasDb)('priority work ("Do next")', { timeout: 120_000 }, () => {
  let pool: sql.ConnectionPool; let repo: MssqlRepository;
  beforeAll(async () => { pool = await connect(); await resetAndSeed(pool); repo = new MssqlRepository(pool); });
  afterAll(async () => { await pool?.close(); });
  const person = (first: string, surname: string, pages: number): PackSpec => ({ first, surname, pages, lines: [`${first} ${surname}`, '1 High Street', 'Town', 'AB1 2CD'] });
  const jobIdOf = async (base: string): Promise<number> => Number((await pool.request().query(`SELECT job_id AS n FROM intellidoc.job WHERE base_name = N'${base}'`)).recordset[0].n);
  const make = async (base: string, pageCount = 2): Promise<number> => {
    const ref = await loadReferenceData(pool);
    const { xml, pages } = buildXml([person('Ann', base, pageCount)]);
    await ingest(xml, `${base}.xml`, `${base}.pdf`, { ref, pdf: new FakePdf(pages), repo });
    return jobIdOf(base);
  };

  it('lists jobs smallest first (oldest first when the same size), then the ones asked for first (in the order asked), and cleans up after itself', async () => {
    const a = await make('prio-a'), b = await make('prio-b'), c = await make('prio-c');
    expect((await jobsToCompose(pool)).filter((id) => [a, b, c].includes(id))).toEqual([a, b, c]);

    await pool.request().query(`INSERT INTO intellidoc.priority_work (base_name, requested_at) VALUES (N'prio-c', '2026-01-01T10:00:00'), (N'prio-b', '2026-01-01T10:00:05')`);
    expect(await loadPriorities(pool)).toEqual(['prio-c', 'prio-b']);
    expect((await jobsToCompose(pool)).filter((id) => [a, b, c].includes(id))).toEqual([c, b, a]);

    await clearPriorityForJob(pool, c);
    expect(await loadPriorities(pool)).toEqual(['prio-b']);
    expect((await jobsToCompose(pool)).filter((id) => [a, b, c].includes(id))).toEqual([b, a, c]);

    await pool.request().query(`UPDATE intellidoc.priority_work SET requested_at = DATEADD(day, -30, SYSUTCDATETIME())`);
    await tidyPriorities(pool, 14);
    expect(await loadPriorities(pool)).toEqual([]);
  });

  it('lists a small job before a big one that arrived earlier, and a job asked for first before both', async () => {
    const big = await make('size-big', 40), small = await make('size-small', 2), mid = await make('size-mid', 10);
    const mine = (ids: number[]) => ids.filter((id) => [big, small, mid].includes(id));
    expect(mine(await jobsToCompose(pool))).toEqual([small, mid, big]);
    await pool.request().query(`INSERT INTO intellidoc.priority_work (base_name, requested_at) VALUES (N'size-big', SYSUTCDATETIME())`);
    expect(mine(await jobsToCompose(pool))).toEqual([big, small, mid]);
  });
});
