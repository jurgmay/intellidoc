import { describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { assertNotLive, assertScratchDatabase, dropSchema, isLive } from '../src/mssql/devDb.js';
import { assess, type BackupInfo } from '../src/backupStatus.js';

/** A stand-in connection that answers the three questions the guards ask. */
function fakePool(dbName: string, live: boolean, ran: string[] = []): sql.ConnectionPool {
  const request = () => {
    const r: { input: () => typeof r; query: (t: string) => Promise<{ recordset: Record<string, unknown>[] }>; batch: (t: string) => Promise<void> } = {
      input: () => r,
      query: async (t: string) => ({ recordset: [/DB_NAME/.test(t) ? { n: dbName } : { c: live ? 1 : 0 }] }),
      batch: async (t: string) => { ran.push(t); },
    };
    return r;
  };
  return { request } as unknown as sql.ConnectionPool;
}

describe('guards against destroying a live database', () => {
  it('see the live mark', async () => {
    expect(await isLive(fakePool('anything', true))).toBe(true);
    expect(await isLive(fakePool('anything', false))).toBe(false);
  });
  it('refuse a live database even when its name looks like a scratch one', async () => {
    await expect(assertScratchDatabase(fakePool('intellidoc_test', true), /test|scratch|tmp/i)).rejects.toThrow(/marked live/);
    await expect(assertNotLive(fakePool('intellidoc_dev', true))).rejects.toThrow(/marked live/);
  });
  it('still refuse a database whose name is not a scratch one', async () => {
    await expect(assertScratchDatabase(fakePool('intellidoc', false), /test|scratch|tmp/i)).rejects.toThrow(/must match/);
  });
  it('allow a scratch database that is not live', async () => {
    await expect(assertScratchDatabase(fakePool('intellidoc_test', false), /test|scratch|tmp/i)).resolves.toBe('intellidoc_test');
  });
  it('drop nothing from a live database, and drop from one that is not', async () => {
    const ran: string[] = [];
    await expect(dropSchema(fakePool('intellidoc', true, ran))).rejects.toThrow(/marked live/);
    expect(ran).toEqual([]);
    await dropSchema(fakePool('intellidoc_test', false, ran));
    expect(ran).toHaveLength(1);
  });
});

describe('what the backup check says', () => {
  const ok: BackupInfo = { database: 'intellidoc', live: true, recovery: 'FULL', fullAgeMin: 8 * 60, logAgeMin: 20 };
  it('has nothing to say about current backups of a live database', () => { expect(assess(ok)).toEqual({ problems: [], notes: [] }); });
  it('fails a live database with no or old backups', () => {
    expect(assess({ ...ok, fullAgeMin: null }).problems[0]).toMatch(/never been a full backup/);
    expect(assess({ ...ok, fullAgeMin: 30 * 60 }).problems[0]).toMatch(/30 hours ago/);
    expect(assess({ ...ok, logAgeMin: 5 * 60 }).problems[0]).toMatch(/5 hours ago/);
    expect(assess({ ...ok, logAgeMin: null }).problems[0]).toMatch(/never been a log backup/);
  });
  it('fails a live database that is not in the FULL recovery model', () => {
    const r = assess({ ...ok, recovery: 'SIMPLE', logAgeMin: null });
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatch(/SET RECOVERY FULL/);
  });
  it('only notes problems on a database that is not marked live', () => {
    const r = assess({ ...ok, live: false, fullAgeMin: null, recovery: 'SIMPLE' });
    expect(r.problems).toEqual([]);
    expect(r.notes.length).toBe(3);
  });
  it('uses the limits it is given', () => { expect(assess({ ...ok, logAgeMin: 90 }, { fullMaxHours: 26, logMaxMinutes: 60 }).problems[0]).toMatch(/at most 60 minutes/); });
});
