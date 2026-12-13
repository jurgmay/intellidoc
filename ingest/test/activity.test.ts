import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ActivityKind, ActivityLog } from '../src/activity.js';
import { tracked } from '../src/watcher/tracked.js';

/** Lets a progress write finish, as the round trip to the database would between two reports. */
const landed = (): Promise<void> => new Promise((r) => setImmediate(r));
/** Waits (briefly) for something that happens after a real file read. */
const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); };

class Rec implements ActivityLog {
  events: string[] = [];
  meta: { bytes?: number | null; withPdf?: boolean } = {};
  async start(kind: ActivityKind, label: string, _j?: number | null, _t?: number | null, meta: { bytes?: number | null; withPdf?: boolean } = {}): Promise<number | null> { this.meta = meta; this.events.push(`start ${kind} ${label}`); return 1; }
  async step(_id: number | null, done: number, total: number | null, detail: string): Promise<void> { this.events.push(`step ${done}/${total} ${detail}`); }
  async finish(_id: number | null, state: 'Done' | 'Failed', detail?: string): Promise<void> { this.events.push(`finish ${state} ${detail}`); }
  async drop(): Promise<void> { this.events.push('drop'); }
}

describe('tracked', () => {
  it('records an import from start to its outcome and returns the outcome unchanged', async () => {
    const a = new Rec(); const out = { kind: 'processed' as const, summary: {} };
    expect(await tracked(a, 'Import', 'C:\\inbox\\job-1.xml', async () => out)).toBe(out);
    expect(a.events).toEqual(['start Import job-1.xml', 'finish Done Imported']);
  });
  it('says so for a duplicate and a failure', async () => {
    for (const [o, want] of [[{ kind: 'duplicate' as const, summary: {} }, 'finish Done Already imported (duplicate)'], [{ kind: 'failed' as const, summary: {}, message: 'Bad XML' }, 'finish Failed Bad XML']] as const) {
      const a = new Rec(); await tracked(a, 'Import', 'x.xml', async () => o); expect(a.events[1]).toBe(want);
    }
  });
  it('leaves no Failed row for work that will be tried again', async () => {
    const a = new Rec(); await tracked(a, 'Import', 'x.xml', async () => ({ kind: 'retry' as const, message: 'database down' }));
    expect(a.events).toEqual(['start Import x.xml', 'drop']);
  });
  it('leaves no trace of a lone PDF that no job was waiting for', async () => {
    const a = new Rec(); await tracked(a, 'PDF check', 'x.pdf', async () => ({ kind: 'unmatched' as const }));
    expect(a.events).toEqual(['start PDF check x.pdf', 'drop']);
  });
  it('records a crash as a failure and still throws it', async () => {
    const a = new Rec();
    await expect(tracked(a, 'Import', 'x.xml', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(a.events[1]).toBe('finish Failed boom');
  });
  it('passes on progress at most once per interval, and records the size of the file and whether a PDF is read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'intellidoc-tracked-')); const f = join(dir, 'big.pdf'); writeFileSync(f, 'x'.repeat(1234));
    const a = new Rec(); let t = 1_000_000;
    await tracked(a, 'PDF check', f, async (report) => {
      report(1, 100, 'a'); await landed(); t += 400; report(2, 100, 'b'); await landed(); t += 700; report(3, 100, 'c'); await landed(); t += 1500; report(4, 100, 'd');
      return { kind: 'processed' as const, summary: {} };
    }, { now: () => t, withPdf: true });
    expect(a.events.filter((e) => e.startsWith('step'))).toEqual(['step 1/100 a', 'step 3/100 c', 'step 4/100 d']);
    expect(a.meta).toEqual({ bytes: 1234, withPdf: true });
  });
  it('adds the sizes of several files (the PDFs of a job\'s chunks), and has no size when one cannot be read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'intellidoc-tracked-')); const a1 = join(dir, 'a.pdf'), b1 = join(dir, 'b.pdf');
    writeFileSync(a1, 'x'.repeat(1000)); writeFileSync(b1, 'x'.repeat(234));
    const r = new Rec(); await tracked(r, 'Import', join(dir, 'a.xml'), async () => ({ kind: 'processed' as const, summary: {} }), { sizeOf: [a1, b1], withPdf: true });
    expect(r.meta).toEqual({ bytes: 1234, withPdf: true });
    const m = new Rec(); await tracked(m, 'Import', join(dir, 'a.xml'), async () => ({ kind: 'processed' as const, summary: {} }), { sizeOf: [a1, join(dir, 'missing.pdf')], withPdf: true });
    expect(m.meta).toEqual({ bytes: null, withPdf: true });
  });
  it('sizes an import by the file named, and an XML-only import is not a PDF read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'intellidoc-tracked-')); const x = join(dir, 'a.xml'); writeFileSync(x, 'xx');
    const a = new Rec(); await tracked(a, 'Import', x, async () => ({ kind: 'processed' as const, summary: {} }));
    expect(a.meta).toEqual({ bytes: 2, withPdf: false });
  });
  it('never drops the start of a step or a finished count, whatever the interval, so a row cannot keep showing the last page of a scan', async () => {
    const a = new Rec(); let t = 1_000_000;
    await tracked(a, 'PDF check', 'x.pdf', async (report) => {
      report(0, null, 'Reading the PDF.'); await landed();
      t += 100; report(2300, 2430, 'Inspecting page 2,300 of 2,430.'); await landed();   // the throttle may skip this one...
      t += 100; report(2301, 2430, 'Inspecting page 2,301 of 2,430.'); await landed();   // ...and this
      t += 100; report(2430, 2430, 'Inspecting page 2,430 of 2,430.'); await landed();   // but not the end of the scan
      t += 100; report(0, null, 'Saving the page counts.'); await landed();              // nor the next step
      t += 100; report(5, null, 'Saving letter 5 of 9.'); await landed();                // counting ticks are still limited
      return { kind: 'processed' as const, summary: {} };
    }, { now: () => t });
    expect(a.events.filter((e) => e.startsWith('step'))).toEqual(['step 0/null Reading the PDF.', 'step 2430/2430 Inspecting page 2,430 of 2,430.', 'step 0/null Saving the page counts.']);
  });
  describe('when writes are slow', () => {
    /** A log whose progress writes finish only when the test lets them, and in any order it likes. */
    class Slow extends Rec {
      held: { detail: string; release: () => void }[] = [];
      async step(_id: number | null, done: number, total: number | null, detail: string): Promise<void> { await new Promise<void>((release) => this.held.push({ detail, release })); this.events.push(`step ${done}/${total} ${detail}`); }
    }
    it('writes one message at a time, in order, and only the newest of those that piled up while one was in flight', async () => {
      const a = new Slow(); let t = 1_000_000;
      const done = tracked(a, 'Import', 'x.xml', async (report) => {
        report(0, null, 'one'); await landed();
        t += 10; report(0, null, 'two'); t += 10; report(0, null, 'three'); t += 10; report(0, null, 'four');   // all while 'one' is still being written
        await landed();
        expect(a.held.map((h) => h.detail)).toEqual(['one']);   // nothing else has been sent: no second write can overtake the first
        a.held[0]!.release(); await landed();
        expect(a.held.map((h) => h.detail)).toEqual(['one', 'four']);   // 'two' and 'three' were out of date before they were sent
        a.held[1]!.release(); await landed();
        return { kind: 'processed' as const, summary: {} };
      }, { now: () => t });
      await done;
      expect(a.events.filter((e) => e.startsWith('step'))).toEqual(['step 0/null one', 'step 0/null four']);
    });
    it('lets the last write land before it finishes the row, so a late message cannot overwrite the result', async () => {
      const a = new Slow();
      const done = tracked(a, 'Import', 'x.xml', async (report) => { report(0, null, 'Pricing the job.'); await landed(); return { kind: 'processed' as const, summary: {} }; });
      await until(() => a.held.length > 0); await landed();
      expect(a.events.some((e) => e.startsWith('finish'))).toBe(false);   // still waiting for the write in flight
      a.held[0]!.release(); await done;
      expect(a.events.filter((e) => e.startsWith('step') || e.startsWith('finish'))).toEqual(['step 0/null Pricing the job.', 'finish Done Imported']);
    });
    it('does not send a queued message once the work has finished', async () => {
      const a = new Slow(); let t = 1_000_000;
      const done = tracked(a, 'Import', 'x.xml', async (report) => { report(0, null, 'one'); await landed(); t += 10; report(0, null, 'two'); return { kind: 'processed' as const, summary: {} }; }, { now: () => t });
      await until(() => a.held.length > 0); await landed(); a.held[0]!.release(); await done;
      expect(a.events.filter((e) => e.startsWith('step'))).toEqual(['step 0/null one']);
      expect(a.events.at(-1)).toBe('finish Done Imported');
    });
  });
});
