import type { DataFilesOutcome, DocketFileInfo, DocketMaker, MakeDocketsOutcome, SpoilsDocketResult } from './types.js';

/** In-memory dockets for the stub server and the tests. */
export class MemoryDocketMaker implements DocketMaker {
  /** What make was asked: [posting date, email, who]. */
  calls: [string, boolean, string][] = [];
  /** What make gives back; set `error` to make it fail the way a missing folder does. */
  outcome: Omit<MakeDocketsOutcome, 'postingDate'> = { groups: [], dataFiles: { files: [], problems: [] } };
  /** The codes dataFiles was asked for: [codes, who]. */
  dataCalls: [number[], string][] = [];
  /** What dataFiles gives back; set `dataError` to make it throw. */
  dataOutcome: DataFilesOutcome = { files: [], problems: [] };
  dataError: string | null = null;
  error: string | null = null;
  /** The codes docketSpoils was asked for: [code, who]. */
  spoilsCalls: [number, string][] = [];
  /** What docketSpoils gives back, by batch code; a code not here has no spoils run. */
  spoilsOutcome = new Map<number, Omit<SpoilsDocketResult, 'batchCode'>>();
  stored: (DocketFileInfo & { postingDate: string })[] = [];
  async make(postingDate: string, email: boolean, by: string): Promise<MakeDocketsOutcome> {
    this.calls.push([postingDate, email, by]);
    if (this.error) throw new Error(this.error);
    return { postingDate, ...this.outcome };
  }
  async dataFiles(codes: number[], by: string): Promise<DataFilesOutcome> {
    this.dataCalls.push([codes, by]);
    if (this.dataError) throw new Error(this.dataError);
    return this.dataOutcome;
  }
  async docketSpoils(batchCode: number, by: string): Promise<SpoilsDocketResult> {
    this.spoilsCalls.push([batchCode, by]);
    return { batchCode, ...(this.spoilsOutcome.get(batchCode) ?? { problem: `Batch ${batchCode} has no spoils run.`, docketed: [], postingDate: null, withBatch: false, dataFiles: { files: [], problems: [] } }) };
  }
  async files(postingDate: string): Promise<DocketFileInfo[]> {
    return this.stored.filter((f) => f.postingDate === postingDate).map(({ postingDate: _d, ...f }) => f);
  }
}
