import sql from 'mssql';
import { assertCurrent, parseRowVersion, rowVersionToken } from '../db/rowVersion.js';
import { transactionAs } from '../db/transaction.js';
import { ConflictError, NotFoundError } from '../errors.js';
import * as D from './describe.js';
import { checkFormatLimits, paperInUse } from './rules.js';
import type { BankHolidayInput, BankHolidayView, InsertSizeInput, InsertSizeView, FormatInput, FormatView, HistoryEntry, PaperInput, PaperView, ReferenceStore } from './types.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** The SQL behind the Settings Paper, Postal formats and Anonymous addressees tabs. Every change writes its audit line (entity 'reference') in the same transaction. */
export class MssqlReferenceStore implements ReferenceStore {
  constructor(private readonly pool: sql.ConnectionPool) {}

  private async tx<T>(by: string, fn: (t: sql.Transaction) => Promise<T>): Promise<T> { return transactionAs(this.pool, by, fn); }
  private async audit(t: sql.Transaction, by: string, summary: string): Promise<void> {
    await new sql.Request(t).input('by', sql.NVarChar(200), by).input('s', sql.NVarChar(1000), summary.slice(0, 1000))
      .query(`INSERT INTO intellidoc.audit_log (changed_by, entity, entity_id, summary) VALUES (@by, N'reference', 0, @s)`);
  }

