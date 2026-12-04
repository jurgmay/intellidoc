import type { DocketFileInfo, DocketMaker, MakeDocketsOutcome } from './types.js';

/** In-memory dockets for the stub server and the tests. */
export class MemoryDocketMaker implements DocketMaker {
  /** What make was asked: [posting date, email, who]. */
  calls: [string, boolean, string][] = [];
  /** What make gives back; set `error` to make it fail the way a missing folder does. */
  outcome: Omit<MakeDocketsOutcome, 'postingDate'> = { groups: [] };
  error: string | null = null;
  stored: (DocketFileInfo & { postingDate: string })[] = [];
  async make(postingDate: string, email: boolean, by: string): Promise<MakeDocketsOutcome> {
    this.calls.push([postingDate, email, by]);
    if (this.error) throw new Error(this.error);
    return { postingDate, ...this.outcome };
  }
  async files(postingDate: string): Promise<DocketFileInfo[]> {
    return this.stored.filter((f) => f.postingDate === postingDate).map(({ postingDate: _d, ...f }) => f);
  }
}
