import { api } from './client';

export interface DocketBatch {
  batchId: number; batchCode: number; status: string; customer: string; job: string; service: string; mailingDate: string; mailpieces: number; docketedAt: string | null;
  canDocket: boolean; reason: string | null; warning: string | null;
}
export interface DocketLookup { batches: DocketBatch[]; unknown: number[] }
export interface DocketOutcome { docketed: number[]; refused: { code: number; reason: string }[] }

export const lookupBatches = (codes: number[]) => api<DocketLookup>(`/api/dockets/batches?codes=${codes.join(',')}`);
export const confirmDocketed = (codes: number[]) => api<DocketOutcome>('/api/dockets/confirm', { method: 'POST', body: { codes } });
