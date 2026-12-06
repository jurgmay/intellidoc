import { docketVerdict } from './rules.js';
import { MAX_PENDING } from './types.js';
import type { DocketBatch, DocketLookup, DocketOutcome, DocketStore, SpoilsInfo, SpoilsLookup } from './types.js';

export interface MemoryDocketBatch { batchId: number; batchCode: number; status: string; customer: string; job: string; service: string; mailingDate: string; mailpieces: number; docketedAt: string | null; jobStatus: string; pdfError: string | null }

/** In-memory docketing for the stub server and the tests; the same rules as the SQL. */
export class MemoryDocketStore implements DocketStore {
  batches: MemoryDocketBatch[] = [];
  today = '2026-12-04';
  /** What spoils shows, by batch code (the batch must also be in `batches`). */
  spoilsInfo = new Map<number, Pick<SpoilsInfo, 'running' | 'output' | 'spoilt' | 'runs'>>();
  /** What confirm recorded: [batch code, who]. */
  events: [number, string][] = [];

  private view(b: MemoryDocketBatch): DocketBatch {
    const { jobStatus, pdfError, ...rest } = b;
    return { ...rest, ...docketVerdict({ status: b.status, jobStatus, pdfError, docketedAt: b.docketedAt, mailingDate: b.mailingDate, today: this.today }) };
  }
  async pending(): Promise<DocketBatch[]> {
    return this.batches.filter((b) => b.status !== 'Docketed' && b.status !== 'Cancelled' && b.jobStatus === 'Received').map((b) => this.view(b))
      .sort((x, y) => x.mailingDate.localeCompare(y.mailingDate) || x.batchCode - y.batchCode).slice(0, MAX_PENDING);
  }
  async lookup(codes: number[]): Promise<DocketLookup> {
    const batches: DocketBatch[] = []; const unknown: number[] = [];
    for (const c of codes) { const b = this.batches.find((x) => x.batchCode === c); if (b) batches.push(this.view(b)); else unknown.push(c); }
    return { batches, unknown };
  }
  async confirm(codes: number[], by: string): Promise<DocketOutcome> {
    const out: DocketOutcome = { docketed: [], refused: [] };
    for (const code of codes) {
      const b = this.batches.find((x) => x.batchCode === code);
      if (!b) { out.refused.push({ code, reason: 'No batch has this code.' }); continue; }
      const v = this.view(b);
      if (!v.canDocket) { out.refused.push({ code, reason: v.reason! }); continue; }
      b.status = 'Docketed'; b.docketedAt = `${this.today}T12:00:00`; this.events.push([code, by]); out.docketed.push(code);
    }
    return out;
  }
  async spoils(codes: number[]): Promise<SpoilsLookup> {
    const batches: SpoilsInfo[] = []; const unknown: number[] = [];
    for (const c of codes) {
      const b = this.batches.find((x) => x.batchCode === c);
      if (!b) { unknown.push(c); continue; }
      batches.push({ batchCode: c, customer: b.customer, job: b.job, status: b.status, mailpieces: b.mailpieces, ...(this.spoilsInfo.get(c) ?? { running: false, output: null, spoilt: null, runs: [] }) });
    }
    return { batches, unknown };
  }
}
