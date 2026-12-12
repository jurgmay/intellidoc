import type { FastifyInstance } from 'fastify';
import { userOf } from '../settings/routes.js';
import { ValidationError } from '../errors.js';
import { DOCKET_KIND_LABEL, auditPdf, docketKey, type DocketAttachments, type Thumb } from './pdf.js';
import type { AuditMailpiece, AuditStore, DocketFileReader, PageRenderer } from './types.js';
import { parseAuditRequest } from './validate.js';

/** Runs `fn` over the items with at most `n` running at once. */
async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) await fn(items[next++]!); }));
}

/** The most the docket files of one report may add up to. */
export const MAX_DOCKET_TOTAL = 40 * 1024 * 1024;

/** Reads each docket file the mailpieces refer to, once however many mailpieces share it, and names it for the PDF's attachment pane (clashing names get the kind in front). */
async function readDockets(rows: AuditMailpiece[], reader: DocketFileReader): Promise<DocketAttachments> {
  const wanted = new Map<string, { kind: string; fileName: string }>();
  for (const r of rows) for (const f of r.docket?.files ?? []) wanted.set(docketKey(f.kind, f.fileName), { kind: f.kind, fileName: f.fileName });
  const out: DocketAttachments = { status: new Map(), files: [] };
  const loaded = new Map<string, Uint8Array | null>();
  await pool([...wanted.entries()], 4, async ([key, f]) => { loaded.set(key, await reader.read(f.kind, f.fileName).catch(() => null)); });
  const names = new Set<string>(); let total = 0;
  for (const [key, f] of wanted) {   // in the order the mailpieces mention them, so what is skipped does not depend on which read finished first
    const bytes = loaded.get(key) ?? null;
    if (!bytes) { out.status.set(key, 'missing'); continue; }
    if (total + bytes.length > MAX_DOCKET_TOTAL) { out.status.set(key, 'skipped'); continue; }
    total += bytes.length;
    const name = names.has(f.fileName) ? `${DOCKET_KIND_LABEL[f.kind] ?? f.kind} - ${f.fileName}` : f.fileName;
    names.add(name); names.add(f.fileName);
    out.files.push({ name, bytes, kind: f.kind }); out.status.set(key, 'attached');
  }
  return out;
}

/**
 * The mailpiece audit report (proof of postage). The mailpieces are chosen first, with the mailpiece search, and sent here by id; only those in the
 * account searched or below are included. It carries no prices or costs.
 */
export function auditRoutes(app: FastifyInstance, store: AuditStore, renderer: PageRenderer | undefined, now: () => Date = () => new Date(), docketFiles?: DocketFileReader): void {
  app.post('/api/reports/audit.pdf', async (req, reply) => {
    const q = parseAuditRequest(req.body);
    const { scopeLabel, rows } = await store.details(q.accountId, q.mailpieceIds);
    if (!rows.length) throw new ValidationError({ mailpieceIds: 'None of those mailpieces are in the account searched or below.' });
    rows.sort((a, b) => a.producedAt.localeCompare(b.producedAt) || a.mailpieceId - b.mailpieceId);
    const thumbs = new Map<number, Thumb>();
    if (!q.thumbnails) rows.forEach((r) => thumbs.set(r.mailpieceId, { kind: 'off' }));
    else await pool(rows, 4, async (r) => {
      const first = r.packs[0];
      const jpeg = renderer && first ? await renderer.firstPage(first.pdfFile ?? r.job.pdfFile, first.startPage) : null;
      thumbs.set(r.mailpieceId, jpeg ? { kind: 'image', jpeg } : { kind: 'missing' });
    });
    const dockets = q.dockets && docketFiles ? await readDockets(rows, docketFiles) : null;
    const generated = now();
    const file = `mailpiece-audit-${generated.toISOString().slice(0, 10)}.pdf`;
    const pdf = await auditPdf({ scopeLabel, criteria: q.criteria, rows, thumbs, generated, requested: q.mailpieceIds.length, dockets });
    await store.logReport(userOf(req), q.accountId, `Mailpiece audit report: ${rows.length} mailpiece${rows.length === 1 ? '' : 's'} in ${scopeLabel}. ${q.criteria}`);
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${file}"`).send(Buffer.from(pdf));
  });
}