  private async paperRows(t: sql.Transaction | null, id?: number): Promise<PaperView[]> {
    const req = t ? new sql.Request(t) : this.pool.request();
    if (id !== undefined) req.input('i', sql.Int, id);
    const rows = (await req.query(`
      SELECT p.paper_id, p.row_version, p.name, p.batch_name, p.paper_code, (SELECT COUNT(*) FROM intellidoc.option_set AS o WHERE o.paper_id = p.paper_id) AS used_by
      FROM intellidoc.paper AS p ${id !== undefined ? 'WHERE p.paper_id = @i' : ''} ORDER BY p.name`)).recordset as R[];
    return rows.map((r) => ({ id: r.paper_id, rowVersion: rowVersionToken(r.row_version), name: r.name, batchName: r.batch_name, paperCode: r.paper_code ?? null, usedBy: Number(r.used_by) }));
  }
  async papers(): Promise<PaperView[]> { return this.paperRows(null); }
  async updatePaper(id: number, input: PaperInput, by: string): Promise<void> {
    const rowVersion = parseRowVersion(input.rowVersion);
    await this.tx(by, async (t) => {
      await assertCurrent(t, 'paper', 'paper_id', id, rowVersion, 'Paper');
      const old = (await this.paperRows(t, id))[0]; if (!old) throw new NotFoundError('Paper not found');
      const line = D.describePaperChange(old, input); if (!line) return;
      await new sql.Request(t).input('i', sql.Int, id).input('b', sql.NVarChar(100), input.batchName).input('c', sql.NVarChar(50), input.paperCode)
        .query('UPDATE intellidoc.paper SET batch_name = @b, paper_code = @c WHERE paper_id = @i');
      await this.audit(t, by, line);
    });
  }
  async deletePaper(id: number, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const old = (await this.paperRows(t, id))[0]; if (!old) throw new NotFoundError('Paper not found');
      if (old.usedBy > 0) throw paperInUse(old.name, old.usedBy);
      await new sql.Request(t).input('i', sql.Int, id).query('DELETE FROM intellidoc.paper WHERE paper_id = @i');
      await this.audit(t, by, D.describePaperDeleted(old.name));
    });
  }

  private async formatRows(t: sql.Transaction | null): Promise<FormatView[]> {
    const req = t ? new sql.Request(t) : this.pool.request();
    const rows = (await req.query(`
      SELECT f.postal_format_id, f.name, f.rank_order, f.max_weight_g, f.max_thickness_mm, f.max_sheets, f.max_length_mm, f.max_width_mm,
             (SELECT COUNT(*) FROM intellidoc.postal_service AS s WHERE s.postal_format_id = f.postal_format_id) AS used_by
      FROM intellidoc.postal_format AS f ORDER BY f.rank_order`)).recordset as R[];
    return rows.map((r) => ({ id: r.postal_format_id, name: r.name, rank: r.rank_order, maxWeightG: r.max_weight_g, maxThicknessMm: num(r.max_thickness_mm), maxSheets: num(r.max_sheets), maxLengthMm: Number(r.max_length_mm), maxWidthMm: Number(r.max_width_mm), usedBy: Number(r.used_by) }));
  }
  async formats(): Promise<FormatView[]> { return this.formatRows(null); }
  async updateFormat(id: number, input: FormatInput, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const all = await this.formatRows(t); const f = all.find((x) => x.id === id); if (!f) throw new NotFoundError('Postal format not found');
      checkFormatLimits(f, input, all.filter((x) => x.id !== id));
      const line = D.describeFormatChange(f, input); if (!line) return;
      await new sql.Request(t).input('i', sql.Int, id).input('w', sql.Int, input.maxWeightG).input('th', sql.Decimal(6, 2), input.maxThicknessMm).input('s', sql.Int, input.maxSheets)
        .input('mw', sql.Decimal(7, 2), input.maxLengthMm).input('mh', sql.Decimal(7, 2), input.maxWidthMm)
        .query('UPDATE intellidoc.postal_format SET max_weight_g = @w, max_thickness_mm = @th, max_sheets = @s, max_length_mm = @mw, max_width_mm = @mh WHERE postal_format_id = @i');
      await this.audit(t, by, line);
    });
  }

  async anonymous(): Promise<string[]> {
    return ((await this.pool.request().query('SELECT normalised_text FROM intellidoc.anonymous_addressee ORDER BY normalised_text')).recordset as R[]).map((r) => r.normalised_text as string);
  }
  async addAnonymous(text: string, by: string): Promise<string> {
    await this.tx(by, async (t) => {
      const have = (await new sql.Request(t).input('n', sql.NVarChar(200), text).query('SELECT 1 AS x FROM intellidoc.anonymous_addressee WHERE normalised_text = @n')).recordset.length;
      if (have) throw new ConflictError(`${text} is already on the list.`);
      await new sql.Request(t).input('n', sql.NVarChar(200), text).query('INSERT INTO intellidoc.anonymous_addressee (normalised_text) VALUES (@n)');
      await this.audit(t, by, D.describeAnonymousAdded(text));
    });
    return text;
  }
  async deleteAnonymous(text: string, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const r = await new sql.Request(t).input('n', sql.NVarChar(200), text).query('DELETE FROM intellidoc.anonymous_addressee WHERE normalised_text = @n');
      if (!r.rowsAffected[0]) throw new NotFoundError('Not on the list');
      await this.audit(t, by, D.describeAnonymousDeleted(text));
    });
  }

  async bankHolidays(): Promise<BankHolidayView[]> {
    return ((await this.pool.request().query(`SELECT CONVERT(CHAR(10), holiday_date, 23) AS d, name FROM intellidoc.bank_holiday ORDER BY holiday_date`)).recordset as R[]).map((r) => ({ date: r.d as string, name: r.name as string }));
  }
  async addBankHoliday(input: BankHolidayInput, by: string): Promise<BankHolidayView> {
    await this.tx(by, async (t) => {
      const have = (await new sql.Request(t).input('d', sql.VarChar(10), input.date).query('SELECT 1 AS x FROM intellidoc.bank_holiday WHERE holiday_date = CONVERT(DATE, @d, 23)')).recordset.length;
      if (have) throw new ConflictError(`${input.date} is already on the list.`);
      await new sql.Request(t).input('d', sql.VarChar(10), input.date).input('n', sql.NVarChar(100), input.name).query('INSERT INTO intellidoc.bank_holiday (holiday_date, name) VALUES (CONVERT(DATE, @d, 23), @n)');
      await this.audit(t, by, D.describeBankHolidayAdded(input.date, input.name));
    });
    return { ...input };
  }
  async deleteBankHoliday(date: string, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const was = (await new sql.Request(t).input('d', sql.VarChar(10), date).query(`SELECT name FROM intellidoc.bank_holiday WHERE holiday_date = CONVERT(DATE, @d, 23)`)).recordset[0] as R | undefined;
      if (!was) throw new NotFoundError('Not on the list');
      await new sql.Request(t).input('d', sql.VarChar(10), date).query('DELETE FROM intellidoc.bank_holiday WHERE holiday_date = CONVERT(DATE, @d, 23)');
      await this.audit(t, by, D.describeBankHolidayDeleted(date, was.name as string));
    });
  }

  async insertSizes(): Promise<InsertSizeView[]> {
    const rows = (await this.pool.request().query(`SELECT z.insert_size_id, z.row_version, z.name, z.width_mm, z.height_mm, (SELECT COUNT(*) FROM intellidoc.stock_item s WHERE s.insert_size_id = z.insert_size_id) AS used FROM intellidoc.insert_size z ORDER BY z.name`)).recordset as R[];
    return rows.map((r) => ({ id: r.insert_size_id, rowVersion: rowVersionToken(r.row_version), name: r.name, widthMm: num(r.width_mm), heightMm: num(r.height_mm), usedBy: r.used }));
  }
  async addInsertSize(name: string, by: string): Promise<InsertSizeView> {
    return this.tx(by, async (t) => {
      if ((await new sql.Request(t).input('n', sql.NVarChar(30), name).query('SELECT 1 AS x FROM intellidoc.insert_size WHERE name = @n')).recordset.length) throw new ConflictError(`${name} is already on the list.`);
      const added = (await new sql.Request(t).input('n', sql.NVarChar(30), name).query('INSERT INTO intellidoc.insert_size (name) OUTPUT INSERTED.insert_size_id AS id, INSERTED.row_version AS rv VALUES (@n)')).recordset[0] as { id: number; rv: Buffer };
      const id = added.id;
      await this.audit(t, by, D.describeInsertSizeAdded(name));
      return { id, rowVersion: rowVersionToken(added.rv), name, widthMm: null, heightMm: null, usedBy: 0 };
    });
  }
  async updateInsertSize(id: number, input: InsertSizeInput, by: string): Promise<void> {
    const rowVersion = parseRowVersion(input.rowVersion);
    await this.tx(by, async (t) => {
      await assertCurrent(t, 'insert_size', 'insert_size_id', id, rowVersion, 'Size');
      const z = (await new sql.Request(t).input('i', sql.Int, id).query('SELECT name, width_mm, height_mm FROM intellidoc.insert_size WHERE insert_size_id = @i')).recordset[0] as R | undefined;
      if (!z) throw new NotFoundError('Size not found');
      const line = D.describeInsertSizeChange({ name: z.name, widthMm: num(z.width_mm), heightMm: num(z.height_mm) }, input); if (!line) return;
      await new sql.Request(t).input('i', sql.Int, id).input('w', sql.Decimal(7, 2), input.widthMm).input('h', sql.Decimal(7, 2), input.heightMm)
        .query('UPDATE intellidoc.insert_size SET width_mm = @w, height_mm = @h WHERE insert_size_id = @i');
      await this.audit(t, by, line);
    });
  }
  async deleteInsertSize(id: number, by: string): Promise<void> {
    await this.tx(by, async (t) => {
      const z = (await new sql.Request(t).input('i', sql.Int, id).query('SELECT name, (SELECT COUNT(*) FROM intellidoc.stock_item s WHERE s.insert_size_id = @i) AS used FROM intellidoc.insert_size WHERE insert_size_id = @i')).recordset[0] as R | undefined;
      if (!z) throw new NotFoundError('Size not found');
      if (z.used > 0) throw new ConflictError(`${z.name} is used by ${z.used} insert${z.used === 1 ? '' : 's'}, so it cannot be removed. Change those inserts first.`);
      await new sql.Request(t).input('i', sql.Int, id).query('DELETE FROM intellidoc.insert_size WHERE insert_size_id = @i');
      await this.audit(t, by, D.describeInsertSizeDeleted(z.name));
    });
  }

  async history(limit: number): Promise<HistoryEntry[]> {
    const rows = (await this.pool.request().input('n', sql.Int, limit).query(`SELECT TOP (@n) audit_id, changed_at, changed_by, summary FROM intellidoc.audit_log WHERE entity = N'reference' ORDER BY audit_id DESC`)).recordset as R[];
    return rows.map((r) => ({ id: Number(r.audit_id), changedAt: (r.changed_at as Date).toISOString(), changedBy: r.changed_by, summary: r.summary }));
  }
}
