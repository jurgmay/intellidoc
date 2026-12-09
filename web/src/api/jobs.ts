import { api } from './client';

export type JobStatus = 'Received' | 'Awaiting PDF' | 'PDF Rejected';
export const JOB_STATUSES: JobStatus[] = ['Received', 'Awaiting PDF', 'PDF Rejected'];
export interface JobRow {
  id: number; accountId: number; customerCode: string; customerName: string; baseName: string; pdfFileName: string; receivedAt: string; status: JobStatus;
  packCount: number | null; pageCount: number | null; pdfError: string | null; batchCount: number; composedBatchCount: number; mailpieceCount: number; priceSell: number; unpriced: number;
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
export interface ComposeBatchResult { batchCode: number; files: string[]; mrdfFile: string | null; skipped: string | null }
export interface RunSheetEmail { sent: boolean; to: string[]; cc: string[]; testMode: boolean; error: string | null }
export interface JobList { rows: JobRow[]; canCompose: boolean; composeUnavailable: string | null }

/** `from` and `to` are days (YYYY-MM-DD) the job was received on, both included; either may be empty. A date range lifts the usual limit of 100 jobs. */
export const listJobs = (search: string, status: string | null, from = '', to = ''): Promise<JobList> => {
  const q = new URLSearchParams(); if (search.trim()) q.set('search', search.trim()); if (status) q.set('status', status);
  if (from) q.set('from', from); if (to) q.set('to', to); if (from || to) q.set('limit', '500');
  return api(`/api/jobs${q.size ? `?${q}` : ''}`);
};
export const getJob = (id: number): Promise<JobDetail> => api(`/api/jobs/${id}`);
export const composeJob = (id: number, onlyNew: boolean): Promise<{ batches: ComposeBatchResult[]; runSheetEmail: RunSheetEmail | null }> => api(`/api/jobs/${id}/compose`, { method: 'POST', body: { onlyNew } });
export const emailRunSheets = (id: number): Promise<RunSheetEmail> => api(`/api/jobs/${id}/email-run-sheets`, { method: 'POST', body: {} });
export const runSheetsUrl = (id: number): string => `/api/jobs/${id}/run-sheets.pdf`;
