import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type sql from 'mssql';
import { DATA_COLUMNS, csvField, dataFileCsv, dataFileName, kindsOf, loadDataBatches, makeDataFiles, mergeDataBatches, makeDataFilesForCodes, mailpieceReference, type DataBatch } from '../src/dockets/datafile.js';

/** A small CSV reader, to check that what was written reads back as it was. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(f); rows.push(row); row = []; f = ''; i++; }
    else f += c;
  }
  return rows;
}

const piece = (number: number, over: Partial<DataBatch['mailpieces'][number]> = {}): DataBatch['mailpieces'][number] =>
  ({ number, lines: ['Mr A Smith', '1 High St', 'Leeds'], postcode: 'LS1 1AA', weightG: 42, format: 'Letter', ...over });
const batch = (over: Partial<DataBatch> = {}): DataBatch => ({
  batchId: 1, batchCode: 7250, jobNumber: 'J100', accountName: 'Acme Ltd', providerId: 1, serviceId: 10, service: 'Signed For 1st Class', signedFor: true, tracked: false, recorded: false,
  postingDate: '2026-12-04', mailpieces: [piece(1), piece(2)], ...over,
});

describe('the data file name, reference and kinds', () => {
  it('is named <batch code> - <customer>.csv, with characters Windows does not allow replaced', () => {
    expect(dataFileName(batch())).toBe('7250 - Acme Ltd.csv');
    expect(dataFileName(batch(), true)).toBe('7250 - Acme Ltd - Signed For 1st Class.csv');
    expect(dataFileName(batch({ accountName: 'A/B: "Co" <Ltd>' }))).toBe('7250 - A-B- -Co- -Ltd-.csv');
  });
  it('refers to a mailpiece as <job number>/<batch code>/<number>, leaving the job number out when there is none', () => {
    expect(mailpieceReference(batch(), 3)).toBe('J100/7250/3');
    expect(mailpieceReference(batch({ jobNumber: ' ' }), 3)).toBe('7250/3');
  });
  it('asks for a file of each kind the service is, and none for a plain service', () => {
    expect(kindsOf(batch())).toEqual(['SignedForData']);
    expect(kindsOf(batch({ signedFor: false, tracked: true }))).toEqual(['TrackedData']);
    expect(kindsOf(batch({ signedFor: true, tracked: true, recorded: true }))).toEqual(['SignedForData', 'TrackedData', 'RecordedData']);
    expect(kindsOf(batch({ signedFor: false }))).toEqual([]);
  });
});

describe('the CSV', () => {
  const lines = (b: DataBatch) => dataFileCsv(b).split('\r\n');
  it('has the FileMaker columns, then a row for each mailpiece, with CRLF line ends and a final line end', () => {
    const csv = dataFileCsv(batch());
    expect(csv.endsWith('\r\n')).toBe(true);
    const l = lines(batch());
    expect(l[0]).toBe('Reference,Address 1,Address 2,Address 3,Address 4,Address 5,Address 6,Postcode,Weight,Format,Service,Signed For,Despatch Date,Email Address');
    expect(l[0]!.split(',')).toEqual([...DATA_COLUMNS]);
    expect(l[1]).toBe('J100/7250/1,Mr A Smith,1 High St,Leeds,,,,LS1 1AA,42,Letter,Signed For 1st Class,Y,04/12/2026,');
    expect(l[2]!.startsWith('J100/7250/2,')).toBe(true);
    expect(l).toHaveLength(4);   // header, two rows, the empty piece after the last CRLF
    expect(csv.charCodeAt(0)).not.toBe(0xfeff);
  });
  it('has the same number of fields in every row', () => {
    const b = batch({ mailpieces: [piece(1), piece(2, { lines: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }), piece(3, { lines: [] }), piece(4, { lines: ['Flat 1, Rose Ct', 'The "Old" Mill'] })] });
    const rows = parseCsv(dataFileCsv(b));
    expect(rows).toHaveLength(5);
    for (const r of rows) expect(r).toHaveLength(DATA_COLUMNS.length);
    expect(rows[4]!.slice(1, 3)).toEqual(['Flat 1, Rose Ct', 'The "Old" Mill']);   // what was written reads back as it was
  });
  it('puts the lines beyond the sixth onto the sixth, joined with commas (and quoted)', () => {
    const l = lines(batch({ mailpieces: [piece(1, { lines: ['1', '2', '3', '4', '5', '6', '7', '8'] })] }))[1]!;
    expect(l).toContain(',1,2,3,4,5,"6, 7, 8",LS1 1AA,');
  });
  it('quotes a field with a comma, a quote or a line break, and doubles the quotes', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('Flat 1, Rose Ct')).toBe('"Flat 1, Rose Ct"');
    expect(csvField('The "Old" Mill')).toBe('"The ""Old"" Mill"');
    expect(csvField('a\nb')).toBe('"a\nb"');
    expect(lines(batch({ mailpieces: [piece(1, { lines: ['Flat 1, Rose Ct'] })] }))[1]).toContain(',"Flat 1, Rose Ct",');
  });
  it('writes N for Signed For on a tracked or recorded service, leaves an unknown weight empty, and keeps a non-ASCII name as it is', () => {
    const l = lines(batch({ signedFor: false, tracked: true, mailpieces: [piece(1, { weightG: null, lines: ['Zoë Müller'] })] }))[1]!;
    expect(l).toBe('J100/7250/1,Zoë Müller,,,,,,LS1 1AA,,Letter,Signed For 1st Class,N,04/12/2026,');
  });
  it('is just the header for a batch with no mailpieces', () => {
    expect(dataFileCsv(batch({ mailpieces: [] }))).toBe(`${DATA_COLUMNS.join(',')}\r\n`);
  });
});

interface RawB { batch_id: string; batch_code: number; job_number: string; account_name: string; postal_provider_id: number; postal_service_id: number; service: string; is_signed_for: boolean; is_tracked: boolean; is_recorded: boolean; posting_date: string }
interface RawP { unit?: string; batch_id: string; mailpiece_id: string; sequence_number: number | null; weight_g: number | null; format_name: string; postcode: string; line_no: number | null; text: string | null }
const rawBatch = (o: Partial<RawB> = {}): RawB => ({ batch_id: '1', batch_code: 7250, job_number: 'J100', account_name: 'Acme Ltd', postal_provider_id: 1, postal_service_id: 10, service: 'Signed For 1st Class', is_signed_for: true, is_tracked: false, is_recorded: false, posting_date: '2026-12-04', ...o });
const rawPiece = (o: Partial<RawP> = {}): RawP => { const p = { batch_id: '1', mailpiece_id: '500', sequence_number: 1, weight_g: 42, format_name: 'Letter', postcode: 'LS1 1AA', line_no: 1, text: 'Mr A Smith', ...o }; return { unit: `${p.batch_id}|10`, ...p }; };

/** A pool answering the batch query and the mailpiece query of the data files, and recording docket_file rows and every statement. */
function fakePool(batches: RawB[], pieces: RawP[]) {
  const calls: { sql: string; params: Record<string, unknown> }[] = [];
  const recorded: { kind: unknown; file: unknown; batch: unknown }[] = [];
  let next = 100;
  const pool = {
    request() {
      const params: Record<string, unknown> = {};
      const r = {
        input(name: string, _t: unknown, value: unknown) { params[name] = value; return r; },
        async query(text: string) {
          calls.push({ sql: text, params: { ...params } });
          if (/FROM intellidoc\.batch AS b\s+CROSS APPLY/.test(text)) return { recordset: batches };
          if (/FROM intellidoc\.mailpiece AS m/.test(text)) return { recordset: pieces };
          if (/UPDATE intellidoc\.docket_file SET postal_provider_id/.test(text)) { recorded.push({ kind: params['k'], file: params['f'], batch: params['b'] }); return { recordset: [{ id: String(next++) }] }; }
          return { recordset: [] };
        },
      };
      return r;
    },
  } as unknown as sql.ConnectionPool;
  return { pool, calls, recorded };
}

