import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { theme } from '../theme';
import { DocketPage } from './DocketPage';
import type { DocketOutcome } from '../api/dockets';

const batch = (batchCode: number, over: Record<string, unknown> = {}) => ({
  batchId: batchCode, postalServiceId: 5, batchCode, status: 'Enclosed', customer: 'Odevo', job: `Statements ${batchCode}`, service: 'Royal Mail 2nd Class (Letter)', provider: 'Royal Mail', postalService: '2nd Class', postalFormat: 'Letter', weightBandsG: [100], mailingDate: '2026-12-04', mailpieces: 12, docketedAt: null,
  canDocket: true, reason: null, warning: null, heldSequences: [] as number[], ...over,
});
let calls: { url: string; method: string; body?: { codes: number[]; hold?: Record<string, number[]> } }[];
let batches: Record<number, ReturnType<typeof batch>>;
let confirmResult: DocketOutcome;
let pending: ReturnType<typeof batch>[];
let postageOptions: unknown[] | null;

beforeEach(() => {
  calls = []; pending = []; postageOptions = null;
  batches = { 7001: batch(7001), 7002: batch(7002, { status: 'Created', warning: 'It has not been recorded as enclosed (status Created).' }), 7003: batch(7003, { status: 'Docketed', canDocket: false, reason: 'Already docketed on 03/12/2026.' }) };
  confirmResult = { docketed: [7001, 7002], refused: [], held: [], released: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
    if (url === '/api/dockets/postage-options') return postageOptions ? new Response(JSON.stringify({ providers: postageOptions }), { status: 200 }) : new Response('{}', { status: 404 });
    if (url === '/api/dockets/pending') return new Response(JSON.stringify({ batches: pending }), { status: 200 });
    if (url.startsWith('/api/dockets/batches')) {
      const code = Number(new URL(url, 'http://x').searchParams.get('codes'));
      const b = batches[code];
      return new Response(JSON.stringify({ batches: b ? [b] : [], unknown: b ? [] : [code] }), { status: 200 });
    }
    if (url === '/api/dockets/confirm') return new Response(JSON.stringify(confirmResult), { status: 200 });
    if (url.startsWith('/api/dockets/files')) return new Response(JSON.stringify({ files: [] }), { status: 200 });
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const page = () => render(<MantineProvider theme={theme}><DocketPage /></MantineProvider>);
const scan = async (code: string) => { await userEvent.type(screen.getByLabelText('Batch code'), `${code}{Enter}`); };

describe('DocketPage', () => {
  it('shows the postal provider, service, format and weight band (maximum weights) instead of the job and combined service', async () => {
    batches[7001] = batch(7001, { provider: 'DPD', postalService: 'Next Day', postalFormat: 'Parcel', weightBandsG: [100, 250] });
    page();
    expect(screen.queryByRole('columnheader', { name: 'Job' })).not.toBeInTheDocument();
    await scan('7001');
    await screen.findByRole('cell', { name: '7001' });
    expect(screen.queryByRole('columnheader', { name: 'Service' })).not.toBeInTheDocument();
    for (const name of ['Postal provider', 'Postal service', 'Postal format', 'Weight band']) expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    const row = (await screen.findAllByRole('row'))[1]!;
    for (const text of ['DPD', 'Next Day', 'Parcel', '100g, 250g']) expect(within(row).getByText(text)).toBeInTheDocument();
    expect(within(row).queryByText('Statements 7001')).not.toBeInTheDocument();
  });
  it('adds a scanned batch to the list, newest first, and clears the box ready for the next scan', async () => {
    page();
    await scan('7001');
    expect(await screen.findByRole('cell', { name: '7001' })).toBeInTheDocument();
    expect(screen.getByLabelText('Batch code')).toHaveValue('');
    await scan('7002');
    const rows = (await screen.findAllByRole('row')).slice(1);
    expect(within(rows[0]!).getByText('7002')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('7001')).toBeInTheDocument();
    expect(screen.getByText('It has not been recorded as enclosed (status Created).')).toBeInTheDocument();
    expect(screen.getByText('2 batches in the list, 2 can be docketed')).toBeInTheDocument();
  });

  it('says so when a code is unknown, not a number, or already in the list', async () => {
    page();
    await scan('9999');
    expect(await screen.findByText('No batch has the code 9999.')).toBeInTheDocument();
    await scan('12ab');
    expect(await screen.findByText(/"12ab" is not a batch code/)).toBeInTheDocument();
    await scan('7001'); await screen.findByRole('cell', { name: '7001' });
    await scan('7001');
    expect(await screen.findByText('Batch 7001 is already in the list.')).toBeInTheDocument();
    expect(calls.filter((c) => c.url.startsWith('/api/dockets/batches'))).toHaveLength(2);
  });

  it('keeps a batch that cannot be docketed in the list with its reason, and leaves it out of the count', async () => {
    page();
    await scan('7003');
    expect(await screen.findByText('Already docketed on 03/12/2026.')).toBeInTheDocument();
    expect(screen.getByText('1 batch in the list, 0 can be docketed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Docket 0 batches' })).toBeDisabled();
  });

  it('confirms only the batches that can be docketed, then empties them from the list and says what was done', async () => {
    page();
    await scan('7003'); await screen.findByText('Already docketed on 03/12/2026.');
    await scan('7001'); await screen.findByRole('cell', { name: '7001' });
    await scan('7002'); await screen.findByRole('cell', { name: '7002' });
    await userEvent.click(screen.getByRole('button', { name: 'Docket 2 batches' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/dockets/confirm')).toBe(true));
    expect(calls.find((c) => c.url === '/api/dockets/confirm')!.body).toEqual({ codes: [7002, 7001] });
    expect(await screen.findByText('Docketed 2 batches')).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: '7001' })).not.toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '7003' })).toBeInTheDocument();   // the one that could not be docketed stays
  });

  it('says which data files were made, and what stopped others, without un-docketing anything', async () => {
    confirmResult = { docketed: [7001, 7002], refused: [], held: [], released: [], dataFiles: {
      files: [{ kind: 'SignedForData', batchCode: 7001, fileName: '7001 - Acme Ltd.csv', mailpieces: 10 }],
      problems: ['The Tracked data folder is not set (Settings, Postal docketing).'] } };
    page();
    await scan('7001'); await screen.findByRole('cell', { name: '7001' });
    await scan('7002'); await screen.findByRole('cell', { name: '7002' });
    await userEvent.click(screen.getByRole('button', { name: 'Docket 2 batches' }));
    expect(await screen.findByText('Docketed 2 batches')).toBeInTheDocument();
    expect(screen.getByText('Data files made: Signed for 7001 - Acme Ltd.csv.')).toBeInTheDocument();
    expect(screen.getByText(/The Tracked data folder is not set \(Settings, Postal docketing\)\. The batches are docketed/)).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: '7001' })).not.toBeInTheDocument();
  });

  it('keeps a batch the server refused, with the reason it gave', async () => {
    confirmResult = { docketed: [7001], refused: [{ code: 7002, reason: 'The batch was cancelled.' }], held: [], released: [] };
    page();
    await scan('7001'); await screen.findByRole('cell', { name: '7001' });
    await scan('7002'); await screen.findByRole('cell', { name: '7002' });
    await userEvent.click(screen.getByRole('button', { name: 'Docket 2 batches' }));
    expect(await screen.findByText('Docketed 1 batch')).toBeInTheDocument();
    expect(screen.getByText('Batch 7002 was not docketed: The batch was cancelled.')).toBeInTheDocument();
    expect(screen.getAllByText('The batch was cancelled.').length).toBeGreaterThan(0);
    expect(screen.queryByRole('cell', { name: '7001' })).not.toBeInTheDocument();
  });

  it('removes one batch, and clears the list', async () => {
    page();
    await scan('7001'); await screen.findByRole('cell', { name: '7001' });
    await scan('7002'); await screen.findByRole('cell', { name: '7002' });
    await userEvent.click(screen.getByRole('button', { name: 'Remove batch 7001' }));
    expect(screen.queryByRole('cell', { name: '7001' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear list' }));
    expect(screen.getByText('No batches in the list')).toBeInTheDocument();
  });

  describe('batches waiting to be docketed', () => {
    beforeEach(() => { pending = [batch(7001), batch(7002, { status: 'Created', warning: 'It has not been recorded as enclosed (status Created).' })]; });

    it('lists them', async () => {
      page();
      expect(await screen.findByText('2 batches waiting to be docketed')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open batch 7002' })).toBeInTheDocument();
    });

    it('opens a dialog for a scanned batch on the list, and a second scan of the same code adds it to the list', async () => {
      page();
      await screen.findByText('2 batches waiting to be docketed');
      await scan('7001');
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Batch 7001')).toBeInTheDocument();
      expect(calls.some((c) => c.url.startsWith('/api/dockets/batches'))).toBe(false);   // the list was checked, not the server
      await userEvent.type(within(dialog).getByLabelText('Scan the batch code again to confirm'), '7001{Enter}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.getByText('1 batch in the list, 1 can be docketed')).toBeInTheDocument();
      expect(screen.getByText('In list')).toBeInTheDocument();
    });

    it('stays open when a different code is scanned, and says which batch to scan', async () => {
      page();
      await screen.findByText('2 batches waiting to be docketed');
      await scan('7001');
      const dialog = await screen.findByRole('dialog');
      await userEvent.type(within(dialog).getByLabelText('Scan the batch code again to confirm'), '7002{Enter}');
      expect(await within(dialog).findByText(/not batch 7001/)).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByText('No batches in the list')).toBeInTheDocument();
    });

    it('adds nothing when the dialog is cancelled', async () => {
      page();
      await screen.findByText('2 batches waiting to be docketed');
      await userEvent.click(await screen.findByRole('button', { name: 'Open batch 7002' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(/not been recorded as enclosed/)).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.getByText('No batches in the list')).toBeInTheDocument();
    });

    it('takes the mailpieces to leave off, shows them in the list, and sends them when the batch is docketed', async () => {
      confirmResult = { docketed: [7001], refused: [], held: [{ code: 7001, mailpieces: 4 }], released: [] };
      page();
      await screen.findByText('2 batches waiting to be docketed');
      await scan('7001');
      const dialog = await screen.findByRole('dialog');
      await userEvent.type(within(dialog).getByLabelText('Mailpieces not being docketed'), '3, 8-10');
      await userEvent.type(within(dialog).getByLabelText('Scan the batch code again to confirm'), '7001{Enter}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const row = screen.getByRole('button', { name: 'Remove batch 7001' }).closest('tr')!;
      expect(within(row).getByText('3, 8-10')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Docket 1 batch' }));
      await waitFor(() => expect(calls.some((c) => c.url === '/api/dockets/confirm')).toBe(true));
      expect(calls.find((c) => c.url === '/api/dockets/confirm')!.body).toEqual({ codes: [7001], hold: { '7001': [3, 8, 9, 10] } });
      expect(await screen.findByText(/4 mailpieces were left off its docket/)).toBeInTheDocument();
    });

    it('does not confirm while the mailpieces to leave off are not valid', async () => {
      page();
      await screen.findByText('2 batches waiting to be docketed');
      await scan('7001');
      const dialog = await screen.findByRole('dialog');
      await userEvent.type(within(dialog).getByLabelText('Mailpieces not being docketed'), '3, x');
      expect(within(dialog).getByText(/"x" is not a sequence number/)).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeDisabled();
      await userEvent.type(within(dialog).getByLabelText('Scan the batch code again to confirm'), '7001{Enter}');
      expect(await within(dialog).findByText(/Put right the mailpieces left off first/)).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('docketed batch with mailpieces left off: the dialog says so, and confirming docket them', async () => {
      pending = [batch(7005, { status: 'Docketed', heldSequences: [3, 4, 5, 9], warning: 'Docketed on 03/12/2026 without mailpieces 3-5, 9; docketing now puts them on today\'s docket.' })];
      confirmResult = { docketed: [], refused: [], held: [], released: [{ code: 7005, mailpieces: 4, postingDate: '2026-12-06', withBatch: false }] };
      page();
      await screen.findByText('1 batch waiting to be docketed');
      await scan('7005');
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(/Mailpieces 3-5, 9 were left off the docket of this batch/)).toBeInTheDocument();
      expect(within(dialog).queryByLabelText('Mailpieces not being docketed')).toBeNull();
      await userEvent.type(within(dialog).getByLabelText('Scan the batch code again to confirm'), '7005{Enter}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.getByText('Docketing 3-5, 9')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Docket 1 batch' }));
      expect(await screen.findByText(/4 mailpieces left off earlier are now docketed on 06\/12\/2026/)).toBeInTheDocument();
      expect(screen.getByText('No batches in the list')).toBeInTheDocument();
    });

    describe('changing postage', () => {
      beforeEach(() => {
        postageOptions = [
          { id: 1, name: 'Royal Mail', services: [{ id: 5, name: '2nd Class', format: 'Letter', bands: [{ rateId: 51, minG: 0, maxG: 100 }] }, { id: 6, name: '1st Class', format: 'Letter', bands: [{ rateId: 61, minG: 0, maxG: 100 }, { rateId: 62, minG: 101, maxG: 250 }] }] },
          { id: 2, name: 'DPD', services: [{ id: 9, name: 'Next Day', format: 'Parcel', bands: [{ rateId: 91, minG: 0, maxG: 2000 }] }] },
        ];
      });
      const choose = async (dialog: HTMLElement, label: string, option: string) => {
        await userEvent.click(within(dialog).getByRole('combobox', { name: label }));
        await userEvent.click(await screen.findByRole('option', { name: option, hidden: true }));
      };

      it('sets up a change of provider, service and weight band for chosen mailpieces and sends it when the batch is docketed', async () => {
        confirmResult = { docketed: [7001], refused: [], held: [], released: [], changed: [{ code: 7001, mailpieces: 3, warnings: [] }] };
        page();
        await screen.findByText('2 batches waiting to be docketed');
        await scan('7001');
        const dialog = await screen.findByRole('dialog');
        expect(await within(dialog).findByRole('combobox', { name: 'Provider' })).toHaveValue('Royal Mail');   // starts at the batch's own service
        expect(within(dialog).getByRole('combobox', { name: 'Service' })).toHaveValue('2nd Class (Letter)');
        await userEvent.type(within(dialog).getByLabelText('Mailpieces'), '4, 8-9');
        await choose(dialog, 'Service', '1st Class (Letter)');
        await choose(dialog, 'Weight band', '101-250 g');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add change' }));
        expect(within(dialog).getByText('Mailpieces 4, 8, 9: Royal Mail 1st Class, 101-250 g')).toBeInTheDocument();
        await userEvent.type(within(dialog).getByLabelText('Scan the batch code again to confirm'), '7001{Enter}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await userEvent.click(screen.getByRole('button', { name: 'Docket 1 batch' }));
        await waitFor(() => expect(calls.some((c) => c.url === '/api/dockets/confirm')).toBe(true));
        expect(calls.find((c) => c.url === '/api/dockets/confirm')!.body).toEqual({ codes: [7001], changes: { '7001': [{ sequences: [4, 8, 9], rateId: 62 }] } });
        expect(await screen.findByText(/the postage of 3 mailpieces was changed/)).toBeInTheDocument();
      });

      it('will not add a change without a weight band, or for a mailpiece already in a change', async () => {
        page();
        await screen.findByText('2 batches waiting to be docketed');
        await scan('7001');
        const dialog = await screen.findByRole('dialog');
        await within(dialog).findByRole('combobox', { name: 'Provider' });
        await userEvent.type(within(dialog).getByLabelText('Mailpieces'), '4');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add change' }));
        expect(within(dialog).getByText('Choose a provider, a service and a weight band.')).toBeInTheDocument();
        await choose(dialog, 'Weight band', '0-100 g');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add change' }));
        await userEvent.type(within(dialog).getByLabelText('Mailpieces'), '3-4');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Add change' }));
        expect(within(dialog).getByText('Mailpiece 4 is in a change already.')).toBeInTheDocument();
      });

      it('is not offered when the server cannot change postage', async () => {
        postageOptions = null;
        page();
        await screen.findByText('2 batches waiting to be docketed');
        await scan('7001');
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).queryByText('Change postage of some mailpieces')).toBeNull();
      });
    });

    it('still looks up a code that is not on the list', async () => {
      page();
      await screen.findByText('2 batches waiting to be docketed');
      await scan('7003');
      expect(await screen.findByText('Already docketed on 03/12/2026.')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});
