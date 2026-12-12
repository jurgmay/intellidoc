import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type sql from 'mssql';
import { AutoComposer } from '../src/compose/auto.js';
import { claimRun, findSourcePdf, JobBusyError, madeSummary, PdfNotFiledError } from '../src/compose/job.js';
import type { ActivityLog } from '../src/activity.js';

const make = (o: { enabled?: boolean; jobs?: number[]; listJobs?: () => Promise<number[]>; compose?: (id: number, wait: boolean) => Promise<{ batchCode: number; files: string[] }[]> }) => {
  const clock = { t: 0 };
  const logs: string[] = [], mails: string[] = [], composed: number[] = [];
  const c = new AutoComposer({
    pool: {} as sql.ConnectionPool, pdfDir: '', outDir: '', grey: null, now: () => clock.t,
    log: (l, m) => logs.push(`${l} ${m}`), notify: async (s) => { mails.push(s); },
    isEnabled: async () => o.enabled ?? true, listJobs: o.listJobs ?? (async () => o.jobs ?? [7]),
    compose: o.compose ?? (async (id) => { composed.push(id); return [{ batchCode: 1, files: ['1_1.pdf'] }]; }),
  });
  return { c, clock, logs, mails, composed };
};

describe('AutoComposer', () => {
  it('does nothing while the setting is off', async () => {
    const t = make({ enabled: false });
    expect(await t.c.run()).toBe(0);
    expect(t.composed).toEqual([]);
  });
  it('composes each job it is given and logs it', async () => {
    const t = make({ jobs: [7, 8] });
    expect(await t.c.run()).toBe(2);
    expect(t.composed).toEqual([7, 8]);
    expect(t.logs[0]).toMatch(/Job 7: print files made/);
  });
  it('retries a failed job after a growing wait, e-mails once after three failures, and recovers', async () => {
    let fail = true; let calls = 0;
    const t = make({ compose: async () => { calls++; if (fail) throw new Error('The PDF is not there'); return [{ batchCode: 1, files: ['a.pdf'] }]; } });
    await t.c.run(); expect(calls).toBe(1);
    await t.c.run(); expect(calls).toBe(1);                       // inside the 1 minute wait
    t.clock.t += 60_000; await t.c.run(); expect(calls).toBe(2);  // 2nd failure: wait 2 minutes
    t.clock.t += 120_000; await t.c.run(); expect(calls).toBe(3); // 3rd failure
    expect(t.mails).toEqual(['IntelliDoc: print files not made for job 7']);
    t.clock.t += 5 * 60_000; await t.c.run(); expect(calls).toBe(4);
    expect(t.mails).toHaveLength(1);                              // only once
    fail = false; t.clock.t += 10 * 60_000;
    expect(await t.c.run()).toBe(1);
    expect(t.logs.at(-1)).toMatch(/print files made/);
  });
  it('one failing job does not stop the next', async () => {
    const t = make({ jobs: [1, 2], compose: async (id) => { if (id === 1) throw new Error('boom'); return [{ batchCode: 2, files: ['x.pdf'] }]; } });
    expect(await t.c.run()).toBe(1);
  });
});

describe('AutoComposer waiting for the PDF', () => {
  it('stays quiet while the PDF is not filed, then reports it after five minutes', async () => {
    const waits: boolean[] = [];
    const t = make({ compose: async (_id, wait) => { waits.push(wait); throw new PdfNotFiledError('The PDF "a.pdf" is not in x'); } });
    await t.c.run(); t.clock.t = 60_000; await t.c.run();
    expect(t.logs).toEqual([]);
    t.clock.t = 5 * 60_000; await t.c.run();
    expect(waits).toEqual([true, true, false]);
    expect(t.logs).toHaveLength(1);
    expect(t.logs[0]).toContain('not in');
  });
  it('composes as soon as the PDF turns up', async () => {
    let filed = false;
    const t = make({ compose: async (_id, _w) => { if (!filed) throw new PdfNotFiledError('x'); return [{ batchCode: 1, files: ['a.pdf'] }]; } });
    expect(await t.c.run()).toBe(0);
    filed = true; t.clock.t = 60_000;
    expect(await t.c.run()).toBe(1);
  });
});

