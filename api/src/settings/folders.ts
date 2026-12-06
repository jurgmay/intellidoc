import { readdir, stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { ConflictError } from '../errors.js';

export interface FolderEntry { name: string; path: string }
export interface FolderListing {
  /** The folder listed; '' is the list of drives (Windows only). */
  path: string;
  /** The folder above it, '' for the list of drives, or null at the top (the root on a non-Windows server, or the drive list itself). */
  parent: string | null;
  /** Whether the server uses Windows paths (drive letters and backslashes). */
  windows: boolean;
  folders: FolderEntry[];
}

const isDir = async (p: string): Promise<boolean> => { try { return (await stat(p)).isDirectory(); } catch { return false; } };

/**
 * The sub-folders of `path` on the computer the API runs on (the watcher and the print files are on that computer or reachable from it), for the folder picker on the Settings screen.
 * Folders only, never files; a folder that cannot be read is left out. An empty path lists the drives on Windows, or / elsewhere.
 * A network share can be reached by typing its path (\\server\share); the list of shares on a server cannot be read, so \\server alone is refused with a hint.
 */
export async function listFolders(path: string, windows: boolean = process.platform === 'win32'): Promise<FolderListing> {
  const p = windows ? win32 : posix;
  const given = path.trim();
  if (/[\u0000-\u001f]/.test(given)) throw new ConflictError('That is not a folder path.');
  if (windows && given === '') {
    const drives: FolderEntry[] = [];
    for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { const d = `${letter}:\\`; if (await isDir(d)) drives.push({ name: `${letter}:`, path: d }); }
    return { path: '', parent: null, windows, folders: drives };
  }
  if (windows && /^\\\\[^\\]+\\?$/.test(given)) throw new ConflictError('A server name alone cannot be listed. Type the full path of a share, e.g. \\\\server\\share.');
  const dir = given === '' ? '/' : p.resolve(given);
  if (!(await isDir(dir))) throw new ConflictError(`${dir} is not a folder that the IntelliDoc server can see. Check the spelling, and that the server has access to it (a mapped drive letter is not visible to a service; use \\\\server\\share).`);
  let names: string[];
  try { names = await readdir(dir); } catch (e) { throw new ConflictError(`${dir} cannot be read: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`); }
  const folders: FolderEntry[] = [];
  for (const name of names) { const full = p.join(dir, name); if (await isDir(full)) folders.push({ name, path: full }); }
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  const up = p.dirname(dir);
  const parent = up !== dir ? up : windows && /^[a-zA-Z]:\\$/.test(dir) ? '' : null;
  return { path: dir, parent, windows, folders };
}
