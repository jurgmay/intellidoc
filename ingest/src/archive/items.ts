import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sql from 'mssql';
import { PDFDocument } from 'pdf-lib';

/** What DocuWare is told about one archived mailpiece. Nothing here is invented: an empty value is empty in the database too. */
export interface ArchiveFields {
  /** The customer (the owner of the account tree). */
  customer: string;
  batchCode: number; sequenceNumber: number;
  /** The batch's mailing date, YYYY-MM-DD. */
  mailingDate: string;
  /** The first address line (the name of the recipient as addressed), then the lines after it (up to six, none empty). */
  recipientName: string; addressLines: string[];
  postcode: string; country: string | null;
  /** The postal service and format of the batch and the weight band of the mailpiece ("0-100g"); null when not known. */
  postalService: string | null; postalFormat: string | null; weightBand: string | null;
  /** The pages of the archived file: all the packs of the envelope with the blank pages that start each on a front. */
  pageCount: number;
  /** The passthrough values of the packs in the envelope, by key; values of different packs are joined with "; ". */
  passthrough: Record<string, string>;
}

/** The mailpiece's ID in DocuWare: the batch code and the sequence number in the batch, "1234-000007". It is also the archived file's name. */
export const mailpieceRef = (f: Pick<ArchiveFields, 'batchCode' | 'sequenceNumber'>): string => `${f.batchCode}-${String(f.sequenceNumber).padStart(6, '0')}`;

/** One mailpiece (one envelope) to archive: where its pages are in the batch's print files. */
export interface ArchiveItem {
  mailpieceId: number;
  fields: ArchiveFields;
  /** The print file (segment) holding it; a mailpiece is never split across files. */
  fileName: string;
  /** Its pages in that file, 1-based and inclusive: all its packs, with the blank pages that start each pack on a front. */
  firstPage: number; lastPage: number;
}

export interface ArchiveItemsResult {
  /** Why nothing is to be archived, in words for the user; absent when there are items (an empty list with no reason means no mailpieces). */
  skipped?: string;
  items: ArchiveItem[];
}

interface Row {
  mailpiece_id: number; sequence_number: number; file_name: string; first_page: number; last_page: number;
  customer: string;
  mailing_date: string; postcode: string; country_code: string | null; address_id: number; service: string | null; format: string | null; min_g: number | null; max_g: number | null;
}

/**
 * The mailpieces of a batch that are to be archived, with their pages and index fields. Only a customer that has archiving switched on is archived, only a batch that has been composed
 * (print files made) and not cancelled, and never a cancelled mailpiece. Every mailpiece counts, including one that was spoilt: the reprint is a copy of it and is not archived.
 * Read-only. Does not check the batch's status: the caller decides when a batch is ready.
 */
