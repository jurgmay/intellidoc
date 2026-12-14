import { isAbsolute, join, resolve } from 'node:path';
import sql from 'mssql';
import type { SecretBox } from '../secret.js';

/** What the watcher and the API take from the Settings screen about folders and programs (they used to come from .env). Blank text means "not set". */
export interface RuntimeSettings {
  folderIn: string; folderOut: string; folderHold: string; folderProcessed: string;
  bluecrestNetworkPath: string; bluecrestInputFolder: string;
  ghostscriptPath: string; checkPostcodes: boolean;
}

export async function loadRuntimeSettings(pool: sql.ConnectionPool): Promise<RuntimeSettings> {
  const r = (await pool.request().query<Record<string, string | boolean>>(
    `SELECT folder_in, folder_out, folder_hold, folder_processed, bluecrest_network_path, bluecrest_input_folder, ghostscript_path, check_postcodes
     FROM intellidoc.settings WHERE settings_id = 1`)).recordset[0];
  if (!r) throw new Error('intellidoc.settings has no row');
  const t = (k: string): string => String(r[k] ?? '').trim();
  return { folderIn: t('folder_in'), folderOut: t('folder_out'), folderHold: t('folder_hold'), folderProcessed: t('folder_processed'),
    bluecrestNetworkPath: t('bluecrest_network_path'), bluecrestInputFolder: t('bluecrest_input_folder'), ghostscriptPath: t('ghostscript_path'), checkPostcodes: Boolean(r['check_postcodes']) };
}

/** The Settings switch that lifts the 500-pack limit of a chunk. Read for every job; false when the column is not there yet (migration 0038 not applied). */
export async function loadAllowLargeChunks(pool: sql.ConnectionPool): Promise<boolean> {
  try {
    const r = (await pool.request().query<{ v: number }>(`SELECT CAST(allow_large_chunks AS INT) AS v FROM intellidoc.settings WHERE settings_id = 1`)).recordset[0];
    return r?.v === 1;
  } catch (e) {
    if ((e as { number?: number }).number === 207) return false;   // 207: invalid column name
    throw e;
  }
}

export interface Folders {
  inbox: string; processing: string; processed: string; duplicates: string; failed: string;
  /** Where print files are written; undefined = none are made. */
  outDir: string | undefined;
  /** Where MRDF files go; undefined = none are written. */
  mrdfDir: string | undefined;
  /** What was taken from the old .env values because Settings had nothing (for a warning in the log). */
  fromEnv: string[];
}

const isFull = (f: string): boolean => /^([a-zA-Z]:[\\/]|\\\\)/.test(f) || isAbsolute(f);

/**
 * The folders to use. Settings win; a folder Settings leaves empty falls back to the old environment layout
 * (WATCH_DIR with inbox, processed and failed under it; COMPOSE_OUT_DIR; MRDF_OUT_DIR) so an installation that has not moved over keeps working.
 * The watcher's own working folders, 'processing' and 'duplicates', are made inside the Processed folder.
 */
export function resolveFolders(s: RuntimeSettings, env: Record<string, string | undefined> = process.env): Folders {
  const fromEnv: string[] = [];
  const base = env['WATCH_DIR'] ? resolve(env['WATCH_DIR']) : undefined;
  const pick = (setting: string, label: string, envName: string, sub?: string): string | undefined => {
    if (setting) return resolve(setting);
    const e = sub ? (base ? join(base, sub) : undefined) : (env[envName] ? resolve(env[envName]!) : undefined);
    if (e) fromEnv.push(`${label} (${envName})`);
    return e;
  };
  const inbox = pick(s.folderIn, "'In' folder", 'WATCH_DIR', 'inbox');
  const processed = pick(s.folderProcessed, "'Processed files' folder", 'WATCH_DIR', 'processed');
  const failed = pick(s.folderHold, "'Hold' folder", 'WATCH_DIR', 'failed');
  const missing = [!inbox && "the 'In' folder", !processed && "the 'Processed files' folder", !failed && "the 'Hold' folder"].filter(Boolean);
  if (missing.length) throw new FolderSettingsError(`Settings, IntelliDoc folders: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set.`);
  const outDir = pick(s.folderOut, "'Out' folder", 'COMPOSE_OUT_DIR');
  let mrdfDir: string | undefined;
  if (s.bluecrestInputFolder) mrdfDir = resolve(isFull(s.bluecrestInputFolder) || !s.bluecrestNetworkPath ? s.bluecrestInputFolder : join(s.bluecrestNetworkPath, s.bluecrestInputFolder));
  else if (env['MRDF_OUT_DIR']) { mrdfDir = resolve(env['MRDF_OUT_DIR']); fromEnv.push("Bluecrest 'Input' folder (MRDF_OUT_DIR)"); }
  // the watcher's working folders live inside Processed (or beside it, in the old layout)
  const work = s.folderProcessed ? processed! : base!;
  const [processing, duplicates] = [join(work, 'processing'), join(work, 'duplicates')];
  return { inbox: inbox!, processing, processed: processed!, duplicates, failed: failed!, outDir, mrdfDir, fromEnv };
}

export class FolderSettingsError extends Error {}

/** The DocuWare service user from Settings (the password decrypted with INTELLIDOC_SECRET_KEY); the old DOCUWARE_* variables are the fallback. */
export async function loadDocuwareLogin(pool: sql.ConnectionPool, secrets: SecretBox | null, env: Record<string, string | undefined> = process.env): Promise<{ username: string; password: string }> {
  const r = (await pool.request().query<{ u: string; p: string }>(`SELECT docuware_username AS u, docuware_password AS p FROM intellidoc.settings WHERE settings_id = 1`)).recordset[0];
  const username = (r?.u ?? '').trim();
  let password = '';
  if (r?.p) {
    if (!secrets) throw new Error('The DocuWare password in Settings is encrypted and INTELLIDOC_SECRET_KEY is not set in this program\'s .env file (it must be the same key the API uses).');
    try { password = secrets.decrypt(r.p); } catch { throw new Error('The DocuWare password in Settings cannot be read with this INTELLIDOC_SECRET_KEY: enter it again in Settings.'); }
  }
  if (username && password) return { username, password };
  return { username: username || env['DOCUWARE_USERNAME'] || '', password: password || env['DOCUWARE_PASSWORD'] || '' };
}
