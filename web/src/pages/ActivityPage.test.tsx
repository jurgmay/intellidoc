import { StrictMode } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityData } from '../api/activity';
import { AuthContext, type Me } from '../auth';
import { theme } from '../theme';
import { buildLines, durationText, elapsed, sizeText } from './activityLines';
import { ActivityPage, ACTIVE_REFRESH_MS, IDLE_REFRESH_MS, isBusy } from './ActivityPage';

const job = (id: number, over: object = {}) => ({ id, customerCode: 'ACME', customerName: 'Acme', baseName: `j${id}`, pdfFileName: `j${id}.pdf`, receivedAt: `2026-11-22T10:0${id}:00.000Z`, status: 'Received',
  packCount: 1, pageCount: 2, pdfError: null, batchCount: 2, composedBatchCount: 2, runSheetsEmailedAt: null, ...over });
const act = (id: number, over: object = {}) => ({ id, kind: 'Import', label: `f${id}.xml`, jobId: null, state: 'Done', detail: 'Imported', done: null, total: null,
  startedAt: '2026-11-22T21:00:00.000Z', updatedAt: '2026-11-22T21:00:20.000Z', finishedAt: '2026-11-22T21:00:20.000Z', stalled: false, ...over });
const data = (o: { inbox?: unknown[]; inboxUnavailable?: string | null; running?: unknown[]; recent?: unknown[]; jobs?: unknown[]; autoCompose?: boolean } = {}): ActivityData => ({ inbox: [], inboxUnavailable: null, running: [], recent: [], jobs: [], autoCompose: true, ...o } as ActivityData);
const NOW = Date.parse('2026-11-22T21:05:00.000Z');

describe('jobs waiting for more chunks', () => {
  const waiting = (secondsLeft: number, extra: object = {}): ActivityData => ({ ...data(), collecting: [{ key: 'acme', label: 'Acme Ltd', chunks: 3, lastChunkAt: '2026-11-22T21:03:00.000Z', secondsLeft, endsAt: NOW + secondsLeft * 1000, ...extra }] } as ActivityData);
  it('shows a line with the customer and the time left, between running work and the inbox', () => {
    const d = { ...waiting(187), running: [act(10, { state: 'Running', label: 'a.xml', detail: null })], inbox: [{ stem: 'small', xmlName: 'small.xml', xmlBytes: 10, pdfName: 'small.pdf', pdfBytes: 5, modifiedAt: '2026-11-22T21:04:00.000Z' }] } as ActivityData;
    const l = buildLines(d, NOW);
    expect(l.map((x) => x.stage)).toEqual(['Processing', 'Collecting chunks', 'Waiting']);
    expect(l[1]).toMatchObject({ account: 'Acme Ltd', name: '3 chunks received' });
    expect(l[1]!.detail).toBe('Waiting for more chunks. The job is complete in 3:07 unless another chunk arrives.');
    expect(durationText(l[1]!, NOW)).toBe('3:07 left');
  });
  it('counts down as time passes, and says so when the wait is over', () => {
    const d = waiting(187);
    expect(durationText(buildLines(d, NOW + 60_000)[0]!, NOW + 60_000)).toBe('2:07 left');
    const over = buildLines(d, NOW + 190_000)[0]!;
    expect(durationText(over, NOW + 190_000)).toBe('0:00 left');
    expect(over.detail).toMatch(/being imported/);
  });
  it('shows the total size of the PDFs received so far, and no size when the watcher has not said', () => {
    const l = buildLines(waiting(187, { pdfBytes: 3_500_000_000 }), NOW)[0]!;
    expect(l.pdfBytes).toBe(3_500_000_000);
    expect(sizeText(l.pdfBytes)).toBe('3.3 GB');
    expect(buildLines(waiting(187), NOW)[0]!.pdfBytes).toBeNull();
  });
  it('says so when Start now has been pressed', () => {
    const l = buildLines(waiting(187, { starting: true }), NOW)[0]!;
    expect(l).toMatchObject({ collectKey: 'acme', starting: true, detail: 'Starting now, as requested.' });
    expect(buildLines(waiting(187), NOW)[0]).toMatchObject({ collectKey: 'acme', starting: false });
  });
  it('keeps the screen refreshing quickly while a job is waiting', () => { expect(isBusy(waiting(100))).toBe(true); expect(isBusy(data())).toBe(false); });
});

