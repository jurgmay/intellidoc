import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import type sql from 'mssql';
import type { Mailer, MailOptions } from '../src/mail.js';
import { buildGroups, type DocketRow } from '../src/dockets/data.js';
import { buildDocketEmail, docketRecipients, longDate } from '../src/dockets/email.js';
import { makeDockets } from '../src/dockets/make.js';
import { DocketScheduler, ukNow, type SchedulerDeps } from '../src/dockets/auto.js';
import type { DocketSettings } from '../src/dockets/settings.js';
import { assertIsoDate } from '../src/dockets/query.js';

interface Raw { batch_id: string; batch_code: number; job_number: string; account_name: string; postal_provider_id: number; provider: string; postal_service_id: number; service: string; format_name: string; band_g: number | null; country_code: string | null; mailpieces: number; heaviest_g: number | null }
const raw = (o: Partial<Raw> = {}): Raw => ({ batch_id: '1', batch_code: 7001, job_number: 'J100', account_name: 'Acme Ltd', postal_provider_id: 1, provider: 'Royal Mail', postal_service_id: 10, service: '2nd Class', format_name: 'Letter', band_g: 100, country_code: 'GB ', mailpieces: 4, heaviest_g: 30, ...o });

/** A pool that answers the few statements the docket code runs, and remembers every statement with its parameters. */
function fakePool(rows: Raw[]) {
  const calls: { sql: string; params: Record<string, unknown> }[] = [];
  let next = 100;
  const pool = {
    request() {
      const params: Record<string, unknown> = {};
      const r = {
        input(name: string, _type: unknown, value: unknown) { params[name] = value; return r; },
        async query(text: string) {
          calls.push({ sql: text, params: { ...params } });
          if (/SELECT DISTINCT e\.batch_id/.test(text)) return { recordset: rows };
          if (/UPDATE intellidoc\.docket_file SET postal_provider_id/.test(text)) return { recordset: [{ id: String(next++) }] };
          return { recordset: [] };
        },
      };
      return r;
    },
  } as unknown as sql.ConnectionPool;
  return { pool, calls };
}

class FakeMailer implements Mailer {
  configured: boolean | undefined = true;
  sent: { to: string[]; subject: string; text: string; options: MailOptions }[] = [];
  fail: Error | null = null;
  async send(to: string[], subject: string, text: string, options: MailOptions = {}): Promise<void> {
    if (this.fail) throw this.fail;
    this.sent.push({ to, subject, text, options });
  }
}

describe('docket e-mail', () => {
  const g = buildGroups(['7001', '7002'].map((c, i): DocketRow => ({ batchId: i + 1, batchCode: Number(c), jobNumber: i ? '' : 'J100', accountName: i ? 'Beta plc' : 'Acme Ltd', providerId: 1, provider: 'Royal Mail', serviceId: 10,
    service: i ? 'International Standard' : '2nd Class', format: 'Letter', bandG: 100, countryCode: 'GB', mailpieces: i ? 1 : 12000, heaviestG: 20 })))[0]!;
  it('says what is on the docket and what is attached', () => {
    const m = buildDocketEmail(g, '2026-12-04', ['a.xlsx', 'b.xlsx']);
    expect(m.subject).toBe('IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026)');
    expect(m.text).toContain('ROYAL MAIL - 2ND CLASS');
    expect(m.text).toContain('Posting date: Friday 4 December 2026');
    expect(m.text).toContain('Batches: 1');
    expect(m.text).toContain('J100 - Acme Ltd - batch 7001: 12,000 mailpieces');
    expect(m.text).toMatch(/Attached:\n {2}a\.xlsx\n {2}b\.xlsx/);
  });
  it('writes a long date and picks the To and Cc', () => {
    expect(longDate('2026-12-25')).toBe('Friday 25 December 2026');
    expect(docketRecipients(['a@x.com', 'B@x.com', 'A@X.com', 'c@x.com'])).toEqual({ to: ['a@x.com'], cc: ['B@x.com', 'c@x.com'] });
    expect(docketRecipients([])).toEqual({ to: [], cc: [] });
  });
  it('refuses a date that is not one', () => {
    expect(assertIsoDate('2026-02-28')).toBe('2026-02-28');
    for (const bad of ['2026-02-30', '04-12-2026', '2026-13-01', '', "2026-12-04'; DROP"]) expect(() => assertIsoDate(bad)).toThrow(/not a date/);
  });
});

