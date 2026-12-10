import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { theme } from '../theme';
import { ReportsPage } from './ReportsPage';

const money = (production: number, postage: number, unpriced: number) => ({ productionSell: production, postageSell: postage, totalSell: production + postage, unpriced });
const report = {
  account: { id: 5, code: 'ODEVO', name: 'Odevo' }, from: '2026-11-01', to: '2026-11-02',
  days: [{ day: '2026-11-01', mailpieces: 0, packs: 0, sheets: 0, ...money(0, 0, 0), byBrand: {} }, { day: '2026-11-02', mailpieces: 15, packs: 17, sheets: 40, ...money(12.5, 30, 2), byBrand: { Home: 15 } }],
  brands: [{ brand: 'Home', mailpieces: 15, packs: 17, sheets: 40, ...money(12.5, 30, 2) }], postage: [{ format: 'Letter', service: '2nd Class', mailpieces: 15, packs: 17, sheets: 40, ...money(12.5, 30, 2) }],
  totals: { mailpieces: 15, packs: 17, sheets: 40, ...money(12.5, 30, 2) },
};
let urls: string[];
let respond: (url: string) => { status: number; json: unknown };
beforeEach(() => {
  urls = [];
  respond = (url) => url.startsWith('/api/reports/invoicing-accounts') ? { status: 200, json: { rows: [{ id: 5, code: 'ODEVO', name: 'Odevo' }] } } : { status: 200, json: report };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(url); const r = respond(url); return new Response(JSON.stringify(r.json), { status: r.status }); }));
});
afterEach(() => vi.unstubAllGlobals());
const show = () => render(<MantineProvider theme={theme}><MemoryRouter><ReportsPage /></MemoryRouter></MantineProvider>);
const choose = async () => {
  await waitFor(() => expect(urls).toContain('/api/reports/invoicing-accounts'));
  await userEvent.click(screen.getByRole('combobox', { name: /Invoicing account/ }));
  await userEvent.click(await screen.findByRole('option', { name: 'Odevo (ODEVO)', hidden: true }));
};

describe('ReportsPage', () => {
  it('needs an invoicing account before it reports', async () => {
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Show report' }));
    expect(await screen.findByText('Choose the invoicing account to report on.')).toBeInTheDocument();
    expect(urls.some((u) => u.startsWith('/api/reports/usage'))).toBe(false);
  });
  it('shows the totals and tables, and links the PDF for the same account and days', async () => {
    show();
    await choose();
    const from = screen.getByLabelText('From'); const to = screen.getByLabelText('To');
    await userEvent.clear(from); await userEvent.type(from, '2026-11-01');
    await userEvent.clear(to); await userEvent.type(to, '2026-11-02');
    await userEvent.click(screen.getByRole('button', { name: 'Show report' }));
    expect(await screen.findByText('Mailpieces per day')).toBeInTheDocument();
    expect(urls).toContain('/api/reports/usage?invoicingAccountId=5&from=2026-11-01&to=2026-11-02');
    expect(screen.getByText('02/11/2026')).toBeInTheDocument();
    expect(screen.getByText('2nd Class')).toBeInTheDocument();
    // what would be invoiced, and a warning for the mail with no price
    expect(screen.getAllByText('£12.50').length).toBeGreaterThan(0);   // the tile and the tables
    expect(screen.getAllByText('£30.00').length).toBeGreaterThan(0);   // the tile and the tables
    expect(screen.getAllByText('£42.50').length).toBeGreaterThan(0);   // the tile and the tables
    expect(screen.getByText(/2 of 15 mailpieces have no price/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /PDF/ })).toHaveAttribute('href', '/api/reports/usage.pdf?invoicingAccountId=5&from=2026-11-01&to=2026-11-02');
  });
  it('shows the server\'s message next to the field', async () => {
    show();
    await choose();
    respond = () => ({ status: 422, json: { errors: { to: 'The last day is before the first day.' } } });
    await userEvent.click(screen.getByRole('button', { name: 'Show report' }));
    expect(await screen.findByText('The last day is before the first day.')).toBeInTheDocument();
  });

  describe('production summary', () => {
    const summary = {
      mailingDate: '2026-12-10', batches: 3, mailpieces: 143,
      groups: [
        { customer: 'Acme', brand: null, rows: [{ batchCode: 82956, enclosing: 'ME', provider: 'The Delivery Group', format: 'Letter', service: 'Mailmark Economy Unsorted', mailpieces: 100 }] },
        { customer: 'Acme', brand: 'Home', rows: [{ batchCode: 82957, enclosing: 'HP', provider: 'Royal Mail', format: 'Letter', service: '1st Class', mailpieces: 40 }] },
        { customer: 'Zed Ltd', brand: null, rows: [{ batchCode: 82958, enclosing: 'HP', provider: 'The Delivery Group', format: 'Large Letter', service: 'Handsort', mailpieces: 3 }] },
      ],
    };
    const open = async () => {
      show();
      await userEvent.click(screen.getByRole('combobox', { name: 'Report' }));
      await userEvent.click(await screen.findByRole('option', { name: 'Production summary', hidden: true }));
    };
    it('asks for a mailing date (today to start with), shows the batches by customer and brand, and links the PDF for the same date', async () => {
      respond = () => ({ status: 200, json: summary });
      await open();
      expect(screen.queryByRole('combobox', { name: /Invoicing account/ })).not.toBeInTheDocument();
      const date = screen.getByLabelText('Mailing date');
      await userEvent.clear(date); await userEvent.type(date, '2026-12-10');
      await userEvent.click(screen.getByRole('button', { name: 'Show report' }));
      expect(await screen.findByRole('table', { name: 'Production summary' })).toBeInTheDocument();
      expect(urls).toContain('/api/reports/production-summary?date=2026-12-10');
      expect(screen.getByText('82956')).toBeInTheDocument();
      expect(screen.getByText('Home', { exact: false })).toBeInTheDocument();
      expect(screen.getByText('Handsort')).toBeInTheDocument();
      expect(screen.getByText('143')).toBeInTheDocument();   // mailpieces tile
      expect(screen.getByRole('link', { name: /PDF/ })).toHaveAttribute('href', '/api/reports/production-summary.pdf?date=2026-12-10');
    });
    it('says so when nothing is due, and shows the server\'s message next to the date', async () => {
      respond = () => ({ status: 200, json: { mailingDate: '2026-12-10', groups: [], batches: 0, mailpieces: 0 } });
      await open();
      await userEvent.click(screen.getByRole('button', { name: 'Show report' }));
      expect(await screen.findByText(/No batches are due to be mailed on/)).toBeInTheDocument();
      respond = () => ({ status: 422, json: { errors: { date: 'Enter the mailing date, like 2026-12-10.' } } });
      await userEvent.click(screen.getByRole('button', { name: 'Show report' }));
      expect(await screen.findByText('Enter the mailing date, like 2026-12-10.')).toBeInTheDocument();
    });
  });
});