describe('loading the batches', () => {
  it('groups the rows of a mailpiece into its address lines, in order, and numbers by the sequence', async () => {
    const { pool } = fakePool([rawBatch()], [
      rawPiece({ line_no: 1, text: 'Mr A Smith' }), rawPiece({ line_no: 2, text: '1 High St' }),
      rawPiece({ mailpiece_id: '501', sequence_number: 2, line_no: 1, text: 'Ms B Jones', postcode: 'M1 1AA' }),
    ]);
    const [b] = await loadDataBatches(pool, { day: '2026-12-04' });
    expect(b).toMatchObject({ batchId: 1, batchCode: 7250, jobNumber: 'J100', signedFor: true, tracked: false, postingDate: '2026-12-04' });
    expect(b!.mailpieces.map((m) => [m.number, m.lines, m.postcode])).toEqual([[1, ['Mr A Smith', '1 High St'], 'LS1 1AA'], [2, ['Ms B Jones'], 'M1 1AA']]);
  });
  it('numbers a mailpiece with no sequence by its place in the batch, and keeps one with no address lines', async () => {
    const { pool } = fakePool([rawBatch()], [rawPiece({ sequence_number: null, line_no: null, text: null }), rawPiece({ mailpiece_id: '501', sequence_number: null, line_no: null, text: null })]);
    const [b] = await loadDataBatches(pool, { day: '2026-12-04' });
    expect(b!.mailpieces.map((m) => [m.number, m.lines])).toEqual([[1, []], [2, []]]);
  });
  it('keeps each batch to its own mailpieces', async () => {
    const { pool } = fakePool([rawBatch(), rawBatch({ batch_id: '2', batch_code: 7251 })], [rawPiece(), rawPiece({ batch_id: '2', mailpiece_id: '600' }), rawPiece({ batch_id: '2', mailpiece_id: '601', sequence_number: 2 })]);
    const got = await loadDataBatches(pool, { day: '2026-12-04' });
    expect(got.map((b) => b.mailpieces.length)).toEqual([1, 2]);
  });
  it('gives a batch whose postage was changed one entry for each service, with that service\'s mailpieces', async () => {
    const { pool } = fakePool([rawBatch(), rawBatch({ postal_service_id: 11, service: 'Signed For 2nd Class' })], [rawPiece(), rawPiece({ mailpiece_id: '501', sequence_number: 2, unit: '1|11' }), rawPiece({ mailpiece_id: '502', sequence_number: 3, unit: '1|11' })]);
    const got = await loadDataBatches(pool, { day: '2026-12-04' });
    expect(got.map((b) => [b.serviceId === undefined ? null : b.service, b.mailpieces.map((m) => m.number)])).toEqual([['Signed For 1st Class', [1]], ['Signed For 2nd Class', [2, 3]]]);
  });
  it('asks for the day, or for the codes, and for nothing else; and refuses a code that is not a whole number or a day that is not a date', async () => {
    const a = fakePool([], []);
    await loadDataBatches(a.pool, { day: '2026-12-04' });
    expect(a.calls[0]!.params['d']).toBe('2026-12-04');
    expect(a.calls[0]!.sql).toContain('l.posting_date = @day');
    const b = fakePool([], []);
    await loadDataBatches(b.pool, { codes: [7250, 7251] });
    expect(b.calls[0]!.sql).toContain('b.batch_code IN (7250,7251)');
    await expect(loadDataBatches(b.pool, { codes: [1.5] })).rejects.toThrow(/whole number/);
    await expect(loadDataBatches(b.pool, { codes: [1, NaN] })).rejects.toThrow(/whole number/);
    await expect(loadDataBatches(b.pool, { day: '2026-02-30' })).rejects.toThrow(/not a date/);
    expect(b.calls).toHaveLength(1);   // none of the refused ones reached the database
  });
  it('leaves out cancelled batches and mailpieces and plain services in the query, and asks nothing about mailpieces when no batch qualifies', async () => {
    const a = fakePool([], [rawPiece()]);
    expect(await loadDataBatches(a.pool, { day: '2026-12-04' })).toEqual([]);
    expect(a.calls).toHaveLength(1);
    const b = fakePool([rawBatch()], []);
    await loadDataBatches(b.pool, { day: '2026-12-04' });
    expect(b.calls[0]!.sql).toMatch(/current_status <> N'Cancelled'/);
    expect(b.calls[0]!.sql).toMatch(/is_signed_for = 1 OR ps\.is_tracked = 1 OR ps\.is_recorded = 1/);
    expect(b.calls[1]!.sql).toMatch(/m\.is_cancelled = 0/);
  });
});

