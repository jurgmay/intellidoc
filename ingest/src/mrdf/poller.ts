import type sql from 'mssql';
import { completeFinishedRuns } from './complete.js';
import { loadBluecrestFolders, readBluecrestFolders } from './folders.js';

type Log = (level: 'info' | 'warn' | 'error', message: string) => void;

/** Reads the Bluecrest folders once a minute for the watcher. A pass still running is not started twice; a problem is logged once until it changes. */
export interface SpoilsMaker { (batchCode: number): Promise<{ problem?: string; runNumber?: number; sequences?: number[]; files?: string[] }> }

export class MrdfPoller {
  private running = false;
  private lastProblems = '';
  /** `makeSpoils`, when given, is called for each batch whose Select file now lists spoilt mailpieces (the watcher passes it when it makes print files). */
  constructor(private readonly pool: sql.ConnectionPool, private readonly log: Log, private readonly makeSpoils?: SpoilsMaker) {}

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const folders = await loadBluecrestFolders(this.pool);
      if (!folders.lock && !folders.output && !folders.select) return;
      const r = await readBluecrestFolders(this.pool, folders);
      for (const x of r.read) if (x.kind !== 'Lock') this.log('info', `Inserter ${x.kind.toLowerCase()} file for batch ${x.batchCode}: ${x.records} record(s)${x.unmatched ? `, ${x.unmatched} not a mailpiece of the batch` : ''}.`);
      if (this.makeSpoils) {
        for (const x of r.read) {
          if (x.kind !== 'Select' || x.records === 0) continue;
          try {
            const m = await this.makeSpoils(x.batchCode);
            if (m.problem) this.log('warn', `Spoils for batch ${x.batchCode}: ${m.problem}`);
            else this.log('info', `Spoils run ${m.runNumber} made for batch ${x.batchCode}: mailpieces ${m.sequences!.join(', ')} (${m.files!.join(', ')})`);
          } catch (e) { this.log('error', `Spoils for batch ${x.batchCode} failed: ${(e as Error).message}. Run: npm run spoils -- ${x.batchCode} <outDir>`); }
        }
      }
      const done = await completeFinishedRuns(this.pool, folders);
      for (const c of done.completed) this.log('info', `Batch ${c.batchCode}: the inserter finished the run${c.enclosedAt ? ', recorded as enclosed' : ''}${c.archived.length ? `; archived ${c.archived.join(', ')}` : ''}.`);
      r.problems.push(...done.problems);
      const problems = r.problems.join('\n');
      if (problems !== this.lastProblems) { this.lastProblems = problems; for (const p of r.problems) this.log('warn', `MRDF read-back: ${p}`); }
    } catch (e) { this.log('error', `MRDF read-back failed: ${(e as Error).message}`); } finally { this.running = false; }
  }
}
