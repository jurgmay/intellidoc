import type { Progress } from './activity.js';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { parseHpodV6 } from './parser.js';
import { normaliseAddress } from './address.js';
import { comparePacks } from './packOrder.js';
import { exclusionFor, groupPacks, isSpecificEnvelope, matchKey } from './matching.js';
import { parseEnvelopeText } from './envelopeText.js';
import { choosePhysical, PhysicalError, resolveReference } from './physical.js';
import { batchKey, buildBatches, routeFor } from './batching.js';
import type { PdfInspector } from './pdf.js';
import { inkPerRange, type PageInk } from './pdfInk.js';
import type { Repository } from './repository.js';
import { sequenceFor, type ReferenceData, type AccountConfig } from './reference.js';
import type { InkCounts } from './pdfInk.js';
import type { IngestChunk, IngestIssue, IngestPack, IngestResult, Mailpiece, ParsedPack } from './types.js';

export interface IngestOptions { checkPostcodes?: boolean; progress?: Progress; /** Lift the limit of MAX_PACKS_PER_CHUNK packs in a chunk (the Settings switch). */ allowLargeChunks?: boolean }

/** Brand: the passthrough "Brand" (taken from the letter template, always right), else the brand in brackets in the envelope text,
 *  else the account's envelope config for the stock code, else a brand name found in the text. The caller keeps it only if the account has it. */
function deriveBrand(p: ParsedPack, acct: AccountConfig, textBrand: string | null, ref: string): string | null {
  const pt = p.passthrough['Brand'];
  if (pt) return pt;
  if (textBrand) return acct.brands.find((b) => b.toLowerCase() === textBrand.toLowerCase()) ?? textBrand;
  const byCode = acct.envelopes.find((e) => e.stockCode === p.options.envelopeCode && e.brand);
  if (byCode) return byCode.brand;
  const t = p.options.envelopeValue.toUpperCase();
  const named = acct.brands.find((b) => t.includes(b.toUpperCase()));
  if (named) return named;
  // Whatever is left (a reference, configured or not) is just a reference, never a brand name
  return null;
}

/** A pack's place in the job as a whole: the pages of the chunks before its chunk, plus its start page. */
export const orderPageOf = (p: IngestPack): number => (p.chunk?.pageOffset ?? 0) + p.parsed.startPage;

export function validatePageRanges(packs: Pick<ParsedPack, 'guid' | 'pageCount' | 'startPage' | 'endPage'>[], pdfPages: number): IngestIssue[] {
  const issues: IngestIssue[] = [];
  const err = (packGuid: string | undefined, message: string): void => { issues.push({ severity: 'error', packGuid, message }); };
  const sorted = [...packs].sort((a, b) => a.startPage - b.startPage);
  let expect = 1;
  const seen = new Set<string>();
  for (const p of sorted) {
    if (seen.has(p.guid)) err(p.guid, 'Duplicate pack GUID within file');
    seen.add(p.guid);
    if (p.endPage - p.startPage + 1 !== p.pageCount) err(p.guid, `PageCount ${p.pageCount} does not match range ${p.startPage}-${p.endPage}`);
    if (p.startPage !== expect) err(p.guid, `Page range starts at ${p.startPage}, expected ${expect} (gap or overlap)`);
    expect = p.endPage + 1;
  }
  if (packs.length && expect - 1 !== pdfPages) err(undefined, `Pack ranges cover ${expect - 1} pages but the PDF has ${pdfPages}`);
  return issues;
}

/** The most packs one chunk of a job may hold. */
export const MAX_PACKS_PER_CHUNK = 500;

