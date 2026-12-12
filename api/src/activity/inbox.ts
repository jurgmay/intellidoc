import { access, readdir, readFile, rename, stat } from 'node:fs/promises';
import { join, parse, resolve } from 'node:path';
import { ConflictError } from '../errors.js';
import type { InboxItem, InboxReader } from './types.js';
import type { RuntimeProvider } from '../settings/runtime.js';

/** Lists the In folder (Settings): the same folder the watcher reads, in the order it will take them (smallest XML first, then PDFs alone). */
export class FsInboxReader implements InboxReader {
  /** `runtime` (the Settings screen) decides the folders; without it the old WATCH_DIR in `env` does (tests). */
  constructor(private readonly env: Record<string, string | undefined> = process.env, private readonly runtime?: RuntimeProvider) {}
  private async dirs(): Promise<{ dir: string; failedDir: string } | { why: string }> {
    if (this.runtime) { const v = await this.runtime(); return v.folders ? { dir: v.folders.inbox, failedDir: v.folders.failed } : { why: v.why! }; }
    const w = this.env['WATCH_DIR'];
    return w ? { dir: join(resolve(w), 'inbox'), failedDir: join(resolve(w), 'failed') } : { why: 'WATCH_DIR is not set on the API server, so it cannot show what is in the inbox. Set it in the API\'s .env and restart.' };
  }
  async unavailable(): Promise<string | null> { const d = await this.dirs(); return 'why' in d ? d.why : null; }
  async list(): Promise<InboxItem[]> {
    const d = await this.dirs();
    if ('why' in d) return [];
    const dir = d.dir;
    let names: string[];
    try { names = await readdir(dir); } catch { return []; }
    const stems = new Map<string, InboxItem>();
    for (const name of names) {
      const { name: stem, ext } = parse(name);
      const kind = ext.toLowerCase() === '.xml' ? 'xml' : ext.toLowerCase() === '.pdf' ? 'pdf' : null;
      if (!kind) continue;
      let st; try { st = await stat(join(dir, name)); } catch { continue; }
      if (!st.isFile()) continue;
      const key = stem.toLowerCase();
      const item = stems.get(key) ?? { stem, xmlName: null, xmlBytes: null, pdfName: null, pdfBytes: null, modifiedAt: new Date(0).toISOString() };
      if (kind === 'xml') { item.xmlName = name; item.xmlBytes = st.size; } else { item.pdfName = name; item.pdfBytes = st.size; }
      if (st.mtime.toISOString() > item.modifiedAt) item.modifiedAt = st.mtime.toISOString();
      stems.set(key, item);
    }
    return [...stems.values()].sort(inboxOrder);
  }
  async restoreFailed(name: string, withPartner: boolean): Promise<string[]> {
    const d = await this.dirs();
    if ('why' in d) throw new ConflictError(this.runtime ? d.why : 'WATCH_DIR is not set on the API server, so it cannot reach the failed folder.');
    const { dir, failedDir } = d;
    let names: string[];
    try { names = await readdir(failedDir); } catch { names = []; }
    const prefix = failedPrefix(names, name);
    if (prefix === null) throw new ConflictError(`${name} is not in the failed folder. It may already have been moved.`);
    const wanted = [name];
    const filed = (f: string): boolean => names.some((n) => n.toLowerCase() === `${prefix}${f}`.toLowerCase());
    const listFile = names.find((n) => n.toLowerCase() === `${prefix}${parse(name).name}.chunks.json`.toLowerCase());
    if (withPartner && listFile) {
      // A job that arrived as several chunks: every chunk's XML and PDF that was filed with it goes back (the watcher wrote the list beside the error note)
      let chunks: unknown;
      try { chunks = (JSON.parse((await readFile(join(failedDir, listFile), 'utf8')).replace(/^\uFEFF/, '')) as { chunks?: unknown }).chunks; } catch { chunks = undefined; }
      for (const c of Array.isArray(chunks) ? chunks : []) {
        for (const f of [(c as { xml?: unknown })?.xml, (c as { pdf?: unknown })?.pdf]) {
          if (typeof f === 'string' && !/[\\/]/.test(f) && f.toLowerCase() !== name.toLowerCase() && filed(f)) wanted.push(f);
        }
      }
      if (filed(`${parse(name).name}.pdf`) && !wanted.some((w) => w.toLowerCase() === `${parse(name).name}.pdf`.toLowerCase())) wanted.push(`${parse(name).name}.pdf`);
    } else if (withPartner) { const partner = `${parse(name).name}.pdf`; if (filed(partner)) wanted.push(partner); }
    for (const w of wanted) if (await exists(join(dir, w))) throw new ConflictError(`${w} is already in the inbox.`);
    const put: string[] = [];
    for (const w of wanted) {
      const from = names.find((n) => n.toLowerCase() === `${prefix}${w}`.toLowerCase())!;
      await rename(join(failedDir, from), join(dir, w));
      put.push(w);
    }
    return put;
  }
}

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/**
 * The timestamp prefix ('' for none) the newest failed copy of `name` carries. The watcher files a second failure of the same name as
 * 'yyyymmddhhmmss_name' (or 'yyyymmddhhmmss-1_name'), so the latest of those is the most recent failure. Null when there is no copy.
 */
export function failedPrefix(names: string[], name: string): string | null {
  const lower = name.toLowerCase();
  const found = names.map((n) => /^((\d{14})(?:-(\d+))?_)(.+)$/.exec(n)).filter((m): m is RegExpExecArray => m !== null && m[4]!.toLowerCase() === lower);
  // the same second can hold several (…_name, …-1_name, …-2_name): the higher number came later
  found.sort((x, y) => x[2]!.localeCompare(y[2]!) || Number(x[3] ?? 0) - Number(y[3] ?? 0));
  if (found.length > 0) return found[found.length - 1]![1]!;
  return names.some((n) => n.toLowerCase() === lower) ? '' : null;
}

/** The watcher's order: smallest XML first, ties by name; a PDF with no XML goes after them. */
export function inboxOrder(a: InboxItem, b: InboxItem): number {
  const sa = a.xmlBytes ?? Number.POSITIVE_INFINITY, sb = b.xmlBytes ?? Number.POSITIVE_INFINITY;
  return sa === sb ? a.stem.toLowerCase().localeCompare(b.stem.toLowerCase()) : sa < sb ? -1 : 1;
}
