import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { ProductionSummaryScheduler, ukClock, type SummaryDeps } from '../src/productionSummary/auto.js';
import { buildProductionSummary, summaryFileName, ukDateText, type SummaryBatch } from '../src/productionSummary/data.js';
import { daySelected, formatDays, parseDays, parseTime } from '../src/productionSummary/days.js';
import { buildSummaryEmail, sendSummaryEmail } from '../src/productionSummary/email.js';
import { renderProductionSummary } from '../src/productionSummary/pdf.js';
import type { SummarySettings } from '../src/productionSummary/settings.js';
import type { Mailer } from '../src/mail.js';
import { loadProductionSummary } from '../src/productionSummary/query.js';

const B = (customer: string, brand: string | null, batchCode: number, department = 'Hand enclosing', mailpieces = 1, over: Partial<SummaryBatch> = {}): SummaryBatch =>
  ({ customer, brand, batchCode, department, provider: 'The Delivery Group', format: 'Letter', service: 'Mailmark Economy Unsorted', mailpieces, ...over });

describe('buildProductionSummary', () => {
  const s = buildProductionSummary('2026-12-10', [
    B('Uinsure Commercial', null, 82888, 'Hand enclosing', 2, { provider: 'Royal Mail', service: '1st Class' }),
    B('Uinsure', 'M&S', 82936, 'Hand enclosing', 23, { format: 'Large Letter', service: 'Handsort' }),
    B('Uinsure', 'Leeds Building Society', 82945, 'Hand enclosing', 3),
    B('Uinsure', null, 82938, 'Hand enclosing', 2),
    B('B-hive (Vegner Group Partners)', null, 82958, 'Machine enclosing', 753),
    B('B-hive (Vegner Group Partners)', null, 82956, 'Machine enclosing', 156),
    B('Centrick', null, 82920, 'Reception', 4),
    B('Cancelled Co', null, 82999, 'Hand enclosing', 0),
  ]);
  it('lists customers A to Z, a customer’s own batches before its brands, brands A to Z, and batches in code order', () => {
    expect(s.groups.map((g) => `${g.customer}${g.brand ? ` / ${g.brand}` : ''}`)).toEqual(['B-hive (Vegner Group Partners)', 'Centrick', 'Uinsure', 'Uinsure / Leeds Building Society', 'Uinsure / M&S', 'Uinsure Commercial']);
    expect(s.groups[0]!.rows.map((r) => r.batchCode)).toEqual([82956, 82958]);
  });
  it('uses the codes production knows (ME, HP, RC) and leaves out a batch with no mailpieces', () => {
    expect(s.groups.flatMap((g) => g.rows).map((r) => [r.batchCode, r.enclosing])).toEqual([[82956, 'ME'], [82958, 'ME'], [82920, 'RC'], [82938, 'HP'], [82945, 'HP'], [82936, 'HP'], [82888, 'HP']]);
    expect(s.groups.some((g) => g.customer === 'Cancelled Co')).toBe(false);
  });
  it('totals the batches and mailpieces', () => { expect(s).toMatchObject({ mailingDate: '2026-12-10', batches: 7, mailpieces: 156 + 753 + 4 + 2 + 3 + 23 + 2 }); });
  it('is empty when nothing is due', () => { expect(buildProductionSummary('2026-12-10', [])).toEqual({ mailingDate: '2026-12-10', groups: [], batches: 0, mailpieces: 0 }); });
});

