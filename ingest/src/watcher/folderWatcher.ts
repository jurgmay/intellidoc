import { mkdir, readdir, readFile, rename, rm, stat, writeFile, access } from 'node:fs/promises';
import { basename, join, parse } from 'node:path';

export interface WatcherDirs { inbox: string; processing: string; processed: string; duplicates: string; failed: string; /** Where the chunks of jobs still waiting for more chunks are kept (made when the watcher starts). Without it nothing is grouped. */ collecting?: string }

export type Outcome =
  | { kind: 'processed' | 'duplicate'; summary: unknown }
  | { kind: 'failed'; summary: unknown; message: string }
  /** Temporary problem (e.g. database unreachable): the files go back to the inbox and are retried later. */
  | { kind: 'retry'; message: string };

export interface WatcherDeps {
  process(xmlPath: string, pdfPath: string): Promise<Outcome>;
  /** XML-first import: when given, an XML whose PDF has not arrived is imported on its own (job status 'Awaiting PDF'). */
  processXmlOnly?(xmlPath: string): Promise<Outcome>;
  /** XML-first import: when given, a PDF with no XML beside it is offered to jobs waiting for their PDF. 'unmatched' = no such job (yet). */
  attachPdf?(pdfPath: string): Promise<Outcome | { kind: 'unmatched' }>;
  /**
   * Names the customer of an XML (and records it for the Activity screen) without importing it. The watcher does this for every XML that has finished copying
   * before it starts importing any of them, and again between files. Resolves to the name, or null when there is none. A thrown error is logged and tried again later.
   */
  nameCustomer?(xmlPath: string): Promise<string | null>;
  /**
   * The file stems (lower case) someone asked to be done next, in the order asked. Their files are taken before all others, and a change in the list during a pass
   * ends the pass early so the next one starts with the new order (a long import does not hold an urgent job up for the rest of the list).
   */
  priorities?(): Promise<string[]>;
  /**
   * Which job a complete XML+PDF pair belongs to, if it can be told: the key (and a name to show) of the customer. Pairs of one customer that arrive within `collectMs`
   * of each other (each arrival restarts the wait) are chunks of ONE job. Null = not a pair that can be grouped (an unknown account): it is handled alone, as an ordinary pair.
   * When this and `processGroup` are both given, every pair is held for the wait before it is imported.
   */
  groupOf?(xmlPath: string): Promise<{ key: string; label: string } | null>;
  /** A group's wait is over: import its chunks (one or more, in arrival order) as one job. */
  processGroup?(group: GroupFiles): Promise<Outcome>;
  /** Tells the Activity screen which jobs are waiting for more chunks and when their wait ends. `waiting` is every group still collecting. */
  collectingChanged?(waiting: CollectingGroup[]): Promise<void>;
  /** The keys of waiting jobs a person pressed Start now on: they are imported at the next pass without waiting for the wait to end. Asked for only while a job is waiting. */
  startNow?(): Promise<string[]>;
  /** Told which of those requests are finished with (the job was started, or is no longer waiting), so they can be removed. */
  startedNow?(keys: string[]): Promise<void>;
  /** Checked on every pass; false = wait for the pair even if processXmlOnly/attachPdf are given. Defaults to true. */
  xmlFirstEnabled?(): boolean;
  log(level: 'info' | 'warn' | 'error', msg: string): void;
  now(): number;
}
export interface GroupFiles { key: string; label: string; chunks: { xmlPath: string; pdfPath: string }[] }
export interface CollectingGroup { key: string; label: string; chunks: number; lastChunkAt: number; closesAt: number; /** Total size of the chunks' PDFs received so far (null when none could be measured). */ pdfBytes: number | null }
/** What is kept on disk for a group that is still waiting, so a restart loses nothing. */
interface GroupState { key: string; label: string; dir: string; chunks: { xml: string; pdf: string; pdfBytes?: number }[]; lastChunkAt: number; notBefore?: number }
export interface WatcherOptions {
  /** A customer's job is complete when no further chunk has arrived for this long (each arrival restarts the wait). Default 5 minutes. */
  collectMs?: number;
  /** A pair is only picked up when both files have been unchanged for this long (copy finished). */
  stableMs: number;
  retryMs: number;
  orphanWarnMs: number;
  /** Process files where they are, move nothing, and handle each pair only once. */
  dryRun?: boolean;
}