export async function loadArchiveItems(pool: sql.ConnectionPool, batchCode: number): Promise<ArchiveItemsResult> {
  const b = (await pool.request().input('c', sql.BigInt, batchCode).query<{ batch_id: number; status: string; archive: boolean; composed: number }>(`
    SELECT b.batch_id, b.current_status AS status, o.is_archive_mailpieces AS archive, (SELECT COUNT(*) FROM intellidoc.batch_file f WHERE f.batch_id = b.batch_id) AS composed
    FROM intellidoc.batch AS b INNER JOIN intellidoc.v_account_owner AS v ON v.account_id = b.account_id INNER JOIN intellidoc.account AS o ON o.account_id = v.owner_account_id
    WHERE b.batch_code = @c`)).recordset[0];
  if (!b) return { skipped: `No batch has the code ${batchCode}.`, items: [] };
  if (b.status === 'Cancelled') return { skipped: `Batch ${batchCode} was cancelled.`, items: [] };
  if (!b.archive) return { skipped: `The customer of batch ${batchCode} does not archive mailpieces.`, items: [] };
  if (Number(b.composed) === 0) return { skipped: `Batch ${batchCode} has no print files yet.`, items: [] };

  const rows = (await pool.request().input('b', sql.BigInt, b.batch_id).query<Row>(`
    SELECT m.mailpiece_id, m.sequence_number, f.file_name, MIN(p.output_start_page) AS first_page, MAX(p.output_end_page) AS last_page,
           o.name AS customer, CONVERT(CHAR(10), bt.mailing_date, 23) AS mailing_date, a.address_id, a.postcode, a.country_code,
           sv.name AS service, pf.name AS format, r.min_weight_g AS min_g, r.max_weight_g AS max_g
    FROM intellidoc.mailpiece AS m
    INNER JOIN intellidoc.batch AS bt ON bt.batch_id = m.batch_id
    INNER JOIN intellidoc.address AS a ON a.address_id = m.address_id
    INNER JOIN intellidoc.v_account_owner AS v ON v.account_id = bt.account_id
    INNER JOIN intellidoc.account AS o ON o.account_id = v.owner_account_id
    INNER JOIN intellidoc.pack AS p ON p.mailpiece_id = m.mailpiece_id AND p.batch_file_id IS NOT NULL
    INNER JOIN intellidoc.batch_file AS f ON f.batch_file_id = p.batch_file_id
    LEFT JOIN intellidoc.postal_service AS sv ON sv.postal_service_id = COALESCE(m.postal_service_id, bt.postal_service_id)
    LEFT JOIN intellidoc.postal_format AS pf ON pf.postal_format_id = COALESCE(m.postal_format_id, bt.postal_format_id)
    LEFT JOIN intellidoc.postal_rate AS r ON r.postal_rate_id = m.postal_rate_id
    WHERE m.batch_id = @b AND m.is_cancelled = 0 AND m.sequence_number IS NOT NULL
    GROUP BY m.mailpiece_id, m.sequence_number, f.file_name, o.name, bt.mailing_date, a.address_id, a.postcode, a.country_code, sv.name, pf.name, r.min_weight_g, r.max_weight_g
    ORDER BY m.sequence_number`)).recordset;
  if (!rows.length) return { items: [] };

  // The lines of each address: the first is the recipient's name, the next six go in the cabinet's Address fields.
  const lineRows = (await pool.request().input('b', sql.BigInt, b.batch_id).query<{ address_id: number; line_no: number; text: string }>(`
    SELECT al.address_id, al.line_no, al.text FROM intellidoc.address_line AS al
    WHERE al.address_id IN (SELECT address_id FROM intellidoc.mailpiece WHERE batch_id = @b AND is_cancelled = 0) AND al.line_no BETWEEN 1 AND 7
    ORDER BY al.address_id, al.line_no`)).recordset;
  const lines = new Map<number, string[]>();
  for (const l of lineRows) { const a = lines.get(Number(l.address_id)) ?? []; lines.set(Number(l.address_id), a); a.push(l.text.trim()); }

  const pt = (await pool.request().input('b', sql.BigInt, b.batch_id).query<{ mailpiece_id: number; k: string; v: string }>(`
    SELECT p.mailpiece_id, k.name AS k, v.value AS v
    FROM intellidoc.pack AS p INNER JOIN intellidoc.pack_passthrough AS pp ON pp.pack_id = p.pack_id
    INNER JOIN intellidoc.passthrough_key AS k ON k.passthrough_key_id = pp.passthrough_key_id
    INNER JOIN intellidoc.passthrough_value AS v ON v.passthrough_value_id = pp.passthrough_value_id
    WHERE p.mailpiece_id IN (SELECT mailpiece_id FROM intellidoc.mailpiece WHERE batch_id = @b AND is_cancelled = 0)
    ORDER BY p.mailpiece_id, p.document_sequence, p.pack_id, k.name`)).recordset;
  const passthrough = new Map<number, Record<string, string>>();
  for (const r of pt) {
    const m = passthrough.get(Number(r.mailpiece_id)) ?? {}; passthrough.set(Number(r.mailpiece_id), m);
    const have = m[r.k];
    if (have === undefined) m[r.k] = r.v; else if (!have.split('; ').includes(r.v)) m[r.k] = `${have}; ${r.v}`;
  }

  return {
    items: rows.map((r): ArchiveItem => ({
      mailpieceId: Number(r.mailpiece_id), fileName: r.file_name, firstPage: Number(r.first_page), lastPage: Number(r.last_page),
      fields: {
        customer: r.customer, batchCode, sequenceNumber: Number(r.sequence_number), mailingDate: r.mailing_date,
        recipientName: (lines.get(Number(r.address_id)) ?? [])[0] ?? '', addressLines: (lines.get(Number(r.address_id)) ?? []).slice(1).filter((x) => x !== ''),
        postcode: r.postcode.trim(), country: r.country_code === null ? null : r.country_code.trim(),
        postalService: r.service, postalFormat: r.format, weightBand: r.min_g === null || r.max_g === null ? null : `${r.min_g}-${r.max_g}g`,
        pageCount: Number(r.last_page) - Number(r.first_page) + 1,
        passthrough: passthrough.get(Number(r.mailpiece_id)) ?? {},
      },
    })),
  };
}

/** The file name of an archived mailpiece: its ID with .pdf, which is unique and sorts in print order. */
export const archiveFileName = (f: Pick<ArchiveFields, 'batchCode' | 'sequenceNumber'>): string => `${mailpieceRef(f)}.pdf`;

/** Opens the print files of a batch once, and cuts each mailpiece out of them as a PDF of its own. */
export class PrintFileCutter {
  private readonly open = new Map<string, Promise<PDFDocument>>();
  constructor(private readonly dir: string) {}
  private file(name: string): Promise<PDFDocument> {
    let d = this.open.get(name);
    if (!d) {
      d = readFile(join(this.dir, name)).then((bytes) => PDFDocument.load(bytes), (e: NodeJS.ErrnoException) => { throw new Error(e.code === 'ENOENT' ? `The print file "${name}" is not in ${this.dir}.` : `The print file "${name}" could not be read: ${e.message}`); });
      this.open.set(name, d);
    }
    return d;
  }
  /** The pages of one mailpiece as a new PDF, as printed: barcodes, page marks and the blank pages that start each pack on a front. */
  async cut(item: Pick<ArchiveItem, 'fileName' | 'firstPage' | 'lastPage'>): Promise<Uint8Array> {
    const src = await this.file(item.fileName);
    if (item.firstPage < 1 || item.lastPage < item.firstPage || item.lastPage > src.getPageCount()) throw new Error(`Pages ${item.firstPage} to ${item.lastPage} are not in "${item.fileName}", which has ${src.getPageCount()} pages.`);
    const out = await PDFDocument.create();
    const pages = await out.copyPages(src, Array.from({ length: item.lastPage - item.firstPage + 1 }, (_, i) => item.firstPage - 1 + i));
    for (const p of pages) out.addPage(p);
    return out.save();
  }
}
