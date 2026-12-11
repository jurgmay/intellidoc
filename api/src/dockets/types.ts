export const MAX_DOCKET_CODES = 200;
/** The most batches the list of batches waiting to be docketed holds. */
export const MAX_PENDING = 500;

/** One batch as the scan screen shows it. */
export interface DocketBatch {
  batchId: number;
  /** The batch's own postal service (the one its mailpieces are posted under unless their postage is changed). */
  postalServiceId: number;
  batchCode: number;
  status: string;
  /** The account that holds the batch's settings: the customer. */
  customer: string;
  job: string;
  /** For example "Royal Mail 2nd Class (Letter)". */
  service: string;
  /** The postal provider of the batch's service, for example "Royal Mail". */
  provider: string;
  /** The batch's postal service on its own, for example "2nd Class". */
  postalService: string;
  /** The batch's postal format, for example "Letter". */
  postalFormat: string;
  /** The maximum weight (grams) of each weight band its mailpieces are posted in, smallest first, with no repeats; empty when none are priced. */
  weightBandsG: number[];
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
  /** Sequence numbers of mailpieces left off the batch's docket and not docketed yet. A docketed batch with some can be scanned again to docket them (canDocket is then true). */
  heldSequences: number[];
}

export interface DocketLookup { batches: DocketBatch[]; /** Codes no batch has. */ unknown: number[] }
/** A signed for, tracked or recorded data file made for a batch. */
export interface MadeDataFile { kind: 'SignedForData' | 'TrackedData' | 'RecordedData'; batchCode: number; fileName: string; mailpieces: number }
/** The data files of a set of batches: what was made, and what stopped others being made (words for the user). Never stops a batch being docketed. */
export interface DataFilesOutcome { files: MadeDataFile[]; problems: string[] }
/** The weight bands, services and providers a mailpiece's postage can be changed to. */
export interface PostageBand { rateId: number; minG: number; maxG: number }
export interface PostageService { id: number; name: string; format: string; bands: PostageBand[] }
export interface PostageProvider { id: number; name: string; services: PostageService[] }
/** Mailpieces (by sequence number in the batch) to move to one weight band of a service. */
export interface PostageChange { sequences: number[]; rateId: number }

export interface DocketOutcome {
  docketed: number[]; refused: { code: number; reason: string }[];
  /** Batches docketed with mailpieces left off the docket: how many for each. */
  held: { code: number; mailpieces: number }[];
  /** Batches whose left-off mailpieces were docketed now (scanning a docketed batch again): the mailpieces and the UK day of the docket they are on. */
  released: { code: number; mailpieces: number; postingDate: string | null; withBatch: boolean }[];
  /** Batches whose mailpieces had their postage changed before docketing (set by the route when it has a maker): how many, and anything to look at. */
  changed?: { code: number; mailpieces: number; warnings: string[] }[];
  /** Added by the route when a maker is available: the data files of the batches just docketed. */
  dataFiles?: DataFilesOutcome;
}

/** One spoils run of a batch, for the spoils panel. */
export interface SpoilsRunView { runNumber: number; mailpieces: number; sequences: number[]; /** ISO, UK time, no zone; null until the reprints are scanned. */ docketedAt: string | null; docketedBy: string | null }
/** What the inserter has said about a batch, and its spoils runs. */
export interface SpoilsInfo {
  batchCode: number; customer: string; job: string; status: string; mailpieces: number;
  /** The inserter is running the batch now (a Lock file is there). */
  running: boolean;
  /** Output file read: how many mailpieces it lists as Good and as Bad; null while no Output file has been read. */
  output: { good: number; bad: number } | null;
  /** Select file read: how many spoilt mailpieces it lists; null while none has been read. */
  spoilt: number | null;
  runs: SpoilsRunView[];
}
export interface SpoilsLookup { batches: SpoilsInfo[]; unknown: number[] }
/** What scanning the reprints of one batch did. */
export interface SpoilsDocketResult {
  batchCode: number;
  /** Why nothing was done (words for the operator); null when the runs were docketed. */
  problem: string | null;
  docketed: { runNumber: number; mailpieces: number }[];
  /** The UK day the reprints are on the docket of, YYYY-MM-DD. */
  postingDate: string | null;
  /** The batch itself is docketed that day, so its docket covers the whole batch. */
  withBatch: boolean;
  dataFiles: DataFilesOutcome;
}

export interface DocketStore {
  /** The batches that have not been docketed or cancelled and whose job's PDF has arrived, oldest mailing date first (at most MAX_PENDING). */
  pending(): Promise<DocketBatch[]>;
  /** The batches with these codes, in the order asked, and the codes that match no batch. */
  lookup(codes: number[]): Promise<DocketLookup>;
  /** Marks each batch that can be docketed as Docketed (a Docketed event by `by`) and says what happened to every code. `hold` names, for batches, the sequence numbers of mailpieces to leave off the docket (they are held, see docketHeld). A docketed batch with mailpieces held is not touched here: the route releases it with the maker. */
  confirm(codes: number[], by: string, hold?: Record<number, number[]>): Promise<DocketOutcome>;
  /** The inserter status and spoils runs of the batches with these codes. */
  spoils(codes: number[]): Promise<SpoilsLookup>;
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
export interface MakeDocketsOutcome { postingDate: string; groups: MadeDocketGroup[]; dataFiles: DataFilesOutcome }

/** A file recorded in docket_file. Times are ISO (UTC). */
export interface DocketFileInfo {
  id: number; kind: string; provider: string | null; service: string | null; batchCode: number | null; fileName: string;
  createdAt: string; /** The user, or null when the watcher made it. */ createdBy: string | null; emailedAt: string | null;
}

export interface DocketMaker {
  /**
   * Makes the mailing summaries and international dockets for a posting date (UK day, YYYY-MM-DD) from the batches docketed that day, saves them in the postal dockets folder and,
   * when `email` is set, e-mails one message for each provider and service; and makes the data files of those batches again. Changes no batch. Throws an Error whose message is for the user when nothing could be made.
   */
  make(postingDate: string, email: boolean, by: string): Promise<MakeDocketsOutcome>;
  /** The files made for a posting date. */
  files(postingDate: string): Promise<DocketFileInfo[]>;
  /**
   * Makes the signed for, tracked and recorded data files of the batches with these codes (just docketed), saves each in the folder for its kind and records it. Never throws for a
   * problem the user can fix: those come back in `problems`.
   */
  dataFiles(codes: number[], by: string): Promise<DataFilesOutcome>;
  /**
   * The reprints of a batch have been scanned: docket its spoils runs not docketed yet, and make the data files of the days they land on. Never throws for something the operator can fix
   * (those come back in `problem`).
   */
  docketSpoils(batchCode: number, by: string): Promise<SpoilsDocketResult>;
  /** The batch has been scanned again: docket the mailpieces left off its docket (they go on the docket of today) and make their data files. Same result shape as docketSpoils; `docketed` has the one held run. */
  docketHeld(batchCode: number, by: string): Promise<SpoilsDocketResult>;
  /** The providers, services and weight bands in force today, to choose a new postage from. */
  postageOptions(): Promise<PostageProvider[]>;
  /** Changes the postage of mailpieces of a batch not docketed yet and prices them again. `problem` says why nothing was changed (words for the operator). */
  changePostage(batchCode: number, changes: PostageChange[], by: string): Promise<{ problem?: string; changed?: number; warnings?: string[] }>;
}
