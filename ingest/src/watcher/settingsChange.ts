import { stat } from 'node:fs/promises';
import { FolderSettingsError, resolveFolders, type Folders, type RuntimeSettings } from '../mssql/runtime.js';

export type SettingsChange =
  | { kind: 'same' }
  /** The watcher should finish what it is doing and exit, so the service starts it again with these settings. */
  | { kind: 'restart'; changed: string[] }
  /** Settings changed but cannot be used yet: the watcher keeps the settings it has, and says why. `signature` lets the caller say it once. */
  | { kind: 'blocked'; problem: string; signature: string };

const LABELS: Record<keyof RuntimeSettings, string> = {
  folderIn: "'In' folder", folderOut: "'Out' folder", folderHold: "'Hold' folder", folderProcessed: "'Processed files' folder",
  bluecrestNetworkPath: 'Bluecrest network path', bluecrestInputFolder: "Bluecrest 'Input' folder", ghostscriptPath: 'Ghostscript path', checkPostcodes: 'Check postcodes against the PDF',
};

export const isFolder = async (p: string): Promise<boolean> => { try { return (await stat(p)).isDirectory(); } catch { return false; } };

/** The folders that a change must be able to reach before the watcher moves to them (the watcher itself makes Processing and Duplicates inside Processed). */
const REACHED: Array<[keyof Folders, string]> = [['inbox', "'In' folder"], ['processed', "'Processed files' folder"], ['failed', "'Hold' folder"], ['outDir', "'Out' folder"], ['mrdfDir', "Bluecrest 'Input' folder"]];

/**
 * Compares the startup-only Settings (the folders, Ghostscript and the postcode check) with those the watcher started with.
 * A changed folder must already exist: a mistyped path is then never switched to (and never created as a stray folder), the watcher keeps working with the old one, and says what to fix.
 */
export async function checkSettingsChange(started: RuntimeSettings, now: RuntimeSettings, env: Record<string, string | undefined> = process.env, exists: (p: string) => Promise<boolean> = isFolder): Promise<SettingsChange> {
  const changed = (Object.keys(LABELS) as Array<keyof RuntimeSettings>).filter((k) => started[k] !== now[k]);
  if (changed.length === 0) return { kind: 'same' };
  const names = changed.map((k) => LABELS[k]);
  const signature = JSON.stringify(now);
  let was: Folders; let will: Folders;
  try { was = resolveFolders(started, env); will = resolveFolders(now, env); } catch (e) {
    if (e instanceof FolderSettingsError) return { kind: 'blocked', problem: `${e.message} The watcher keeps using the folders it started with until this is fixed.`, signature };
    throw e;
  }
  const missing: string[] = [];
  for (const [key, label] of REACHED) {
    const to = will[key] as string | undefined;
    if (to && to !== was[key] && !(await exists(to))) missing.push(`${label} (${to})`);
  }
  if (missing.length) return { kind: 'blocked', problem: `Settings changed (${names.join(', ')}) but the watcher cannot reach: ${missing.join(', ')}. Check the path, and that the folder exists and the watcher's account can open it. It keeps using the folders it started with until this is fixed.`, signature };
  return { kind: 'restart', changed: names };
}