describe('buildLines', () => {
  it('lists running work first, then the inbox in order, jobs awaiting a PDF, failures, and finished jobs newest first at the bottom', () => {
    const d = data({
      running: [act(9, { kind: 'Print files', state: 'Running', label: 'Job 7: j7.pdf', detail: 'Processing batch 2 of 5. Built file 3 of 13', done: 120, total: 5000 }), act(10, { state: 'Running', label: 'a.xml', detail: null })],
      inbox: [{ stem: 'small', xmlName: 'small.xml', xmlBytes: 10, pdfName: 'small.pdf', pdfBytes: 5, modifiedAt: '2026-11-22T21:04:00.000Z' }, { stem: 'big', xmlName: 'big.xml', xmlBytes: 900, pdfName: null, pdfBytes: null, modifiedAt: '2026-11-22T21:04:30.000Z' }],
      jobs: [job(1), job(2, { status: 'Awaiting PDF', composedBatchCount: 0 }), job(3, { composedBatchCount: 0 }), job(4, { status: 'PDF Rejected', pdfError: 'Pack 12 is past the end', composedBatchCount: 0 })],
      recent: [act(5, { state: 'Failed', detail: 'Bad XML', label: 'bad.xml' })],
    });
    const l = buildLines(d, NOW);
    expect(l.map((x) => `${x.stage}:${x.name}`)).toEqual(['Making print files:j7.pdf', 'Processing:a.xml', 'Waiting:small.xml', 'Waiting:big.xml', 'Waiting:j3.pdf', 'Awaiting PDF:j2.pdf',
      'Failed:bad.xml', 'Failed:j4.pdf', 'Completed:j1.pdf']);
    expect(l[0]!.progress).toEqual({ done: 120, total: 5000, unit: 'mailpieces' });
    expect(l[2]).toMatchObject({ detail: 'Ready.', pdfBytes: 5 });
    expect(l[3]).toMatchObject({ detail: 'Waiting for the PDF.' });
    expect(l[4]).toMatchObject({ detail: 'Waiting to create print files.', waitingSince: '2026-11-22T10:03:00.000Z', start: null, end: null });   // imported, print files not started: waiting, not completed
    expect(l[8]!.detail).toMatch(/^Print files created\./);
  });
  it('shows the customer the watcher named from the XML for files waiting, being imported, or failed, before a job exists', () => {
    const d = { ...data({
      running: [act(1, { state: 'Running', label: 'A.xml' })],
      inbox: [{ stem: 'w', xmlName: 'W.xml', xmlBytes: 1, pdfName: null, pdfBytes: null, modifiedAt: '2026-11-22T21:04:30.000Z' }, { stem: 'n', xmlName: 'n.xml', xmlBytes: 2, pdfName: null, pdfBytes: null, modifiedAt: '2026-11-22T21:04:30.000Z' }],
      recent: [act(2, { state: 'Failed', label: 'bad.xml', finishedAt: '2026-11-22T21:04:00.000Z' })],
    }), fileCustomers: { 'a.xml': 'Acme', 'w.xml': 'B-hive Partners', 'bad.xml': 'Fexco' } };
    expect(buildLines(d, NOW).map((x) => `${x.name}:${x.account}`)).toEqual(['A.xml:Acme', 'W.xml:B-hive Partners', 'n.xml:null', 'bad.xml:Fexco']);
  });
  it('does not list a file twice while it is being imported, and drops old failures', () => {
    const d = data({ running: [act(1, { state: 'Running', label: 'a.xml' })], inbox: [{ stem: 'a', xmlName: 'a.xml', xmlBytes: 1, pdfName: 'a.pdf', pdfBytes: 1, modifiedAt: '2026-11-22T21:00:00.000Z' }],
      recent: [act(2, { state: 'Failed', finishedAt: '2026-11-22T08:00:00.000Z' })] });
    expect(buildLines(d, NOW).map((x) => x.name)).toEqual(['a.xml']);
  });
  it('flags work that has stopped moving', () => {
    const l = buildLines(data({ running: [act(1, { state: 'Running', stalled: true })] }), NOW);
    expect(l[0]).toMatchObject({ stalled: true }); expect(l[0]!.detail).toMatch(/may have stopped/);
  });
});

describe('a job waiting for its print files', () => {
  const waitingJob = job(7, { composedBatchCount: 0 });
  const running = (o: object = {}) => act(20, { kind: 'Print files', state: 'Running', label: 'Job 7: j7.pdf', jobId: 7, detail: 'Processing batch 1 of 2', done: 10, total: 100, finishedAt: null, startedAt: '2026-11-22T21:04:00.000Z', ...o });
  it('is Waiting, not Completed, until print files are being made; a partly made job and a finished job stay Completed', () => {
    const stage = (j: object) => buildLines(data({ jobs: [j] }), NOW)[0]!.stage;
    expect(stage(waitingJob)).toBe('Waiting');
    expect(stage(job(7, { composedBatchCount: 1 }))).toBe('Completed');
    expect(stage(job(7))).toBe('Completed');
  });
  it('becomes the same row, not a second one, when its print files start, and goes back to one row when they finish', () => {
    const before = buildLines(data({ jobs: [waitingJob] }), NOW);
    const during = buildLines(data({ jobs: [waitingJob], running: [running()] }), NOW);
    const after = buildLines(data({ jobs: [job(7)], recent: [act(20, { kind: 'Print files', label: 'Job 7: j7.pdf', jobId: 7 })] }), NOW);
    expect(before.map((x) => `${x.stage}:${x.name}`)).toEqual(['Waiting:j7.pdf']);
    expect(during.map((x) => `${x.stage}:${x.name}`)).toEqual(['Making print files:j7.pdf']);
    expect(after.map((x) => `${x.stage}:${x.name}`)).toEqual(['Completed:j7.pdf']);
    expect(new Set([before[0]!.key, during[0]!.key, after[0]!.key]).size).toBe(1);   // one row throughout
    expect(during[0]).toMatchObject({ account: 'Acme', progress: { done: 10, total: 100, unit: 'mailpieces' } });
  });
  it('gives two overlapping runs for one job two rows, never two rows with the same key', () => {
    const l = buildLines(data({ jobs: [waitingJob], running: [running(), running({ id: 21 })] }), NOW);
    expect(l).toHaveLength(2);
    expect(new Set(l.map((x) => x.key)).size).toBe(2);
  });
  it('shows how long it has been waiting', () => {
    const l = buildLines(data({ jobs: [waitingJob], recent: [act(3, { label: 'j7.xml', finishedAt: '2026-11-22T21:00:20.000Z' })] }), NOW);
    expect(durationText(l[0]!, NOW)).toBe('waiting 4m 40s');
  });
});

