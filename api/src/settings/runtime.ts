import type sql from 'mssql';
import { connectPool } from '../../../ingest/src/mssql/connect.js';
import { FolderSettingsError, loadRuntimeSettings, resolveFolders, type Folders } from '../../../ingest/src/mssql/runtime.js';

/** The folders and the Ghostscript program the API uses, as set on the Settings screen. `why` says what is missing when `folders` is null. */
export interface RuntimeView { folders: Folders | null; why: string | null; gs: string | undefined }
export type RuntimeProvider = () => Promise<RuntimeView>;

/**
 * Reads Settings (with the old .env folder values as a fallback) when the API needs a folder, at most once every `ttlMs`, so a change made on the Settings screen
 * reaches the API within seconds and no restart is needed. It owns a pool made by the ingest code's copy of the driver (see connectPool).
 */
export function runtimeProvider(connectionString: string, env: Record<string, string | undefined> = process.env, ttlMs = 5000, pool?: () => Promise<sql.ConnectionPool>): RuntimeProvider {
  let poolPromise: Promise<sql.ConnectionPool> | null = null;
  const db = pool ?? ((): Promise<sql.ConnectionPool> => (poolPromise ??= connectPool(connectionString).catch((e) => { poolPromise = null; throw e; })));
  let cached: { at: number; view: RuntimeView } | null = null;
  return async () => {
    if (cached && Date.now() - cached.at < ttlMs) return cached.view;
    let view: RuntimeView;
    try {
      const s = await loadRuntimeSettings(await db());
      try { view = { folders: resolveFolders(s, env), why: null, gs: s.ghostscriptPath || undefined }; }
      catch (e) {
        if (!(e instanceof FolderSettingsError)) throw e;
        view = { folders: null, why: `${e.message} Set them on the Settings screen (IntelliDoc folders).`, gs: s.ghostscriptPath || undefined };
      }
    } catch (e) { return { folders: null, why: `The folders could not be read from Settings: ${(e as Error).message}`, gs: undefined }; }   // not cached: try again next time
    cached = { at: Date.now(), view };
    return view;
  };
}