describe('making the files', () => {
  let root: string; let folders: { signedFor: string; tracked: string; recorded: string };
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'datafiles-'));
    folders = { signedFor: join(root, 'signed'), tracked: join(root, 'tracked'), recorded: join(root, 'recorded') };
    for (const f of Object.values(folders)) await mkdir(f);
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });
  const db = () => fakePool([], []);

  it('names the files of a batch posted under two services on one day after the service, so neither replaces the other', async () => {
    const { pool } = db();
    const r = await makeDataFiles(pool, [batch(), batch({ serviceId: 11, service: 'Signed For 2nd Class' })], { folders, by: null });
    expect(r.files.map((f) => f.fileName)).toEqual(['7250 - Acme Ltd - Signed For 1st Class.csv', '7250 - Acme Ltd - Signed For 2nd Class.csv']);
    expect((await readdir(folders.signedFor)).sort()).toEqual(['7250 - Acme Ltd - Signed For 1st Class.csv', '7250 - Acme Ltd - Signed For 2nd Class.csv']);
  });

  it('writes each batch to the folder of its kind, records it in docket_file, and replaces the file when made again', async () => {
    const { pool, recorded } = db();
    const batches = [batch(), batch({ batchId: 2, batchCode: 7251, accountName: 'Beta plc', signedFor: false, tracked: true }), batch({ batchId: 3, batchCode: 7252, accountName: 'Gamma', signedFor: false, recorded: true })];
    const r = await makeDataFiles(pool, batches, { folders, by: 'sam@example.com' });
    expect(r.problems).toEqual([]);
    expect(r.files.map((f) => [f.kind, f.fileName, f.mailpieces])).toEqual([['SignedForData', '7250 - Acme Ltd.csv', 2], ['TrackedData', '7251 - Beta plc.csv', 2], ['RecordedData', '7252 - Gamma.csv', 2]]);
    expect(await readdir(folders.signedFor)).toEqual(['7250 - Acme Ltd.csv']);
    expect(await readdir(folders.tracked)).toEqual(['7251 - Beta plc.csv']);
    expect(await readdir(folders.recorded)).toEqual(['7252 - Gamma.csv']);
    expect(recorded.map((x) => [x.kind, x.file, x.batch])).toEqual([['SignedForData', '7250 - Acme Ltd.csv', 1], ['TrackedData', '7251 - Beta plc.csv', 2], ['RecordedData', '7252 - Gamma.csv', 3]]);
    expect(await readFile(join(folders.signedFor, '7250 - Acme Ltd.csv'), 'utf8')).toBe(dataFileCsv(batches[0]!));
    await makeDataFiles(pool, [batch({ mailpieces: [piece(1)] })], { folders, by: null });
    expect((await readFile(join(folders.signedFor, '7250 - Acme Ltd.csv'), 'utf8')).split('\r\n')).toHaveLength(3);
  });
  it('makes a file in each folder for a service that is more than one kind', async () => {
    const r = await makeDataFiles(db().pool, [batch({ tracked: true })], { folders, by: null });
    expect(r.files.map((f) => f.kind)).toEqual(['SignedForData', 'TrackedData']);
    expect(await readdir(folders.tracked)).toEqual(['7250 - Acme Ltd.csv']);
  });
  it('says once that a folder is not set, skips that kind, and still makes the others', async () => {
    const r = await makeDataFiles(db().pool, [batch({ tracked: true, signedFor: false }), batch({ batchId: 2, batchCode: 7251, tracked: true, signedFor: false }), batch({ batchId: 3, batchCode: 7252 })], { folders: { ...folders, tracked: '  ' }, by: null });
    expect(r.problems).toEqual(['The Tracked data folder is not set (Settings, Postal docketing).']);
    expect(r.files.map((f) => f.batchCode)).toEqual([7252]);
  });
  it('names a folder that is missing, and does not write anything for it', async () => {
    const gone = join(root, 'nowhere');
    const r = await makeDataFiles(db().pool, [batch()], { folders: { ...folders, signedFor: gone }, by: null });
    expect(r.problems).toEqual([`The 'Signed for' data folder (${gone}) does not exist or cannot be written to.`]);
    expect(r.files).toEqual([]);
  });
  it('reports a file that could not be written and goes on with the next', async () => {
    await mkdir(join(folders.signedFor, '7250 - Acme Ltd.csv'));   // a folder where the file should go, so it cannot be replaced
    const r = await makeDataFiles(db().pool, [batch(), batch({ batchId: 2, batchCode: 7251 })], { folders, by: null });
    expect(r.files.map((f) => f.batchCode)).toEqual([7251]);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatch(/^The Signed for data file for batch 7250 could not be made: /);
    expect((await readdir(folders.signedFor)).filter((f) => f.endsWith('.part'))).toEqual([]);   // the failed write left nothing behind
  });
  it('makes nothing, and does not touch the database, for no codes or no batches', async () => {
    const { pool, calls } = db();
    expect(await makeDataFilesForCodes(pool, [], { folders, by: null })).toEqual({ files: [], problems: [] });
    expect(calls).toEqual([]);
    expect(await makeDataFiles(pool, [], { folders, by: null })).toEqual({ files: [], problems: [] });
  });
  it('leaves no half-written .part file behind', async () => {
    await makeDataFiles(db().pool, [batch()], { folders, by: null });
    expect((await readdir(folders.signedFor)).some((f) => f.endsWith('.part'))).toBe(false);
  });
});