describe('times', () => {
  it('gives each line a start, an end and a duration', () => {
    const l = buildLines(data({
      running: [act(1, { state: 'Running', label: 'run.xml', startedAt: '2026-11-22T21:03:00.000Z', finishedAt: null })],
      inbox: [{ stem: 'w', xmlName: 'w.xml', xmlBytes: 1, pdfName: null, pdfBytes: null, modifiedAt: '2026-11-22T21:04:30.000Z' }],
      jobs: [job(1, { baseName: 'done', pdfFileName: 'done.pdf' })],
      recent: [act(2, { label: 'done.xml', startedAt: '2026-11-22T21:00:00.000Z', finishedAt: '2026-11-22T21:00:10.000Z' }), act(3, { kind: 'PDF check', label: 'DONE.pdf', startedAt: '2026-11-22T21:00:10.000Z', finishedAt: '2026-11-22T21:02:40.000Z' }),
        act(4, { kind: 'Print files', label: 'Job 1: done.pdf', jobId: 1, startedAt: '2026-11-22T21:03:00.000Z', finishedAt: '2026-11-22T21:03:30.000Z', detail: '2 of 2 batches made' })],
    }), NOW);
    expect(durationText(l[0]!, NOW)).toBe('2m 0s');
    expect(l[0]).toMatchObject({ start: '2026-11-22T21:03:00.000Z', end: null });
    expect(durationText(l[1]!, NOW)).toBe('waiting 30s'); expect(l[1]).toMatchObject({ start: null, end: null });
    const job1 = l.find((x) => x.name === 'done.pdf')!;
    // one row for the file: from the start of the import to the end of the print files
    expect(l.filter((x) => x.name === 'done.pdf')).toHaveLength(1);
    expect(job1).toMatchObject({ start: '2026-11-22T21:00:00.000Z', end: '2026-11-22T21:03:30.000Z' });
    expect(durationText(job1, NOW)).toBe('3m 30s');
    expect(l.filter((x) => x.detail?.startsWith('Print files:'))).toHaveLength(0);
  });
  it('shows PDF size, Start time, End time and Duration columns instead of Time', async () => {
    show();
    expect(await screen.findByRole('columnheader', { name: 'Start time' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'End time' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Duration' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Time' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Size' })).toBeNull();
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(heads.indexOf('PDF size')).toBe(heads.indexOf('Start time') - 1);   // just left of the start time
  });
});

describe('PDF size', () => {
  const MB = 1024 * 1024;
  const pdfCheck = (id: number, label: string, bytes: number, o: object = {}) => act(id, { kind: 'PDF check', label, bytes, withPdf: true, ...o });
  const sizes = (d: ActivityData) => buildLines(d, NOW).map((x) => `${x.stage}:${x.name}:${x.pdfBytes}`);
  it('formats sizes like the file explorer, and shows nothing when the size is not known', () => {
    expect([null, 0, 900, 1024, 1536, 12 * MB, 11.5 * MB, 150 * MB, 2.5 * 1024 * MB].map(sizeText)).toEqual(['', '0 B', '900 B', '1.0 KB', '1.5 KB', '12.0 MB', '11.5 MB', '150 MB', '2.5 GB']);
  });
  it('is the PDF in the inbox, and blank until the PDF has arrived', () => {
    const inbox = [{ stem: 'a', xmlName: 'a.xml', xmlBytes: 900, pdfName: 'a.pdf', pdfBytes: 5 * MB, modifiedAt: '2026-11-22T21:04:00.000Z' }, { stem: 'b', xmlName: 'b.xml', xmlBytes: 900, pdfName: null, pdfBytes: null, modifiedAt: '2026-11-22T21:04:00.000Z' }];
    expect(sizes(data({ inbox }))).toEqual([`Waiting:a.xml:${5 * MB}`, 'Waiting:b.xml:null']);
  });
  it('is the PDF the import or PDF check read, for the job in every stage it passes through', () => {
    const recent = [pdfCheck(3, 'j7.pdf', 8 * MB), act(2, { label: 'j7.xml', bytes: 900, withPdf: false })];   // the XML alone is not the PDF's size
    const waitingJob = job(7, { composedBatchCount: 0 });
    expect(sizes(data({ jobs: [waitingJob], recent }))).toEqual([`Waiting:j7.pdf:${8 * MB}`]);
    expect(sizes(data({ jobs: [job(7)], recent }))).toEqual([`Completed:j7.pdf:${8 * MB}`]);
    expect(sizes(data({ jobs: [waitingJob], recent, running: [act(9, { kind: 'Print files', state: 'Running', label: 'Job 7: j7.pdf', jobId: 7 })] }))).toEqual([`Making print files:j7.pdf:${8 * MB}`]);
    expect(sizes(data({ jobs: [job(7, { status: 'Awaiting PDF', composedBatchCount: 0 })], recent: [act(2, { label: 'j7.xml', bytes: 900, withPdf: false })] }))).toEqual(['Awaiting PDF:j7.pdf:null']);
    expect(sizes(data({ running: [pdfCheck(5, 'k.pdf', 3 * MB, { state: 'Running' })] }))).toEqual([`Processing:k.pdf:${3 * MB}`]);
    expect(sizes(data({ recent: [pdfCheck(5, 'k.pdf', 3 * MB, { state: 'Failed', detail: 'Bad PDF', finishedAt: new Date().toISOString() })] })).map((x) => x.split(':')[2])).toEqual([`${3 * MB}`]);
  });
  it('has a PDF size column on the screen', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(data({ jobs: [job(7)], recent: [pdfCheck(3, 'j7.pdf', 12 * MB)] })), { status: 200 })));
    render(<MantineProvider theme={theme}><MemoryRouter><ActivityPage refreshMs={60_000} /></MemoryRouter></MantineProvider>);
    expect(await screen.findByText('12.0 MB')).toBeInTheDocument();
  });
});

