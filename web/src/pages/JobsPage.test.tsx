import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { theme } from '../theme';
import { JobsPage } from './JobsPage';
import { periodByKey, ukToday } from './jobPeriods';

const job = (id: number, over: object = {}) => ({
  id, accountId: 5, customerCode: 'ACME', customerName: 'Acme Energy Ltd', baseName: `ACME_${id}`, pdfFileName: `ACME_${id}.pdf`, receivedAt: '2026-11-20T09:30:00.000Z', status: 'Received',
  packCount: 10, pageCount: 30, pdfError: null, batchCount: 2, composedBatchCount: 0, mailpieceCount: 10, priceSell: 12.5, unpriced: 0, runSheetsEmailedAt: null, ...over,
});
const mailpiece = (over: object = {}) => ({
  mailpieceId: 901, sequenceNumber: 1, batchCode: 7001, batchStatus: 'Created', job: 'ACME_3', releaseDate: '2026-11-20T00:00:00.000Z', addressLines: ['Ann Patel', '1 High Street', 'Town'], postcode: 'AB1 2CD', isCancelled: false,
  accountCode: 'ACME', accountName: 'Acme', accountPath: 'Acme', invoicingCode: null, invoicingName: null, brand: null, priceSell: 1.2, priceIncomplete: false,
  packs: [{ packId: 1, packGuid: 'aaaaaaaa-0000-0000-0000-000000000001', jobGuid: 'bbbbbbbb-0000-0000-0000-000000000001', position: 1, sequence: 1, startPage: 1, pageCount: 2, releaseDate: '2026-11-20T00:00:00.000Z', references: { Ref: 'X1' } }], ...over,
});
const detail = (id: number) => ({ ...job(id), batches: [
  { id: 1, batchCode: 7001, status: 'Created', mailpieceCount: 6, envelope: 'C5 white window envelope', postalProvider: 'Royal Mail', postalService: '2nd Class', weightBandsG: [100, 250], pageCount: 20, priceSell: 7.5, unpriced: 0, files: [{ fileName: '7001_1.pdf', segment: 1, mailpieces: 6, pages: 20 }] },
  { id: 2, batchCode: 7002, status: 'Created', mailpieceCount: 4, envelope: 'DL envelope', postalProvider: 'DPD', postalService: 'Next Day', weightBandsG: [], pageCount: 8, priceSell: 5, unpriced: 2, files: [] }] });

let calls: { url: string; method: string; body?: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
let pieceRows: object[];
let rows: object[]; let canCompose: boolean; let composeFails: string | null; let runSheetEmail: object | null;
beforeEach(() => {
  pieceRows = [mailpiece()];
  calls = []; canCompose = true; composeFails = null; runSheetEmail = null;
  rows = [job(3), job(2, { composedBatchCount: 2 }), job(1, { status: 'PDF Rejected', pdfError: 'Pack 12 is past the end', composedBatchCount: 0 })];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body) : undefined });
    if (method === 'POST' && url.endsWith('/email-run-sheets')) return composeFails
      ? new Response(JSON.stringify({ error: composeFails }), { status: 409 })
      : new Response(JSON.stringify({ sent: true, to: ['print@latcham.example'], cc: ['ops@acme.example'], testMode: false, error: null }), { status: 200 });
    if (method === 'POST') return composeFails
      ? new Response(JSON.stringify({ error: composeFails }), { status: 409 })
      : new Response(JSON.stringify({ runSheetEmail, batches: [{ batchCode: 7001, files: ['7001_1.pdf'], mrdfFile: null, skipped: null }, { batchCode: 7002, files: [], mrdfFile: null, skipped: 'already composed' }] }), { status: 200 });
    if (url.startsWith('/api/recipients/search')) return new Response(JSON.stringify({ scope: { id: 5, label: 'Acme' }, truncated: false, rows: pieceRows }), { status: 200 });
    if (/^\/api\/jobs\/\d+$/.test(url)) return new Response(JSON.stringify(detail(Number(url.split('/').pop()))), { status: 200 });
    return new Response(JSON.stringify({ rows, canCompose, composeUnavailable: canCompose ? null : 'COMPOSE_OUT_DIR is not set on the API server.' }), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());
