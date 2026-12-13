import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { theme } from '../theme';
import { CostingSettingsTab } from './CostingSettingsTab';
import type { CostingSetup, SetupCharge } from '../api/costing';

const charge = (code: string, label: string, over: Partial<SetupCharge> = {}): SetupCharge => ({
  code, label, basis: 'MAILPIECE', appliesWhen: 'ALWAYS', sellOnly: false, builtIn: true, version: 1, cost: 0, sellPrice: 0, adjustment: 0, priceListCount: 0, onPricedMail: false, ...over,
});
const setup = (): CostingSetup => ({ groups: [
  { id: 1, name: 'Print', version: 1, charges: [charge('HPOD', 'H-POD processing'), charge('MONO_PAGE', 'Mono page', { basis: 'MONO_PAGE', sellPrice: 0.04 })] },
  { id: 2, name: 'Inserts', version: 1, charges: [charge('CUSTOM_1', 'Folding', { builtIn: false, priceListCount: 2 })] },
] });

let calls: { url: string; method: string; body?: any }[];
let respond: (url: string, method: string) => { status: number; json?: unknown };
beforeEach(() => {
  calls = [];
  respond = () => ({ status: 200, json: setup() });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const r = respond(call.url, call.method);
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const open = async () => { render(<MantineProvider theme={theme}><Notifications /><CostingSettingsTab /></MantineProvider>); await screen.findByText('H-POD processing'); };
const sent = (method: string, url: string) => calls.find((c) => c.method === method && c.url === url);
const transfer = () => ({ setData: vi.fn(), setDragImage: vi.fn() });
const drag = (handle: string, onto: HTMLElement) => {
  const dataTransfer = transfer();
  fireEvent.dragStart(screen.getByRole('button', { name: handle }), { dataTransfer });
  fireEvent.dragOver(onto, { dataTransfer });
  fireEvent.drop(onto, { dataTransfer });
};

describe('Settings > Costing', () => {
  it('shows the groups and their charges with how each is counted', async () => {
    await open();
    expect(within(screen.getByTestId('group-Print')).getByText('Per mono page · Every mailpiece')).toBeInTheDocument();
    expect(within(screen.getByTestId('group-Inserts')).getByText('Folding')).toBeInTheDocument();
  });

  it('drags a charge above another and saves the whole order', async () => {
    await open();
    drag('Move charge Mono page', screen.getByTestId('charge-HPOD'));
    await waitFor(() => expect(sent('PUT', '/api/costing/order')?.body).toEqual({ groups: [{ id: 1, charges: ['MONO_PAGE', 'HPOD'] }, { id: 2, charges: ['CUSTOM_1'] }] }));
  });

  it('drags a charge into another group', async () => {
    await open();
    drag('Move charge H-POD processing', screen.getByTestId('group-Inserts'));
    await waitFor(() => expect(sent('PUT', '/api/costing/order')?.body).toEqual({ groups: [{ id: 1, charges: ['MONO_PAGE'] }, { id: 2, charges: ['CUSTOM_1', 'HPOD'] }] }));
  });

  it('drags a group above another, and also moves it with the arrow keys', async () => {
    await open();
    drag('Move group Inserts', screen.getByTestId('group-Print'));
    await waitFor(() => expect(sent('PUT', '/api/costing/order')?.body.groups.map((g: { id: number }) => g.id)).toEqual([2, 1]));
    calls = [];
    screen.getByRole('button', { name: 'Move group Print' }).focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(sent('PUT', '/api/costing/order')?.body.groups.map((g: { id: number }) => g.id)).toEqual([2, 1]));
  });

  it('puts the old order back when it cannot be saved', async () => {
    await open();
    respond = (url) => (url === '/api/costing/order' ? { status: 409, json: { error: 'The list of charges has changed since you opened it.' } } : { status: 200, json: setup() });
    drag('Move charge Mono page', screen.getByTestId('charge-HPOD'));
    await screen.findByText(/list of charges has changed/);
    await waitFor(() => expect(screen.getAllByTestId(/^charge-/).map((r) => r.dataset['testid'])).toEqual(['charge-HPOD', 'charge-MONO_PAGE', 'charge-CUSTOM_1']));
  });

  it('saves the default prices that were changed, with the version they were typed against', async () => {
    await open();
    const box = screen.getByRole('textbox', { name: 'H-POD processing sell price' });
    await userEvent.clear(box);
    await userEvent.type(box, '0.25');
    expect(screen.getByText('1 default price not saved')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save prices' }));
    await waitFor(() => expect(sent('PUT', '/api/costing/defaults')?.body).toEqual({ prices: [{ code: 'HPOD', version: 1, cost: 0, sellPrice: 0.25, adjustment: 0 }] }));
    await waitFor(() => expect(screen.queryByText('1 default price not saved')).not.toBeInTheDocument());
  });

  it('exports the saved costing model as a PDF, but not while typed prices are unsaved', async () => {
    await open();
    expect(screen.getByRole('link', { name: 'Export PDF' })).toHaveAttribute('href', '/api/costing/default.pdf');
    const box = screen.getByRole('textbox', { name: 'H-POD processing sell price' });
    await userEvent.clear(box);
    await userEvent.type(box, '0.25');
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeDisabled();
  });

  it('adds a group and a charge', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'New group' }));
    await userEvent.type(await screen.findByLabelText('Name'), 'Enclosing');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent('POST', '/api/costing/groups')?.body).toEqual({ name: 'Enclosing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Add a charge to Inserts' }));
    await userEvent.type(await screen.findByLabelText('Name'), 'Leaflet');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent('POST', '/api/costing/charges')?.body).toEqual({ label: 'Leaflet', basis: 'MAILPIECE', appliesWhen: 'ALWAYS', sellOnly: false, groupId: 2 }));
  });

  it('offers delete only for added charges, and says how many price lists it affects', async () => {
    await open();
    expect(screen.queryByRole('button', { name: 'Delete Mono page' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete Folding' }));
    expect(await screen.findByText(/removed from 2 price lists/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(sent('DELETE', '/api/costing/charges/CUSTOM_1')).toBeTruthy());
  });
});
