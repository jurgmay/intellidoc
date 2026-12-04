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
