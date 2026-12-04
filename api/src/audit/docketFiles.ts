import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { SettingsStore } from '../settings/store.js';
import type { DocketFileReader } from './types.js';

/** The most a docket file may be and still be attached to a report. */
export const MAX_DOCKET_ATTACHMENT = 20 * 1024 * 1024;

/** The Settings key of the folder each kind of docket file is saved in. */
export const FOLDER_SETTING: Record<string, string> = {
  MailingSummary: 'docketsFolder', InternationalDocket: 'docketsFolder', SignedForData: 'docketsSignedForFolder', TrackedData: 'docketsTrackedFolder', RecordedData: 'docketsRecordedFolder',
};

/**
 * Reads the docket files back from the folders in Settings (Postal docketing). The file name comes from docket_file, but is only ever used as a name inside the folder:
 * anything with a path in it is refused. Null when the folder is not set, the file is gone, it is not a file, or it is too big.
 */
export class FolderDocketFiles implements DocketFileReader {
  constructor(private readonly settings: SettingsStore) {}
  async read(kind: string, fileName: string): Promise<Uint8Array | null> {
    const key = FOLDER_SETTING[kind];
    if (!key || !fileName || basename(fileName) !== fileName || fileName === '.' || fileName === '..' || /[\\/]/.test(fileName)) return null;
    const folder = String((await this.settings.read())[key] ?? '').trim();
    if (!folder) return null;
    const path = join(folder, fileName);
    try {
      const st = await stat(path);
      if (!st.isFile() || st.size > MAX_DOCKET_ATTACHMENT) return null;
      return new Uint8Array(await readFile(path));
    } catch { return null; }
  }
}