describe('ukNow', () => {
  it('gives the UK day and hour, in summer and winter', () => {
    expect(ukNow(new Date('2026-12-04T16:30:00Z'))).toEqual({ date: '2026-12-04', hour: 16 });
    expect(ukNow(new Date('2026-07-01T23:30:00Z'))).toEqual({ date: '2026-07-02', hour: 0 });
    expect(ukNow(new Date('2026-07-01T22:59:00Z'))).toEqual({ date: '2026-07-01', hour: 23 });
  });
});

describe('makeDockets', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'dockets-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  const rows = [
    raw(), raw({ mailpieces: 2, band_g: 250, country_code: 'FR' }),
    raw({ batch_id: '2', batch_code: 7002, job_number: 'J200', account_name: 'Beta plc', service: 'International Standard', postal_service_id: 20, format_name: 'Large Letter', band_g: 500, country_code: 'DE', mailpieces: 6, heaviest_g: 400 }),
    raw({ batch_id: '3', batch_code: 7003, job_number: 'J300', account_name: 'Gamma', postal_provider_id: 2, provider: 'DPD', postal_service_id: 30, service: 'Next Day', format_name: 'Small Parcel', band_g: 2000, mailpieces: 1 }),
  ];
  const opts = (mailer: Mailer, over: Record<string, unknown> = {}) => ({ postingDate: '2026-12-04', folder: dir, recipients: ['admin@x.com', 'boss@x.com'], email: false, mailer, by: 'jo' as string | null, ...over });

  it('saves a summary for each provider and service, an international docket for each international batch, and records them', async () => {
    const { pool, calls } = fakePool(rows);
    const r = await makeDockets(pool, opts(new FakeMailer()));
    expect(r.problem).toBeNull();
    expect(r.groups.map((g) => [g.provider, g.service, g.batches, g.mailpieces, g.summaryFile, g.internationalFiles, g.error, g.email])).toEqual([
      ['DPD', 'Next Day', 1, 1, 'IntelliDoc Summary - DPD - Next Day (04-12-2026).xlsx', [], null, null],
      ['Royal Mail', '2nd Class', 1, 6, 'IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026).xlsx', [], null, null],
      ['Royal Mail', 'International Standard', 1, 6, 'IntelliDoc Summary - Royal Mail - International Standard (04-12-2026).xlsx', ['IntelliDoc International Docket - J200 - Beta plc - 7002 (04-12-2026).xlsx'], null, null],
    ]);
    expect((await readdir(dir)).sort()).toEqual([
      'IntelliDoc International Docket - J200 - Beta plc - 7002 (04-12-2026).xlsx', 'IntelliDoc Summary - DPD - Next Day (04-12-2026).xlsx',
      'IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026).xlsx', 'IntelliDoc Summary - Royal Mail - International Standard (04-12-2026).xlsx']);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(join(dir, 'IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026).xlsx'));
    expect(wb.getWorksheet('Mailing summary')!.getCell(7, 4).value).toBe(6);
    const recorded = calls.filter((c) => /UPDATE intellidoc\.docket_file SET postal_provider_id/.test(c.sql)).map((c) => [c.params['k'], c.params['d'], c.params['p'], c.params['s'], c.params['b'], c.params['f'], c.params['by']]);
    expect(recorded).toEqual([
      ['MailingSummary', '2026-12-04', 2, 30, null, 'IntelliDoc Summary - DPD - Next Day (04-12-2026).xlsx', 'jo'],
      ['MailingSummary', '2026-12-04', 1, 10, null, 'IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026).xlsx', 'jo'],
      ['MailingSummary', '2026-12-04', 1, 20, null, 'IntelliDoc Summary - Royal Mail - International Standard (04-12-2026).xlsx', 'jo'],
      ['InternationalDocket', '2026-12-04', 1, 20, 2, 'IntelliDoc International Docket - J200 - Beta plc - 7002 (04-12-2026).xlsx', 'jo'],
    ]);
  });

  it('does not e-mail unless asked', async () => {
    const m = new FakeMailer();
    await makeDockets(fakePool(rows).pool, opts(m));
    expect(m.sent).toEqual([]);
  });

  it('e-mails one message for each provider and service, the international dockets with their summary, the first recipient To and the rest Cc', async () => {
    const m = new FakeMailer(); const { pool, calls } = fakePool(rows);
    const r = await makeDockets(pool, opts(m, { email: true }));
    expect(m.sent.map((s) => s.subject)).toEqual(['IntelliDoc Summary - DPD - Next Day (04-12-2026)', 'IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026)', 'IntelliDoc Summary - Royal Mail - International Standard (04-12-2026)']);
    expect(m.sent[2]!.to).toEqual(['admin@x.com']); expect(m.sent[2]!.options.cc).toEqual(['boss@x.com']);
    expect(m.sent[2]!.options.attachments!.map((a) => a.filename)).toEqual(['IntelliDoc Summary - Royal Mail - International Standard (04-12-2026).xlsx', 'IntelliDoc International Docket - J200 - Beta plc - 7002 (04-12-2026).xlsx']);
    expect(m.sent[2]!.options.attachments![0]!.contentType).toContain('spreadsheetml');
    expect(r.groups.every((g) => g.email?.sent === true)).toBe(true);
    // every file of every sent e-mail is marked e-mailed
    const marked = calls.filter((c) => /SET emailed_at = SYSUTCDATETIME\(\) WHERE docket_file_id/.test(c.sql)).map((c) => c.params['i']);
    expect(marked).toEqual([100, 101, 102, 103]);
  });

  it('still makes the files when there is no mail server or nobody to send to, and says why', async () => {
    const none = new FakeMailer(); none.configured = false;
    const a = await makeDockets(fakePool(rows).pool, opts(none, { email: true }));
    expect(a.groups[0]!.summaryFile).not.toBeNull(); expect(a.groups[0]!.email).toEqual({ sent: false, to: [], cc: [], error: expect.stringMatching(/No mail server/) });
    const b = await makeDockets(fakePool(rows).pool, opts(new FakeMailer(), { email: true, recipients: [] }));
    expect(b.groups[0]!.email!.error).toMatch(/No docket e-mail recipients/);
    expect(none.sent).toEqual([]);
  });

  it('reports a mail server that refuses and does not mark the files e-mailed', async () => {
    const m = new FakeMailer(); m.fail = new Error('550 no');
    const { pool, calls } = fakePool(rows);
    const r = await makeDockets(pool, opts(m, { email: true }));
    expect(r.groups[0]!.email).toEqual({ sent: false, to: ['admin@x.com'], cc: ['boss@x.com'], error: 'The mail server refused it: 550 no' });
    expect(calls.some((c) => /SET emailed_at/.test(c.sql))).toBe(false);
  });

  it('gives a problem, and makes nothing, when the folder is not set or not there', async () => {
    const { pool, calls } = fakePool(rows);
    expect((await makeDockets(pool, opts(new FakeMailer(), { folder: '  ' }))).problem).toMatch(/is not set/);
    const missing = await makeDockets(pool, opts(new FakeMailer(), { folder: join(dir, 'nope') }));
    expect(missing.problem).toMatch(/does not exist or cannot be written to/); expect(missing.groups).toEqual([]);
    await writeFile(join(dir, 'file.txt'), 'x');
    expect((await makeDockets(pool, opts(new FakeMailer(), { folder: join(dir, 'file.txt') }))).problem).toMatch(/is not a folder/);
    expect(calls).toEqual([]);
  });

  it('makes nothing when no batch was docketed that day', async () => {
    const r = await makeDockets(fakePool([]).pool, opts(new FakeMailer()));
    expect(r).toEqual({ postingDate: '2026-12-04', groups: [], problem: null });
    expect(await readdir(dir)).toEqual([]);
  });

  it('replaces a file made earlier for the same day', async () => {
    await makeDockets(fakePool(rows).pool, opts(new FakeMailer()));
    const more = [...rows, raw({ batch_id: '9', batch_code: 7009, mailpieces: 10 })];
    await makeDockets(fakePool(more).pool, opts(new FakeMailer()));
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(join(dir, 'IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026).xlsx'));
    expect(wb.getWorksheet('Mailing summary')!.getCell(8, 3).value).toBe(7009);
    expect((await readdir(dir)).some((f) => f.endsWith('.part'))).toBe(false);
  });

  it('reads bigint batch ids as text and country codes padded with spaces (the column is NCHAR)', async () => {
    const { pool, calls } = fakePool([raw({ batch_id: '4294967297', country_code: 'FR ' })]);
    const r = await makeDockets(pool, opts(new FakeMailer()));
    expect(r.groups[0]!.mailpieces).toBe(4);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(join(dir, r.groups[0]!.summaryFile!));
    expect(wb.getWorksheet('Mailing summary')!.getCell(7, 15).value).toBe(4);   // the Europe column: 'FR ' was trimmed
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe('DocketScheduler', () => {
  const settings = (o: Partial<DocketSettings> = {}): DocketSettings => ({ folder: '\\\\srv\\dockets', recipients: ['a@x.com'], automatic: true, sendHour: 17, signedForFolder: '', trackedFolder: '', recordedFolder: '', ...o });
  function make(over: Partial<{ s: DocketSettings; at: string; working: boolean; made: boolean; total: number; after: number }> = {}) {
    const log: [string, string][] = []; const made: string[] = []; let state = { made: over.made ?? false };
    const deps: SchedulerDeps = {
      settings: async () => over.s ?? settings(), isWorkingDay: async () => over.working ?? true, alreadyMade: async () => state.made,
      docketed: async () => ({ total: over.total ?? 5, afterMade: over.after ?? 0 }),
      make: async (date) => { made.push(date); state.made = true; return { postingDate: date, problem: null, groups: [{ provider: 'Royal Mail', service: '2nd Class', batches: 2, mailpieces: 30, summaryFile: 'S.xlsx', internationalFiles: [], error: null, email: { sent: true, to: ['a@x.com'], cc: [], error: null } }] }; },
      log: (l, m) => log.push([l, m]), now: () => new Date(over.at ?? '2026-12-04T17:05:00Z'),
    };
    return { s: new DocketScheduler(deps), log, made, state };
  }

  it('makes the dockets once, after the hour, on a working day with docketed batches, and says what it did', async () => {
    const t = make();
    await t.s.run(); await t.s.run(); await t.s.run();
    expect(t.made).toEqual(['2026-12-04']);
    expect(t.log).toEqual([['info', 'Postal dockets for 2026-12-04: S.xlsx for Royal Mail - 2nd Class (2 batches, 30 mailpieces); e-mailed to a@x.com']]);
  });
  it('does nothing when it is off, before the hour, on a non-working day, or with nothing docketed', async () => {
    for (const t of [make({ s: settings({ automatic: false }) }), make({ at: '2026-12-04T16:59:00Z' }), make({ working: false }), make({ total: 0 })]) { await t.s.run(); expect(t.made).toEqual([]); expect(t.log).toEqual([]); }
  });
  it('goes by UK time: 17:00 in summer is 16:00 UTC', async () => {
    const early = make({ at: '2026-07-01T15:59:00Z' }); await early.s.run(); expect(early.made).toEqual([]);
    const on = make({ at: '2026-07-01T16:00:00Z' }); await on.s.run(); expect(on.made).toEqual(['2026-07-01']);
  });
  it('says once that there is no folder, and makes nothing', async () => {
    const t = make({ s: settings({ folder: '' }) });
    await t.s.run(); await t.s.run();
    expect(t.made).toEqual([]); expect(t.log).toHaveLength(1); expect(t.log[0]![1]).toMatch(/folder is not set/);
  });
  it('says once that batches were docketed after the dockets were made', async () => {
    const t = make({ made: true, after: 3 });
    await t.s.run(); await t.s.run();
    expect(t.made).toEqual([]); expect(t.log).toHaveLength(1); expect(t.log[0]![1]).toMatch(/3 batch\(es\) were docketed after/);
  });
  it('logs a failure once and carries on trying', async () => {
    const t = make(); let n = 0; const log: string[] = [];
    const s = new DocketScheduler({ settings: async () => settings(), isWorkingDay: async () => true, alreadyMade: async () => false, docketed: async () => { n++; throw new Error('db down'); },
      make: async () => { throw new Error('unused'); }, log: (_l, m) => log.push(m), now: () => new Date('2026-12-04T17:05:00Z') });
    await s.run(); await s.run();
    expect(n).toBe(2); expect(log).toEqual(['Postal dockets: db down']); expect(t.made).toEqual([]);
  });
  it('does not start a second run while one is going', async () => {
    let release!: () => void; let started = 0;
    const s = new DocketScheduler({ settings: async () => { started++; await new Promise<void>((r) => { release = r; }); return settings({ automatic: false }); }, isWorkingDay: async () => true, alreadyMade: async () => false,
      docketed: async () => ({ total: 0, afterMade: 0 }), make: async () => { throw new Error('unused'); }, log: () => {}, now: () => new Date() });
    const first = s.run(); await s.run(); release(); await first;
    expect(started).toBe(1);
  });
  it('reports a problem with the whole run as an error, once', async () => {
    const log: [string, string][] = [];
    const s = new DocketScheduler({ settings: async () => settings(), isWorkingDay: async () => true, alreadyMade: async () => false, docketed: async () => ({ total: 1, afterMade: 0 }),
      make: async (d) => ({ postingDate: d, problem: 'The postal dockets folder (x) does not exist or cannot be written to.', groups: [] }), log: (l, m) => log.push([l, m]), now: () => new Date('2026-12-04T17:05:00Z') });
    await s.run(); await s.run();
    expect(log).toEqual([['error', 'Postal dockets for 2026-12-04: The postal dockets folder (x) does not exist or cannot be written to.']]);
  });
  it('reports a group that failed, and an e-mail that did not go, as errors', async () => {
    const log: [string, string][] = [];
    const g = (over: object) => ({ provider: 'DPD', service: 'Next Day', batches: 1, mailpieces: 1, summaryFile: 'D.xlsx', internationalFiles: [], error: null, email: null, ...over });
    const s = new DocketScheduler({ settings: async () => settings(), isWorkingDay: async () => true, alreadyMade: async () => false, docketed: async () => ({ total: 1, afterMade: 0 }),
      make: async (d) => ({ postingDate: d, problem: null, groups: [g({ summaryFile: null, error: 'The dockets for DPD - Next Day could not be made: EPERM' }),
        g({ provider: 'Royal Mail', service: '1st Class', email: { sent: false, to: [], cc: [], error: 'No docket e-mail recipients are set (Settings, Postal docketing).' } })] }),
      log: (l, m) => log.push([l, m]), now: () => new Date('2026-12-04T17:05:00Z') });
    await s.run();
    expect(log).toEqual([['error', 'The dockets for DPD - Next Day could not be made: EPERM'],
      ['error', 'Postal dockets for 2026-12-04: D.xlsx for Royal Mail - 1st Class (1 batch, 1 mailpiece); NOT e-mailed: No docket e-mail recipients are set (Settings, Postal docketing).']]);
  });
});