describe('findSourcePdf', () => {
  it('finds the name itself or the watcher clash prefix, and nothing else that merely ends the same', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'intellidoc-find-'));
    for (const f of ['job.pdf', 'ajob.pdf', 'x_job.pdf', '20260101120000_other.pdf']) writeFileSync(join(dir, f), 'x');
    expect(await findSourcePdf(dir, 'job.pdf')).toBe(join(dir, 'job.pdf'));
    writeFileSync(join(dir, '20260101120000-1_job.pdf'), 'x');
    expect((await findSourcePdf(dir, 'job.pdf')).endsWith('job.pdf')).toBe(true);
    await expect(findSourcePdf(dir, 'ob.pdf')).rejects.toThrow(/not in/);
    await expect(findSourcePdf(dir, 'other.pdf')).resolves.toContain('20260101120000_other.pdf');
  });
  it('asks for the list again after each job, so a job asked for while another is being made goes next', async () => {
    let order = [1, 2, 3, 4]; const made: number[] = [];
    const t = make({ listJobs: async () => order.filter((id) => !made.includes(id)), compose: async (id: number) => { made.push(id); if (id === 1) order = [4, 1, 2, 3]; return [{ batchCode: id, files: ['a.pdf'] }]; } });
    expect(await t.c.run()).toBe(4);
    expect(made).toEqual([1, 4, 2, 3]);
  });
  it('does not try the same job twice in one run, even when the list still shows it', async () => {
    let calls = 0;
    const t = make({ listJobs: async () => [1, 2], compose: async () => { calls++; return [{ batchCode: 1, files: ['a.pdf'] }]; } });
    expect(await t.c.run()).toBe(2);
    expect(calls).toBe(2);
  });
  it('leaves a job to the run that is already making its print files: no failure, no wait, no e-mail, and tries again next minute', async () => {
    let busy = true; let calls = 0;
    const t = make({ compose: async () => { calls++; if (busy) throw new JobBusyError('The print files for job 7 are already being made: another run has been making them since 22:35:46.'); return [{ batchCode: 1, files: ['a.pdf'] }]; } });
    for (let i = 0; i < 5; i++) { await t.c.run(); t.clock.t += 60_000; }
    expect(calls).toBe(5);                                  // asked every minute, never put on a growing wait
    expect(t.mails).toEqual([]);
    expect(t.logs.every((l) => l.startsWith('info '))).toBe(true);
    busy = false;
    expect(await t.c.run()).toBe(1);
  });
});

describe('claimRun', () => {
  const log = (r: { id: number | null; busy: string | null }, started: string[] = []): ActivityLog => ({
    start: async (...a) => { started.push(`start ${a[0]}`); return 1; }, step: async () => undefined, finish: async () => undefined, drop: async () => undefined,
    startExclusive: async (...a) => { started.push(`exclusive ${a[2]}`); return r; },
  });
  it('gives the row of the run it started', async () => {
    const seen: string[] = [];
    expect(await claimRun(log({ id: 42, busy: null }, seen), 7, 'Job 7: j.pdf', 3)).toBe(42);
    expect(seen).toEqual(['exclusive 7']);
  });
  it('refuses, naming the other run, when one is live, and starts nothing', async () => {
    await expect(claimRun(log({ id: null, busy: 'another run has been making them since 22:35:46 (last progress 22:42:46)' }), 7, 'x', 1)).rejects.toThrow(/job 7 are already being made: another run has been making them since 22:35:46/);
    await expect(claimRun(log({ id: null, busy: 'x' }), 7, 'x', 1)).rejects.toBeInstanceOf(JobBusyError);
  });
  it('just starts the row for a log that does not keep track (nothing recorded, or a test double)', async () => {
    const seen: string[] = [];
    const plain: ActivityLog = { start: async (...a) => { seen.push(`start ${a[0]}`); return 5; }, step: async () => undefined, finish: async () => undefined, drop: async () => undefined };
    expect(await claimRun(plain, 7, 'x', 1)).toBe(5);
    expect(seen).toEqual(['start Print files']);
  });
});


describe('madeSummary', () => {
  const made = (n: number) => Array.from({ length: n }, (_, i) => ({ batchCode: i, files: ['a.pdf'] }));
  const skipped = (n: number, why: string) => Array.from({ length: n }, (_, i) => ({ batchCode: 100 + i, files: [] as string[], skipped: why }));
  it('says how many batches were made when the run made them all', () => expect(madeSummary(made(3), 3)).toBe('3 of 3 batches made'));
  it('says how many were made now and how many were already made on a resumed run', () => expect(madeSummary([...skipped(3, 'already composed'), ...made(22)], 25)).toBe('22 made now, 3 already made, 25 in all'));
  it('does not count a batch left alone for another reason as already made', () => expect(madeSummary([...skipped(1, 'the batch is Printed'), ...made(2)], 2)).toBe('2 of 2 batches made'));
});
