import { api } from './client';

export const BATCH_STATUSES = ['Created', 'Printed', 'Enclosed', 'Docketed', 'Cancelled'] as const;
/** How far the archiving of a batch's mailpieces in DocuWare has got; null when the customer does not archive. */
export interface BatchArchive { archived: number; total: number; failed: number; error: string | null }
export interface BatchRow {
  batchId: number; batchCode: number; status: string; job: string; createdAt: string; department: string; service: string; envelope: string; brand: string | null;
  invoicingCode: string; invoicingName: string; mailpieces: number; mailpiecesInBatch: number; cancelled: number; packs: number; pages: number; sheets: number; priceSell: number; unpriced: number; archive: BatchArchive | null;
}
export interface BatchResult { scope: { id: number; label: string }; rows: BatchRow[]; truncated: boolean }
export interface BatchQuery { accountId: number; code: string; status: string; job: string; from: string; to: string }

export function searchBatches(q: BatchQuery): Promise<BatchResult> {
  const p = new URLSearchParams({ accountId: String(q.accountId) });
  for (const k of ['code', 'status', 'job', 'from', 'to'] as const) if (q[k].trim()) p.set(k, q[k].trim());
  return api(`/api/batches/search?${p.toString()}`);
}