describe('merging the original and spoils parts of a batch', () => {
  it('joins parts with the same batch and posting date, in sequence order, and keeps other days apart', () => {
    const a = batch({ mailpieces: [piece(1), piece(3)] });
    const b = batch({ mailpieces: [piece(2)] });
    const later = batch({ postingDate: '2026-12-05', mailpieces: [piece(4)] });
    const other = batch({ batchId: 2, batchCode: 7251, mailpieces: [piece(1)] });
    const out = mergeDataBatches([a, later, b, other]);
    expect(out).toHaveLength(3);
    expect(out[0]!.mailpieces.map((m) => m.number)).toEqual([1, 2, 3]);
    expect(out.map((x) => [x.batchCode, x.postingDate])).toEqual([[7250, '2026-12-04'], [7250, '2026-12-05'], [7251, '2026-12-04']]);
  });
  it('keeps the parts under different services apart', () => {
    const out = mergeDataBatches([batch({ mailpieces: [piece(1)] }), batch({ serviceId: 11, service: 'Signed For 2nd Class', mailpieces: [piece(2)] }), batch({ mailpieces: [piece(3)] })]);
    expect(out.map((x) => [x.serviceId, x.mailpieces.map((m) => m.number)])).toEqual([[10, [1, 3]], [11, [2]]]);
  });
});
