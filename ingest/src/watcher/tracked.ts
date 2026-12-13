import { stat } from 'node:fs/promises';
import type { ActivityKind, ActivityLog, Progress } from '../activity.js';
import type { Outcome } from './folderWatcher.js';

const words = (o: Exclude<Outcome, { kind: 'retry' }>): { state: 'Done' | 'Failed'; detail: string } => {
  switch (o.kind) {
    case 'processed': return { state: 'Done', detail: 'Imported' };
    case 'duplicate': return { state: 'Done', detail: 'Already imported (duplicate)' };
    case 'failed': return { state: 'Failed', detail: o.message };
  }
};

export interface TrackedOptions {
  /** The file whose size says how long this will take: the PDF when one is read, else the XML. Several files (the PDFs of a job's chunks) are added together. */
  sizeOf?: string | string[];
  /** A PDF is read as part of this work (a pair, or a PDF arriving for a waiting job). */
  withPdf?: boolean;
  /** Fewest milliseconds between progress writes to the database. */
  everyMs?: number;
  now?: () => number;
}

/**
 * Records a unit of watcher work (an import, a PDF check) for the Activity screen: started when it begins, kept up to date through `report`
 * (written at most once a second), finished with its outcome. A result of 'unmatched' (a lone PDF no job was waiting for) or 'retry' (e.g. the database was briefly down; the watcher logs it and tries again, and that attempt gets its own row) leaves no trace.
 * Never changes what `run` returns or throws.
 */
export async function tracked<R extends Outcome | { kind: 'unmatched' }>(activity: ActivityLog, kind: ActivityKind, path: string, run: (report: Progress) => Promise<R>, o: TrackedOptions = {}): Promise<R> {
  const now = o.now ?? Date.now;
  let bytes: number | null = null;
  try { bytes = 0; for (const f of [o.sizeOf ?? path].flat()) bytes += (await stat(f)).size; } catch { bytes = null; /* gone or unreadable: no size, so no estimate from it */ }
  const id = await activity.start(kind, path.split(/[\\/]/).pop() ?? path, null, null, { bytes, withPdf: o.withPdf ?? kind === 'PDF check' });
  let last = 0;
  // Progress is written one statement at a time, newest message only. Fired off independently, two writes made close together can reach the database in either order, so an older
  // message could overwrite a newer one and the row would show a step that was already over; and a write still in flight when the work finished could overwrite the final message.
  let queued: [number, number | null, string] | null = null;
  let writing: Promise<void> | null = null;
  const flush = (): void => {
    writing ??= (async () => {
      try { while (queued) { const [d, t, x] = queued; queued = null; await activity.step(id, d, t, x); } }
      finally { writing = null; }
    })();
  };
  /** Nothing more is written after this, and any write still in flight has landed. */
  const settle = async (): Promise<void> => { queued = null; await writing; };
  const report: Progress = (done, total, detail) => {
    // Counting updates are written at most every `everyMs`, but never lost when they matter: the start of a step (done 0, e.g. "Saving the job") and a finished count (done = total).
    // Without that, the last tick of a long scan is dropped, and the row keeps showing "page 2,301 of 2,430" through everything that follows.
    const matters = done === 0 || (total !== null && done >= total);
    if (id === null || (now() - last < (o.everyMs ?? 1000) && !matters)) return;
    last = now();
    queued = [done, total, detail];
    flush();
  };
  try {
    const r = await run(report);
    await settle();
    if (r.kind === 'unmatched' || r.kind === 'retry') await activity.drop(id);
    else { const w = words(r); await activity.finish(id, w.state, w.detail); }
    return r;
  } catch (e) { await settle(); await activity.finish(id, 'Failed', (e as Error).message); throw e; }
}