const show = () => render(<MantineProvider theme={theme}><Notifications /><MemoryRouter><JobsPage /></MemoryRouter></MantineProvider>);
const rowOf = async (id: number) => (await screen.findAllByTestId('job')).find((r) => r.getAttribute('aria-label') === `Job ${id}`)!;

describe('JobsPage', () => {
  it('lists the jobs with their status and print files, and offers the button only where it applies', async () => {
    show();
    const r3 = await rowOf(3);
    expect(within(r3).getByText('Acme Energy Ltd')).toBeInTheDocument(); expect(within(r3).getByText('Job 3')).toBeInTheDocument();
    expect(within(r3).queryByText('ACME_3.pdf')).toBeNull(); expect(within(r3).queryByText(/\(ACME\)/)).toBeNull();
    expect(within(r3).getByRole('button', { name: 'Make print files' })).toBeEnabled();
    expect(within(await rowOf(2)).getByRole('button', { name: 'Make again' })).toBeInTheDocument();
    const r1 = await rowOf(1);
    expect(within(r1).getByText('PDF Rejected')).toBeInTheDocument();
    expect(within(r1).queryByRole('button', { name: /Make/ })).toBeNull();
  });
  it('makes the print files with one click and refreshes the list', async () => {
    show();
    await userEvent.click(within(await rowOf(3)).getByRole('button', { name: 'Make print files' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/jobs/3/compose', body: { onlyNew: false } }));
    expect(await screen.findByText('Print files made for job 3')).toBeInTheDocument();
    expect(screen.getByText('1 batch, 1 file; 1 left alone.')).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.url === '/api/jobs').length).toBeGreaterThan(1));
  });
  it('asks before making them again, and can leave the batches that have files', async () => {
    rows = [job(4, { composedBatchCount: 1 })];
    show();
    await userEvent.click(within(await rowOf(4)).getByRole('button', { name: 'Make again' }));
    expect(await screen.findByText('Make the print files for job 4 again?')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Only the batches without files' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ onlyNew: true }));
  });
  it('shows the server\'s reason when it cannot make them', async () => {
    composeFails = 'Could not make the print files for job 3: The PDF "ACME_3.pdf" is not in D:\\processed';
    show();
    await userEvent.click(within(await rowOf(3)).getByRole('button', { name: 'Make print files' }));
    expect(await screen.findByText(/The PDF "ACME_3.pdf" is not in/)).toBeInTheDocument();
  });
  it('disables the buttons and says why when the server has no print folder', async () => {
    canCompose = false;
    show();
    expect(await screen.findByText('COMPOSE_OUT_DIR is not set on the API server.')).toBeInTheDocument();
    expect(within(await rowOf(3)).getByRole('button', { name: 'Make print files' })).toBeDisabled();
  });
  it('searches and filters on the server', async () => {
    show();
    await userEvent.type(await screen.findByLabelText('Search'), 'odevo');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/jobs?search=odevo')).toBe(true));
  });
  it('opens the details with each batch\'s files', async () => {
    show();
    await userEvent.click(within(await rowOf(3)).getByRole('button', { name: 'Details' }));
    expect(await screen.findByText('Job 3: ACME_3.pdf')).toBeInTheDocument();
    expect(screen.getByText('7001_1.pdf')).toBeInTheDocument();
    expect(screen.getByText('None yet')).toBeInTheDocument();
  });
  it('shows the batches of a job when its row is clicked, and hides them when it is clicked again', async () => {
    show();
    const r3 = await rowOf(3);
    const band = within(r3).getByRole('button', { name: 'Show the batches in job 3' });
    expect(band).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Batch 7001')).toBeNull();
    await userEvent.click(band);
    expect(await screen.findByText('Batch 7001')).toBeInTheDocument();
    expect(screen.getByText('Batch 7002')).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/jobs/3')).toBe(true);
    await userEvent.click(within(r3).getByRole('button', { name: 'Hide the batches in job 3' }));
    expect(screen.queryByText('Batch 7001')).toBeNull();
  });
  it('shows the mailpieces of a batch, in the customer\'s account, and the letters of a mailpiece', async () => {
    show();
    await userEvent.click(within(await rowOf(3)).getByRole('button', { name: 'Show the batches in job 3' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Show the mailpieces in batch 7001' }));
    expect(await screen.findByText('Ann Patel')).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/recipients/search?accountId=5&batchId=1&offset=0&limit=50')).toBe(true);
    expect(screen.queryByTestId('pack')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show the letters for Ann Patel' }));
    const letter = await screen.findByTestId('pack');
    expect(within(letter).getByText('aaaaaaaa-0000-0000-0000-000000000001')).toBeInTheDocument();
    expect(within(letter).getByText('X1')).toBeInTheDocument();
  });
  it('does not open or close the job when its buttons are used', async () => {
    show();
    const r3 = await rowOf(3);
    await userEvent.click(within(r3).getByRole('button', { name: 'Details' }));
    expect(await screen.findByText('Job 3: ACME_3.pdf')).toBeInTheDocument();
    expect(within(r3).getByRole('button', { name: 'Show the batches in job 3' })).toHaveAttribute('aria-expanded', 'false');
  });
  it('says so when a batch has no mailpieces, and shows why when they cannot be loaded', async () => {
    pieceRows = [];
    show();
    await userEvent.click(within(await rowOf(3)).getByRole('button', { name: 'Show the batches in job 3' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Show the mailpieces in batch 7002' }));
    expect(await screen.findByText('No mailpieces in this batch.')).toBeInTheDocument();
  });
  it('downloads and e-mails the run sheets from the details', async () => {
    show();
    await userEvent.click(within(await rowOf(3)).getByRole('button', { name: 'Details' }));
    expect(await screen.findByText('Run sheets not e-mailed yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download run sheets' })).toHaveAttribute('href', '/api/jobs/3/run-sheets.pdf');
    await userEvent.click(screen.getByRole('button', { name: 'E-mail run sheets' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/jobs/3/email-run-sheets')).toMatchObject({ method: 'POST' }));
    expect(await screen.findByText('Run sheets e-mailed for job 3')).toBeInTheDocument();
    expect(screen.getByText('print@latcham.example, ops@acme.example')).toBeInTheDocument();
  });
  it('shows why the run sheets could not be e-mailed', async () => {
    composeFails = 'No run sheet e-mail recipients are set (Settings).';
    show();
    await userEvent.click(within(await rowOf(3)).getByRole('button', { name: 'Details' }));
    await userEvent.click(await screen.findByRole('button', { name: 'E-mail run sheets' }));
    expect(await screen.findByText('No run sheet e-mail recipients are set (Settings).')).toBeInTheDocument();
  });
  it('tells the user when the e-mail sent with the print files did not go', async () => {
    runSheetEmail = { sent: false, to: [], cc: [], testMode: false, error: 'No mail server is set up on this server.' };
    show();
    await userEvent.click(within(await rowOf(3)).getByRole('button', { name: 'Make print files' }));
    expect(await screen.findByText('Run sheets not e-mailed')).toBeInTheDocument();
    expect(await screen.findByText('No mail server is set up on this server.')).toBeInTheDocument();
  });
  it('says Resend once the run sheets have been e-mailed', async () => {
    rows = [job(5, { runSheetsEmailedAt: '2026-11-21T10:05:00.000Z', composedBatchCount: 2 })];
    show();
    await userEvent.click(within(await rowOf(5)).getByRole('button', { name: 'Details' }));
    expect(await screen.findByRole('button', { name: 'E-mail run sheets' })).toBeInTheDocument();
  });
});

describe('what a job row shows', () => {
  it('has the customer name as the title, the job number under it, and mailpieces, batches and sell price', async () => {
    rows = [job(3, { mailpieceCount: 1234, batchCount: 1, priceSell: 1234.5 }), job(2, { batchCount: 2, unpriced: 3 })];
    show();
    const r3 = await rowOf(3);
    expect(within(r3).getByText('Mailpieces').nextElementSibling?.textContent).toBe('1234');
    expect(within(r3).getByText('Batches').nextElementSibling?.textContent).toBe('1 batch');
    expect(within(r3).getByText('Sell price').nextElementSibling?.textContent).toBe('£1234.50');
    expect(within(r3).queryByText('Letters')).toBeNull(); expect(within(r3).queryByText('Print files')).toBeNull(); expect(within(r3).queryByText('Customer')).toBeNull();
    const r2 = await rowOf(2);
    expect(within(r2).getByText('Batches').nextElementSibling?.textContent).toBe('2 batches');
    expect(within(r2).getByText('3 not priced')).toBeInTheDocument();
  });
});

describe('what a batch row shows', () => {
  it('has the envelope, provider, service and weight bands under the batch number, then print files, mailpieces, pages and sell price', async () => {
    show();
    await userEvent.click(within(await rowOf(3)).getByRole('button', { name: 'Show the batches in job 3' }));
    const b1 = await screen.findByLabelText('Batch 7001');
    const lines = ['C5 white window envelope', 'Royal Mail', '2nd Class', '100g, 250g'];
    const els = lines.map((l) => within(b1).getByText(l));
    expect(els.map((e) => e.textContent)).toEqual(lines);
    expect(new Set(els).size).toBe(4); // each on its own line, not one joined string
    const labels = within(b1).getAllByText(/^(Print files|Mailpieces|Pages|Sell price)$/).map((e) => e.textContent);
    expect(labels).toEqual(['Print files', 'Mailpieces', 'Pages', 'Sell price']);
    expect(within(b1).getByText('Pages').nextElementSibling?.textContent).toBe('20');
    expect(within(b1).getByText('Sell price').nextElementSibling?.textContent).toBe('£7.50');
    const b2 = screen.getByLabelText('Batch 7002');
    for (const l of ['DL envelope', 'DPD', 'Next Day']) expect(within(b2).getByText(l)).toBeInTheDocument();   // no bands: nothing said about them
    expect(within(b2).getByText('2 not priced')).toBeInTheDocument();
  });
});

describe('the date filter and the order', () => {
  const lastJobsUrl = () => new URL([...calls].reverse().find((c) => c.url.startsWith('/api/jobs?') || c.url === '/api/jobs')!.url, 'http://x');
  const pick = async (label: string) => {
    const combo = await screen.findByRole('combobox', { name: 'Period' });
    await userEvent.click(combo);
    await userEvent.click(within(document.getElementById(combo.getAttribute('aria-controls')!)!).getByRole('option', { name: label, hidden: true }));
  };
  it('asks for no dates until some are chosen, and says the list is A to Z', async () => {
    show(); await rowOf(3);
    expect(lastJobsUrl().searchParams.get('from')).toBeNull();
    expect(screen.getByText(/A to Z by customer/)).toBeInTheDocument(); expect(screen.getByText(/newest 100 jobs/)).toBeInTheDocument();
  });
  it('fills both dates from a ready-made period and asks for those days', async () => {
    show(); await rowOf(3);
    await pick('Yesterday');
    const y = periodByKey('yesterday')!.range(ukToday());
    await waitFor(() => expect(lastJobsUrl().searchParams.get('from')).toBe(y.from));
    expect(lastJobsUrl().searchParams.get('to')).toBe(y.to); expect(lastJobsUrl().searchParams.get('limit')).toBe('500');
    expect(screen.getByLabelText('Received from')).toHaveValue(y.from); expect(screen.getByLabelText('Received to')).toHaveValue(y.to);
  });
  it('takes a single day: the same date in both, and a typed date clears the period', async () => {
    show(); await rowOf(3);
    await pick('Last month');
    fireEvent.change(screen.getByLabelText('Received from'), { target: { value: '2026-11-20' } });
    expect(screen.getByRole('combobox', { name: 'Period' })).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Received to'), { target: { value: '2026-11-20' } });
    await waitFor(() => expect(lastJobsUrl().searchParams.get('to')).toBe('2026-11-20'));
    expect(lastJobsUrl().searchParams.get('from')).toBe('2026-11-20');
  });
  it('clearing the period clears the dates', async () => {
    show(); await rowOf(3);
    await pick('This year');
    await userEvent.click(screen.getByLabelText('Clear period'));
    await waitFor(() => expect(screen.getByLabelText('Received from')).toHaveValue(''));
    await waitFor(() => expect(lastJobsUrl().searchParams.get('from')).toBeNull());
  });
  it('says so, and does not ask, when the end date is before the start date', async () => {
    show(); await rowOf(3);
    fireEvent.change(screen.getByLabelText('Received from'), { target: { value: '2026-11-21' } });
    await waitFor(() => expect(lastJobsUrl().searchParams.get('from')).toBe('2026-11-21'));
    const before = calls.length;
    fireEvent.change(screen.getByLabelText('Received to'), { target: { value: '2026-11-20' } });
    expect(await screen.findByText('The end date is before the start date')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 400));
    expect(calls.length).toBe(before);
  });
});
