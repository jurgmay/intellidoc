import type sql from 'mssql';
import { loadBluecrestFolders, readBluecrestFolders } from './folders.js';

type Log = (level: 'info' | 'warn' | 'error', message: string) => void;

/** Reads the Bluecrest folders once a minute for the watcher. A pass still running is not started twice; a problem is logged once until it changes. */
export class MrdfPoller {
  private running = false;
  private lastProblems = '';
  constructor(private readonly pool: sql.ConnectionPool, private readonly log: Log) {}

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const folders = await loadBluecrestFolders(this.pool);
      if (!folders.lock && !folders.output && !folders.select) return;
      const r = await readBluecrestFolders(this.pool, folders);
      for (const x of r.read) if (x.kind !== 'Lock') this.log('info', `Inserter ${x.kind.toLowerCase()} file for batch ${x.batchCode}: ${x.records} record(s)${x.unmatched ? `, ${x.unmatched} not a mailpiece of the batch` : ''}.`);
      const problems = r.problems.join('\n');
      if (problems !== this.lastProblems) { this.lastProblems = problems; for (const p of r.problems) this.log('warn', `MRDF read-back: ${p}`); }
    } catch (e) { this.log('error', `MRDF read-back failed: ${(e as Error).message}`); } finally { this.running = false; }
  }
}
