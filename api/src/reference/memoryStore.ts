import { ConflictError, NotFoundError } from '../errors.js';
import { MemoryVersions, parseRowVersion } from '../db/rowVersion.js';
import * as D from './describe.js';
import { checkFormatLimits, paperInUse } from './rules.js';
import type { BankHolidayInput, BankHolidayView, InsertSizeInput, InsertSizeView, FormatInput, FormatView, HistoryEntry, PaperInput, PaperView, ReferenceStore } from './types.js';

/** In-memory store for tests and the stub server. */
export class MemoryReferenceStore implements ReferenceStore {
  paperRows: Omit<PaperView, 'rowVersion'>[] = [
    { id: 1, name: 'A4 White', batchName: 'A4 WHITE', paperCode: null, usedBy: 3 },
    { id: 2, name: 'A4 Plain', batchName: 'A4 PLAIN', paperCode: null, usedBy: 0 },
  ];
  formatRows: FormatView[] = [
    { id: 1, name: 'Letter', rank: 1, maxWeightG: 100, maxThicknessMm: 5, maxSheets: 16, maxLengthMm: 240, maxWidthMm: 165, usedBy: 2 },
    { id: 2, name: 'Large Letter', rank: 2, maxWeightG: 750, maxThicknessMm: 25, maxSheets: 125, maxLengthMm: 353, maxWidthMm: 250, usedBy: 1 },
    { id: 3, name: 'Small Parcel', rank: 3, maxWeightG: 2000, maxThicknessMm: 160, maxSheets: null, maxLengthMm: 450, maxWidthMm: 350, usedBy: 0 },
  ];
  names = ['THEOCCUPIER', 'THERESIDENT'];
  sizeRows: Omit<InsertSizeView, 'rowVersion'>[] = [{ id: 1, name: 'A4', widthMm: 210, heightMm: 297, usedBy: 2 }, { id: 2, name: 'DL', widthMm: null, heightMm: null, usedBy: 0 }];
  holidays: BankHolidayView[] = [{ date: '2026-12-25', name: 'Christmas Day' }, { date: '2026-12-28', name: 'Boxing Day (substitute day)' }];
  log: HistoryEntry[] = [];
  private next = 1;
  now = (): string => new Date().toISOString();
  private note(by: string, summary: string): void { this.log.push({ id: this.next++, changedAt: this.now(), changedBy: by, summary }); }

  private readonly v = new MemoryVersions();
  async papers(): Promise<PaperView[]> { return this.paperRows.map((p) => ({ ...p, rowVersion: this.v.token('paper', p.id) })).sort((a, b) => a.name.localeCompare(b.name)); }
  private paper(id: number): Omit<PaperView, 'rowVersion'> { const p = this.paperRows.find((x) => x.id === id); if (!p) throw new NotFoundError('Paper not found'); return p; }
  async updatePaper(id: number, input: PaperInput, by: string): Promise<void> {
    const p = this.paper(id); this.v.check('paper', id, parseRowVersion(input.rowVersion)); const line = D.describePaperChange(p, input);
    p.batchName = input.batchName; p.paperCode = input.paperCode; this.v.bump('paper', id);
    if (line) this.note(by, line);
  }
  async deletePaper(id: number, by: string): Promise<void> {
    const p = this.paper(id);
    if (p.usedBy > 0) throw paperInUse(p.name, p.usedBy);
    this.paperRows = this.paperRows.filter((x) => x.id !== id); this.note(by, D.describePaperDeleted(p.name));
  }

  async formats(): Promise<FormatView[]> { return this.formatRows.map((f) => ({ ...f })).sort((a, b) => a.rank - b.rank); }
  async updateFormat(id: number, input: FormatInput, by: string): Promise<void> {
    const f = this.formatRows.find((x) => x.id === id); if (!f) throw new NotFoundError('Postal format not found');
    checkFormatLimits(f, input, this.formatRows.filter((x) => x.id !== id));
    const line = D.describeFormatChange(f, input);
    Object.assign(f, input);
    if (line) this.note(by, line);
  }

  async insertSizes(): Promise<InsertSizeView[]> { return this.sizeRows.map((z) => ({ ...z, rowVersion: this.v.token('insert_size', z.id) })).sort((a, b) => a.name.localeCompare(b.name)); }
  async addInsertSize(name: string, by: string): Promise<InsertSizeView> {
    if (this.sizeRows.some((z) => z.name.toLowerCase() === name.toLowerCase())) throw new ConflictError(`${name} is already on the list.`);
    const z = { id: Math.max(0, ...this.sizeRows.map((x) => x.id)) + 1, name, widthMm: null, heightMm: null, usedBy: 0 };
    this.sizeRows.push(z); this.note(by, D.describeInsertSizeAdded(name)); return { ...z, rowVersion: this.v.token('insert_size', z.id) };
  }
  async updateInsertSize(id: number, input: InsertSizeInput, by: string): Promise<void> {
    const z = this.sizeRows.find((x) => x.id === id); if (!z) throw new NotFoundError('Size not found');
    this.v.check('insert_size', id, parseRowVersion(input.rowVersion));
    const line = D.describeInsertSizeChange(z, input);
    z.widthMm = input.widthMm; z.heightMm = input.heightMm; this.v.bump('insert_size', id);
    if (line) this.note(by, line);
  }
  async deleteInsertSize(id: number, by: string): Promise<void> {
    const z = this.sizeRows.find((x) => x.id === id); if (!z) throw new NotFoundError('Size not found');
    if (z.usedBy > 0) throw new ConflictError(`${z.name} is used by ${z.usedBy} insert${z.usedBy === 1 ? '' : 's'}, so it cannot be removed. Change those inserts first.`);
    this.sizeRows = this.sizeRows.filter((x) => x.id !== id); this.note(by, D.describeInsertSizeDeleted(z.name));
  }

  async anonymous(): Promise<string[]> { return [...this.names].sort(); }
  async addAnonymous(text: string, by: string): Promise<string> {
    if (this.names.includes(text)) throw new ConflictError(`${text} is already on the list.`);
    this.names.push(text); this.note(by, D.describeAnonymousAdded(text)); return text;
  }
  async deleteAnonymous(text: string, by: string): Promise<void> {
    if (!this.names.includes(text)) throw new NotFoundError('Not on the list');
    this.names = this.names.filter((n) => n !== text); this.note(by, D.describeAnonymousDeleted(text));
  }
  async bankHolidays(): Promise<BankHolidayView[]> { return [...this.holidays].sort((a, b) => a.date.localeCompare(b.date)); }
  async addBankHoliday(input: BankHolidayInput, by: string): Promise<BankHolidayView> {
    if (this.holidays.some((h) => h.date === input.date)) throw new ConflictError(`${input.date} is already on the list.`);
    this.holidays.push({ ...input }); this.note(by, D.describeBankHolidayAdded(input.date, input.name)); return { ...input };
  }
  async deleteBankHoliday(date: string, by: string): Promise<void> {
    const h = this.holidays.find((x) => x.date === date);
    if (!h) throw new NotFoundError('Not on the list');
    this.holidays = this.holidays.filter((x) => x !== h); this.note(by, D.describeBankHolidayDeleted(date, h.name));
  }
  async history(limit: number): Promise<HistoryEntry[]> { return [...this.log].reverse().slice(0, limit); }
}
