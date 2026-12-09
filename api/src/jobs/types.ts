export const JOB_STATUSES = ['Received', 'Awaiting PDF', 'PDF Rejected'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface JobRow {
  id: number; /** The customer's account, which a search of its mailpieces is made in. */ accountId: number; customerCode: string; customerName: string; baseName: string; pdfFileName: string;
  /** When the job was received (ISO, UTC). */
  receivedAt: string; status: JobStatus; packCount: number | null; pageCount: number | null; pdfError: string | null;
  batchCount: number;
  /** The job's mailpieces that are not cancelled, the total sell price of those that are priced, and how many are not priced yet. */
  mailpieceCount: number; priceSell: number; unpriced: number;
  /** Batches that have print files. */
  composedBatchCount: number;
  /** When the run sheets were last e-mailed (ISO, UTC), or null. */
  runSheetsEmailedAt: string | null;
}
export interface JobFile { fileName: string; segment: number; mailpieces: number; pages: number }
export interface JobBatch {
  id: number; batchCode: number; status: string; mailpieceCount: number; files: JobFile[];
  /** The outer envelope's description, the postal provider and service, and the (heaviest weight of each) weight band its mailpieces fall in, lightest first. */
  envelope: string; postalProvider: string; postalService: string; weightBandsG: number[];
  /** Pages and total sell price of the batch's mailpieces that are not cancelled, and how many of them are not priced yet. */
  pageCount: number; priceSell: number; unpriced: number;
}
export interface JobDetail extends JobRow { batches: JobBatch[] }

/** `from` and `to` are days (YYYY-MM-DD, UK time, both included) the job was received on. */
export interface JobQuery { search: string | null; status: JobStatus | null; from: string | null; to: string | null; limit: number }

export interface JobStore {
  list(q: JobQuery): Promise<JobRow[]>;
  get(id: number): Promise<JobDetail>;
}

export interface ComposeBatchResult { batchCode: number; files: string[]; mrdfFile: string | null; skipped: string | null }

/** What happened to the run sheet e-mail. */
export interface RunSheetEmailOutcome { sent: boolean; to: string[]; cc: string[]; testMode: boolean; error: string | null }
export interface ComposeOutcome {
  batches: ComposeBatchResult[];
  /** Set only when the e-mail was attempted as part of making the print files (it is on in Settings and the job had not been e-mailed). */
  runSheetEmail: RunSheetEmailOutcome | null;
}

/** Makes the print files of a job. The real one reads the PDF the watcher kept and writes to the print folders; tests use a stand-in. */
export interface JobComposer {
  /** Why print files cannot be made on this server (a folder is not set up), or null when they can. */
  unavailable(): Promise<string | null>;
  /** Throws an Error whose message is fit to show the user (PDF missing, job not ready, ...). */
  compose(jobId: number, onlyNew: boolean): Promise<ComposeOutcome>;
  /** E-mails the job's run sheets now (the Resend button). Does not throw for a problem the user can fix: see `error`. */
  emailRunSheets(jobId: number): Promise<RunSheetEmailOutcome>;
  /** The job's run sheets as one PDF, with the name FileMaker gave the attachment. Throws an Error fit to show the user. */
  runSheetsPdf(jobId: number): Promise<{ fileName: string; bytes: Uint8Array }>;
}

export interface JobDeps { store: JobStore; composer: JobComposer }