describe('names and days', () => {
  it('writes the date and the file name like the FileMaker report', () => {
    expect(ukDateText('2026-12-10')).toBe('10/12/2026');
    expect(summaryFileName('2026-12-10')).toBe('IntelliDoc_Production_Summary_10-12-26.pdf');
  });
  it('reads and writes the days setting in week order', () => {
    expect(parseDays('Fri, Mon,Wed')).toEqual(['Mon', 'Wed', 'Fri']);
    expect(parseDays('Mon,Funday')).toBeNull();
    expect(parseDays('')).toEqual([]);
    expect(formatDays(['Sun', 'Mon', 'Mon', 'Nope'])).toBe('Mon,Sun');
  });
  it('maps JavaScript weekdays (0 is Sunday) to the setting’s days', () => {
    const days = parseDays('Mon,Fri')!;
    expect([0, 1, 2, 3, 4, 5, 6].map((d) => daySelected(days, d))).toEqual([false, true, false, false, false, true, false]);
  });
  it('reads a time of day', () => { expect(parseTime('06:00')).toBe(360); expect(parseTime('23:59')).toBe(1439); for (const bad of ['24:00', '6:00', '06:60', '', 'six']) expect(parseTime(bad)).toBeNull(); });
  it('gives the UK date, minutes and weekday, summer and winter', () => {
    expect(ukClock(new Date('2026-12-10T06:05:00Z'))).toEqual({ date: '2026-12-10', minutes: 365, weekday: 4 });
    expect(ukClock(new Date('2026-07-01T05:30:00Z'))).toEqual({ date: '2026-07-01', minutes: 390, weekday: 3 });   // BST: 06:30
    expect(ukClock(new Date('2026-07-01T23:30:00Z'))).toEqual({ date: '2026-07-02', minutes: 30, weekday: 4 });
  });
});

describe('renderProductionSummary', () => {
  it('draws a PDF, and runs onto more pages when there are many batches', async () => {
    const few = await PDFDocument.load(await renderProductionSummary(buildProductionSummary('2026-12-10', [B('A Co', null, 1)])));
    expect(few.getPageCount()).toBe(1);
    const many = buildProductionSummary('2026-12-10', Array.from({ length: 120 }, (_, i) => B(`Customer ${String(i % 12).padStart(2, '0')}`, i % 3 === 0 ? 'Brand' : null, 1000 + i, 'Machine enclosing', i + 1)));
    const doc = await PDFDocument.load(await renderProductionSummary(many));
    expect(doc.getPageCount()).toBeGreaterThan(2);
    expect(doc.getTitle()).toBe('Production Summary - 10/12/2026');
  });
  it('says so when nothing is due', async () => {
    const doc = await PDFDocument.load(await renderProductionSummary(buildProductionSummary('2026-12-10', [])));
    expect(doc.getPageCount()).toBe(1);
  });
});

describe('the e-mail', () => {
  const s = buildProductionSummary('2026-12-10', [B('A Co', null, 1, 'Hand enclosing', 5), B('A Co', 'Brand', 2, 'Machine enclosing', 1500)]);
  it('names the date, the counts and the attached file', () => {
    const m = buildSummaryEmail(s);
    expect(m.subject).toBe('IntelliDoc Production Summary - 10/12/2026');
    expect(m.attachmentName).toBe('IntelliDoc_Production_Summary_10-12-26.pdf');
    expect(m.text).toContain('Thursday 10 December 2026');
    expect(m.text).toContain('Customers: 1'); expect(m.text).toContain('Batches: 2'); expect(m.text).toContain('Mailpieces: 1,505');
  });
  const mailer = (over: Partial<Mailer> & { fail?: string } = {}): Mailer & { sent: { to: string[]; cc?: string[]; name?: string }[] } => {
    const sent: { to: string[]; cc?: string[]; name?: string }[] = [];
    return { sent, ...over, send: async (to, _subject, _text, o) => { if (over.fail) throw new Error(over.fail); sent.push({ to, cc: o?.cc, name: o?.attachments?.[0]?.filename }); } };
  };
  it('sends to the first address with the rest on Cc, with the PDF attached', async () => {
    const m = mailer();
    expect(await sendSummaryEmail(m, ['a@x.com', 'b@x.com'], s, new Uint8Array([1]))).toEqual({ sent: true, to: ['a@x.com'], cc: ['b@x.com'], error: null });
    expect(m.sent).toEqual([{ to: ['a@x.com'], cc: ['b@x.com'], name: 'IntelliDoc_Production_Summary_10-12-26.pdf' }]);
  });
  it('comes back with a reason, not an exception, when it cannot be sent', async () => {
    expect((await sendSummaryEmail(mailer({ unavailable: async () => 'E-mail is switched off.' }), ['a@x.com'], s, new Uint8Array())).error).toBe('E-mail is switched off.');
    expect((await sendSummaryEmail(mailer(), [], s, new Uint8Array())).error).toMatch(/No production summary e-mail recipients/);
    expect((await sendSummaryEmail(mailer({ fail: 'relay denied' }), ['a@x.com'], s, new Uint8Array())).error).toBe('The mail server refused it: relay denied');
  });
});