describe('automatic print files warning', () => {
  it('warns, with a link to Settings, when "Make print files automatically" is off, and not when it is on', async () => {
    current = data({ autoCompose: false });
    const { unmount } = show();
    expect(await screen.findByText('Print files are not made automatically')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
    unmount();
    current = data({ autoCompose: true });
    show(); await screen.findByText('Nothing in the inbox and nothing running.');
    expect(screen.queryByText('Print files are not made automatically')).toBeNull();
  });
});

describe('accounts and file names', () => {
  it('shows the account where it is known, and puts the status before the file name without job numbers', () => {
    const l = buildLines(data({
      running: [act(9, { kind: 'Print files', state: 'Running', label: 'Job 3: j3.pdf', jobId: 3, detail: 'Processing batch 1 of 4. Built file 2 of 3', done: 1, total: 9 })],
      inbox: [{ stem: 'new', xmlName: 'new.xml', xmlBytes: 1, pdfName: null, pdfBytes: null, modifiedAt: '2026-11-22T21:00:00.000Z' }],
      jobs: [job(1, { customerName: 'Uinsure' }), job(2, { status: 'Awaiting PDF', composedBatchCount: 0, customerName: 'Zurich' }), job(3, { customerName: 'Acme', composedBatchCount: 0 }), job(5, { composedBatchCount: 1, customerName: 'Aviva' })],
    }), NOW);
    const by = (n: string) => l.find((x) => x.name === n)!;
    expect(by('j3.pdf')).toMatchObject({ stage: 'Making print files', account: 'Acme' });
    expect(by('new.xml').account).toBeNull();
    expect(by('j2.pdf')).toMatchObject({ account: 'Zurich', detail: 'Data imported; waiting for the PDF file.' });
    expect(by('j1.pdf')).toMatchObject({ account: 'Uinsure', detail: 'Print files created.' });
    expect(by('j5.pdf').detail).toBe('Print files created for 1 of 2 batches.');
    expect(l.map((x) => x.detail).join('|')).not.toMatch(/Job \d|Acme|Zurich|Uinsure/);
  });
  it('shows the account column, with the file name under the status in the Progress column', async () => {
    current = data({ jobs: [job(1, { customerName: 'Uinsure', pdfFileName: 'statements.pdf' })] });
    show();
    await screen.findByText('statements.pdf');
    const row = screen.getAllByRole('row').find((r) => within(r).queryByText('statements.pdf'))!;
    expect(within(row).getByText('Uinsure')).toBeInTheDocument();
    expect(within(row).getByText('Print files created.')).toBeInTheDocument();
  });
});

describe('PDF check progress', () => {
  it('shows pages for an import or PDF check, and no estimate for a waiting file', () => {
    const l = buildLines(data({
      running: [act(1, { kind: 'PDF check', state: 'Running', label: 'big.pdf', detail: 'Inspecting page 1,200 of 54,000', done: 1200, total: 54000 })],
      inbox: [{ stem: 'a', xmlName: 'a.xml', xmlBytes: 1, pdfName: 'a.pdf', pdfBytes: 1, modifiedAt: '2026-11-22T21:00:00.000Z' }] }), NOW);
    expect(l[0]).toMatchObject({ stage: 'Processing', progress: { done: 1200, total: 54000, unit: 'items' } });
    expect(l[0]).not.toHaveProperty('seconds');
    expect(l[1]).toMatchObject({ stage: 'Waiting', detail: 'Ready.' });
  });
});

describe('formatting', () => {
  it('elapsed times', () => {
    expect(elapsed('2026-11-22T21:04:30.000Z', NOW)).toBe('30s'); expect(elapsed('2026-11-22T21:02:00.000Z', NOW)).toBe('3m 0s'); expect(elapsed('2026-11-22T19:00:00.000Z', NOW)).toBe('2h 5m');
  });
});

let current: ActivityData; let fetches: number; let fail: boolean;
beforeEach(() => {
  fetches = 0; fail = false; current = data();
  vi.stubGlobal('fetch', vi.fn(async () => { fetches++; return fail ? new Response(JSON.stringify({ error: 'Database down' }), { status: 500 }) : new Response(JSON.stringify(current), { status: 200 }); }));
});
afterEach(() => vi.unstubAllGlobals());
const show = (ms = 40) => render(<MantineProvider theme={theme}><MemoryRouter><ActivityPage refreshMs={ms} /></MemoryRouter></MantineProvider>);

describe('ActivityPage while loading', () => {
  it('shows the table with a loading row straight away, before the first answer arrives', async () => {
    let release!: () => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { release = () => resolve(new Response(JSON.stringify(data()), { status: 200 })); })));
    show(1000);
    expect(screen.getByRole('columnheader', { name: 'Account' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(screen.queryByText('Nothing in the inbox and nothing running.')).toBeNull();
    release();
    expect(await screen.findByText('Nothing in the inbox and nothing running.')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).toBeNull();
  });
  it('drops the loading row and shows the error when the first request fails', async () => {
    fail = true; show();
    expect(await screen.findByText('Database down')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).toBeNull();
  });
});

describe('ActivityPage first load', () => {
  it('shows the first answer at once, not at the first refresh, even when React runs the effect twice (as it does in development)', async () => {
    current = data({ inbox: [{ stem: 'a', xmlName: 'a.xml', xmlBytes: 1, pdfName: null, pdfBytes: null, modifiedAt: new Date().toISOString() }] });
    render(<StrictMode><MantineProvider theme={theme}><MemoryRouter><ActivityPage refreshMs={60_000} /></MemoryRouter></MantineProvider></StrictMode>);
    expect(await screen.findByText('a.xml', undefined, { timeout: 1500 })).toBeInTheDocument();
  });
});

describe('ActivityPage progress', () => {
  it('shows the pages checked so far, with no estimate of the time left or of the inbox', async () => {
    current = data({
      running: [act(1, { kind: 'PDF check', state: 'Running', label: 'big.pdf', detail: 'Inspecting page 1,200 of 54,000', done: 1200, total: 54000 })],
      inbox: [{ stem: 'a', xmlName: 'a.xml', xmlBytes: 1, pdfName: 'a.pdf', pdfBytes: 1, modifiedAt: new Date().toISOString() }] });
    show();
    expect(await screen.findByText('Inspecting page 1,200 of 54,000')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '1200 of 54000 items' })).toBeInTheDocument();
    expect(screen.queryByText(/to clear the inbox/)).toBeNull();
    expect(screen.queryByText(/left/)).toBeNull();
    expect(screen.getByText('Ready.')).toBeInTheDocument();
  });
});