/** A chunk's GUID: the one it was given, else one worked out from its packs' GUIDs (the same packs always give the same chunk GUID, so a re-sent chunk is recognised). */
export function chunkGuidOf(packGuids: string[]): string {
  const h = createHash('sha256').update([...packGuids].map((g) => g.toLowerCase()).sort().join('\n'), 'utf8').digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** One XML (with its PDF) to import. A job supplied as chunks has one of these per chunk. */
export interface IngestSource {
  xml: string;
  xmlName: string;
  pdfPath: string | null;
  chunk?: { name: string; guid?: string };
}

export interface IngestDeps { ref: ReferenceData; pdf: PdfInspector; repo: Repository }

/** A single XML and its PDF (or none yet): a job with one PDF. */
export function ingest(xml: string, xmlName: string, pdfPath: string | null, deps: IngestDeps, opts: IngestOptions = {}): Promise<IngestResult> {
  return ingestSources([{ xml, xmlName, pdfPath }], xmlName, deps, opts);
}

/**
 * Imports one or more XML+PDF pairs as ONE job: all their packs are matched into mailpieces and batched together, as if they had come in one file.
 * With more than one source (a job supplied as chunks) each pack keeps its page numbers within its own chunk's PDF, and a pack's place in the job as a whole
 * is the pages of the chunks before it plus its start page. A chunk whose GUID has been imported before, or a pack that has, fails the job.
 */
export async function ingestSources(sources: IngestSource[], jobXmlName: string, deps: IngestDeps, opts: IngestOptions = {}): Promise<IngestResult> {
  const { ref, pdf, repo } = deps;
  const issues: IngestIssue[] = [];
  const chunked = sources.some((s) => s.chunk !== undefined);
  const nOf = (n: number): string => n.toLocaleString('en-GB');

  interface Entry { p: ParsedPack; pdfPath: string | null; chunk?: IngestChunk }
  const entries: Entry[] = [];
  const chunks: IngestChunk[] = [];
  let totalPages = 0, allReceived = true;
  const seenGuids = new Set<string>();
  for (const [i, s] of sources.entries()) {
    const where = chunked ? `Chunk "${s.chunk?.name ?? s.xmlName}": ` : '';
    const say = (done: number, total: number | null, detail: string): void => opts.progress?.(done, total, chunked ? `Chunk ${i + 1} of ${sources.length}: ${detail}` : detail);
    const parsed = parseHpodV6(s.xml);
    // XML-first: with no PDF yet the job is saved from the XML alone. The ranges are still checked for gaps and overlaps against
    // themselves; they are checked against the real PDF when it arrives (attachPdf).
    if (s.pdfPath !== null) say(0, null, 'Counting the pages.');
    const pdfPages = s.pdfPath === null ? parsed.reduce((m, p) => Math.max(m, p.endPage), 0) : await pdf.pageCount(s.pdfPath);
    for (const x of validatePageRanges(parsed, pdfPages)) issues.push({ ...x, message: where + x.message });
    if (s.pdfPath === null) allReceived = false;
    let chunk: IngestChunk | undefined;
    if (s.chunk) {
      const c = s.chunk;
      const guid = c.guid ?? chunkGuidOf(parsed.map((p) => p.guid));
      if (parsed.length > MAX_PACKS_PER_CHUNK && !opts.allowLargeChunks) issues.push({ severity: 'error', message: `${where}it has ${parsed.length} packs; a chunk holds at most ${MAX_PACKS_PER_CHUNK}` });
      if (chunks.some((x) => x.guid === guid)) issues.push({ severity: 'error', message: `${where}it holds the same packs as another chunk of the job (a chunk can only be sent once)` });
      else if (await repo.chunkExists?.(guid)) issues.push({ severity: 'error', message: `${where}it was imported before (a chunk can only be sent once)` });
      chunk = { number: i + 1, guid, name: c.name, pdfName: s.pdfPath === null ? `${c.name}.pdf` : basename(s.pdfPath), pageOffset: totalPages, pages: pdfPages, packCount: parsed.length };
      chunks.push(chunk);
    }
    // What each page carries (colour, mono, blank), for pricing. A PDF that cannot be read this way does not stop the job: its packs just have no counts yet.
    // Each chunk's PDF is read and let go in turn, so only one is in memory at a time.
    let inkPages: PageInk[] | null = null;
    if (s.pdfPath !== null) {
      try {
        inkPages = await pdf.pageInk(s.pdfPath, (d, t, x) => say(d, t, x));
        if (inkPages.length !== pdfPages) inkPages = null;
      } catch (e) {
        issues.push({ severity: 'warning', message: `${where}The colour of the pages could not be read: ${(e as Error).message}` });
      }
    }
    for (const p of parsed) {
      const e: Entry = { p, pdfPath: s.pdfPath, chunk };
      if (seenGuids.has(p.guid)) issues.push({ severity: 'error', packGuid: p.guid, message: `${where}pack appears more than once in the job` });
      seenGuids.add(p.guid);
      (e as Entry & { ink?: InkCounts }).ink = inkPages ? inkPerRange(inkPages, [{ startPage: p.startPage, endPage: p.endPage }])[0] : undefined;
      entries.push(e);
    }
    totalPages += pdfPages;
  }

  const duplicates: string[] = [];
  const packs: IngestPack[] = [];
  // Everything from here to the end is database work and sorting that takes a while on a big job: say where it has got to, so the Activity row never looks stuck.
  let checked = 0;
  if (entries.length > 0) opts.progress?.(0, entries.length, 'Checking the letters.');
  for (const { p, pdfPath, chunk, ink } of entries as (Entry & { ink?: InkCounts })[]) {
    // With a total, the last letter is always shown (a count with no total can be skipped by the one-a-second limit) and the row shows a bar.
    opts.progress?.(++checked, entries.length, `Checking letter ${nOf(checked)} of ${nOf(entries.length)}.`);
    if (await repo.packExists(p.guid)) {
      // A pack sent again in a job with one XML is skipped (the send was repeated); in a job supplied as chunks a repeated pack is an error, as a repeated chunk is.
      if (chunked) issues.push({ severity: 'error', packGuid: p.guid, message: 'Pack has been imported before' }); else duplicates.push(p.guid);
      continue;
    }
    const acct = ref.accounts.get(p.source.ownerAccount);
    if (!acct) { issues.push({ severity: 'error', packGuid: p.guid, message: `Unknown account "${p.source.ownerAccount}"` }); continue; }
    if (!p.address.surname && !p.address.firstName && p.address.lines.length === 0) {
      issues.push({ severity: 'error', packGuid: p.guid, message: 'Pack has no addressee' }); continue;
    }
    const address = normaliseAddress(p);
    const text = parseEnvelopeText(p.options.envelopeValue, acct.envelopes.map((e) => e.reference), acct.brands);
    // Brands are only ever created by a person (Customers > Brands): one the account does not have is ignored, with a warning
    const derived = deriveBrand(p, acct, text.brand, text.reference);
    const brand = derived === null ? null : (acct.brands.find((b) => b.toLowerCase() === derived.toLowerCase()) ?? null);
    if (derived !== null && brand === null) issues.push({ severity: 'warning', packGuid: p.guid, message: `Brand "${derived}" is not set up for ${acct.code}, so it was ignored. Add it under Customers > Brands to use it` });
    const reference = resolveReference(acct, brand, text.reference, p.options.envelopeCode, p.options.deliveryMethod);
    const seqKey = acct.packSequence ? p.passthrough[acct.packSequence.key] : undefined;
    const ip: IngestPack = {
      parsed: p, address, accountCode: acct.code, customerCode: acct.customerCode, invoicingCode: acct.invoicingCode, brand, brandReference: reference,
      sheets: p.options.duplex ? Math.ceil(p.pageCount / 2) : p.pageCount,
      matchExclusion: exclusionFor(p, address, acct, ref),
      batchingValue: acct.batchingKey ? (p.passthrough[acct.batchingKey] ?? '').toUpperCase() : '',   // upper case, so the case of the value never splits a batch
      documentSequence: (acct.packSequence ? sequenceFor(acct.packSequence.rules, seqKey) : undefined) ?? 99,
      matchKey: '',
    };
    if (chunk) ip.chunk = chunk;
    if (ink) ip.ink = ink;
    ip.matchKey = createHash('sha256').update(matchKey(ip, acct), 'utf8').digest('hex');
    packs.push(ip);
    if (opts.checkPostcodes && pdfPath !== null) {
      const text = (await pdf.pageText(pdfPath, p.startPage)).replace(/\s+/g, '').toUpperCase();
      if (!text.includes(address.postcode.replace(/\s+/g, ''))) {
        issues.push({ severity: 'warning', packGuid: p.guid, message: `Postcode ${address.postcode} not found on start page ${p.startPage}` });
      }
    }
  }

  const mailpieces: Mailpiece[] = [];
  opts.progress?.(0, null, 'Working out the mailpieces and batches.');
  // The grouping below is a long run of work with no waiting in it, which stops the message above being written until it ends: let the write go first.
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (!issues.some((i) => i.severity === 'error')) {
    let id = 1;
    // Packs go into mailpieces in owner account, owner user, release date order, so mailpieces are created (and numbered) in that order
    const key = (p: IngestPack) => ({ ownerAccount: p.parsed.source.ownerAccount, ownerUser: p.parsed.source.ownerUser, releaseDate: new Date(p.parsed.releaseDate ?? 0), startPage: p.parsed.startPage, orderPage: orderPageOf(p) });
    packs.sort((a, b) => comparePacks(key(a), key(b)));
    for (const g of groupPacks(packs, ref)) {
      g.sort((a, b) => a.documentSequence - b.documentSequence || orderPageOf(a) - orderPageOf(b));
      const first = g[0]!;
      // The brand, reference and envelope come from a specific-envelope letter when the group holds a generic one as well
      const lead = g.find(isSpecificEnvelope) ?? first;
      const acct = ref.accounts.get(first.accountCode)!;
      // union of inserts, one per code per mailpiece (quantity = max over packs)
      const q = new Map<string, number>();
      for (const p of g) {
        const per = new Map<string, number>();
        for (const i of p.parsed.inserts) per.set(i.code, (per.get(i.code) ?? 0) + 1);
        for (const [c, n] of per) q.set(c, Math.max(q.get(c) ?? 0, n));
      }
      const insertCodes = [...q].map(([code, quantity]) => ({ code, quantity })).sort((a, b) => a.code.localeCompare(b.code));
      try {
        const phys = choosePhysical(g, insertCodes, acct, lead.brand, lead.brandReference, { code: lead.parsed.options.envelopeCode, value: lead.parsed.options.envelopeValue }, first.parsed.options.deliveryMethod, ref);
        if (phys.fallback) for (const p of g) issues.push({ severity: 'warning', packGuid: p.parsed.guid, message: `No configured envelope fits; used the selected envelope ${phys.envelope.stockCode} (${phys.postalFormat}, ${phys.weightG}g)` });
        const base = {
          addressHash: first.address.hash, packs: g, accountCode: first.customerCode, invoicingCode: first.invoicingCode, brand: lead.brand,
          sheets: phys.sheets, insertCodes, weightG: phys.weightG, thicknessMm: phys.thicknessMm,
          postalFormat: phys.postalFormat, envelopeCode: phys.envelope.stockCode, envelopeSize: phys.envelope.size,
          postalService: first.parsed.options.deliveryMethod,
          paper: ref.paperBatchNames.get(first.parsed.options.paper) ?? first.parsed.options.paper,
          batchingValue: first.batchingValue,
          route: routeFor(phys.sheets, phys.envelope.size, ref),
          accountEnvelopeId: phys.envelope.accountEnvelopeId, postalRateId: phys.envelope.postalRateId, postalServiceId: phys.envelope.postalServiceId, option: phys.envelope,
        };
        mailpieces.push({ ...base, id: id++, batchKey: batchKey(base) });
      } catch (e) {
        if (!(e instanceof PhysicalError)) throw e;
        for (const p of g) issues.push({ severity: 'error', packGuid: p.parsed.guid, message: e.message });
      }
    }
  }

  const batches = buildBatches(mailpieces, ref);
  const failed = issues.some((i) => i.severity === 'error');
  const first = sources[0]!;
  const pdfName = chunked ? chunks[0]!.pdfName : first.pdfPath === null ? `${basename(first.xmlName).replace(/\.xml$/i, '')}.pdf` : basename(first.pdfPath);
  const result: IngestResult = { xmlName: jobXmlName, pdfName, pdfPages: totalPages, pdfReceived: allReceived, packs, mailpieces, batches, duplicates, issues, persisted: false, ...(chunked ? { chunks } : {}) };
  if (!failed && packs.length > 0) { await repo.saveJob(result, opts.progress); result.persisted = true; }
  return result;
}
