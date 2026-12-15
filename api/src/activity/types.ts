import type { JobQuery, JobRow } from '../jobs/types.js';

/** One file stem in the watcher's inbox: its XML and/or PDF. */
export interface InboxItem {
  stem: string;
  xmlName: string | null; xmlBytes: number | null;
  pdfName: string | null; pdfBytes: number | null;
  /** When the newest of its files was last written (ISO, UTC). */
  modifiedAt: string;
}
export type ActivityKind = 'Import' | 'PDF check' | 'Print files';
export interface ActivityRow {
  id: number; kind: ActivityKind; label: string; jobId: number | null; state: 'Running' | 'Done' | 'Failed' | 'Abandoned';
  detail: string | null; done: number | null; total: number | null; startedAt: string; updatedAt: string; finishedAt: string | null;
  /** Running, but nothing has been recorded for a while: the program that was doing it has probably stopped. */
  stalled: boolean;
  /** Size of the file it is about, and whether a PDF is read as part of it. */
  bytes: number | null; withPdf: boolean;
}
/** A customer's job still waiting for more chunks: it is complete (and imported) `secondsLeft` from now unless another chunk arrives, which starts the wait again. */
export interface CollectingJob {
  key: string; label: string; chunks: number; lastChunkAt: string; secondsLeft: number;
  /** Total size of the PDFs of the chunks received so far; null when the watcher has not said (a database not migrated to 0035). */
  pdfBytes: number | null;
  /** Someone pressed Start now: the watcher will import the job at its next pass. */
  starting: boolean;
}
export interface ActivityStore {
  /** Jobs the watcher is holding while it waits for more chunks. [] on a database that is not migrated yet. */
  collecting(): Promise<CollectingJob[]>;
  /** Asks the watcher to import this waiting job now. False when no job with that key is waiting (it has been imported, or the key is wrong). Asking again changes nothing. */
  startCollecting(key: string): Promise<boolean>;
  /** Rows still Running, oldest first. */
  running(): Promise<ActivityRow[]>;
  /** Finished rows, newest first. */
  recent(limit: number): Promise<ActivityRow[]>;
  /** One row by number, or null. */
  get(id: number): Promise<ActivityRow | null>;
  /** Takes a Failed row off the list (it was retried): it becomes Abandoned, its text is kept. Does nothing to any other row. */
  dismiss(id: number): Promise<void>;
  /** The customer the watcher named for each XML file, before it was imported: file name (lower case) -> customer name. */
  fileCustomers(): Promise<Record<string, string>>;
  /** File stems (lower case) someone asked to have done next, in the order they asked. [] on a database that is not migrated yet. */
  priorities(): Promise<string[]>;
  /** Asks for this file stem (lower case) to be done next. Asking again changes nothing, so the first request keeps its place in the queue. */
  prioritise(baseName: string): Promise<void>;
  /** Cancels that request. */
  unprioritise(baseName: string): Promise<void>;
  /**
   * Deletes a job that has no print files yet, with everything made from it (its packs, mailpieces and batches), and writes that to the audit log in `by`'s name.
   * Throws NotFound when there is no such job and Conflict (saying why) when it is being worked on now or its print files, docket or MRDF files exist.
   */
  deleteJob(jobId: number, by: string): Promise<{ baseName: string; customer: string; packs: number; mailpieces: number }>;
}
/** Reads the watcher's inbox folder. */
export interface InboxReader {
  /** Why the inbox cannot be read from this server, or null. */
  unavailable(): Promise<string | null>;
  list(): Promise<InboxItem[]>;
  /**
   * Puts the files of a failed import or PDF check back in the inbox so the watcher takes them again. `name` is the file the row is about
   * (an XML, or a PDF); with `withPartner` the PDF filed with that XML comes back too. Returns the names put back.
   * Throws a Conflict when the files are not in the failed folder or the inbox already holds that name.
   */
  restoreFailed(name: string, withPartner: boolean): Promise<string[]>;
}
export interface ActivityDeps { store: ActivityStore; inbox: InboxReader; settings: { read(): Promise<Record<string, unknown>> }; jobs: { list(q: JobQuery): Promise<JobRow[]> } }
export interface ActivityResponse {
  inbox: InboxItem[]; inboxUnavailable: string | null;
  running: ActivityRow[]; recent: ActivityRow[]; jobs: JobRow[];
  /** Customer names for files not yet imported (or still being imported): XML file name in lower case -> name. */
  fileCustomers: Record<string, string>;
  /** The "Make print files automatically" setting; when off, nothing makes print files until someone presses the button. */
  autoCompose: boolean;
  /** File stems (lower case) asked to be done next, in the order asked. */
  priorities: string[];
  /** Jobs waiting for more chunks, with the time left in each wait. */
  collecting: CollectingJob[];
}
export const STALLED_AFTER_MS = 10 * 60_000;
