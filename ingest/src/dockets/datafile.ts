import sql from 'mssql';
import { folderProblem, recordDocketFile, saveDocketFile, type DocketKind } from './files.js';
import { UK_DAY_SQL, assertIsoDate } from './query.js';
import { safePart } from './workbook.js';

/** The kinds of postal data file: a batch of a signed for, tracked or recorded service gets one in the folder for its kind. */
export type DataKind = Extract<DocketKind, 'SignedForData' | 'TrackedData' | 'RecordedData'>;
export const DATA_KINDS: readonly DataKind[] = ['SignedForData', 'TrackedData', 'RecordedData'];

export const DATA_KIND_LABEL: Record<DataKind, string> = { SignedForData: 'Signed for', TrackedData: 'Tracked', RecordedData: 'Recorded' };
/** How the folder setting is called in a message. */
const FOLDER_NAME: Record<DataKind, string> = { SignedForData: "'Signed for' data folder", TrackedData: 'Tracked data folder', RecordedData: 'Recorded data folder' };

export interface DataFolders { signedFor: string; tracked: string; recorded: string }
export const folderFor = (k: DataKind, f: DataFolders): string => (k === 'SignedForData' ? f.signedFor : k === 'TrackedData' ? f.tracked : f.recorded);

/** The columns of the file, as FileMaker wrote them. */
export const DATA_COLUMNS = ['Reference', 'Address 1', 'Address 2', 'Address 3', 'Address 4', 'Address 5', 'Address 6', 'Postcode', 'Weight', 'Format', 'Service', 'Signed For', 'Despatch Date', 'Email Address'] as const;

export interface DataMailpiece {
  /** 1 to n within the batch. */
  number: number;
  /** The address lines above the postcode, in order. */
  lines: string[];
  postcode: string;
  weightG: number | null;
  format: string;
}
export interface DataBatch {
  batchId: number; batchCode: number; jobNumber: string; accountName: string;
  providerId: number; serviceId: number; service: string;
  signedFor: boolean; tracked: boolean; recorded: boolean;
  /** The UK day the batch was docketed, YYYY-MM-DD: the despatch (posting) date. */
  postingDate: string;
  mailpieces: DataMailpiece[];
}

/** The kinds of data file this batch's service asks for (a service can be more than one kind; each kind has its own file). */
export const kindsOf = (b: Pick<DataBatch, 'signedFor' | 'tracked' | 'recorded'>): DataKind[] =>
  DATA_KINDS.filter((k) => (k === 'SignedForData' ? b.signedFor : k === 'TrackedData' ? b.tracked : b.recorded));

/**
 * `<batch code> - <customer>.csv`. When some of the batch's mailpieces are posted under another service (their postage was changed) the batch has a file for each service on the
 * day, and `withService` adds the service to the name so the files do not replace each other.
 */
export const dataFileName = (b: Pick<DataBatch, 'batchCode' | 'accountName' | 'service'>, withService = false): string =>
  `${b.batchCode} - ${safePart(b.accountName, 100)}${withService ? ` - ${safePart(b.service, 60)}` : ''}.csv`;

/** The reference of a mailpiece: `<job number>/<batch code>/<number>`. Without a job number it is `<batch code>/<number>`. */
export const mailpieceReference = (b: Pick<DataBatch, 'jobNumber' | 'batchCode'>, number: number): string => [b.jobNumber.trim(), String(b.batchCode), String(number)].filter(Boolean).join('/');

const ukDate = (iso: string): string => iso.split('-').reverse().join('/');

/** One CSV field: quoted when it holds a comma, a quote or a line break. */
export const csvField = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * The CSV of a batch: a header row, then a row for each mailpiece in the order printed. UTF-8 with CRLF line ends, no byte order mark. Six address lines: an address with more
 * has the extra lines joined, with commas, onto the sixth; fewer leaves the rest empty. Weight is in grams. Signed For is Y for a signed for service and N otherwise. The
 * despatch date is dd/mm/yyyy. The Email Address column is left empty: IntelliDoc holds no e-mail address for a recipient.
 */
