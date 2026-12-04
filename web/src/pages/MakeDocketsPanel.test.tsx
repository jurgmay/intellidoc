import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { theme } from '../theme';
import { MakeDocketsPanel } from './MakeDocketsPanel';

const file = (id: number, over: Record<string, unknown> = {}) => ({ id, kind: 'MailingSummary', provider: 'Royal Mail', service: '2nd Class', batchCode: null, fileName: `S${id}.xlsx`,
  createdAt: '2026-07-01T23:30:00.000Z', createdBy: null, emailedAt: null, ...over });
const group = (over: Record<string, unknown> = {}) => ({ provider: 'Royal Mail', service: '2nd Class', batches: 3, mailpieces: 412, summaryFile: 'IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026).xlsx', internationalFiles: [], error: null, email: null, ...over });

let calls: { url: string; method: string; body?: unknown }[];
let filesByDate: Record<string, unknown[]>;
let makeResponse: { status: number; body: unknown };
beforeEach(() => {
  calls = []; filesByDate = {}; makeResponse = { status: 200, body: { postingDate: '2026-12-04', groups: [group()], dataFiles: { files: [], problems: [] } } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
    if (url.startsWith('/api/dockets/files')) return new Response(JSON.stringify({ files: filesByDate[new URL(url, 'http://x').searchParams.get('date')!] ?? [] }), { status: 200 });
    if (url === '/api/dockets/make') return new Response(JSON.stringify(makeResponse.body), { status: makeResponse.status });
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const panel = () => render(<MantineProvider theme={theme}><MakeDocketsPanel /></MantineProvider>);
const setDate = (v: string) => fireEvent.change(screen.getByLabelText('Posting date'), { target: { value: v } });

describe('MakeDocketsPanel', () => {
  it('lists what has been made for the day, in UK time and saying who made it', async () => {
    filesByDate['2026-07-02'] = [file(1), file(2, { kind: 'InternationalDocket', batchCode: 7254, fileName: 'I.xlsx', createdBy: 'sam@example.com', createdAt: '2026-07-02T08:30:00.000Z', emailedAt: '2026-07-02T08:00:00.000Z' })];
    panel(); setDate('2026-07-02');
    const table = await screen.findByRole('table', { name: 'Dockets made for 02/07/2026' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0]!).getByText('S1.xlsx')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Mailing summary')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('02/07/2026 00:30 by the watcher')).toBeInTheDocument();   // 23:30 UTC on the 1st is 00:30 on the 2nd in the UK
    expect(within(rows[0]!).getByText('No')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('International docket')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('02/07/2026 09:30 by sam@example.com')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('02/07/2026 09:00')).toBeInTheDocument();
  });

  it('says when nothing has been made for the day, and asks again when the date changes', async () => {
    panel(); setDate('2026-12-04');
    expect(await screen.findByText('No dockets have been made for 04/12/2026 yet.')).toBeInTheDocument();
    filesByDate['2026-12-03'] = [file(5, { fileName: 'Dec3.xlsx' })];
    setDate('2026-12-03');
    expect(await screen.findByText('Dec3.xlsx')).toBeInTheDocument();
    expect(calls.map((c) => c.url)).toContain('/api/dockets/files?date=2026-12-03');
  });

  it('makes the dockets without e-mail, shows what was made, and reloads the list', async () => {
    panel(); setDate('2026-12-04');
    await screen.findByText('No dockets have been made for 04/12/2026 yet.');
    filesByDate['2026-12-04'] = [file(9, { fileName: 'IntelliDoc Summary - Royal Mail - 2nd Class (04-12-2026).xlsx' })];
    await userEvent.click(screen.getByRole('button', { name: 'Make dockets' }));
    expect(await screen.findByText('Dockets for 04/12/2026')).toBeInTheDocument();
    expect(screen.getByText(/3 batches, 412 mailpieces\./)).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/api/dockets/make')).toMatchObject({ method: 'POST', body: { date: '2026-12-04', email: false } });
    expect(await screen.findByRole('table', { name: 'Dockets made for 04/12/2026' })).toBeInTheDocument();
  });

  it('e-mails when asked, and warns when an e-mail did not go', async () => {
    makeResponse.body = { postingDate: '2026-12-04', groups: [
      group({ email: { sent: true, to: ['a@x.com'], cc: ['b@x.com'], error: null } }),
      group({ service: 'International Standard', batches: 1, mailpieces: 38, internationalFiles: ['I.xlsx'], email: { sent: false, to: [], cc: [], error: 'No mail server is set up on this server.' } })], dataFiles: { files: [], problems: [] } };
    panel(); setDate('2026-12-04');
    await userEvent.click(screen.getByLabelText('E-mail them to the docket recipients (Settings)'));
    await userEvent.click(screen.getByRole('button', { name: 'Make and e-mail dockets' }));
    expect(await screen.findByText(/E-mailed to a@x\.com, b@x\.com\./)).toBeInTheDocument();
    expect(screen.getByText(/Not e-mailed: No mail server is set up on this server\./)).toBeInTheDocument();
    expect(screen.getByText(/and 1 international docket\./)).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/api/dockets/make')!.body).toEqual({ date: '2026-12-04', email: true });
  });

  it('lists the data files made again, and the folders that are not set', async () => {
    makeResponse.body = { postingDate: '2026-12-04', groups: [group()], dataFiles: {
      files: [{ kind: 'SignedForData', batchCode: 7250, fileName: '7250 - Acme Ltd.csv', mailpieces: 120 }],
      problems: ['The Tracked data folder is not set (Settings, Postal docketing).'] } };
    panel(); setDate('2026-12-04');
    await userEvent.click(screen.getByRole('button', { name: 'Make dockets' }));
    expect(await screen.findByText('1 data file made: 7250 - Acme Ltd.csv.')).toBeInTheDocument();
    expect(screen.getByText('The Tracked data folder is not set (Settings, Postal docketing).')).toBeInTheDocument();
  });

  it('names the data file kinds in the list of files made', async () => {
    filesByDate['2026-12-04'] = [{ id: 5, kind: 'SignedForData', provider: 'Royal Mail', service: 'Signed For', batchCode: 7250, fileName: '7250 - Acme Ltd.csv', createdAt: '2026-12-04T16:30:00.000Z', createdBy: 'sam', emailedAt: null }];
    panel(); setDate('2026-12-04');
    expect(await screen.findByText('Signed for data')).toBeInTheDocument();
  });

  it('says so when no batch was docketed that day', async () => {
    makeResponse.body = { postingDate: '2026-12-05', groups: [], dataFiles: { files: [], problems: [] } };
    panel(); setDate('2026-12-05');
    await userEvent.click(screen.getByRole('button', { name: 'Make dockets' }));
    expect(await screen.findByText('No batches were docketed on 05/12/2026, so there is nothing to make.')).toBeInTheDocument();
  });

  it('shows the reason when the dockets cannot be made', async () => {
    makeResponse = { status: 409, body: { error: 'The postal dockets folder is not set (Settings, Postal docketing).' } };
    panel(); setDate('2026-12-04');
    await userEvent.click(screen.getByRole('button', { name: 'Make dockets' }));
    expect(await screen.findByText('The postal dockets folder is not set (Settings, Postal docketing).')).toBeInTheDocument();
  });

  it('will not make dockets without a date', async () => {
    panel(); setDate('');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make dockets' })).toBeDisabled());
  });
});