describe('ProductionSummaryScheduler', () => {
  const settings = (o: Partial<SummarySettings> = {}): SummarySettings => ({ automatic: true, minutes: 360, days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], skipBankHolidays: true, folder: '\\\\srv\\summaries', recipients: ['a@x.com'], ...o });
  interface Over { s: SummarySettings; at: string; holidays: string[]; made: boolean; folderProblem: string | null; emailError: string | null; loadError: string }
  function make(over: Partial<Over> = {}) {
    const log: [string, string][] = []; const saved: string[] = []; const emailed: string[] = []; const recorded: unknown[] = []; const state = { made: over.made ?? false, marked: 0 };
    const summary = buildProductionSummary('2026-12-10', [B('A Co', null, 1, 'Hand enclosing', 5)]);
    const deps: SummaryDeps = {
      settings: async () => over.s ?? settings(), isBankHoliday: async (d) => (over.holidays ?? []).includes(d), alreadyMade: async () => state.made,
      load: async (d) => { if (over.loadError) throw new Error(over.loadError); return { ...summary, mailingDate: d }; },
      render: async () => new Uint8Array([1, 2, 3]), save: async (folder, name) => { saved.push(`${folder}|${name}`); return name; }, folderProblem: async () => over.folderProblem ?? null,
      email: async (r, s) => { if (over.emailError) return { sent: false, to: [], cc: [], error: over.emailError }; emailed.push(`${r.join(',')}|${s.mailingDate}`); return { sent: true, to: [r[0]!], cc: r.slice(1), error: null }; },
      record: async (d, r) => { state.made = true; recorded.push([d, r]); }, markEmailed: async () => { state.marked++; },
      log: (l, m) => log.push([l, m]), now: () => new Date(over.at ?? '2026-12-10T06:05:00Z'),
    };
    return { s: new ProductionSummaryScheduler(deps), log, saved, emailed, recorded, state };
  }

  it('makes the report once on a chosen day after the time: saves it, e-mails it, records it, and says what it did', async () => {
    const t = make();
    await t.s.run(); await t.s.run(); await t.s.run();
    expect(t.saved).toEqual(['\\\\srv\\summaries|IntelliDoc_Production_Summary_10-12-26.pdf']);
    expect(t.emailed).toEqual(['a@x.com|2026-12-10']);
    expect(t.recorded).toEqual([['2026-12-10', { fileName: 'IntelliDoc_Production_Summary_10-12-26.pdf', batches: 1, mailpieces: 5 }]]);
    expect(t.state.marked).toBe(1);
    expect(t.log).toEqual([['info', 'Production summary for 10/12/2026: 1 batch(es), 5 mailpiece(s); saved as IntelliDoc_Production_Summary_10-12-26.pdf; e-mailed to a@x.com']]);
  });
  it('does nothing when it is off, before the time, or on a day that is not ticked', async () => {
    for (const t of [make({ s: settings({ automatic: false }) }), make({ at: '2026-12-10T05:59:00Z' }), make({ at: '2026-12-12T07:00:00Z' }), make({ s: settings({ days: ['Mon'] }) })]) {
      await t.s.run(); expect(t.saved).toEqual([]); expect(t.emailed).toEqual([]); expect(t.log).toEqual([]);
    }
  });
  it('goes by UK time: 06:00 in summer is 05:00 UTC', async () => {
    const early = make({ at: '2026-07-01T04:59:00Z' }); await early.s.run(); expect(early.saved).toEqual([]);
    const on = make({ at: '2026-07-01T05:00:00Z' }); await on.s.run(); expect(on.saved).toHaveLength(1);
  });
  it('honours a time with minutes', async () => {
    const t = make({ s: settings({ minutes: 6 * 60 + 30 }), at: '2026-12-10T06:29:00Z' }); await t.s.run(); expect(t.saved).toEqual([]);
    const u = make({ s: settings({ minutes: 6 * 60 + 30 }), at: '2026-12-10T06:30:00Z' }); await u.s.run(); expect(u.saved).toHaveLength(1);
  });
  it('skips a bank holiday on a ticked day when bank holidays are excluded, and makes it when they are not', async () => {
    const skipped = make({ at: '2026-12-25T07:00:00Z', holidays: ['2026-12-25'] }); await skipped.s.run();
    expect(skipped.saved).toEqual([]); expect(skipped.log).toEqual([]);
    const made = make({ at: '2026-12-25T07:00:00Z', holidays: ['2026-12-25'], s: settings({ skipBankHolidays: false }) }); await made.s.run();
    expect(made.saved).toEqual(['\\\\srv\\summaries|IntelliDoc_Production_Summary_25-12-26.pdf']);
  });
  it('makes the report on a Saturday when Saturday is ticked', async () => {
    const t = make({ at: '2026-12-12T07:00:00Z', s: settings({ days: ['Mon', 'Sat'] }) }); await t.s.run();
    expect(t.saved).toHaveLength(1);
  });
  it('only saves when there are no recipients, and only e-mails when there is no folder', async () => {
    const a = make({ s: settings({ recipients: [] }) }); await a.s.run();
    expect(a.saved).toHaveLength(1); expect(a.emailed).toEqual([]); expect(a.log[0]![1]).not.toMatch(/e-mailed/);
    const b = make({ s: settings({ folder: '' }) }); await b.s.run();
    expect(b.saved).toEqual([]); expect(b.emailed).toHaveLength(1); expect(b.recorded).toEqual([['2026-12-10', { fileName: null, batches: 1, mailpieces: 5 }]]);
  });
  it('says once that there is nowhere to send it, and makes nothing', async () => {
    const t = make({ s: settings({ folder: '', recipients: [] }) });
    await t.s.run(); await t.s.run();
    expect(t.recorded).toEqual([]); expect(t.log).toHaveLength(1); expect(t.log[0]![0]).toBe('warn');
  });
  it('says once that the folder cannot be used, makes nothing and tries again the next minute', async () => {
    const t = make({ folderProblem: 'The production summary folder (x) does not exist or cannot be written to.' });
    await t.s.run(); await t.s.run();
    expect(t.saved).toEqual([]); expect(t.emailed).toEqual([]); expect(t.recorded).toEqual([]);
    expect(t.log).toEqual([['error', 'The production summary for 10/12/2026 is not made: The production summary folder (x) does not exist or cannot be written to.']]);
  });
  it('logs an e-mail that did not go as an error, still records the report, and does not send it again', async () => {
    const t = make({ emailError: 'No mail server is set up' });
    await t.s.run(); await t.s.run();
    expect(t.recorded).toHaveLength(1); expect(t.state.marked).toBe(0);
    expect(t.log.map(([l]) => l)).toEqual(['error', 'info']);
    expect(t.log[1]![1]).toMatch(/NOT e-mailed: No mail server is set up/);
  });
  it('logs a failure once and carries on trying', async () => {
    const t = make({ loadError: 'db down' });
    await t.s.run(); await t.s.run();
    expect(t.log).toEqual([['error', 'Production summary: db down']]); expect(t.recorded).toEqual([]);
  });
  it('does not start a second run while one is going', async () => {
    let release!: () => void; let started = 0;
    const s = new ProductionSummaryScheduler({
      settings: async () => { started++; await new Promise<void>((r) => { release = r; }); return settings({ automatic: false }); }, isBankHoliday: async () => false, alreadyMade: async () => false,
      load: async () => { throw new Error('unused'); }, render: async () => new Uint8Array(), save: async () => '', folderProblem: async () => null, email: async () => ({ sent: true, to: [], cc: [], error: null }),
      record: async () => undefined, markEmailed: async () => undefined, log: () => undefined, now: () => new Date(),
    });
    const first = s.run(); await s.run(); release(); await first;
    expect(started).toBe(1);
  });
});

describe('loadProductionSummary', () => {
  it('binds the date without a driver type, so the API can use it with its own pool', async () => {
    const inputs: unknown[][] = [];
    const request = { input: (...a: unknown[]) => { inputs.push(a); return request; }, query: async () => ({ recordset: [] }) };
    const out = await loadProductionSummary({ request: () => request } as never, '2026-12-10');
    expect(inputs).toEqual([['d', '2026-12-10']]);
    expect(out.mailingDate).toBe('2026-12-10');
  });
});