describe('ActivityPage', () => {
  it('shows the inbox with whether each PDF has arrived, and print file progress', async () => {
    current = data({ inbox: [{ stem: 'a', xmlName: 'a.xml', xmlBytes: 2048, pdfName: 'a.pdf', pdfBytes: 5, modifiedAt: new Date().toISOString() }, { stem: 'b', xmlName: 'b.xml', xmlBytes: 9000, pdfName: null, pdfBytes: null, modifiedAt: new Date().toISOString() }],
      running: [act(1, { kind: 'Print files', state: 'Running', label: 'Job 3: j3.pdf', detail: 'Processing batch 1 of 4. Built file 2 of 3', done: 300, total: 9000 })] });
    show();
    await screen.findByText('a.xml');   // the table is there from the start; wait for its first rows
    const ra = (await screen.findAllByRole('row')).find((r) => within(r).queryByText('a.xml'))!;
    expect(within(ra).getByText('Ready.')).toBeInTheDocument(); expect(within(ra).queryByText('2 KB')).toBeNull();
    const rb = (await screen.findAllByRole('row')).find((r) => within(r).queryByText('b.xml'))!;
    expect(within(rb).getByText('Waiting for the PDF.')).toBeInTheDocument(); expect(screen.queryByRole('columnheader', { name: 'PDF' })).toBeNull();
    expect(await screen.findByText(/Processing batch 1 of 4\. Built file 2 of 3/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '300 of 9000 mailpieces' })).toBeInTheDocument();
  });
  it('refreshes itself and shows a file moving to completed', async () => {
    current = data({ inbox: [{ stem: 'a', xmlName: 'a.xml', xmlBytes: 1, pdfName: 'a.pdf', pdfBytes: 1, modifiedAt: new Date().toISOString() }] });
    show();
    expect(await screen.findByText('a.xml')).toBeInTheDocument();
    current = data({ jobs: [job(1, { pdfFileName: 'a.pdf' })] });
    await waitFor(() => expect(screen.queryByText('a.xml')).toBeNull());
    expect(await screen.findByText('a.pdf')).toBeInTheDocument();
    expect(screen.getAllByText('Completed').length).toBeGreaterThan(0);
    expect(fetches).toBeGreaterThan(1);
  });
  it('says why the inbox is missing, and shows an error from the server', async () => {
    current = data({ inboxUnavailable: 'WATCH_DIR is not set on the API server.' });
    show();
    expect(await screen.findByText('WATCH_DIR is not set on the API server.')).toBeInTheDocument();
    fail = true;
    expect(await screen.findByText('Database down')).toBeInTheDocument();
  });
  it('says so when there is nothing to show', async () => {
    show();
    expect(await screen.findByText('Nothing in the inbox and nothing running.')).toBeInTheDocument();
  });
});

describe('ActivityPage refresh rate', () => {
  it('is 1.5 seconds while something is waiting or running and 3 seconds when idle', () => {
    expect([ACTIVE_REFRESH_MS, IDLE_REFRESH_MS]).toEqual([1500, 3000]);
    expect(isBusy(null)).toBe(false);
    expect(isBusy(data())).toBe(false);
    expect(isBusy(data({ running: [act(1, { state: 'Running' })] }))).toBe(true);
    expect(isBusy(data({ inbox: [{ stem: 'a', xmlName: 'a.xml', xmlBytes: 1, pdfName: null, pdfBytes: null, modifiedAt: '2026-11-22T21:00:00.000Z' }] }))).toBe(true);
  });
  const countAfter = async (d: ActivityData, ms: number) => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    try {
      current = d; fetches = 0;
      render(<MantineProvider theme={theme}><MemoryRouter><ActivityPage /></MemoryRouter></MantineProvider>);
      await vi.advanceTimersByTimeAsync(0);
      const first = fetches;
      await vi.advanceTimersByTimeAsync(ms);
      return fetches - first;
    } finally { vi.useRealTimers(); }
  };
  it('asks again after 1.5 seconds while busy', async () => {
    expect(await countAfter(data({ running: [act(1, { state: 'Running' })] }), 1600)).toBe(1);
  });
  it('waits the full 3 seconds when idle', async () => {
    expect(await countAfter(data(), 1600)).toBe(0);
    cleanup();
    expect(await countAfter(data(), 3100)).toBe(1);
  });
});