interface Seen { sig: string; since: number }

const exists = async (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/**
 * Watches an inbox for <name>.xml + <name>.pdf pairs (same file stem, any case).
 * Polling is deliberate: fs.watch is unreliable on network shares and while large files are still being copied.
 * Folders: inbox -> processing (claimed) -> processed | duplicates | failed. Nothing is ever deleted.
 */
export class FolderWatcher {
  private seen = new Map<string, Seen>();
  private notBefore = new Map<string, number>();
  /** A lone PDF no waiting job wanted: ask again after this time (does not delay a pair if the XML turns up). */
  private unmatchedUntil = new Map<string, number>();
  private orphanLogged = new Map<string, number>();
  private orphanSince = new Map<string, number>();
  private handledDry = new Set<string>();
  /** XML files whose size and time were last seen, to know when a copy has finished (before naming the customer). */
  private xmlSeen = new Map<string, Seen>();
  /** XML files already named (stem|signature), so each is read once. */
  private named = new Set<string>();
  private nameFailed = new Set<string>();
  /** Jobs still waiting for more chunks, by customer key. */
  private groups = new Map<string, GroupState>();
  private groupNotified = '';

  constructor(readonly dirs: WatcherDirs, private readonly deps: WatcherDeps, private readonly opts: WatcherOptions) {}

  /** Create folders and put back anything a crashed run left in processing/ (the DB save is transactional, so retrying is safe). */
  async init(): Promise<void> {
    for (const d of Object.values(this.dirs)) await mkdir(d, { recursive: true });
    for (const f of await readdir(this.dirs.processing)) {
      await rename(join(this.dirs.processing, f), await this.freeName(this.dirs.inbox, f));
      this.deps.log('warn', `Recovered ${f} from processing/ back to inbox`);
    }
    if (this.grouping()) await this.loadGroups();
  }

  private grouping(): boolean { return !this.opts.dryRun && !!this.dirs.collecting && !!this.deps.groupOf && !!this.deps.processGroup; }

  /** One pass over the inbox. Returns the number of pairs handled. Files are handled strictly one pair at a time, smallest XML first. */
  async scanOnce(): Promise<number> {
    const now = this.deps.now();
    const prio = await this.priorityList();
    // XML first: every XML that is ready gets its customer named (prioritised files first, then smallest first) before any import or PDF work starts.
    await this.nameCustomers(prio);
    const entries = await readdir(this.dirs.inbox, { withFileTypes: true });
    const stems = new Map<string, { xml?: string; pdf?: string }>();
    for (const e of entries) {
      if (!e.isFile()) continue;
      const { name, ext } = parse(e.name);
      const kind = ext.toLowerCase() === '.xml' ? 'xml' : ext.toLowerCase() === '.pdf' ? 'pdf' : null;
      if (!kind) continue;
      const k = name.toLowerCase();
      const s = stems.get(k) ?? {};
      s[kind] = e.name;
      stems.set(k, s);
    }
    for (const k of [...this.seen.keys()]) if (!stems.has(k)) this.seen.delete(k);

    let handled = 0;
    for (const k of [...this.orphanSince.keys()]) { const f = stems.get(k); if (!f || (f.xml && f.pdf)) this.orphanSince.delete(k); }
    // Smallest XML first: a small XML usually means a small PDF, so the quickest jobs reach production first and one huge PDF does not hold
    // the rest up. Ties go by name. A lone PDF (waiting for its XML, or attaching to a job already imported) goes after the XML files.
    const size = new Map<string, number>();
    for (const [stem, f] of stems) {
      let n = Number.POSITIVE_INFINITY;
      if (f.xml) { try { n = (await stat(join(this.dirs.inbox, f.xml))).size; } catch { /* vanished: it sorts last and is skipped below */ } }
      size.set(stem, n);
    }
    let first = true;
    const rank = (stem: string): number => { const i = prio.indexOf(stem); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
    // Prioritised files first, in the order they were asked for; then smallest XML first.
    const inOrder = [...stems].sort((a, b) => (rank(a[0]) !== rank(b[0]) ? (rank(a[0]) < rank(b[0]) ? -1 : 1) : size.get(a[0])! === size.get(b[0])! ? a[0].localeCompare(b[0]) : size.get(a[0])! < size.get(b[0])! ? -1 : 1));
    for (const [stem, f] of inOrder) {
      // An import or PDF check can take a long time: name any XML that arrived meanwhile before starting the next file, and look again at who is to go next.
      if (!first) {
        const now2 = await this.priorityList();
        if (now2.join('|') !== prio.join('|')) { this.deps.log('info', 'The order of priority work changed: starting the pass again'); break; }
        await this.nameCustomers(prio);
      }
      first = false;
      if (!f.xml || !f.pdf) {
        const lone = f.xml ?? f.pdf!;
        const on = this.deps.xmlFirstEnabled ? this.deps.xmlFirstEnabled() : true;
        const single = !on ? undefined : f.xml ? this.deps.processXmlOnly : this.opts.dryRun ? undefined : this.deps.attachPdf;
        if (!single) { this.noteOrphan(stem, lone, now); continue; }
        if ((this.notBefore.get(stem) ?? 0) > now || (this.unmatchedUntil.get(stem) ?? 0) > now) continue;
        let sig1: string;
        try { const st = await stat(join(this.dirs.inbox, lone)); sig1 = `${st.size}:${st.mtimeMs}`; } catch { continue; }
        const prev1 = this.seen.get(stem);
        if (!prev1 || prev1.sig !== sig1) { this.seen.set(stem, { sig: sig1, since: now }); continue; }
        if (now - prev1.since < this.opts.stableMs) continue;
        if (this.opts.dryRun) {
          if (this.handledDry.has(`${stem}|${sig1}`)) continue;
          this.handledDry.add(`${stem}|${sig1}`);
          const o = await this.runXmlOnlySafely(join(this.dirs.inbox, lone));
          this.deps.log(o.kind === 'failed' ? 'error' : 'info', `[dry-run] ${lone} (no PDF yet): ${o.kind}${'message' in o ? ` - ${o.message}` : ''}`);
          handled++;
          continue;
        }
        if (await this.handleSingle(stem, lone, f.xml ? 'xml' : 'pdf')) handled++;
        continue;
      }
      if ((this.notBefore.get(stem) ?? 0) > now) continue;
      const xmlPath = join(this.dirs.inbox, f.xml);
      const pdfPath = join(this.dirs.inbox, f.pdf);
      let sig: string;
      try {
        const [sx, sp] = await Promise.all([stat(xmlPath), stat(pdfPath)]);
        sig = `${sx.size}:${sx.mtimeMs}|${sp.size}:${sp.mtimeMs}`;
      } catch { continue; } // vanished between readdir and stat
      const prev = this.seen.get(stem);
      if (!prev || prev.sig !== sig) { this.seen.set(stem, { sig, since: now }); continue; }
      if (now - prev.since < this.opts.stableMs) continue;
      if (this.opts.dryRun) {
        if (this.handledDry.has(`${stem}|${sig}`)) continue;
        this.handledDry.add(`${stem}|${sig}`);
        this.deps.log('info', `[dry-run] ${f.xml}`);
        const o = await this.runSafely(xmlPath, pdfPath);
        this.deps.log(o.kind === 'failed' ? 'error' : 'info', `[dry-run] ${f.xml}: ${o.kind}${'message' in o ? ` - ${o.message}` : ''}`);
        this.deps.log('info', JSON.stringify('summary' in o ? o.summary : {}));
        handled++;
        continue;
      }
      if (this.grouping()) {
        const staged = await this.stagePair(stem, f.xml, f.pdf);
        if (staged !== 'alone') { if (staged === 'staged') handled++; continue; }
      }
      if (await this.handlePair(stem, f.xml, f.pdf)) handled++;
    }
    if (this.grouping()) handled += await this.closeDueGroups();
    return handled;
  }

  /**
   * Names the customer of every XML in the inbox that has stopped changing for `stableMs` and has not been named yet, smallest XML first. Only reads files; moves nothing.
   * A failure (e.g. the database is busy) is logged once per file and the file is tried again on the next pass; naming is a convenience and never stops the import.
   */
  private async nameCustomers(prio: string[] = []): Promise<void> {
    const name = this.deps.nameCustomer;
    if (!name) return;
    const now = this.deps.now();
    let files: { file: string; stem: string; size: number; sig: string }[] = [];
    try {
      for (const e of await readdir(this.dirs.inbox, { withFileTypes: true })) {
        if (!e.isFile() || parse(e.name).ext.toLowerCase() !== '.xml') continue;
        try { const st = await stat(join(this.dirs.inbox, e.name)); files.push({ file: e.name, stem: parse(e.name).name.toLowerCase(), size: st.size, sig: `${st.size}:${st.mtimeMs}` }); } catch { /* vanished */ }
      }
    } catch { return; }
    const present = new Set(files.map((f) => f.stem));
    for (const k of [...this.xmlSeen.keys()]) if (!present.has(k)) this.xmlSeen.delete(k);
    for (const k of [...this.named]) if (!present.has(k.split('|')[0]!)) this.named.delete(k);
    for (const k of [...this.nameFailed]) if (!present.has(k.split('|')[0]!)) this.nameFailed.delete(k);
    const rank = (stem: string): number => { const i = prio.indexOf(stem); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
    files = files.sort((a, b) => (rank(a.stem) !== rank(b.stem) ? (rank(a.stem) < rank(b.stem) ? -1 : 1) : a.size === b.size ? a.stem.localeCompare(b.stem) : a.size - b.size));
    for (const f of files) {
      const key = `${f.stem}|${f.sig}`;
      if (this.named.has(key)) continue;
      const prev = this.xmlSeen.get(f.stem);
      if (!prev || prev.sig !== f.sig) { this.xmlSeen.set(f.stem, { sig: f.sig, since: now }); continue; }
      if (now - prev.since < this.opts.stableMs) continue;
      try {
        const customer = await name.call(this.deps, join(this.dirs.inbox, f.file));
        this.named.add(key);
        if (customer) this.deps.log('info', `${f.file}: customer ${customer}`);
      } catch (e) {
        if (!this.nameFailed.has(key)) { this.nameFailed.add(key); this.deps.log('warn', `${f.file}: could not name the customer yet (${(e as Error).message})`); }
      }
    }
  }

  private async priorityList(): Promise<string[]> {
    try { return (await this.deps.priorities?.()) ?? []; } catch { return []; }   // a convenience: never stops the work
  }

  /** Pairs seen but not yet handled (still settling). Used by --once to know when to stop. */
  waiting(): number {
    let n = 0;
    for (const [stem, v] of this.seen) if (!(this.opts.dryRun && this.handledDry.has(`${stem}|${v.sig}`))) n++;
    return n + this.groups.size;
  }

  /** Poll until aborted. Errors in one pass never stop the loop. */
  async run(intervalMs: number, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try { await this.scanOnce(); } catch (e) { this.deps.log('error', `Scan failed: ${(e as Error).message}`); }
      await new Promise<void>((res) => {
        const t = setTimeout(res, intervalMs);
        signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
      });
    }
  }

  /** Reads the groups a previous run left in the collecting folder (each has a group.json), so their waits carry on. */
  private async loadGroups(): Promise<void> {
    const root = this.dirs.collecting!;
    for (const d of await readdir(root, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      try {
        const g = JSON.parse(await readFile(join(root, d.name, 'group.json'), 'utf8')) as GroupState;
        g.dir = join(root, d.name);
        for (const c of g.chunks) if (c.pdfBytes === undefined) c.pdfBytes = (await stat(join(g.dir, c.pdf)).catch(() => null))?.size;   // a group saved before sizes were kept
        this.groups.set(g.key, g);
        this.deps.log('info', `Job for ${g.label} was waiting for more chunks (${g.chunks.length} so far)`);
      } catch { this.deps.log('warn', `${d.name} in the collecting folder has no usable group.json; left alone`); }
    }
    await this.notifyGroups();
  }

  private async saveGroup(g: GroupState): Promise<void> {
    const { dir, ...rest } = g;
    await writeFile(join(dir, 'group.json'), `${JSON.stringify(rest, null, 2)}\n`, 'utf8');
  }

  private async notifyGroups(): Promise<void> {
    const ms = this.opts.collectMs ?? 5 * 60_000;
    const list: CollectingGroup[] = [...this.groups.values()].map((g) => ({ key: g.key, label: g.label, chunks: g.chunks.length, lastChunkAt: g.lastChunkAt, closesAt: Math.max(g.lastChunkAt + ms, g.notBefore ?? 0),
      pdfBytes: g.chunks.some((c) => c.pdfBytes !== undefined) ? g.chunks.reduce((n, c) => n + (c.pdfBytes ?? 0), 0) : null }));
    const sig = JSON.stringify(list);
    if (sig === this.groupNotified) return;
    try { await this.deps.collectingChanged?.(list); this.groupNotified = sig; } catch (e) { this.deps.log('warn', `Could not tell the Activity screen about waiting jobs: ${(e as Error).message}`); }
  }

  /**
   * A complete pair of a customer: moved into that customer's waiting job (made if there is none), and the wait starts again. 'alone' = it cannot be grouped, handle it as an ordinary pair.
   * The files are renamed into the collecting folder, which also checks the copy has finished.
   */
  private async stagePair(stem: string, xml: string, pdf: string): Promise<'staged' | 'alone' | 'skipped'> {
    let g: { key: string; label: string } | null;
    try { g = await this.deps.groupOf!(join(this.dirs.inbox, xml)); } catch (e) {
      this.notBefore.set(stem, this.deps.now() + this.opts.retryMs);
      this.deps.log('warn', `${xml}: could not tell which customer it is for yet (${(e as Error).message}); will retry in ${Math.round(this.opts.retryMs / 1000)}s`);
      return 'skipped';
    }
    if (!g) return 'alone';
    const key = g.key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'customer';
    const dir = join(this.dirs.collecting!, key);
    const group = this.groups.get(key) ?? { key, label: g.label, dir, chunks: [], lastChunkAt: 0 };
    if (group.chunks.some((c) => c.xml.toLowerCase() === xml.toLowerCase() || c.pdf.toLowerCase() === pdf.toLowerCase())) {
      this.deps.log('warn', `${xml}: a chunk with that name is already waiting for ${g.label}; left in the inbox`);
      this.notBefore.set(stem, this.deps.now() + this.opts.retryMs);
      return 'skipped';
    }
    // A first chunk is a new job: a Start now left over from an earlier job of this customer must not start it
    if (!this.groups.has(key)) await Promise.resolve(this.deps.startedNow?.([key])).catch(() => undefined);
    await mkdir(dir, { recursive: true });
    try { await rename(join(this.dirs.inbox, xml), join(dir, xml)); } catch (e) {
      this.deps.log('info', `${xml} not ready (${(e as NodeJS.ErrnoException).code ?? 'busy'})`); this.seen.delete(stem); return 'skipped';
    }
    try { await rename(join(this.dirs.inbox, pdf), join(dir, pdf)); } catch (e) {
      await rename(join(dir, xml), join(this.dirs.inbox, xml));
      this.deps.log('info', `${pdf} not ready (${(e as NodeJS.ErrnoException).code ?? 'busy'})`); this.seen.delete(stem); return 'skipped';
    }
    group.chunks.push({ xml, pdf, pdfBytes: (await stat(join(dir, pdf)).catch(() => null))?.size });
    group.lastChunkAt = this.deps.now();
    delete group.notBefore;
    this.groups.set(key, group);
    await this.saveGroup(group);
    this.seen.delete(stem);
    this.deps.log('info', `${xml}: chunk ${group.chunks.length} of the job for ${group.label}; the job is complete if nothing more arrives within ${Math.round((this.opts.collectMs ?? 5 * 60_000) / 1000)}s`);
    await this.notifyGroups();
    return 'staged';
  }

  /** Imports every group whose wait is over, one at a time. */
  private async closeDueGroups(): Promise<number> {
    const ms = this.opts.collectMs ?? 5 * 60_000;
    let n = 0;
    // A job a person pressed Start now on does not wait for the end of its wait (it still waits out a retry delay after a database problem)
    let forced = new Set<string>();
    if (this.groups.size > 0) { try { forced = new Set(await this.deps.startNow?.() ?? []); } catch (e) { this.deps.log('warn', `Could not read the Start now requests: ${(e as Error).message}`); } }
    for (const g of [...this.groups.values()]) {
      const now = this.deps.now();
      if (g.chunks.length === 0 || (!forced.has(g.key) && now - g.lastChunkAt < ms) || (g.notBefore ?? 0) > now) continue;
      if (forced.has(g.key)) this.deps.log('info', `Starting the job for ${g.label} now, as requested (${g.chunks.length} chunk${g.chunks.length === 1 ? '' : 's'})`);
      if (await this.closeGroup(g)) n++;
    }
    // Requests for jobs that have been started, or were closed in the meantime, are finished with
    const done = [...forced].filter((k) => !this.groups.has(k));
    if (done.length > 0) { try { await this.deps.startedNow?.(done); } catch (e) { this.deps.log('warn', `Could not clear the Start now requests: ${(e as Error).message}`); } }
    await this.notifyGroups();
    return n;
  }

  /** Claims the group's files (renaming them into processing/), imports the job and files all of it together: a problem in any chunk fails the whole job. */
  private async closeGroup(g: GroupState): Promise<boolean> {
    const names = g.chunks.flatMap((c) => [c.xml, c.pdf]);
    for (const n of names) if (await exists(join(this.dirs.processing, n))) { this.deps.log('warn', `${n}: name clash in processing/, skipping the job for ${g.label}`); g.notBefore = this.deps.now() + this.opts.retryMs; return false; }
    const claimed: string[] = [];
    for (const n of names) {
      try { await rename(join(g.dir, n), join(this.dirs.processing, n)); claimed.push(n); } catch (e) {
        for (const c of claimed.reverse()) await rename(join(this.dirs.processing, c), join(g.dir, c)).catch(() => undefined);
        g.notBefore = this.deps.now() + this.opts.retryMs;
        this.deps.log('info', `${n} not ready (${(e as NodeJS.ErrnoException).code ?? 'busy'}); the job for ${g.label} will be tried again`);
        return false;
      }
    }
    const first = g.chunks[0]!;
    this.deps.log('info', `Processing the job for ${g.label}: ${g.chunks.length} chunk${g.chunks.length === 1 ? '' : 's'}`);
    let outcome: Outcome;
    try {
      outcome = await this.deps.processGroup!({ key: g.key, label: g.label, chunks: g.chunks.map((c) => ({ xmlPath: join(this.dirs.processing, c.xml), pdfPath: join(this.dirs.processing, c.pdf) })) });
    } catch (e) { outcome = { kind: 'failed', summary: {}, message: `Unexpected error: ${(e as Error).stack ?? (e as Error).message}` }; }
    if (outcome.kind === 'retry') {
      for (const n of names) await rename(join(this.dirs.processing, n), join(g.dir, n));
      g.notBefore = this.deps.now() + this.opts.retryMs;
      this.deps.log('warn', `${g.label}: ${outcome.message}; will retry in ${Math.round(this.opts.retryMs / 1000)}s`);
      return true;
    }
    const dest = outcome.kind === 'processed' ? this.dirs.processed : outcome.kind === 'duplicate' ? this.dirs.duplicates : this.dirs.failed;
    const firstFinal = await this.freeName(dest, first.xml);
    const prefix = basename(firstFinal).slice(0, basename(firstFinal).length - first.xml.length);
    for (const n of names) await rename(join(this.dirs.processing, n), join(dest, `${prefix}${n}`));
    await writeFile(join(dest, `${prefix}${parse(first.xml).name}.${outcome.kind === 'failed' ? 'error.txt' : 'result.json'}`), outcome.kind === 'failed'
      ? `${outcome.message}\n\n${JSON.stringify(outcome.summary, null, 2)}\n`
      : `${JSON.stringify(outcome.summary, null, 2)}\n`, 'utf8');
    // The chunks of a job that has several, so a failed job can be put back whole (Activity, Retry)
    if (g.chunks.length > 1) await writeFile(join(dest, `${prefix}${parse(first.xml).name}.chunks.json`), `${JSON.stringify({ chunks: g.chunks.map(({ xml, pdf }) => ({ xml, pdf })) }, null, 2)}\n`, 'utf8');
    this.deps.log(outcome.kind === 'failed' ? 'error' : 'info', `${first.xml}: ${outcome.kind}${outcome.kind === 'failed' ? ` - ${outcome.message.split('\n')[0]}` : ''}`);
    this.groups.delete(g.key);
    await rm(g.dir, { recursive: true, force: true });
    return true;
  }

  private noteOrphan(stem: string, file: string, now: number): void {
    const prev = this.orphanSince.get(stem);
    if (prev === undefined) { this.orphanSince.set(stem, now); return; }
    const last = this.orphanLogged.get(stem) ?? 0;
    if (now - prev >= this.opts.orphanWarnMs && now - last >= this.opts.orphanWarnMs) {
      this.orphanLogged.set(stem, now);
      this.deps.log('warn', `${file} has no matching ${file.toLowerCase().endsWith('.xml') ? 'PDF' : 'XML'}; waiting`);
    }
  }

  private async runSafely(xmlPath: string, pdfPath: string): Promise<Outcome> {
    try { return await this.deps.process(xmlPath, pdfPath); } catch (e) {
      return { kind: 'failed', summary: {}, message: `Unexpected error: ${(e as Error).stack ?? (e as Error).message}` };
    }
  }

  private async runXmlOnlySafely(xmlPath: string): Promise<Outcome> {
    try { return await this.deps.processXmlOnly!(xmlPath); } catch (e) {
      return { kind: 'failed', summary: {}, message: `Unexpected error: ${(e as Error).stack ?? (e as Error).message}` };
    }
  }

  /** A file on its own: an XML (imported without its PDF) or a PDF (attached to a job that is waiting for it). */
  private async handleSingle(stem: string, name: string, kind: 'xml' | 'pdf'): Promise<boolean> {
    const claimed = join(this.dirs.processing, name);
    if (await exists(claimed)) { this.deps.log('warn', `${name}: name clash in processing/, skipping`); return false; }
    try { await rename(join(this.dirs.inbox, name), claimed); } catch (e) {
      this.deps.log('info', `${name} not ready (${(e as NodeJS.ErrnoException).code ?? 'busy'})`); this.seen.delete(stem); return false;
    }
    this.deps.log('info', kind === 'xml' ? `Processing ${name} (no PDF yet)` : `Checking ${name} against the job waiting for it`);
    let outcome: Outcome | { kind: 'unmatched' };
    try { outcome = kind === 'xml' ? await this.deps.processXmlOnly!(claimed) : await this.deps.attachPdf!(claimed); } catch (e) {
      outcome = { kind: 'failed', summary: {}, message: `Unexpected error: ${(e as Error).stack ?? (e as Error).message}` };
    }
    this.seen.delete(stem);
    if (outcome.kind === 'retry' || outcome.kind === 'unmatched') {
      await rename(claimed, await this.freeName(this.dirs.inbox, name));
      (outcome.kind === 'retry' ? this.notBefore : this.unmatchedUntil).set(stem, this.deps.now() + this.opts.retryMs);
      if (outcome.kind === 'retry') this.deps.log('warn', `${name}: ${outcome.message}; will retry in ${Math.round(this.opts.retryMs / 1000)}s`);
      else this.noteOrphan(stem, name, this.deps.now());
      return outcome.kind === 'retry';
    }
    const dest = outcome.kind === 'processed' ? this.dirs.processed : outcome.kind === 'duplicate' ? this.dirs.duplicates : this.dirs.failed;
    const final = await this.freeName(dest, name);
    await rename(claimed, final);
    const prefix = basename(final).slice(0, basename(final).length - name.length);
    const label = kind === 'pdf' ? 'pdf' : '';
    const note = join(dest, `${prefix}${parse(name).name}${label ? '.pdf' : ''}.${outcome.kind === 'failed' ? 'error.txt' : 'result.json'}`);
    await writeFile(note, outcome.kind === 'failed'
      ? `${outcome.message}\n\n${JSON.stringify(outcome.summary, null, 2)}\n`
      : `${JSON.stringify(outcome.summary, null, 2)}\n`, 'utf8');
    this.deps.log(outcome.kind === 'failed' ? 'error' : 'info', `${name}: ${outcome.kind}${outcome.kind === 'failed' ? ` - ${outcome.message.split('\n')[0]}` : ''}`);
    return true;
  }

  private async handlePair(stem: string, xml: string, pdf: string): Promise<boolean> {
    // Claim by renaming into processing/. A rename fails while another program still holds the file open (Windows),
    // which doubles as a "copy finished" check.
    const claimedXml = join(this.dirs.processing, xml);
    const claimedPdf = join(this.dirs.processing, pdf);
    if (await exists(claimedXml) || await exists(claimedPdf)) { this.deps.log('warn', `${xml}: name clash in processing/, skipping`); return false; }
    try {
      await rename(join(this.dirs.inbox, xml), claimedXml);
    } catch (e) { this.deps.log('info', `${xml} not ready (${(e as NodeJS.ErrnoException).code ?? 'busy'})`); this.seen.delete(stem); return false; }
    try {
      await rename(join(this.dirs.inbox, pdf), claimedPdf);
    } catch (e) {
      await rename(claimedXml, join(this.dirs.inbox, xml));
      this.deps.log('info', `${pdf} not ready (${(e as NodeJS.ErrnoException).code ?? 'busy'})`);
      this.seen.delete(stem);
      return false;
    }

    this.deps.log('info', `Processing ${xml}`);
    const outcome = await this.runSafely(claimedXml, claimedPdf);

    if (outcome.kind === 'retry') {
      await rename(claimedXml, await this.freeName(this.dirs.inbox, xml));
      await rename(claimedPdf, await this.freeName(this.dirs.inbox, pdf));
      this.notBefore.set(stem, this.deps.now() + this.opts.retryMs);
      this.seen.delete(stem);
      this.deps.log('warn', `${xml}: ${outcome.message}; will retry in ${Math.round(this.opts.retryMs / 1000)}s`);
      return true;
    }
    const dest = outcome.kind === 'processed' ? this.dirs.processed : outcome.kind === 'duplicate' ? this.dirs.duplicates : this.dirs.failed;
    const finalXml = await this.freeName(dest, xml);
    // keep the pair's names aligned when a clash forced a timestamp prefix
    const finalName = basename(finalXml);
    const prefix = finalName.slice(0, finalName.length - xml.length);
    await rename(claimedXml, finalXml);
    await rename(claimedPdf, join(dest, `${prefix}${pdf}`));
    const note = join(dest, `${prefix}${parse(xml).name}.${outcome.kind === 'failed' ? 'error.txt' : 'result.json'}`);
    await writeFile(note, outcome.kind === 'failed'
      ? `${outcome.message}\n\n${JSON.stringify(outcome.summary, null, 2)}\n`
      : `${JSON.stringify(outcome.summary, null, 2)}\n`, 'utf8');
    this.deps.log(outcome.kind === 'failed' ? 'error' : 'info', `${xml}: ${outcome.kind}${outcome.kind === 'failed' ? ` - ${outcome.message.split('\n')[0]}` : ''}`);
    this.seen.delete(stem);
    return true;
  }

  /** A path in dir for file name `name` that does not exist yet (adds a timestamp prefix on clash). */
  private async freeName(dir: string, name: string): Promise<string> {
    let p = join(dir, name);
    if (!(await exists(p))) return p;
    const t = new Date(this.deps.now()).toISOString().replace(/[-:T]/g, '').slice(0, 14);
    for (let i = 0; ; i++) {
      p = join(dir, `${t}${i ? `-${i}` : ''}_${name}`);
      if (!(await exists(p))) return p;
    }
  }
}
