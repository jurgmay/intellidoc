import { api } from './client';
import type { JobRow } from './jobs';

export interface InboxItem { stem: string; xmlName: string | null; xmlBytes: number | null; pdfName: string | null; pdfBytes: number | null; modifiedAt: string }
export interface ActivityRow {
  id: number; kind: 'Import' | 'PDF check' | 'Print files'; label: string; jobId: number | null; state: 'Running' | 'Done' | 'Failed' | 'Abandoned';
  detail: string | null; done: number | null; total: number | null; startedAt: string; updatedAt: string; finishedAt: string | null; stalled: boolean;
  bytes: number | null; withPdf: boolean;
}
/** A customer's job waiting for more chunks. `endsAt` is when its wait ends on this computer's clock (worked out when the data arrived). */
export interface CollectingJob { key: string; label: string; chunks: number; lastChunkAt: string; secondsLeft: number; endsAt?: number; /** Total size of the PDFs received so far. */ pdfBytes?: number | null; /** Start now has been pressed: the watcher imports it at its next pass. */ starting?: boolean }
export interface ActivityData { /** Jobs waiting for more chunks; the job is complete when the wait ends unless another chunk arrives. */ collecting?: CollectingJob[]; /** File stems (lower case) asked to be done next, in the order asked. */ priorities?: string[]; inbox: InboxItem[]; inboxUnavailable: string | null; running: ActivityRow[]; recent: ActivityRow[]; jobs: JobRow[]; /** Customer names for files not yet imported, by XML file name in lower case. */ fileCustomers?: Record<string, string>; /** The "Make print files automatically" setting. */ autoCompose: boolean }
/** Puts a failed import or PDF check back in the inbox for the watcher to take again. */
export const retryActivity = (id: number): Promise<{ restored: string[] }> => api(`/api/activity/${id}/retry`, { method: 'POST' });
/** Takes a failed row off the list. */
export const dismissActivity = (id: number): Promise<{ ok: boolean }> => api(`/api/activity/${id}/dismiss`, { method: 'POST' });
/** Imports a job that is waiting for more chunks now, with the chunks received so far, instead of when its wait ends. */
export const startCollecting = (key: string): Promise<{ ok: boolean }> => api('/api/activity/start-collecting', { method: 'POST', body: { key } });
/** Deletes a job that is still waiting (no print files made) with all its data. Administrators only. */
export const deleteJob = (jobId: number): Promise<{ ok: boolean; baseName: string; customer: string; packs: number; mailpieces: number }> => api('/api/activity/delete-job', { method: 'POST', body: { jobId } });
/** Asks for a waiting file or job (by its file name without the extension) to be done next. */
export const prioritiseWork = (baseName: string): Promise<{ ok: boolean }> => api('/api/activity/prioritise', { method: 'POST', body: { baseName } });
/** Cancels that request. */
export const unprioritiseWork = (baseName: string): Promise<{ ok: boolean }> => api('/api/activity/unprioritise', { method: 'POST', body: { baseName } });
export const getActivity = async (): Promise<ActivityData> => {
  const d = await api<ActivityData>('/api/activity');
  const at = Date.now();
  return d.collecting ? { ...d, collecting: d.collecting.map((c) => ({ ...c, endsAt: at + c.secondsLeft * 1000 })) } : d;
};