describe('ActivityPage retry', () => {
  const failedRow = (id: number, o: object = {}) => act(id, { state: 'Failed', detail: 'Bad XML', finishedAt: new Date().toISOString(), ...o });
  let posts: { url: string; body: unknown }[]; let reply: (url: string) => { status: number; json: unknown };
  beforeEach(() => {
    posts = []; reply = () => ({ status: 200, json: { ok: true, restored: ['f1.xml'] } });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') { posts.push({ url, body: init.body ? JSON.parse(init.body) : undefined }); const r = reply(url); return new Response(JSON.stringify(r.json), { status: r.status }); }
      return new Response(JSON.stringify(current), { status: 200 });
    }));
  });
  const page = () => render(<MantineProvider theme={theme}><Notifications /><MemoryRouter><ActivityPage refreshMs={60_000} /></MemoryRouter></MantineProvider>);

  it('offers a retry only on failed rows that can be tried again', () => {
    const l = buildLines(data({ recent: [failedRow(5, { label: 'f1.xml' })], jobs: [job(1, { status: 'PDF Rejected', pdfError: 'Wrong pages' }), job(2)] }), Date.now());
    expect(l.filter((x) => x.retry).map((x) => [x.name, x.retry])).toEqual([['f1.xml', { id: 5, kind: 'Import', jobId: null, ids: [5] }]]);
    expect(l.some((x) => x.stage === 'Failed' && !x.retry)).toBe(true);   // the rejected job has no activity row to retry
    expect(l.filter((x) => x.stage === 'Completed').every((x) => !x.retry)).toBe(true);
  });
  it('puts a failed import back in the inbox and the failed row goes at once', async () => {
    current = data({ recent: [failedRow(5, { label: 'f1.xml' })] });
    reply = () => { current = data({ recent: [act(5, { label: 'f1.xml', state: 'Abandoned', detail: 'Bad XML' })] }); return { status: 200, json: { restored: ['f1.xml'] } }; };   // the server has dismissed the row by the time the page asks again
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Retry f1.xml' }));
    await waitFor(() => expect(posts).toEqual([{ url: '/api/activity/5/retry', body: undefined }]));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry f1.xml' })).toBeNull());
    expect(await screen.findByText('Back in the inbox')).toBeInTheDocument();
  });
  it('makes failed print files again for the job (only batches without files), then clears the failed row', async () => {
    current = data({ jobs: [job(7)], recent: [failedRow(9, { kind: 'Print files', label: 'Job 7: j7.pdf', jobId: 7, detail: 'Out of memory' })] });
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Retry j7.pdf' }));
    await waitFor(() => expect(posts.map((p) => p.url)).toEqual(['/api/jobs/7/compose', '/api/activity/9/dismiss']));
    expect(posts[0]!.body).toEqual({ onlyNew: true });
  });
  it('shows why it could not retry and leaves the row', async () => {
    current = data({ recent: [failedRow(5, { label: 'f1.xml' })] });
    reply = () => ({ status: 409, json: { error: 'f1.xml is not in the failed folder. It may already have been moved.' } });
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Retry f1.xml' }));
    expect(await screen.findByText(/not in the failed folder/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry f1.xml' })).toBeInTheDocument();
  });

  describe('repeated failures', () => {
    const attempts = () => [failedRow(12, { kind: 'Print files', label: 'Job 7: j7.pdf', jobId: 7, detail: 'Out of memory (3rd)' }), failedRow(11, { kind: 'Print files', label: 'Job 7: j7.pdf', jobId: 7, detail: 'Out of memory (2nd)' }), failedRow(10, { kind: 'Print files', label: 'Job 7: j7.pdf', jobId: 7, detail: 'Out of memory (1st)' }), failedRow(5, { label: 'f1.xml' })];
    it('makes one line for every failed attempt at the same job, keeping the newest attempt and listing the rest', () => {
      const l = buildLines(data({ jobs: [job(7)], recent: attempts() }), Date.now()).filter((x) => x.stage === 'Failed');
      expect(l.map((x) => x.name)).toEqual(['j7.pdf', 'f1.xml']);
      expect(l[0]).toMatchObject({ detail: 'Out of memory (3rd)', retry: { id: 12, ids: [12, 11, 10] } });
      expect(l[0]!.attempts!.map((a) => a.detail)).toEqual(['Out of memory (3rd)', 'Out of memory (2nd)', 'Out of memory (1st)']);
      expect(l[1]!.attempts).toBeUndefined();   // a single failure is just a row
    });
    it('does not join failures of different work, or of a different kind of work on the same file', () => {
      const l = buildLines(data({ jobs: [job(7), job(8)], recent: [failedRow(4, { kind: 'Print files', label: 'Job 8: j8.pdf', jobId: 8 }), failedRow(3, { kind: 'Print files', label: 'Job 7: j7.pdf', jobId: 7 }), failedRow(2, { kind: 'PDF check', label: 'f1.pdf' }), failedRow(1, { label: 'f1.pdf' })] }), Date.now());
      expect(l.filter((x) => x.stage === 'Failed')).toHaveLength(4);
    });
    it('shows one row with the number of attempts, and the attempts only when it is expanded', async () => {
      current = data({ jobs: [job(7)], recent: attempts() });
      page();
      expect(await screen.findByText('3 attempts')).toBeInTheDocument();
      expect(screen.queryByText('Out of memory (1st)')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Show 3 attempts for j7.pdf' }));
      expect(screen.getByText('Out of memory (1st)')).toBeInTheDocument();
      expect(screen.getByText('Attempt 1')).toBeInTheDocument();
      expect(screen.getByText('Attempt 3')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Hide 3 attempts for j7.pdf' }));
      expect(screen.queryByText('Out of memory (1st)')).toBeNull();
    });
    it('keeps a row open when it fails again', async () => {
      current = data({ jobs: [job(7)], recent: attempts().slice(1, 4) });
      render(<MantineProvider theme={theme}><Notifications /><MemoryRouter><ActivityPage refreshMs={50} /></MemoryRouter></MantineProvider>);
      await userEvent.click(await screen.findByRole('button', { name: 'Show 2 attempts for j7.pdf' }));
      current = data({ jobs: [job(7)], recent: attempts() });
      expect(await screen.findByRole('button', { name: 'Hide 3 attempts for j7.pdf' })).toBeInTheDocument();
      expect(screen.getByText('Out of memory (1st)')).toBeInTheDocument();
    });
    it('drops the failed row once the same job has made its print files, and keeps failures after the last success', () => {
      const done = failedRow(13, { kind: 'Print files', label: 'Job 7: j7.pdf', jobId: 7, state: 'Done', detail: '2 of 2 batches made' });
      expect(buildLines(data({ jobs: [job(7)], recent: [done, ...attempts()] }), Date.now()).filter((x) => x.stage === 'Failed').map((x) => x.name)).toEqual(['f1.xml']);
      const failedAgain = failedRow(14, { kind: 'Print files', label: 'Job 7: j7.pdf', jobId: 7, detail: 'Disk full' });
      const l = buildLines(data({ jobs: [job(7)], recent: [failedAgain, done, ...attempts()] }), Date.now()).filter((x) => x.stage === 'Failed' && x.name === 'j7.pdf');
      expect(l).toHaveLength(1);
      expect(l[0]).toMatchObject({ detail: 'Disk full', retry: { ids: [14] } });   // only what failed after the success
    });
    it('drops a failed import once the same file has been imported, but not when a different file succeeded', () => {
      const ok = (id: number, label: string) => act(id, { label, state: 'Done' });
      const names = (recent: unknown[]) => buildLines(data({ recent }), Date.now()).filter((x) => x.stage === 'Failed').map((x) => x.name);
      expect(names([ok(7, 'f1.xml'), failedRow(5, { label: 'f1.xml' })])).toEqual([]);
      expect(names([ok(7, 'other.xml'), failedRow(5, { label: 'f1.xml' })])).toEqual(['f1.xml']);
    });
    it('drops a failed row as soon as the same work, or its PDF check, is running again', () => {
      const failedPrint = failedRow(5, { kind: 'Print files', label: 'Job 7: j7.pdf', jobId: 7, detail: 'The PDF "j7.pdf" is not in the processed folder' });
      const names = (o: { running?: unknown[]; recent?: unknown[] }) => buildLines(data({ jobs: [job(7, { status: 'Awaiting PDF', composedBatchCount: 0 })], ...o }), Date.now()).filter((x) => x.stage === 'Failed').map((x) => x.name);
      expect(names({ recent: [failedPrint] })).toEqual(['j7.pdf']);
      expect(names({ recent: [failedPrint], running: [act(6, { kind: 'Print files', state: 'Running', label: 'Job 7: j7.pdf', jobId: 7 })] })).toEqual([]);
      expect(names({ recent: [failedPrint], running: [act(6, { kind: 'PDF check', state: 'Running', label: 'j7.pdf' })] })).toEqual([]);   // the PDF arrived: its check shows, not the old error
      expect(names({ recent: [act(6, { kind: 'PDF check', label: 'j7.pdf' }), failedPrint] })).toEqual([]);                                  // and when that check has finished
      expect(names({ recent: [failedPrint], running: [act(6, { kind: 'Print files', state: 'Running', label: 'Job 8: j8.pdf', jobId: 8 })] })).toEqual(['j7.pdf']);   // another job's work changes nothing
      expect(names({ running: [act(4, { kind: 'Print files', state: 'Running', label: 'Job 7: j7.pdf', jobId: 7 })], recent: [failedPrint] })).toEqual(['j7.pdf']);   // work that started before the failure does not clear it
    });
    it('clears every attempt when the print files are made again', async () => {
      current = data({ jobs: [job(7)], recent: attempts() });
      page();
      await userEvent.click(await screen.findByRole('button', { name: 'Retry j7.pdf' }));
      await waitFor(() => expect(posts.map((p) => p.url).sort()).toEqual(['/api/activity/10/dismiss', '/api/activity/11/dismiss', '/api/activity/12/dismiss', '/api/jobs/7/compose']));
    });
    it('clears the older attempts of an import too, and the server clears the newest', async () => {
      current = data({ recent: [failedRow(6, { label: 'f1.xml' }), failedRow(5, { label: 'f1.xml' })] });
      page();
      await userEvent.click(await screen.findByRole('button', { name: 'Retry f1.xml' }));
      await waitFor(() => expect(posts.map((p) => p.url)).toEqual(['/api/activity/6/retry', '/api/activity/5/dismiss']));
    });
  });
});

describe('Do next (waiting rows)', () => {
  const inboxFile = (stem: string, size: number) => ({ stem, xmlName: `${stem}.xml`, xmlBytes: size, pdfName: `${stem}.pdf`, pdfBytes: 5, modifiedAt: '2026-11-22T21:04:00.000Z' });
  it('can be asked for on waiting files, jobs awaiting a PDF and jobs waiting for print files, and on nothing else', () => {
    const d = data({
      running: [act(9, { state: 'Running', label: 'run.xml', detail: null })], inbox: [inboxFile('small', 10)],
      jobs: [job(1), job(2, { status: 'Awaiting PDF', composedBatchCount: 0 }), job(3, { composedBatchCount: 0 })], recent: [act(5, { state: 'Failed', detail: 'Bad XML', label: 'bad.xml' })],
    });
    expect(buildLines(d, NOW).map((x) => `${x.stage}:${x.name}:${x.stem ?? '-'}`)).toEqual(['Processing:run.xml:-', 'Waiting:small.xml:small', 'Waiting:j3.pdf:j3', 'Awaiting PDF:j2.pdf:j2', 'Failed:bad.xml:-', 'Completed:j1.pdf:-']);
  });
  it('moves prioritised work to the front of its stage, in the order asked, and marks its place', () => {
    const d = { ...data({ inbox: [inboxFile('a', 10), inboxFile('b', 20), inboxFile('c', 30)], jobs: [job(4, { composedBatchCount: 0 })] }), priorities: ['c', 'j4', 'a'] };
    const l = buildLines(d, NOW);
    expect(l.map((x) => `${x.name}:${x.prioritised ?? '-'}`)).toEqual(['c.xml:1', 'j4.pdf:2', 'a.xml:3', 'b.xml:-']);
  });
  it('ignores a request for work that is no longer waiting, and matches names without regard to case', () => {
    const d = { ...data({ inbox: [inboxFile('Mixed', 10)], jobs: [job(1)] }), priorities: ['j1', 'mixed'] };
    const l = buildLines(d, NOW);
    expect(l.find((x) => x.name === 'j1.pdf')!.prioritised).toBeUndefined();
    expect(l.find((x) => x.name === 'Mixed.xml')!.prioritised).toBe(2);
  });
  it('cannot be asked for on print files while they are not made automatically', () => {
    const l = buildLines(data({ jobs: [job(3, { composedBatchCount: 0 })], autoCompose: false }), NOW);
    expect(l[0]!.prioritiseBlocked).toMatch(/not made automatically/);
    expect(buildLines(data({ jobs: [job(3, { composedBatchCount: 0 })], inbox: [inboxFile('a', 1)], autoCompose: false }), NOW).find((x) => x.name === 'a.xml')!.prioritiseBlocked).toBeUndefined();
  });

  describe('the button', () => {
    let posts: { url: string; body: unknown }[];
    beforeEach(() => {
      posts = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        if (init?.method === 'POST') {
          const body = JSON.parse(init.body ?? '{}') as { baseName: string };
          posts.push({ url, body });
          const set = new Set(current.priorities ?? []);
          if (url.endsWith('/unprioritise')) set.delete(body.baseName); else set.add(body.baseName);
          current = { ...current, priorities: [...set] };
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(JSON.stringify(current), { status: 200 });
      }));
    });
    const page = () => render(<MantineProvider theme={theme}><Notifications /><MemoryRouter><ActivityPage refreshMs={60_000} /></MemoryRouter></MantineProvider>);

    it('asks for a waiting file to be done next, moves it up at once, and a second click cancels', async () => {
      current = data({ inbox: [inboxFile('a', 10), inboxFile('b', 20)] });
      page();
      await userEvent.click(await screen.findByRole('button', { name: 'Do b.xml next' }));
      await waitFor(() => expect(posts).toEqual([{ url: '/api/activity/prioritise', body: { baseName: 'b' } }]));
      const cancel = await screen.findByRole('button', { name: 'Cancel doing b.xml next' });
      expect(cancel).toHaveAttribute('aria-pressed', 'true');
      const names = () => screen.getAllByRole('row').slice(1).map((r) => within(r).queryByText(/^[ab]\.xml$/)?.textContent);
      expect(names()).toEqual(['b.xml', 'a.xml']);
      await userEvent.click(cancel);
      await waitFor(() => expect(posts[1]).toEqual({ url: '/api/activity/unprioritise', body: { baseName: 'b' } }));
      await screen.findByRole('button', { name: 'Do b.xml next' });
      expect(names()).toEqual(['a.xml', 'b.xml']);
    });
    it('has no button on running, failed or completed rows, and a disabled one when print files are not made automatically', async () => {
      current = data({ running: [act(9, { state: 'Running', label: 'run.xml', detail: null })], jobs: [job(1), job(3, { composedBatchCount: 0 })], autoCompose: false, recent: [act(5, { state: 'Failed', detail: 'Bad XML', label: 'bad.xml', finishedAt: new Date().toISOString() })] });
      page();
      const b = await screen.findByRole('button', { name: 'Do j3.pdf next' });
      expect(b).toBeDisabled();
      expect(screen.getAllByRole('button', { name: /next$/ })).toHaveLength(1);
    });
    it('tells the user when the request fails', async () => {
      current = data({ inbox: [inboxFile('a', 10)] });
      vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: { method?: string }) => (init?.method === 'POST' ? new Response(JSON.stringify({ error: 'Database down' }), { status: 500 }) : new Response(JSON.stringify(current), { status: 200 }))));
      page();
      await userEvent.click(await screen.findByRole('button', { name: 'Do a.xml next' }));
      expect(await screen.findByText('Could not change the order')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Do a.xml next' })).toBeInTheDocument();
    });
  });
});

