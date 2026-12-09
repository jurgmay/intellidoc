import { NotFoundError } from '../errors.js';
import type { ComposeOutcome, ComposeBatchResult, JobComposer, RunSheetEmailOutcome, JobDetail, JobQuery, JobStore } from './types.js';

/** For tests and the stub server. */
export class MemoryJobStore implements JobStore {
  jobs: JobDetail[] = [];
  async list(q: JobQuery): Promise<JobDetail[]> {
    const s = q.search?.toLowerCase();
    return this.jobs
      .filter((j) => (!s || [j.customerCode, j.customerName, j.baseName].some((v) => v.toLowerCase().includes(s))) && (!q.status || j.status === q.status) && inRange(j.receivedAt, q.from, q.to))
      .sort((a, b) => b.id - a.id).slice(0, q.limit);
  }
  async get(id: number): Promise<JobDetail> { const j = this.jobs.find((x) => x.id === id); if (!j) throw new NotFoundError('Job not found'); return j; }
}

const londonDay = (iso: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const inRange = (iso: string, from: string | null, to: string | null): boolean => { if (!from && !to) return true; const d = londonDay(iso); return (!from || d >= from) && (!to || d <= to); };

export class MemoryJobComposer implements JobComposer {
  reason: string | null = null;
  calls: { jobId: number; onlyNew: boolean }[] = [];
  result: ComposeBatchResult[] = [];
  failWith: string | null = null;
  emailResult: RunSheetEmailOutcome | null = null;
  emailCalls: number[] = [];
  pdf: { fileName: string; bytes: Uint8Array } | null = null;
  /** Called while composing; lets a test hold the job open. */
  gate: Promise<void> | null = null;
  async unavailable(): Promise<string | null> { return this.reason; }
  async compose(jobId: number, onlyNew: boolean): Promise<ComposeOutcome> {
    this.calls.push({ jobId, onlyNew });
    if (this.gate) await this.gate;
    if (this.failWith) throw new Error(this.failWith);
    return { batches: this.result, runSheetEmail: this.emailResult };
  }
  async emailRunSheets(jobId: number): Promise<RunSheetEmailOutcome> {
    this.emailCalls.push(jobId);
    return this.emailResult ?? { sent: true, to: ['print@latcham.example'], cc: [], testMode: false, error: null };
  }
  async runSheetsPdf(jobId: number): Promise<{ fileName: string; bytes: Uint8Array }> {
    if (!this.pdf) throw new Error(`Job ${jobId} has no run sheets`);
    return this.pdf;
  }
}
