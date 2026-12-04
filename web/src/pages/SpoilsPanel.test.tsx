import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { theme } from '../theme';
import { SpoilsPanel } from './SpoilsPanel';
import type { SpoilsInfo } from '../api/dockets';

const info = (over: Partial<SpoilsInfo> = {}): SpoilsInfo => ({ batchCode: 7001, customer: 'Odevo', job: 'Statements', status: 'Docketed', mailpieces: 100, running: false, output: { good: 98, bad: 2 }, spoilt: 2,
  runs: [{ runNumber: 1, mailpieces: 2, sequences: [5, 9], docketedAt: null, docketedBy: null }], ...over });
let calls: { url: string; method: string; body?: unknown }[]; let current: SpoilsInfo | undefined; let withBatch: boolean; let problem: string | null;

beforeEach(() => {
  calls = []; current = info(); withBatch = true; problem = null;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
    if (url.startsWith('/api/dockets/spoils?')) return new Response(JSON.stringify({ batches: current ? [current] : [], unknown: current ? [] : [1] }), { status: 200 });
    if (url === '/api/dockets/spoils/docket') {
      if (!problem) current = info({ runs: [{ runNumber: 1, mailpieces: 2, sequences: [5, 9], docketedAt: '2026-12-04T10:30:00', docketedBy: 'sam' }] });
      return new Response(JSON.stringify({ results: [{ batchCode: 7001, problem, docketed: problem ? [] : [{ runNumber: 1, mailpieces: 2 }], postingDate: problem ? null : '2026-12-04', withBatch, dataFiles: { files: [], problems: [] } }] }), { status: 200 });
    }
    if (url === '/api/dockets/make') return new Response(JSON.stringify({ postingDate: '2026-12-04', groups: [{ provider: 'Royal Mail', service: '2nd Class', batches: 1, mailpieces: 100, summaryFile: 'S.xlsx', internationalFiles: [], error: null, email: null }], dataFiles: { files: [], problems: [] } }), { status: 200 });
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const page = () => render(<MantineProvider theme={theme}><SpoilsPanel /></MantineProvider>);
const scan = async (code: string) => { await userEvent.type(screen.getByLabelText('Batch code of the reprints'), `${code}{Enter}`); };

describe('SpoilsPanel', () => {
  it('shows what the inserter did and the spoils runs waiting to be scanned', async () => {
    page();
    await scan('7001');
    expect(await screen.findByText('Finished: 98 good, 2 bad')).toBeInTheDocument();
    expect(screen.getByText('Run 1: 2 letters (5, 9)')).toBeInTheDocument();
    expect(screen.getByText('Not scanned yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Docket reprints of 1 batch' })).toBeEnabled();
  });
  it('says so for an unknown code, a code that is not a number, and a batch with no spoils run', async () => {
    page();
    current = undefined; await scan('1');
    expect(await screen.findByText('No batch has the code 1.')).toBeInTheDocument();
    await scan('12ab');
    expect(await screen.findByText(/"12ab" is not a batch code/)).toBeInTheDocument();
    current = info({ runs: [], spoilt: null, output: null }); await scan('7001');
    expect(await screen.findByText('Batch 7001 has no spoils run.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Docket reprints of 0 batches' })).toBeDisabled();
  });
  it('dockets the reprints, shows the run as docketed, and offers to make the dockets of the day again when they joined the batch', async () => {
    page();
    await scan('7001'); await screen.findByText('Not scanned yet');
    await userEvent.click(screen.getByRole('button', { name: 'Docket reprints of 1 batch' }));
    expect(await screen.findByText('Batch 7001: 2 reprints docketed')).toBeInTheDocument();
    expect(screen.getByText('They are on the docket of the batch for 04/12/2026, so it covers the whole batch.')).toBeInTheDocument();
    expect(await screen.findByText('Docketed 04/12/2026 10:30 by sam')).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/api/dockets/spoils/docket')?.body).toEqual({ codes: [7001] });
    await userEvent.click(screen.getByRole('button', { name: 'Make the dockets for 04/12/2026 again' }));
    expect(await screen.findByText('Dockets for 04/12/2026 made again')).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/api/dockets/make')?.body).toEqual({ date: '2026-12-04', email: false });
  });
  it('says they are an entry of their own when the batch was docketed another day, and offers no remake', async () => {
    withBatch = false;
    page();
    await scan('7001'); await screen.findByText('Not scanned yet');
    await userEvent.click(screen.getByRole('button', { name: 'Docket reprints of 1 batch' }));
    expect(await screen.findByText('They are on the docket for 04/12/2026 as an entry of their own.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /again/ })).toBeNull();
  });
  it('shows the reason when nothing could be docketed', async () => {
    problem = 'Every spoils run of batch 7001 has already been docketed.';
    page();
    await scan('7001'); await screen.findByText('Not scanned yet');
    await userEvent.click(screen.getByRole('button', { name: 'Docket reprints of 1 batch' }));
    await waitFor(() => expect(screen.getByText(/Every spoils run of batch 7001 has already been docketed/)).toBeInTheDocument());
  });
});