describe('Start now (jobs waiting for chunks)', () => {
  let posts: unknown[];
  const waitingData = (extra: object = {}): ActivityData => ({ ...data(), collecting: [{ key: 'acme', label: 'Acme Ltd', chunks: 3, lastChunkAt: new Date().toISOString(), secondsLeft: 200, pdfBytes: 2_000_000_000, ...extra }] } as ActivityData);
  beforeEach(() => {
    posts = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') { posts.push({ url, body: JSON.parse(init.body ?? '{}') }); current = waitingData({ starting: true }); return new Response(JSON.stringify({ ok: true }), { status: 200 }); }
      return new Response(JSON.stringify(current), { status: 200 });
    }));
  });
  const page = () => render(<MantineProvider theme={theme}><Notifications /><MemoryRouter><ActivityPage refreshMs={60_000} /></MemoryRouter></MantineProvider>);

  it('shows the total PDF size and asks first, then starts the job', async () => {
    current = waitingData();
    page();
    expect(await screen.findByText('1.9 GB')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Start the job for Acme Ltd now' }));
    expect(posts).toEqual([]);                                                   // nothing yet: it asks first
    expect(await screen.findByText(/Start this job now with the 3 chunks received\?/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Start now', hidden: true }));
    await waitFor(() => expect(posts).toEqual([{ url: '/api/activity/start-collecting', body: { key: 'acme' } }]));
    expect(await screen.findByText('Starting now, as requested.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start the job for Acme Ltd now' })).toBeDisabled();
  });
  it('does nothing when the question is cancelled', async () => {
    current = waitingData();
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Start the job for Acme Ltd now' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel', hidden: true }));
    expect(posts).toEqual([]);
  });
  it('tells the user when the job could not be started', async () => {
    current = waitingData();
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: { method?: string }) => (init?.method === 'POST' ? new Response(JSON.stringify({ message: 'That job is no longer waiting for chunks.' }), { status: 409 }) : new Response(JSON.stringify(current), { status: 200 }))));
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Start the job for Acme Ltd now' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Start now', hidden: true }));
    expect(await screen.findByText('Could not start the job')).toBeInTheDocument();
  });
});

