import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGuidOf, ingestSources, type IngestSource } from '../src/ingest.js';
import { InMemoryRepository } from '../src/repository.js';
import { fixtureReference } from '../src/fixtureReference.js';
import { FolderWatcher, type CollectingGroup, type GroupFiles, type Outcome, type WatcherDirs } from '../src/watcher/folderWatcher.js';
import { makeCustomerGrouper, makeGroupProcessor } from '../src/watcher/processor.js';
import { loadConfig } from '../src/watcher/config.js';
import { buildXml, FakePdf, type PackSpec } from './helpers.js';
import type { PdfInspector } from '../src/pdf.js';

const G = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (first: string, surname: string, extra: Partial<PackSpec> = {}): PackSpec => ({ first, surname, lines: [`${first} ${surname}`, '1 High Street', 'Town', 'AB1 2CD'], ...extra });

/** A PDF inspector that gives each file its own page count. */
class PdfByName implements PdfInspector {
  constructor(private readonly pages: Record<string, number>) {}
  async pageCount(p: string): Promise<number> { return this.pages[p]!; }
  async pageText(): Promise<string> { return ''; }
  async pageInk(p: string) { return Array<'mono'>(this.pages[p]!).fill('mono'); }
}

describe('ingesting a job supplied as chunks', () => {
  const chunkSrc = (i: number, specs: PackSpec[], over: Partial<NonNullable<IngestSource['chunk']>> = {}): { src: IngestSource; pages: number } => {
    const { xml, pages } = buildXml(specs);
    return { pages, src: { xml, xmlName: `c${i}.xml`, pdfPath: `c${i}.pdf`, chunk: { name: `c${i}`, ...over } } };
  };
  const go = async (srcs: IngestSource[], pages: Record<string, number>, repo = new InMemoryRepository(), opts: { allowLargeChunks?: boolean } = {}) =>
    ({ repo, r: await ingestSources(srcs, 'c1.xml', { ref: fixtureReference(), pdf: new PdfByName(pages), repo }, opts) });

  it('makes one job from all the chunks, and a recipient in two chunks gets one envelope', async () => {
    const a = chunkSrc(1, [person('A', 'Smith'), person('B', 'Jones')]);
    const b = chunkSrc(2, [person('A', 'Smith'), person('C', 'Brown')]);
    const { r, repo } = await go([a.src, b.src], { 'c1.pdf': a.pages, 'c2.pdf': b.pages });
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.persisted).toBe(true);
    expect(repo.jobs).toHaveLength(1);
    expect(r.packs).toHaveLength(4);
    expect(r.mailpieces).toHaveLength(3);
    expect(r.mailpieces.find((m) => m.packs.length === 2)!.packs.map((p) => p.chunk!.name).sort()).toEqual(['c1', 'c2']);
    expect(r.chunks!.map((c) => [c.number, c.name, c.pageOffset, c.pages, c.packCount])).toEqual([[1, 'c1', 0, 4, 2], [2, 'c2', 4, 4, 2]]);
    expect(r.pdfPages).toBe(8);
    expect(r.xmlName).toBe('c1.xml');
    expect(r.packs.every((p) => p.ink)).toBe(true);
  });
  it('keeps each pack\'s own page numbers within its chunk', async () => {
    const a = chunkSrc(1, [person('A', 'Smith')]), b = chunkSrc(2, [person('B', 'Jones')]);
    const { r } = await go([a.src, b.src], { 'c1.pdf': a.pages, 'c2.pdf': b.pages });
    expect(r.packs.map((p) => [p.chunk!.number, p.parsed.startPage, p.parsed.endPage])).toEqual([[1, 1, 2], [2, 1, 2]]);
  });
  it('the chunks are numbered in the order given', async () => {
    const a = chunkSrc(1, [person('A', 'Smith')]), b = chunkSrc(2, [person('B', 'Jones')]);
    const { r } = await go([b.src, a.src], { 'c1.pdf': a.pages, 'c2.pdf': b.pages });
    expect(r.chunks!.map((c) => [c.number, c.name])).toEqual([[1, 'c2'], [2, 'c1']]);
  });
  it('fails the job when a chunk has more than 500 packs, naming the chunk', async () => {
    const specs = Array.from({ length: 501 }, (_, i) => person(`P${i}`, `S${i}`));
    const a = chunkSrc(1, specs);
    const { r } = await go([a.src], { 'c1.pdf': a.pages });
    expect(r.persisted).toBe(false);
    expect(r.issues.some((i) => /Chunk "c1".*501 packs.*at most 500/.test(i.message))).toBe(true);
  });
  it('takes a chunk of more than 500 packs when the Settings switch allows it', async () => {
    const specs = Array.from({ length: 501 }, (_, i) => person(`P${i}`, `S${i}`));
    const a = chunkSrc(1, specs);
    const { r } = await go([a.src], { 'c1.pdf': a.pages }, new InMemoryRepository(), { allowLargeChunks: true });
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.persisted).toBe(true);
  });
  it('the group processor asks for the switch for every job, so it can be turned on and off without a restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'intellidoc-large-'));
    try {
      const big = buildXml(Array.from({ length: 501 }, (_, i) => person(`P${i}`, `S${i}`))), small = buildXml([person('Z', 'Zed')]);
      await writeFile(join(dir, 'c1.xml'), big.xml); await writeFile(join(dir, 'c2.xml'), small.xml);
      const files: GroupFiles = { key: 'k', label: 'Customer', chunks: [1, 2].map((i) => ({ xmlPath: join(dir, `c${i}.xml`), pdfPath: join(dir, `c${i}.pdf`) })) };
      const pdfs = { [join(dir, 'c1.pdf')]: big.pages, [join(dir, 'c2.pdf')]: small.pages };
      let allowed = false; let asked = 0;
      const run = (repo: InMemoryRepository) => makeGroupProcessor({ loadReference: async () => fixtureReference(), repo, pdf: new PdfByName(pdfs), allowLargeChunks: async () => { asked++; return allowed; } })(files);
      expect((await run(new InMemoryRepository())).kind).toBe('failed');
      allowed = true;
      const on = new InMemoryRepository();
      expect((await run(on)).kind).toBe('processed'); expect(on.jobs).toHaveLength(1);
      expect(asked).toBe(2);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('gives a chunk the same GUID whenever it holds the same packs, so a chunk sent twice is refused', async () => {
    expect(chunkGuidOf(['B', 'a'])).toBe(chunkGuidOf(['A', 'b']));
    expect(chunkGuidOf(['a'])).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(chunkGuidOf(['a'])).not.toBe(chunkGuidOf(['b']));
  });
  it('a second chunk holding the same packs as an earlier one fails the job', async () => {
    const a = chunkSrc(1, [person('A', 'Smith', { guid: G(950) })]), b = chunkSrc(2, [person('A', 'Smith', { guid: G(950) })]);
    const { r } = await go([a.src, b.src], { 'c1.pdf': a.pages, 'c2.pdf': b.pages });
    expect(r.persisted).toBe(false);
    expect(r.issues.some((i) => /same packs as another chunk/.test(i.message))).toBe(true);
  });
  it('fails the job when page ranges in a chunk leave a gap, naming the chunk', async () => {
    const a = chunkSrc(1, [person('A', 'Smith'), person('B', 'Jones')]);
    const src = { ...a.src, xml: a.src.xml.replace('StartPage="3"', 'StartPage="4"') };
    const { r } = await go([src], { 'c1.pdf': a.pages });
    expect(r.persisted).toBe(false);
    expect(r.issues.some((i) => /Chunk "c1".*expected 3/.test(i.message))).toBe(true);
  });
  it('fails the job when a chunk that has been imported before is sent again', async () => {
    const repo = new InMemoryRepository();
    const a = chunkSrc(1, [person('A', 'Smith', { guid: G(960) })]);
    const b = chunkSrc(2, [person('B', 'Jones', { guid: G(961) })]);
    expect((await go([a.src, b.src], { 'c1.pdf': a.pages, 'c2.pdf': b.pages }, repo)).r.persisted).toBe(true);
    const c = chunkSrc(3, [person('C', 'Other', { guid: G(962) })]);
    const again = chunkSrc(1, [person('A', 'Smith', { guid: G(960) })]);
    const { r } = await go([again.src, c.src], { 'c1.pdf': again.pages, 'c3.pdf': c.pages }, repo);
    expect(r.persisted).toBe(false);
    expect(r.issues.some((i) => /was imported before/.test(i.message))).toBe(true);
    expect(repo.jobs).toHaveLength(1);
  });
  it('fails the job when a pack that has been imported before turns up in a new chunk', async () => {
    const repo = new InMemoryRepository();
    const a = chunkSrc(1, [person('A', 'Smith', { guid: G(900) })]);
    await go([a.src], { 'c1.pdf': a.pages }, repo);
    const b = chunkSrc(2, [person('A', 'Smith', { guid: G(900) })]);
    const { r } = await go([b.src], { 'c2.pdf': b.pages }, repo);
    expect(r.persisted).toBe(false);
    expect(r.issues.some((i) => /imported before/.test(i.message))).toBe(true);
  });
  it('fails the job when the same pack is in two chunks', async () => {
    const a = chunkSrc(1, [person('A', 'Smith', { guid: G(901) })]), b = chunkSrc(2, [person('B', 'Jones', { guid: G(901) })]);
    const { r } = await go([a.src, b.src], { 'c1.pdf': a.pages, 'c2.pdf': b.pages });
    expect(r.persisted).toBe(false);
    expect(r.issues.some((i) => /more than once in the job/.test(i.message))).toBe(true);
  });
  it('a job with one PDF behaves as before: no chunks, and a repeated pack is skipped, not an error', async () => {
    const repo = new InMemoryRepository();
    const { xml, pages } = buildXml([person('A', 'Smith', { guid: G(902) })]);
    const deps = { ref: fixtureReference(), pdf: new FakePdf(pages), repo };
    expect((await ingestSources([{ xml, xmlName: 'x.xml', pdfPath: 'x.pdf' }], 'x.xml', deps)).chunks).toBeUndefined();
    const again = await ingestSources([{ xml, xmlName: 'y.xml', pdfPath: 'y.pdf' }], 'y.xml', deps);
    expect(again.duplicates).toEqual([G(902)]);
    expect(again.issues.filter((i) => i.severity === 'error')).toEqual([]);
  });
  it('the group processor imports one pair as an ordinary job and several as one job; a bad chunk fails them all', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'intellidoc-chunk-'));
    try {
      const a = buildXml([person('A', 'Smith')]), b = buildXml([person('A', 'Smith'), person('B', 'Jones')]);
      await writeFile(join(dir, 'c1.xml'), a.xml); await writeFile(join(dir, 'c2.xml'), b.xml);
      const files = (n: number): GroupFiles => ({ key: 'k', label: 'Customer', chunks: [1, 2].slice(0, n).map((i) => ({ xmlPath: join(dir, `c${i}.xml`), pdfPath: join(dir, `c${i}.pdf`) })) });
      const pdfs = { [join(dir, 'c1.pdf')]: a.pages, [join(dir, 'c2.pdf')]: b.pages };
      const one = new InMemoryRepository();
      const r1 = await makeGroupProcessor({ loadReference: async () => fixtureReference(), repo: one, pdf: new PdfByName(pdfs) })(files(1));
      expect(r1.kind).toBe('processed'); expect((r1 as { summary: { chunks?: unknown } }).summary.chunks).toBeUndefined();
      const two = new InMemoryRepository();
      const r2 = await makeGroupProcessor({ loadReference: async () => fixtureReference(), repo: two, pdf: new PdfByName(pdfs) })(files(2));
      expect(r2.kind).toBe('processed'); expect(two.jobs).toHaveLength(1);
      expect((r2 as { summary: { chunks: unknown[] } }).summary.chunks).toHaveLength(2);
      await writeFile(join(dir, 'c2.xml'), b.xml.replace('StartPage="3"', 'StartPage="4"'));
      const three = new InMemoryRepository();
      const bad = await makeGroupProcessor({ loadReference: async () => fixtureReference(), repo: three, pdf: new PdfByName(pdfs) })(files(2));
      expect(bad.kind).toBe('failed'); expect('message' in bad && bad.message).toMatch(/Chunk "c2"/);
      expect(three.jobs).toHaveLength(0);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('the customer grouper keys a file by its one customer, and gives null for an unknown account or two customers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'intellidoc-group-'));
    try {
      const x = buildXml([person('A', 'Smith')]).xml;
      await writeFile(join(dir, 'x.xml'), x);
      const owner = /OwnerAccount="([^"]*)"/.exec(x)![1]!;
      expect(await makeCustomerGrouper(async () => new Map([[owner, 'Acme Ltd']]))(join(dir, 'x.xml'))).toEqual({ key: 'Acme Ltd', label: 'Acme Ltd' });
      expect(await makeCustomerGrouper(async () => new Map())(join(dir, 'x.xml'))).toBeNull();
      await writeFile(join(dir, 'bad.xml'), 'not xml');
      expect(await makeCustomerGrouper(async () => new Map([[owner, 'Acme Ltd']]))(join(dir, 'bad.xml'))).toBeNull();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

describe('configuration', () => {
  it('a customer\'s job waits 5 minutes for another chunk by default', () => {
    expect(loadConfig({ INTELLIDOC_DB: 'x' }, []).chunkWindowMinutes).toBe(5);
    expect(loadConfig({ INTELLIDOC_DB: 'x', CHUNK_WINDOW_MINUTES: '2' }, []).chunkWindowMinutes).toBe(2);
  });
});

describe('FolderWatcher: chunks of one customer arriving within the wait are one job', () => {
  let root: string; let dirs: WatcherDirs; let t: number; let logs: string[]; let groups: GroupFiles[]; let shown: CollectingGroup[][]; let pairs: string[]; let next: Outcome; let who: Record<string, string | null>; let forcedKeys: string[]; let cleared: string[][];
  const ls = async (d: string): Promise<string[]> => (await readdir(d)).sort();
  const put = async (name: string, content = 'x'): Promise<void> => { await writeFile(join(dirs.inbox, name), content); await utimes(join(dirs.inbox, name), 1000, 1000); };
  const WAIT = 300_000;
  const mk = (dryRun = false): FolderWatcher => new FolderWatcher(dirs, {
    process: async (x) => { pairs.push(x); return { kind: 'processed', summary: {} }; },
    groupOf: async (x) => { const stem = x.split(/[\\/]/).pop()!.replace(/\.xml$/i, ''); const c = stem in who ? who[stem] : 'Acme'; return c === null || c === undefined ? null : { key: c, label: c }; },
    processGroup: async (g) => { groups.push(g); return next; },
    collectingChanged: async (l) => { shown.push(l); },
    startNow: async () => [...forcedKeys], startedNow: async (k) => { cleared.push(k); forcedKeys = forcedKeys.filter((x) => !k.includes(x)); },
    log: (l, m) => { logs.push(`${l}:${m}`); }, now: () => t,
  }, { stableMs: 10_000, retryMs: 60_000, orphanWarnMs: 120_000, collectMs: WAIT, dryRun });
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'intellidoc-groupwatch-'));
    dirs = { inbox: join(root, 'inbox'), processing: join(root, 'processing'), processed: join(root, 'processed'), duplicates: join(root, 'duplicates'), failed: join(root, 'failed'), collecting: join(root, 'collecting') };
    t = Date.now(); logs = []; groups = []; shown = []; pairs = []; who = {}; forcedKeys = []; cleared = []; next = { kind: 'processed', summary: { ok: 1 } };
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });
  /** One pass to see the files, one 11 s later to find them stable and take them. */
  const settle = async (w: FolderWatcher): Promise<number> => { await w.scanOnce(); t += 11_000; return w.scanOnce(); };

  it('holds a pair for the wait, then imports it as a one-chunk job', async () => {
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf');
    expect(await settle(w)).toBe(1);                         // taken into the waiting job
    expect(groups).toHaveLength(0);
    expect(await ls(dirs.inbox)).toEqual([]);
    expect(await ls(join(dirs.collecting!, 'acme'))).toEqual(['a.pdf', 'a.xml', 'group.json']);
    expect(shown.at(-1)).toEqual([{ key: 'acme', label: 'Acme', chunks: 1, lastChunkAt: t - 0, closesAt: expect.any(Number), pdfBytes: 1 }].map((x) => ({ ...x, lastChunkAt: expect.any(Number) })));
    t += WAIT - 2_000; await w.scanOnce(); expect(groups).toHaveLength(0);   // not yet
    t += 3_000; expect(await w.scanOnce()).toBe(1);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.chunks.map((c) => c.xmlPath)).toEqual([join(dirs.processing, 'a.xml')]);
    expect(await ls(dirs.processed)).toEqual(['a.pdf', 'a.result.json', 'a.xml']);
    expect(shown.at(-1)).toEqual([]);
  });
  it('each chunk that arrives restarts the wait, and all of them are imported together in arrival order', async () => {
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf'); await settle(w);
    t += 4 * 60_000;
    await put('b.xml'); await put('b.pdf'); await settle(w);       // 4 min after the first: the wait starts again
    t += 4 * 60_000; await w.scanOnce();
    expect(groups).toHaveLength(0);                                  // 8 min since the first, 4 since the second
    await put('c.xml'); await put('c.pdf'); await settle(w);
    t += WAIT + 1_000; await w.scanOnce();
    expect(groups).toHaveLength(1);
    expect(groups[0]!.chunks.map((c) => c.xmlPath.split(/[\\/]/).pop())).toEqual(['a.xml', 'b.xml', 'c.xml']);
    expect(await ls(dirs.processed)).toEqual(['a.chunks.json', 'a.pdf', 'a.result.json', 'a.xml', 'b.pdf', 'b.xml', 'c.pdf', 'c.xml']);
    expect(await ls(dirs.collecting!)).toEqual([]);
  });
  it('different customers wait and are imported separately', async () => {
    who = { a: 'Acme', b: 'Beta' };
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf'); await put('b.xml'); await put('b.pdf'); await settle(w);
    expect(shown.at(-1)!.map((g) => g.label).sort()).toEqual(['Acme', 'Beta']);
    t += WAIT + 1_000; await w.scanOnce();
    expect(groups.map((g) => g.label).sort()).toEqual(['Acme', 'Beta']);
    expect(groups.every((g) => g.chunks.length === 1)).toBe(true);
  });
  it('a file that cannot be grouped is handled as an ordinary pair straight away', async () => {
    who = { odd: null };
    const w = mk(); await w.init();
    await put('odd.xml'); await put('odd.pdf'); await settle(w);
    expect(pairs.map((p) => p.split(/[\\/]/).pop())).toEqual(['odd.xml']);
    expect(await ls(dirs.processed)).toEqual(['odd.pdf', 'odd.result.json', 'odd.xml']);
  });
  it('a failed job puts every chunk in the failed folder with the reason', async () => {
    next = { kind: 'failed', summary: {}, message: '1 error(s): Chunk "b" is wrong' };
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf'); await put('b.xml'); await put('b.pdf'); await settle(w);
    t += WAIT + 1_000; await w.scanOnce();
    expect(await ls(dirs.failed)).toEqual(['a.chunks.json', 'a.error.txt', 'a.pdf', 'a.xml', 'b.pdf', 'b.xml']);
    expect(JSON.parse(await readFile(join(dirs.failed, 'a.chunks.json'), 'utf8')).chunks).toEqual([{ xml: 'a.xml', pdf: 'a.pdf' }, { xml: 'b.xml', pdf: 'b.pdf' }]);
    expect(await readFile(join(dirs.failed, 'a.error.txt'), 'utf8')).toContain('Chunk "b" is wrong');
  });
  it('keeps the chunks and tries again later when the database is unavailable', async () => {
    next = { kind: 'retry', message: 'Database not available' };
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf'); await settle(w);
    t += WAIT + 1_000; await w.scanOnce();
    expect(groups).toHaveLength(1);
    expect(await ls(join(dirs.collecting!, 'acme'))).toEqual(['a.pdf', 'a.xml', 'group.json']);
    t += 30_000; await w.scanOnce(); expect(groups).toHaveLength(1);          // not before the retry time
    next = { kind: 'processed', summary: {} };
    t += 31_000; await w.scanOnce();
    expect(groups).toHaveLength(2);
    expect(await ls(dirs.processed)).toContain('a.xml');
  });
  it('reports the total size of the PDFs received so far, and keeps it across a restart', async () => {
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf', 'x'.repeat(1000)); await settle(w);
    expect(shown.at(-1)![0]!.pdfBytes).toBe(1000);
    await put('b.xml'); await put('b.pdf', 'x'.repeat(250)); await settle(w);
    expect(shown.at(-1)![0]!.pdfBytes).toBe(1250);
    const w2 = mk(); await w2.init();
    expect(shown.at(-1)![0]!.pdfBytes).toBe(1250);
  });
  it('measures the PDFs of a group saved before sizes were kept', async () => {
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf', 'x'.repeat(500)); await settle(w);
    const f = join(dirs.collecting!, 'acme', 'group.json'); const g = JSON.parse(await readFile(f, 'utf8'));
    for (const c of g.chunks) delete c.pdfBytes;
    await writeFile(f, JSON.stringify(g));
    const w2 = mk(); await w2.init();
    expect(shown.at(-1)![0]!.pdfBytes).toBe(500);
  });
  describe('Start now', () => {
    it('imports a waiting job at once, with every chunk received so far, and clears the request', async () => {
      const w = mk(); await w.init();
      await put('a.xml'); await put('a.pdf'); await put('b.xml'); await put('b.pdf'); await settle(w);
      t += 30_000; await w.scanOnce(); expect(groups).toHaveLength(0);          // 30 s into a 5 minute wait
      forcedKeys = ['acme'];
      expect(await w.scanOnce()).toBe(1);
      expect(groups).toHaveLength(1);
      expect(groups[0]!.chunks.map((c) => c.xmlPath.split(/[\\/]/).pop())).toEqual(['a.xml', 'b.xml']);
      expect(await ls(dirs.processed)).toEqual(['a.chunks.json', 'a.pdf', 'a.result.json', 'a.xml', 'b.pdf', 'b.xml']);
      expect(logs.some((l) => /Starting the job for Acme now, as requested \(2 chunks\)/.test(l))).toBe(true);
      expect(forcedKeys).toEqual([]);                                             // cleared
      expect(shown.at(-1)).toEqual([]);
    });
    it('leaves other customers\' jobs waiting', async () => {
      who = { a: 'Acme', b: 'Beta' };
      const w = mk(); await w.init();
      await put('a.xml'); await put('a.pdf'); await put('b.xml'); await put('b.pdf'); await settle(w);
      forcedKeys = ['beta']; await w.scanOnce();
      expect(groups.map((g) => g.label)).toEqual(['Beta']);
      expect(w.waiting()).toBe(1);
    });
    it('still waits out the retry delay after a database problem, and keeps the request until the job is started', async () => {
      next = { kind: 'retry', message: 'Database not available' };
      const w = mk(); await w.init();
      await put('a.xml'); await put('a.pdf'); await settle(w);
      forcedKeys = ['acme']; await w.scanOnce();
      expect(groups).toHaveLength(1); expect(forcedKeys).toEqual(['acme']);       // tried, put back, request kept
      t += 30_000; await w.scanOnce(); expect(groups).toHaveLength(1);            // not before the retry time
      next = { kind: 'processed', summary: {} };
      t += 31_000; await w.scanOnce();
      expect(groups).toHaveLength(2); expect(forcedKeys).toEqual([]);
    });
    it('clears a request for a job that is no longer waiting, and ignores it', async () => {
      const w = mk(); await w.init();
      await put('a.xml'); await put('a.pdf'); await settle(w);
      forcedKeys = ['gone']; await w.scanOnce();
      expect(groups).toHaveLength(0); expect(forcedKeys).toEqual([]);
    });
    it('does not let a request left over from an earlier job start the next one', async () => {
      const w = mk(); await w.init();
      forcedKeys = ['acme'];                                                      // stale: nothing is waiting for Acme
      await put('a.xml'); await put('a.pdf'); await settle(w);
      expect(forcedKeys).toEqual([]);
      await w.scanOnce(); expect(groups).toHaveLength(0);                         // the new job waits as usual
    });
    it('does not ask for requests while nothing is waiting', async () => {
      let asked = 0;
      const w = new FolderWatcher(dirs, { process: async () => ({ kind: 'processed', summary: {} }), groupOf: async () => null, processGroup: async () => next, startNow: async () => { asked++; return []; }, log: () => undefined, now: () => t },
        { stableMs: 10_000, retryMs: 60_000, orphanWarnMs: 120_000, collectMs: WAIT });
      await w.init(); await w.scanOnce(); await w.scanOnce();
      expect(asked).toBe(0);
    });
  });
  it('a restart carries on with the waiting job and its wait', async () => {
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf'); await settle(w);
    t += 2 * 60_000;
    const w2 = mk(); await w2.init();
    expect(w2.waiting()).toBe(1);
    t += 2 * 60_000; await w2.scanOnce(); expect(groups).toHaveLength(0);      // 4 min since the chunk arrived
    t += 61_000; await w2.scanOnce(); expect(groups).toHaveLength(1);
  });
  it('a chunk with the name of one already waiting stays in the inbox', async () => {
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf'); await settle(w);
    await put('a.xml'); await put('a.pdf'); await settle(w);
    expect(await ls(dirs.inbox)).toEqual(['a.pdf', 'a.xml']);
    expect(logs.some((l) => /already waiting/.test(l))).toBe(true);
  });
  it('without a collecting folder nothing is held: pairs are imported at once as before', async () => {
    delete dirs.collecting;
    const w = mk(); await w.init();
    await put('a.xml'); await put('a.pdf'); await settle(w);
    expect(pairs).toHaveLength(1);
  });
  it('a dry run imports in place and holds nothing', async () => {
    const w = mk(true); await w.init();
    await put('a.xml'); await put('a.pdf'); await settle(w);
    expect(pairs).toHaveLength(1); expect(groups).toHaveLength(0);
    expect(await ls(dirs.inbox)).toEqual(['a.pdf', 'a.xml']);
  });
});