export function dataFileCsv(b: DataBatch): string {
  const rows: string[][] = [[...DATA_COLUMNS]];
  for (const m of b.mailpieces) {
    const lines = m.lines.map((l) => l.trim()).filter(Boolean);
    const six = Array.from({ length: 6 }, (_, i) => (i < 5 ? lines[i] ?? '' : lines.slice(5).join(', ')));
    rows.push([mailpieceReference(b, m.number), ...six, m.postcode.trim(), m.weightG === null ? '' : String(m.weightG), m.format, b.service, b.signedFor ? 'Y' : 'N', ukDate(b.postingDate), '']);
  }
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

interface RawBatch {
  batch_id: string | number; batch_code: number; job_number: string; account_name: string; postal_provider_id: number; postal_service_id: number; service: string;
  is_signed_for: boolean; is_tracked: boolean; is_recorded: boolean; posting_date: string;
}
interface RawPiece { unit: string; batch_id: string | number; mailpiece_id: string | number; sequence_number: number | null; weight_g: number | null; format_name: string; postcode: string; line_no: number | null; text: string | null }

const codesList = (codes: readonly number[]): string => {
  if (codes.some((c) => !Number.isInteger(c))) throw new Error('A batch code is not a whole number');
  return codes.length ? codes.join(',') : 'NULL';
};

/**
 * The docketed batches that need a data file, with their mailpieces. `day` chooses the batches docketed on a UK day; `codes` chooses batches by code (the ones just
 * docketed). A batch's despatch date is the UK day of its last Docketed event. Cancelled batches and mailpieces, and services that are none of signed for, tracked and
 * recorded, are left out.
 */
export async function loadDataBatches(pool: sql.ConnectionPool, by: { day: string } | { codes: readonly number[] }): Promise<DataBatch[]> {
  const day = 'day' in by ? assertIsoDate(by.day) : null;
  const filter = day ? `AND l.posting_date = @day` : `AND b.batch_code IN (${codesList((by as { codes: readonly number[] }).codes)})`;
  const batches = (await pool.request().input('d', sql.NVarChar(10), day ?? '2000-01-01').query<RawBatch>(`
    ${UK_DAY_SQL}
    SELECT b.batch_id, b.batch_code, COALESCE(c.mis_job_number, N'') AS job_number, c.name AS account_name, ps.postal_provider_id, ps.postal_service_id, ps.name AS service,
           ps.is_signed_for, ps.is_tracked, ps.is_recorded, CONVERT(NVARCHAR(10), l.posting_date, 23) AS posting_date
    FROM intellidoc.batch AS b
    CROSS APPLY (SELECT CAST(CAST(MAX(e.occurred_at) AS DATETIMEOFFSET(0)) AT TIME ZONE 'GMT Standard Time' AS DATE) AS posting_date
                 FROM intellidoc.batch_event AS e WHERE e.batch_id = b.batch_id AND e.event_type = N'Docketed') AS l
    INNER JOIN intellidoc.account AS c ON c.account_id = b.invoicing_account_id
    -- the batch's own service, and any other service its mailpieces on this docket were posted under (their postage was changed)
    CROSS APPLY (SELECT b.postal_service_id AS sid
                 UNION
                 SELECT m.postal_service_id FROM intellidoc.mailpiece AS m WHERE m.batch_id = b.batch_id AND m.is_cancelled = 0 AND m.postal_service_id IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM intellidoc.mrdf_select_record AS s WHERE s.mailpiece_id = m.mailpiece_id)
                   AND NOT EXISTS (SELECT 1 FROM intellidoc.spoils_run_mailpiece AS r WHERE r.mailpiece_id = m.mailpiece_id)) AS u
    INNER JOIN intellidoc.postal_service AS ps ON ps.postal_service_id = u.sid
    WHERE b.current_status <> N'Cancelled' AND l.posting_date IS NOT NULL AND (ps.is_signed_for = 1 OR ps.is_tracked = 1 OR ps.is_recorded = 1) ${filter}
    ORDER BY b.batch_code`)).recordset;
  if (!batches.length) return [];
  const ids = batches.map((b) => Number(b.batch_id));
  const pieces = (await pool.request().query<RawPiece>(`
    SELECT CONCAT(m.batch_id, N'|', COALESCE(m.postal_service_id, b.postal_service_id)) AS unit, m.batch_id, m.mailpiece_id, m.sequence_number, m.weight_g, pf.name AS format_name, a.postcode, al.line_no, al.text
    FROM intellidoc.mailpiece AS m
    INNER JOIN intellidoc.address AS a ON a.address_id = m.address_id
    INNER JOIN intellidoc.batch AS b ON b.batch_id = m.batch_id
    INNER JOIN intellidoc.postal_format AS pf ON pf.postal_format_id = COALESCE(m.postal_format_id, b.postal_format_id)
    LEFT JOIN intellidoc.address_line AS al ON al.address_id = a.address_id
    WHERE m.is_cancelled = 0 AND m.batch_id IN (${ids.join(',')})
      AND NOT EXISTS (SELECT 1 FROM intellidoc.mrdf_select_record AS s WHERE s.mailpiece_id = m.mailpiece_id)   -- a spoilt mailpiece is deducted from the batch...
      AND NOT EXISTS (SELECT 1 FROM intellidoc.spoils_run_mailpiece AS r WHERE r.mailpiece_id = m.mailpiece_id)  -- ...and goes on the docket of the day its spoils run is docketed
    ORDER BY m.batch_id, COALESCE(m.sequence_number, 2147483647), m.mailpiece_id, al.line_no`)).recordset;

  const byBatch = groupPieces(pieces);
  return batches.map((b): DataBatch => ({
    batchId: Number(b.batch_id), batchCode: Number(b.batch_code), jobNumber: b.job_number, accountName: b.account_name, providerId: b.postal_provider_id, serviceId: b.postal_service_id, service: b.service,
    signedFor: Boolean(b.is_signed_for), tracked: Boolean(b.is_tracked), recorded: Boolean(b.is_recorded), postingDate: b.posting_date, mailpieces: byBatch.get(`${b.batch_id}|${b.postal_service_id}`) ?? [],
  }));
}

/** The mailpieces of each unit (the unit is the key of the rows) with their address lines, in the order printed. */
function groupPieces(pieces: readonly RawPiece[]): Map<string, DataMailpiece[]> {
  const byUnit = new Map<string, DataMailpiece[]>();
  let last: { key: string; piece: DataMailpiece } | null = null;
  for (const r of pieces) {
    const key = `${r.unit}/${r.mailpiece_id}`;
    if (!last || last.key !== key) {
      const list = byUnit.get(r.unit) ?? []; byUnit.set(r.unit, list);
      // a mailpiece made before sequence numbers existed is numbered by its place in the batch
      const piece: DataMailpiece = { number: r.sequence_number ?? list.length + 1, lines: [], postcode: r.postcode, weightG: r.weight_g, format: r.format_name };
      list.push(piece); last = { key, piece };
    }
    if (r.text !== null) last.piece.lines.push(r.text);
  }
  return byUnit;
}

/**
 * The data of spoils runs docketed on a UK day (`day`) or the runs with these ids: one entry for each batch and day, holding the run's mailpieces under their own sequence numbers and the batch
 * code. Its despatch date is the day the run was docketed. Cancelled batches and services that need no data file are left out.
 */
export async function loadSpoilsDataBatches(pool: sql.ConnectionPool, by: { day: string } | { runIds: readonly number[] }): Promise<DataBatch[]> {
  const day = 'day' in by ? assertIsoDate(by.day) : null;
  if (!day && !(by as { runIds: readonly number[] }).runIds.length) return [];
  if (!day && (by as { runIds: readonly number[] }).runIds.some((i) => !Number.isInteger(i))) throw new Error('A spoils run id is not a whole number');
  const filter = day ? `sr.docketed_at >= @from AND sr.docketed_at < @to` : `sr.spoils_run_id IN (${(by as { runIds: readonly number[] }).runIds.join(',')}) AND sr.docketed_at IS NOT NULL`;
  const head = day ? UK_DAY_SQL : `DECLARE @d NVARCHAR(10) = N'2000-01-01';`;
  const posting = `CONVERT(NVARCHAR(10), CAST(CAST(sr.docketed_at AS DATETIMEOFFSET(0)) AT TIME ZONE 'GMT Standard Time' AS DATE), 23)`;
  const req = pool.request().input('d', sql.NVarChar(10), day ?? '2000-01-01');
  const batches = (await req.query<RawBatch>(`
    ${day ? head : ''}
    SELECT b.batch_id, b.batch_code, COALESCE(c.mis_job_number, N'') AS job_number, c.name AS account_name, ps.postal_provider_id, ps.postal_service_id, ps.name AS service,
           ps.is_signed_for, ps.is_tracked, ps.is_recorded, ${posting} AS posting_date
    FROM intellidoc.spoils_run AS sr
    INNER JOIN intellidoc.batch AS b ON b.batch_id = sr.batch_id AND b.current_status <> N'Cancelled'
    INNER JOIN intellidoc.account AS c ON c.account_id = b.invoicing_account_id
    LEFT JOIN intellidoc.spoils_run_mailpiece AS rm ON rm.spoils_run_id = sr.spoils_run_id
    LEFT JOIN intellidoc.mailpiece AS rmp ON rmp.mailpiece_id = rm.mailpiece_id AND rmp.is_cancelled = 0
    INNER JOIN intellidoc.postal_service AS ps ON ps.postal_service_id = COALESCE(rmp.postal_service_id, b.postal_service_id)   -- a mailpiece whose postage was changed goes under its own service
    WHERE ${filter} AND (ps.is_signed_for = 1 OR ps.is_tracked = 1 OR ps.is_recorded = 1)
    GROUP BY b.batch_id, b.batch_code, c.mis_job_number, c.name, ps.postal_provider_id, ps.postal_service_id, ps.name, ps.is_signed_for, ps.is_tracked, ps.is_recorded, ${posting}
    ORDER BY b.batch_code, posting_date`)).recordset;
  if (!batches.length) return [];
  const pieces = (await pool.request().query<RawPiece>(`
    SELECT CONCAT(m.batch_id, N'|', ${posting}, N'|', COALESCE(m.postal_service_id, b.postal_service_id)) AS unit, m.batch_id, m.mailpiece_id, m.sequence_number, m.weight_g, pf.name AS format_name, a.postcode, al.line_no, al.text
    FROM intellidoc.spoils_run AS sr
    INNER JOIN intellidoc.spoils_run_mailpiece AS r ON r.spoils_run_id = sr.spoils_run_id
    INNER JOIN intellidoc.mailpiece AS m ON m.mailpiece_id = r.mailpiece_id AND m.is_cancelled = 0
    INNER JOIN intellidoc.address AS a ON a.address_id = m.address_id
    INNER JOIN intellidoc.batch AS b ON b.batch_id = m.batch_id
    INNER JOIN intellidoc.postal_format AS pf ON pf.postal_format_id = COALESCE(m.postal_format_id, b.postal_format_id)
    LEFT JOIN intellidoc.address_line AS al ON al.address_id = a.address_id
    WHERE sr.batch_id IN (${[...new Set(batches.map((b) => Number(b.batch_id)))].join(',')}) AND sr.docketed_at IS NOT NULL
    ORDER BY unit, COALESCE(m.sequence_number, 2147483647), m.mailpiece_id, al.line_no`)).recordset;
  const byUnit = groupPieces(pieces);
  return batches.map((b): DataBatch => ({
    batchId: Number(b.batch_id), batchCode: Number(b.batch_code), jobNumber: b.job_number, accountName: b.account_name, providerId: b.postal_provider_id, serviceId: b.postal_service_id, service: b.service,
    signedFor: Boolean(b.is_signed_for), tracked: Boolean(b.is_tracked), recorded: Boolean(b.is_recorded), postingDate: b.posting_date, mailpieces: byUnit.get(`${b.batch_id}|${b.posting_date}|${b.postal_service_id}`) ?? [],
  }));
}

/** Joins entries for the same batch and despatch date (the batch and its spoils run docketed on the same day) into one, its mailpieces in sequence order. */
export function mergeDataBatches(batches: readonly DataBatch[]): DataBatch[] {
  const out = new Map<string, DataBatch>();
  for (const b of batches) {
    const key = `${b.batchId}|${b.postingDate}|${b.serviceId}`, have = out.get(key);
    if (!have) { out.set(key, { ...b, mailpieces: [...b.mailpieces] }); continue; }
    have.mailpieces.push(...b.mailpieces);
    have.mailpieces.sort((x, y) => x.number - y.number);
  }
  return [...out.values()].sort((x, y) => x.batchCode - y.batchCode || x.postingDate.localeCompare(y.postingDate) || x.serviceId - y.serviceId);
}

export interface MadeDataFile { kind: DataKind; batchCode: number; fileName: string; mailpieces: number }
export interface MakeDataFilesResult {
  files: MadeDataFile[];
  /** What stopped a file being made, in words for the user, one for each batch and kind (or folder). Nothing here stops the docketing. */
  problems: string[];
}
export interface MakeDataFilesOptions { folders: DataFolders; by: string | null }

/**
 * Makes the data file of each batch for each kind of its service, saves it in the folder for its kind and records it in docket_file. Making a file again replaces it.
 * A folder that is not set or cannot be written to is reported once, and that kind's files are skipped; the others are still made. Never throws for a problem the user can fix.
 */
export async function makeDataFiles(pool: sql.ConnectionPool, batches: readonly DataBatch[], o: MakeDataFilesOptions): Promise<MakeDataFilesResult> {
  const result: MakeDataFilesResult = { files: [], problems: [] };
  const folderOk = new Map<DataKind, string | null>();
  const perDay = new Map<string, number>();   // the services each batch is posted under on each day
  for (const b of batches) perDay.set(`${b.batchId}|${b.postingDate}`, (perDay.get(`${b.batchId}|${b.postingDate}`) ?? 0) + 1);
  for (const b of batches) {
    for (const kind of kindsOf(b)) {
      const folder = folderFor(kind, o.folders);
      if (!folderOk.has(kind)) {
        const bad = await folderProblem(folder.trim(), FOLDER_NAME[kind]);
        folderOk.set(kind, bad);
        if (bad) result.problems.push(bad);
      }
      if (folderOk.get(kind)) continue;
      const name = dataFileName(b, (perDay.get(`${b.batchId}|${b.postingDate}`) ?? 0) > 1);
      try {
        await saveDocketFile(folder, name, new TextEncoder().encode(dataFileCsv(b)));
        await recordDocketFile(pool, { kind, postingDate: b.postingDate, providerId: b.providerId, serviceId: b.serviceId, batchId: b.batchId, fileName: name, by: o.by });
        result.files.push({ kind, batchCode: b.batchCode, fileName: name, mailpieces: b.mailpieces.length });
      } catch (e) {
        result.problems.push(`The ${DATA_KIND_LABEL[kind]} data file for batch ${b.batchCode} could not be made: ${(e as Error).message}`);
      }
    }
  }
  return result;
}

/** Makes the data files of the batches with these codes (the ones just docketed). */
export async function makeDataFilesForCodes(pool: sql.ConnectionPool, codes: readonly number[], o: MakeDataFilesOptions): Promise<MakeDataFilesResult> {
  if (!codes.length) return { files: [], problems: [] };
  return makeDataFiles(pool, await loadDataBatches(pool, { codes }), o);
}

/** Makes the data files of every batch docketed on a UK day (YYYY-MM-DD). */
export async function makeDataFilesForDay(pool: sql.ConnectionPool, day: string, o: MakeDataFilesOptions): Promise<MakeDataFilesResult> {
  return makeDataFiles(pool, mergeDataBatches([...(await loadDataBatches(pool, { day })), ...(await loadSpoilsDataBatches(pool, { day }))]), o);
}

/** Makes the data files of the spoils runs with these ids (the ones just docketed). On the day their batch is docketed the file is the whole batch. */
export async function makeDataFilesForSpoilsRuns(pool: sql.ConnectionPool, runIds: readonly number[], o: MakeDataFilesOptions): Promise<MakeDataFilesResult> {
  if (!runIds.length) return { files: [], problems: [] };
  const spoils = await loadSpoilsDataBatches(pool, { runIds });
  const days = [...new Set(spoils.map((b) => b.postingDate))];
  const whole = (await Promise.all(days.map((day) => loadDataBatches(pool, { day })))).flat().filter((b) => spoils.some((s) => s.batchId === b.batchId && s.postingDate === b.postingDate));
  const sameDay = (await Promise.all(days.map((day) => loadSpoilsDataBatches(pool, { day })))).flat().filter((b) => spoils.some((s) => s.batchId === b.batchId && s.postingDate === b.postingDate));
  return makeDataFiles(pool, mergeDataBatches([...whole, ...sameDay]), o);
}