describe('Delete a waiting job (administrators)', () => {
  let posts: unknown[];
  const waitingJob = job(5, { baseName: 'test-5', pdfFileName: 'test-5.pdf', composedBatchCount: 0, batchCount: 1 });
  const me = (isAdmin: boolean): Me => ({ name: 'Sam', email: 'sam@example.com', roles: [isAdmin ? 'Admin' : 'User'], isAdmin, hasAccess: true, signedInByDevelopmentBypass: false });
  beforeEach(() => {
    posts = [];
    current = data({ jobs: [waitingJob, job(6)] });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') { posts.push({ url, body: JSON.parse(init.body ?? '{}') }); current = data({ jobs: [job(6)] }); return new Response(JSON.stringify({ ok: true, baseName: 'test-5', customer: 'Acme', packs: 1, mailpieces: 1 }), { status: 200 }); }
      return new Response(JSON.stringify(current), { status: 200 });
    }));
  });
  const page = (admin: Me | null) => render(<MantineProvider theme={theme}><Notifications /><AuthContext.Provider value={admin}><MemoryRouter><ActivityPage refreshMs={60_000} /></MemoryRouter></AuthContext.Provider></MantineProvider>);

  it('puts a delete number on waiting jobs and on jobs awaiting their PDF, but not on finished or failed ones', () => {
    const l = buildLines(data({ jobs: [waitingJob, job(6), job(7, { status: 'Awaiting PDF', composedBatchCount: 0 }), job(8, { status: 'PDF Rejected', composedBatchCount: 0 })] }), NOW);
    expect(l.map((x) => [x.key, x.deleteJobId])).toEqual([['c5', 5], ['j7', 7], ['c8', undefined], ['c6', undefined]]);
  });
  it('asks first, then deletes the job and tells the user', async () => {
    page(me(true));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete test-5.pdf' }));
    expect(posts).toEqual([]);                                                   // nothing yet: it asks first
    expect(await screen.findByText(/Its packs and mailpieces are removed and cannot be brought back/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete job', hidden: true }));
    await waitFor(() => expect(posts).toEqual([{ url: '/api/activity/delete-job', body: { jobId: 5 } }]));
    expect(await screen.findByText('Job deleted')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete test-5.pdf' })).not.toBeInTheDocument());
  });
  it('does nothing when the question is cancelled', async () => {
    page(me(true));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete test-5.pdf' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel', hidden: true }));
    expect(posts).toEqual([]);
  });
  it('is not offered to a user who is not an administrator', async () => {
    page(me(false));
    expect(await screen.findByText('test-5.pdf')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete / })).not.toBeInTheDocument();
  });
  it('tells the user when the job could not be deleted', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: { method?: string }) => (init?.method === 'POST' ? new Response(JSON.stringify({ error: 'That job is being worked on right now.' }), { status: 409 }) : new Response(JSON.stringify(current), { status: 200 }))));
    page(me(true));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete test-5.pdf' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete job', hidden: true }));
    expect(await screen.findByText('Could not delete the job')).toBeInTheDocument();
    expect(await screen.findByText('That job is being worked on right now.')).toBeInTheDocument();
  });
});
