export const MAX_DOCKET_CODES = 200;

/** One batch as the scan screen shows it. */
export interface DocketBatch {
  batchId: number;
  batchCode: number;
  status: string;
  /** The account that holds the batch's settings: the customer. */
  customer: string;
  job: string;
  /** For example "Royal Mail 2nd Class (Letter)". */
  service: string;
  /** The day the batch is due to be posted, as YYYY-MM-DD. */
  mailingDate: string;
  /** Mailpieces in the batch, not counting cancelled ones. */
  mailpieces: number;
  /** When it was docketed (ISO, UK time, no zone); null while it has not been. */
  docketedAt: string | null;
  canDocket: boolean;
  /** Why it cannot be docketed; null when it can. */
  reason: string | null;
  /** Something to look at before confirming, for a batch that can be docketed; null otherwise. */
  warning: string | null;
}

export interface DocketLookup { batches: DocketBatch[]; /** Codes no batch has. */ unknown: number[] }
export interface DocketOutcome { docketed: number[]; refused: { code: number; reason: string }[] }

export interface DocketStore {
  /** The batches with these codes, in the order asked, and the codes that match no batch. */
  lookup(codes: number[]): Promise<DocketLookup>;
  /** Marks each batch that can be docketed as Docketed (a Docketed event by `by`) and says what happened to every code. */
  confirm(codes: number[], by: string): Promise<DocketOutcome>;
}

/** What happened to the e-mail of one provider and service. */
export interface MadeDocketEmail { sent: boolean; to: string[]; cc: string[]; error: string | null }
/** The dockets made for one postal provider and service. */
export interface MadeDocketGroup {
  provider: string; service: string; batches: number; mailpieces: number;
  /** File names, inside the postal dockets folder. */
  summaryFile: string | null; internationalFiles: string[];
  /** Why this provider and service's files could not be made; null when they were. */
  error: string | null;
  /** Null when no e-mail was asked for. */
  email: MadeDocketEmail | null;
}
export interface MakeDocketsOutcome { postingDate: string; groups: MadeDocketGroup[] }

/** A file recorded in docket_file. Times are ISO (UTC). */
export interface DocketFileInfo {
  id: number; kind: string; provider: string | null; service: string | null; batchCode: number | null; fileName: string;
  createdAt: string; /** The user, or null when the watcher made it. */ createdBy: string | null; emailedAt: string | null;
}

export interface DocketMaker {
  /**
   * Makes the mailing summaries and international dockets for a posting date (UK day, YYYY-MM-DD) from the batches docketed that day, saves them in the postal dockets folder and,
   * when `email` is set, e-mails one message for each provider and service. Changes no batch. Throws an Error whose message is for the user when nothing could be made.
   */
  make(postingDate: string, email: boolean, by: string): Promise<MakeDocketsOutcome>;
  /** The files made for a posting date. */
  files(postingDate: string): Promise<DocketFileInfo[]>;
}
