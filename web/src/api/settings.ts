import { api, ApiError } from './client';
import { signInAgain } from './signIn';

export type SettingValue = number | boolean | string;
export interface SettingView {
  key: string; group: string; label: string; type: 'number' | 'integer' | 'boolean' | 'select' | 'emails' | 'text' | 'email' | 'url' | 'secret' | 'time' | 'weekdays';
  unit?: string; min?: number; max?: number; step?: number; allowed?: number[];
  /** A folder path: show a Browse button. */
  folder?: boolean;
  /** A short text setting that is shown as wide as an address (an ID or code that is long). */
  wide?: boolean;
  description: string; usedBy: string; appliesTo: string;
  value: SettingValue; options?: string[];
  /** A secret (password) is never sent: its value is empty and this says whether one is saved. */
  isSet?: boolean;
}
export interface BatchCodeInfo { highestUsed: number | null; next: number }
export interface SettingsPayload { groups: string[]; settings: SettingView[]; batchCode: BatchCodeInfo }
export interface AuditRow { id: number; changedAt: string; changedBy: string; setting: string; oldValue: string | null; newValue: string | null }

export const getSettings = (): Promise<SettingsPayload> => api('/api/settings');
export const saveSettings = (values: Record<string, SettingValue>): Promise<SettingsPayload & { changed: number }> => api('/api/settings', { method: 'PUT', body: { values } });
/** Removes a saved password. */
export const removeSecret = (key: string): Promise<SettingsPayload> => api(`/api/settings/${encodeURIComponent(key)}/secret`, { method: 'DELETE' });
export const getAudit = (): Promise<{ rows: AuditRow[] }> => api('/api/settings/audit?limit=100');
export const setNextBatchCode = (next: number): Promise<BatchCodeInfo> => api('/api/settings/batch-code', { method: 'PUT', body: { next } });

export type MarksPreviewPage = 'window' | 'mrdf';
/** The picture of the page with the marks, drawn from the values given (the ones on screen, saved or not). Resolves to a PNG blob. */
export async function getMarksPreview(page: MarksPreviewPage, values: Record<string, SettingValue>): Promise<Blob> {
  const res = await fetch('/api/settings/marks-preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page, values }) });
  if (res.status === 401) { signInAgain(); throw new ApiError('Your sign-in has ended. Signing in again…', 401); }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; errors?: Record<string, string> };
    throw new ApiError(data.error ?? (data.errors ? Object.values(data.errors).join(' ') : `Request failed (${res.status})`), res.status, data.errors);
  }
  return res.blob();
}

export interface TestResult { ok: boolean; message: string }
/** Sends a test e-mail to the alert recipients with the e-mail settings given (the ones on screen, saved or not). */
export const testEmail = (values: Record<string, SettingValue>): Promise<TestResult> => api('/api/settings/test-email', { method: 'POST', body: { values } });
/** Checks that the H-POD API endpoint given answers. */
export const testHpod = (values: Record<string, SettingValue>): Promise<TestResult> => api('/api/settings/test-hpod', { method: 'POST', body: { values } });

export interface FolderListing { path: string; parent: string | null; windows: boolean; folders: { name: string; path: string }[] }
/** The folders inside `path` on the IntelliDoc server ('' = the drives). */
export const browseFolders = (path: string): Promise<FolderListing> => api(`/api/settings/browse-folders?path=${encodeURIComponent(path)}`);
