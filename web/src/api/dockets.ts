import { api } from './client';

export interface DocketBatch {
  batchId: number; /** The batch's own postal service. */ postalServiceId: number; batchCode: number; status: string; customer: string; job: string; service: string; provider: string; postalService: string; postalFormat: string; /** Maximum weight (g) of each weight band the batch is posted in. */ weightBandsG: number[]; mailingDate: string; mailpieces: number; docketedAt: string | null;
  canDocket: boolean; reason: string | null; warning: string | null;
  /** Mailpieces left off its docket and not docketed yet. A docketed batch with some can be scanned again to docket them. */
  heldSequences: number[];
}
export interface DocketLookup { batches: DocketBatch[]; unknown: number[] }
export interface MadeDataFile { kind: 'SignedForData' | 'TrackedData' | 'RecordedData'; batchCode: number; fileName: string; mailpieces: number }
/** The signed for, tracked and recorded data files of some batches: what was made, and what stopped others (words for the user). */
export interface DataFilesOutcome { files: MadeDataFile[]; problems: string[] }
/** What a mailpiece's postage can be changed to: providers, their services, and the weight bands of each in force today. */
export interface PostageBand { rateId: number; minG: number; maxG: number }
export interface PostageService { id: number; name: string; format: string; bands: PostageBand[] }
export interface PostageProvider { id: number; name: string; services: PostageService[] }
/** Mailpieces (by sequence number in the batch) to move to one weight band of a service. */
export interface PostageChange { sequences: number[]; rateId: number }
export const getPostageOptions = () => api<{ providers: PostageProvider[] }>('/api/dockets/postage-options');

export interface DocketOutcome {
  docketed: number[]; refused: { code: number; reason: string }[];
  /** Batches docketed with mailpieces left off the docket. */
  held: { code: number; mailpieces: number }[];
  /** Batches whose left-off mailpieces were docketed now. */
  released: { code: number; mailpieces: number; postingDate: string | null; withBatch: boolean }[];
  /** Batches whose mailpieces had their postage changed first, with anything to look at. */
  changed?: { code: number; mailpieces: number; warnings: string[] }[];
  dataFiles?: DataFilesOutcome;
}

/** The batches waiting to be docketed (not docketed or cancelled, job's PDF received), oldest mailing date first. */
export const listPendingBatches = () => api<{ batches: DocketBatch[] }>('/api/dockets/pending');
export const lookupBatches = (codes: number[]) => api<DocketLookup>(`/api/dockets/batches?codes=${codes.join(',')}`);
/** `hold` names, for a batch, the sequence numbers of mailpieces to leave off its docket; `changes` the mailpieces whose postage is changed first. */
export const confirmDocketed = (codes: number[], hold: Record<number, number[]> = {}, changes: Record<number, PostageChange[]> = {}) =>
  api<DocketOutcome>('/api/dockets/confirm', { method: 'POST', body: { codes, ...(Object.keys(hold).length ? { hold } : {}), ...(Object.keys(changes).length ? { changes } : {}) } });

export interface MadeDocketEmail { sent: boolean; to: string[]; cc: string[]; error: string | null }
export interface MadeDocketGroup {
  provider: string; service: string; batches: number; mailpieces: number; summaryFile: string | null; internationalFiles: string[]; error: string | null; email: MadeDocketEmail | null;
}
export interface MakeDocketsOutcome { postingDate: string; groups: MadeDocketGroup[]; dataFiles: DataFilesOutcome }
export interface DocketFileInfo {
  id: number; kind: string; provider: string | null; service: string | null; batchCode: number | null; fileName: string; createdAt: string; createdBy: string | null; emailedAt: string | null;
}

/** Makes the postal dockets for a posting date (YYYY-MM-DD, UK day) from the batches docketed that day; `email` also sends them. */
export const makeDockets = (date: string, email: boolean) => api<MakeDocketsOutcome>('/api/dockets/make', { method: 'POST', body: { date, email } });
export const listDocketFiles = (date: string) => api<{ files: DocketFileInfo[] }>(`/api/dockets/files?date=${encodeURIComponent(date)}`);

export interface SpoilsRunView { runNumber: number; mailpieces: number; sequences: number[]; docketedAt: string | null; docketedBy: string | null }
/** What the inserter has said about a batch (Lock, Output and Select files), and its spoils runs. */
export interface SpoilsInfo {
  batchCode: number; customer: string; job: string; status: string; mailpieces: number; running: boolean;
  output: { good: number; bad: number } | null; spoilt: number | null; runs: SpoilsRunView[];
}
export interface SpoilsLookup { batches: SpoilsInfo[]; unknown: number[] }
export interface SpoilsDocketResult { batchCode: number; problem: string | null; docketed: { runNumber: number; mailpieces: number }[]; postingDate: string | null; withBatch: boolean; dataFiles: DataFilesOutcome }

export const lookupSpoils = (codes: number[]) => api<SpoilsLookup>(`/api/dockets/spoils?codes=${codes.join(',')}`);
/** The reprints of these batches were scanned: dockets their spoils runs (they go on the docket of today). */
export const docketSpoils = (codes: number[]) => api<{ results: SpoilsDocketResult[] }>('/api/dockets/spoils/docket', { method: 'POST', body: { codes } });
