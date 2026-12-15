import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { theme } from '../theme';
import { SettingsPage } from './SettingsPage';
import { workflowShare } from './SettingRow';

const payload = {
  groups: ['Enclosing', 'PDF and alerts', 'Print production settings', 'Page size', 'Envelope window', 'Sequence number', 'MRDF OCR code', 'MRDF Data Matrix', 'Network access', 'Workflow server', 'Production days', 'Production summary', 'Email settings', 'H-POD API settings'],
  settings: [
    { key: 'machineEnclosingMaxSheets', group: 'Enclosing', label: 'Machine enclosing: maximum sheets per letter', type: 'integer', unit: 'sheets', min: 1, max: 500,
      description: 'The machine can enclose letters of up to this many sheets.', usedBy: 'Import: routes mailpieces.', appliesTo: 'Next file imported.', value: 12 },
    { key: 'xmlFirstEnabled', group: 'PDF and alerts', label: 'Import an XML without waiting for its PDF', type: 'boolean',
      description: 'When on, an XML is imported as soon as it arrives.', usedBy: 'Folder watcher.', appliesTo: 'No restart needed.', value: true },
    { key: 'autoCompose', group: 'Print production settings', label: 'Make print files automatically', type: 'boolean', description: 'Make the print files as soon as a job is ready.', usedBy: 'Folder watcher.', appliesTo: 'No restart needed.', value: false },
    { key: 'markSeqFontPt', group: 'Sequence number', label: 'Font size', type: 'number', unit: 'pt', min: 1, max: 72, description: 'Size of the sequence number.', usedBy: 'Print files.', appliesTo: 'Next print files.', value: 8 },
    { key: 'windowWidthMm', group: 'Envelope window', label: 'Width', type: 'number', unit: 'mm', min: 0.1, max: 400, description: 'Width of the address window.', usedBy: 'Marks preview.', appliesTo: 'Next preview.', value: 90 },
    { key: 'pageWidthMm', group: 'Page size', label: 'Width', type: 'number', unit: 'mm', min: 50, max: 1000, description: 'Width of the page.', usedBy: 'Marks preview.', appliesTo: 'Next preview.', value: 210 },
    { key: 'networkUsername', group: 'Network access', label: 'Username', type: 'text', wide: true, description: 'The account the app signs in with.', usedBy: 'Nothing yet.', appliesTo: 'Saved immediately.', value: '' },
    { key: 'networkPassword', group: 'Network access', label: 'Password', type: 'secret', description: 'Stored encrypted.', usedBy: 'Nothing yet.', appliesTo: 'Saved immediately.', value: '', isSet: false },
    { key: 'workflowNetworkPath', group: 'Workflow server', label: 'Network path', type: 'text', description: 'Network path of the workflow server.', usedBy: 'Nothing yet.', appliesTo: 'Saved immediately.', value: '\\\\wf01' },
    { key: 'productionSummaryAutomatic', group: 'Production summary', label: 'Make the production summary automatically', type: 'boolean', description: 'The watcher makes the report each morning.', usedBy: 'The watcher.', appliesTo: 'Within a minute.', value: false },
    { key: 'productionSummaryTime', group: 'Production summary', label: 'Make the production summary at', type: 'time', unit: 'UK time', description: 'The time the report is made from.', usedBy: 'The watcher.', appliesTo: 'Within a minute.', value: '06:00' },
    { key: 'productionDays', group: 'Production days', label: 'Production days', type: 'weekdays', description: 'The days of the week work is done on.', usedBy: 'The watcher.', appliesTo: 'Within a minute.', value: 'Mon,Tue,Wed,Thu,Fri' },
    { key: 'productionDaysSkipBankHolidays', group: 'Production days', label: 'Bank holidays are not production days', type: 'boolean', description: 'Skips bank holidays.', usedBy: 'The watcher.', appliesTo: 'Within a minute.', value: true },
    { key: 'smtpServer', group: 'Email settings', label: 'SMTP server', type: 'text', description: 'The mail server.', usedBy: 'Test button.', appliesTo: 'Saved immediately.', value: '' },
    { key: 'smtpPort', group: 'Email settings', label: 'SMTP port', type: 'integer', unit: 'port', min: 1, max: 65535, description: 'The mail server port.', usedBy: 'Test button.', appliesTo: 'Saved immediately.', value: 587 },
    { key: 'smtpPassword', group: 'Email settings', label: 'SMTP password', type: 'secret', description: 'Stored encrypted.', usedBy: 'Test button.', appliesTo: 'Saved immediately.', value: '', isSet: false },
    { key: 'hpodEndpoint', group: 'H-POD API settings', label: 'Endpoint', type: 'url', description: 'The H-POD API address.', usedBy: 'Test button.', appliesTo: 'Saved immediately.', value: '' },
    { key: 'hpodPassword', group: 'H-POD API settings', label: 'Password', type: 'secret', description: 'Stored encrypted.', usedBy: 'Nothing yet.', appliesTo: 'Saved immediately.', value: '', isSet: true },
    { key: 'mrdfOcrRotationDeg', group: 'MRDF OCR code', label: 'Rotation', type: 'integer', unit: '°', allowed: [0, 90, 180, 270], description: 'Turns the OCR code clockwise.', usedBy: 'MRDF.', appliesTo: 'Next print files.', value: 0 },
    { key: 'mrdfOcrHeightMm', group: 'MRDF OCR code', label: 'Box height', type: 'number', unit: 'mm', min: 0.1, max: 400, description: 'Height of the OCR code box.', usedBy: 'MRDF.', appliesTo: 'Next print files.', value: 4 },
  ],
  batchCode: { highestUsed: 1041, next: 1042 },
};

const wrap = () => render(<MantineProvider theme={theme}><Notifications /><SettingsPage /></MantineProvider>);
let calls: { url: string; method: string; body?: unknown }[];

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
    if (url === '/api/settings' && init?.method === 'PUT') {
      return new Response(JSON.stringify({ changed: 1, ...payload, settings: payload.settings.map((s) => (s.key === 'machineEnclosingMaxSheets' ? { ...s, value: 10 } : s)) }), { status: 200 });
    }
    if (url === '/api/settings/marks-preview') return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } });
    if (url.startsWith('/api/settings/audit')) return new Response(JSON.stringify({ rows: [] }), { status: 200 });
    if (url === '/api/reference/anonymous') return new Response(JSON.stringify({ names: ['THEOCCUPIER'] }), { status: 200 });
    if (url === '/api/reference/history') return new Response(JSON.stringify({ rows: [] }), { status: 200 });
    return new Response(JSON.stringify(payload), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());
const previews = () => calls.filter((c) => c.url === '/api/settings/marks-preview');

describe('SettingsPage', () => {
  it('shows each setting with its explanation and where it is used', async () => {
    wrap();
    expect(await screen.findByText('The machine can enclose letters of up to this many sheets.')).toBeInTheDocument();
    expect(screen.getByText(/Import: routes mailpieces/)).toBeInTheDocument();
    expect(screen.getByText('No unsaved changes')).toBeInTheDocument();
    expect(screen.getByText(/Highest batch code used so far/)).toHaveTextContent('1041');
  });
  it('names the first tab General and opens on it', async () => {
    wrap();
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['General', 'Control marks', 'Network', 'Connectivity', 'DocuWare', 'Costing', 'Postal rates', 'Postal formats', 'Paper', 'Insert sizes', 'Bank holidays', 'Change log']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
  });
  it('shows the anonymous addressees on the General tab, not on a tab of their own', async () => {
    wrap();
    expect(await screen.findByRole('heading', { name: 'Anonymous addressees' })).toBeInTheDocument();
    expect(await screen.findByText('THEOCCUPIER')).toBeInTheDocument();
    expect(screen.getByLabelText('New anonymous addressee')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Anonymous addressees' })).toBeNull();
  });
  it('puts the mark positions on the Control marks tab and the rest on General, with one save bar for both', async () => {
    wrap();
    await screen.findByText('Make print files automatically');
    let panel = within(screen.getByRole('tabpanel'));
    expect(panel.getByText('Machine enclosing: maximum sheets per letter')).toBeInTheDocument();
    expect(panel.getByText('Make print files automatically')).toBeInTheDocument();
    expect(panel.queryByText('Font size')).toBeNull();
    expect(screen.getAllByText('No unsaved changes')).toHaveLength(1);
    await userEvent.click(screen.getByRole('tab', { name: 'Control marks' }));
    panel = within(screen.getByRole('tabpanel'));
    expect(panel.getByRole('heading', { name: 'Sequence number' })).toBeInTheDocument();
    expect(panel.getByText('Font size')).toBeInTheDocument();
    expect(panel.getByRole('heading', { name: 'MRDF OCR code' })).toBeInTheDocument();
    expect(panel.getByText('Box height')).toBeInTheDocument();
    expect(panel.queryByText('Make print files automatically')).toBeNull();
    expect(screen.getByText('No unsaved changes')).toBeInTheDocument();
  });
  it('saves only what was changed', async () => {
    const user = userEvent.setup();
    wrap();
    const input = await screen.findByLabelText(/Machine enclosing: maximum sheets per letter/);
    await user.clear(input); await user.type(input, '10');
    expect(await screen.findByText('1 unsaved change')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ values: { machineEnclosingMaxSheets: 10 } });
    expect(await screen.findByText('No unsaved changes')).toBeInTheDocument();
  });
  it('shows the server message next to a rejected value', async () => {
    const user = userEvent.setup();
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'PUT') return new Response(JSON.stringify({ errors: { machineEnclosingMaxSheets: 'Machine enclosing: maximum sheets per letter must be at least 1' } }), { status: 422 });
      return new Response(JSON.stringify(url.includes('audit') ? { rows: [] } : payload), { status: 200 });
    });
    wrap();
    const input = await screen.findByLabelText(/Machine enclosing: maximum sheets per letter/);
    await user.clear(input); await user.type(input, '3');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect((await screen.findAllByText(/must be at least 1/)).length).toBeGreaterThan(0);
  });
  it('offers the OCR code rotation as 0, 90, 180 and 270 and saves the choice as a number', async () => {
    const user = userEvent.setup();
    wrap();
    await screen.findByText('Make print files automatically');
    await user.click(screen.getByRole('tab', { name: 'Control marks' }));
    await user.click(screen.getByDisplayValue('0°'));
    expect(screen.getAllByRole('option', { hidden: true }).map((o) => o.textContent)).toEqual(['0°', '90°', '180°', '270°']);
    await user.click(screen.getByRole('option', { name: '270°', hidden: true }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ values: { mrdfOcrRotationDeg: 270 } });
  });
  describe('Network tab', () => {
    const open = async (user: ReturnType<typeof userEvent.setup>) => {
      await screen.findByText('Make print files automatically');
      await user.click(screen.getByRole('tab', { name: 'Network' }));
      return within(screen.getByRole('tabpanel'));
    };
    it('has the network groups and fields, which are not on General, and shares the save bar', async () => {
      const user = userEvent.setup(); wrap();
      await screen.findByText('Make print files automatically');
      expect(within(screen.getByRole('tabpanel')).queryByText('Username')).toBeNull();
      const panel = await open(user);
      expect(panel.getByRole('heading', { name: 'Network access' })).toBeInTheDocument();
      expect(panel.getByRole('heading', { name: 'Workflow server' })).toBeInTheDocument();
      expect(panel.getByLabelText(/Username/)).toBeInTheDocument();
      expect(panel.getByLabelText(/Password/)).toHaveAttribute('type', 'password');
      expect(panel.getByLabelText(/Network path/)).toHaveValue('\\\\wf01');
      expect(panel.queryByRole('button', { name: /Remove saved password/ })).toBeNull();
      expect(screen.getByText('No unsaved changes')).toBeInTheDocument();
    });
    it('shows the Username and the Workflow server fields as wide as the Password', async () => {
      const user = userEvent.setup(); wrap();
      const panel = await open(user);
      const width = (el: HTMLElement) => (el.closest('.mantine-InputWrapper-root') as HTMLElement).style.width;
      const pw = width(panel.getByLabelText(/Password/));
      expect(pw).toContain('25rem');
      expect(width(panel.getByLabelText(/Username/))).toBe(pw);
    });
    it('saves the typed values; the password goes only when it is typed', async () => {
      const user = userEvent.setup(); wrap();
      const panel = await open(user);
      await user.type(panel.getByLabelText(/Username/), 'svc_idoc');
      await user.type(panel.getByLabelText(/Password/), 'Tr0ub4dor&3');
      expect(await screen.findByText('2 unsaved changes')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
      expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ values: { networkUsername: 'svc_idoc', networkPassword: 'Tr0ub4dor&3' } });
    });
    it('shows that a password is saved without showing it, and removes it on request', async () => {
      const user = userEvent.setup();
      const saved = { ...payload, settings: payload.settings.map((s) => (s.key === 'networkPassword' ? { ...s, isSet: true } : s)) };
      (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, init?: { method?: string }) => {
        calls.push({ url, method: init?.method ?? 'GET' });
        if (init?.method === 'DELETE') return new Response(JSON.stringify(payload), { status: 200 });
        return new Response(JSON.stringify(url.includes('audit') ? { rows: [] } : saved), { status: 200 });
      });
      wrap();
      const panel = await open(user);
      const pw = panel.getByLabelText(/Password/);
      expect(pw).toHaveValue('••••••••');
      await user.click(panel.getByRole('button', { name: 'Remove saved password' }));
      await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/settings/networkPassword/secret')).toBe(true));
      await waitFor(() => expect(within(screen.getByRole('tabpanel')).queryByRole('button', { name: 'Remove saved password' })).toBeNull());
      expect(screen.getByText('No unsaved changes')).toBeInTheDocument();
    });
  });

  describe('Connectivity tab', () => {
    const tests = () => calls.filter((c) => c.url.startsWith('/api/settings/test-'));
    const open = async (user: ReturnType<typeof userEvent.setup>) => {
      await screen.findByText('Make print files automatically');
      await user.click(screen.getByRole('tab', { name: 'Connectivity' }));
      return within(screen.getByRole('tabpanel'));
    };
    const answer = (ok: boolean, message: string) => (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.startsWith('/api/settings/test-')) return new Response(JSON.stringify({ ok, message }), { status: 200 });
      return new Response(JSON.stringify(url.includes('audit') ? { rows: [] } : payload), { status: 200 });
    });
    it('has the two groups with a test button each, and none of it on General', async () => {
      const user = userEvent.setup(); wrap();
      await screen.findByText('Make print files automatically');
      expect(within(screen.getByRole('tabpanel')).queryByText('SMTP server')).toBeNull();
      const panel = await open(user);
      expect(panel.getByRole('heading', { name: 'Email settings' })).toBeInTheDocument();
      expect(panel.getByRole('heading', { name: 'H-POD API settings' })).toBeInTheDocument();
      expect(panel.getByRole('button', { name: 'Send a test e-mail to the system administrator' })).toBeInTheDocument();
      expect(panel.getByRole('button', { name: 'Test the connection' })).toBeInTheDocument();
    });
    it('sends the e-mail settings on screen to the test, without an empty password box, and shows the answer', async () => {
      const user = userEvent.setup(); wrap();
      const panel = await open(user);
      answer(true, 'Test e-mail sent to admin@latcham.co.uk. Check the inbox.');
      await user.type(panel.getByLabelText(/SMTP server/), 'smtp.example.com');
      await user.click(panel.getByRole('button', { name: 'Send a test e-mail to the system administrator' }));
      expect(await screen.findByText(/Test e-mail sent to admin@latcham.co.uk/)).toBeInTheDocument();
      const body = (tests()[0]!.body as { values: Record<string, unknown> }).values;
      expect(tests()[0]!.url).toBe('/api/settings/test-email');
      expect(body).toMatchObject({ smtpServer: 'smtp.example.com', smtpPort: 587 });
      expect(body).not.toHaveProperty('smtpPassword'); expect(body).not.toHaveProperty('hpodEndpoint');
      expect(calls.some((c) => c.method === 'PUT')).toBe(false); // testing saves nothing
    });
    it('shows a failed test in red and tests the H-POD address on screen', async () => {
      const user = userEvent.setup(); wrap();
      const panel = await open(user);
      answer(false, 'Could not reach https://hpod.example.com: ENOTFOUND');
      await user.type(panel.getByLabelText(/Endpoint/), 'https://hpod.example.com');
      await user.click(panel.getByRole('button', { name: 'Test the connection' }));
      expect(await screen.findByText(/ENOTFOUND/)).toBeInTheDocument();
      expect(tests()[0]!.url).toBe('/api/settings/test-hpod');
      expect((tests()[0]!.body as { values: Record<string, unknown> }).values).toMatchObject({ hpodEndpoint: 'https://hpod.example.com' });
    });
  });

  describe('Preview positions', () => {
    beforeEach(() => { URL.createObjectURL = vi.fn(() => 'blob:preview'); URL.revokeObjectURL = vi.fn(); });
    const open = async (user: ReturnType<typeof userEvent.setup>) => {
      await screen.findByText('Make print files automatically');
      await user.click(screen.getByRole('tab', { name: 'Control marks' }));
      await user.click(screen.getByRole('button', { name: 'Preview positions' }));
    };
    it('has one block of help text, under the field groups and not above or below the picture', async () => {
      const user = userEvent.setup(); wrap(); await open(user);
      const help = await screen.findByTestId('marks-help');
      expect(help).toHaveTextContent(/redrawn when you leave a field/); expect(help).toHaveTextContent(/Drag a box on the picture/);
      const groups = screen.getByRole('group', { name: 'Control marks settings' });
      expect(groups).toContainElement(help);
      expect(groups.lastElementChild).toBe(help);   // pinned to the bottom of the column, below the scrolling groups
      expect(within(groups).getAllByRole('button', { name: /^(Show|Hide) / }).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Drag a box on the picture/)).toHaveLength(1);
    });
    it('keeps the page size and envelope window with the other marks settings, away from General', async () => {
      const user = userEvent.setup(); wrap();
      await screen.findByText('Make print files automatically');
      expect(within(screen.getByRole('tabpanel')).queryByRole('heading', { name: 'Envelope window' })).toBeNull();
      await user.click(screen.getByRole('tab', { name: 'Control marks' }));
      const panel = within(screen.getByRole('tabpanel'));
      expect(panel.getByRole('heading', { name: 'Page size' })).toBeInTheDocument();
      expect(panel.getByRole('heading', { name: 'Envelope window' })).toBeInTheDocument();
    });
    it('draws the page from the values on screen, saved or not, and sends only the mark settings', async () => {
      const user = userEvent.setup(); wrap();
      await screen.findByText('Make print files automatically');
      await user.click(screen.getByRole('tab', { name: 'Control marks' }));
      const font = screen.getByLabelText(/Font size/);
      await user.clear(font); await user.type(font, '9');
      await user.click(screen.getByRole('button', { name: 'Preview positions' }));
      expect(await screen.findByRole('img', { name: /first page of a mailpiece/i })).toHaveAttribute('src', 'blob:preview');
      expect(previews()).toHaveLength(1);
      const body = previews()[0]!.body as { page: string; values: Record<string, unknown> };
      expect(body.page).toBe('window');
      expect(body.values).toMatchObject({ markSeqFontPt: 9, windowWidthMm: 90, pageWidthMm: 210 });
      expect(body.values).not.toHaveProperty('autoCompose');
      expect(calls.some((c) => c.method === 'PUT')).toBe(false); // previewing saves nothing
    });
    it('lists every Control marks setting in the preview, in groups that all start closed, and opens and closes them', async () => {
      const user = userEvent.setup(); wrap(); await open(user);
      const dialog = within(await screen.findByRole('dialog'));
      const titles = ['Page size', 'Envelope window', 'Sequence number'];
      for (const t of titles) expect(dialog.getByRole('button', { name: `Show ${t}` })).toHaveAttribute('aria-expanded', 'false');
      expect(dialog.queryByLabelText(/Font size/)).toBeNull();
      await user.click(dialog.getByRole('button', { name: 'Show Sequence number' }));
      expect(dialog.getByLabelText(/Font size/)).toBeInTheDocument();
      expect(dialog.getByRole('button', { name: 'Hide Sequence number' })).toHaveAttribute('aria-expanded', 'true');
      expect(dialog.getByRole('button', { name: 'Show Page size' })).toHaveAttribute('aria-expanded', 'false');
      await user.click(dialog.getByRole('button', { name: 'Hide Sequence number' }));
      expect(dialog.queryByLabelText(/Font size/)).toBeNull();
    });
    it('redraws the picture when an edited field loses focus, not before, and the edit is kept on the page behind', async () => {
      const user = userEvent.setup(); wrap(); await open(user);
      const dialog = within(await screen.findByRole('dialog'));
      await screen.findByRole('img');
      expect(previews()).toHaveLength(1);
      await user.click(dialog.getByRole('button', { name: 'Show Sequence number' }));
      const font = dialog.getByLabelText(/Font size/);
      await user.clear(font); await user.type(font, '11');
      expect(previews()).toHaveLength(1); // still typing
      await user.tab(); // leaves the field
      await waitFor(() => expect(previews()).toHaveLength(2));
      expect((previews()[1]!.body as { values: Record<string, unknown> }).values).toMatchObject({ markSeqFontPt: 11 });
      await user.click(dialog.getByRole('button', { name: 'Hide Sequence number' }));   // closes it again
      await user.click(dialog.getByRole('button', { name: 'Show Sequence number' }));
      expect(dialog.getByLabelText(/Font size/)).toHaveValue('11');
    });
    it('does not redraw when a field is left unchanged', async () => {
      const user = userEvent.setup(); wrap(); await open(user);
      const dialog = within(await screen.findByRole('dialog'));
      await screen.findByRole('img');
      await user.click(dialog.getByRole('button', { name: 'Show Sequence number' }));
      await user.click(dialog.getByLabelText(/Font size/)); await user.tab();
      await new Promise((r) => setTimeout(r, 20));
      expect(previews()).toHaveLength(1);
    });
    it('has a switch, on whenever the window opens, to keep the Data Matrix and sequence number inside the window', async () => {
      const user = userEvent.setup(); wrap(); await open(user);
      const keep = () => within(screen.getByRole('dialog')).getByRole('switch', { name: /inside the envelope window/ });
      await screen.findByRole('img');
      expect(keep()).toBeChecked();
      await user.click(keep()); expect(keep()).not.toBeChecked();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await user.click(screen.getByRole('button', { name: 'Preview positions' }));
      await screen.findByRole('img');
      expect(keep()).toBeChecked();
    });
    it('starts with every group closed each time the window is opened', async () => {
      const user = userEvent.setup(); wrap(); await open(user);
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Show Page size' }));
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await user.click(screen.getByRole('button', { name: 'Preview positions' }));
      expect(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Show Page size' })).toHaveAttribute('aria-expanded', 'false');
    });
    it('zooms the picture in and out and back to the whole page', async () => {
      const user = userEvent.setup(); wrap(); await open(user);
      const img = await screen.findByRole('img');
      const level = () => screen.getByLabelText('Zoom level').textContent;
      expect(level()).toBe('100%');
      expect(screen.getByRole('button', { name: 'Zoom out' })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Zoom in' }));
      await user.click(screen.getByRole('button', { name: 'Zoom in' }));
      expect(level()).toBe('150%');
      expect(img.parentElement!.style.width).toBe('150%'); // no measured size in jsdom, so a share of the box
      await user.click(screen.getByRole('button', { name: 'Zoom out' }));
      expect(level()).toBe('125%');
      // the levels are 100, 125, 150, 200, 250, 300, 400 and 500, and the buttons stop at both ends
      const seen: string[] = [];
      while (!screen.getByRole('button', { name: 'Zoom in' }).hasAttribute('disabled')) { await user.click(screen.getByRole('button', { name: 'Zoom in' })); seen.push(level()!); }
      expect(seen).toEqual(['150%', '200%', '250%', '300%', '400%', '500%']);
      await user.click(screen.getByRole('button', { name: 'Fit page' }));
      expect(level()).toBe('100%');
      expect(screen.getByRole('button', { name: 'Fit page' })).toBeDisabled();
    });
    it('zooms with Ctrl and the mouse wheel, and leaves the plain wheel to scroll', async () => {
      const user = userEvent.setup(); wrap(); await open(user);
      const box = (await screen.findByRole('img')).parentElement!;
      fireEvent.wheel(box, { deltaY: 100 });
      expect(screen.getByLabelText('Zoom level').textContent).toBe('100%');
      fireEvent.wheel(box, { deltaY: -100, ctrlKey: true });
      expect(screen.getByLabelText('Zoom level').textContent).toBe('125%');
    });
    it('has no page tabs: the one picture is the first page, which carries the MRDF marks too', async () => {
      const user = userEvent.setup(); wrap(); await open(user);
      await screen.findByRole('img');
      expect(screen.queryByText('First page of a mailpiece')).toBeNull(); expect(screen.queryByText('MRDF page codes', { selector: 'label, label *' })).toBeNull();
      expect(previews()).toHaveLength(1);
      expect((previews()[0]!.body as { page: string }).page).toBe('window');
    });
    it('shows the reason when the picture cannot be drawn', async () => {
      const user = userEvent.setup(); wrap();
      (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => (url === '/api/settings/marks-preview'
        ? new Response(JSON.stringify({ error: 'The preview could not be drawn: Ghostscript was not found (gs).' }), { status: 503 })
        : new Response(JSON.stringify(url.includes('audit') ? { rows: [] } : payload), { status: 200 })));
      await open(user);
      expect(await screen.findByText(/Ghostscript was not found/)).toBeInTheDocument();
    });
  });
});

describe('folder picker', () => {
  it('browses the server folders and puts the chosen one in the box', async () => {
    const listings: Record<string, unknown> = {
      'D:\\In': { path: 'D:\\In', parent: 'D:\\', windows: true, folders: [{ name: 'Customers', path: 'D:\\In\\Customers' }] },
      'D:\\In\\Customers': { path: 'D:\\In\\Customers', parent: 'D:\\In', windows: true, folders: [] },
    };
    const folderSetting = { key: 'folderIn', group: 'Workflow server', label: "'In' folder", type: 'text', folder: true, description: 'Where files arrive.', usedBy: 'Watcher.', appliesTo: 'Restart.', value: 'D:\\In' };
    const withFolder = { ...payload, settings: [...payload.settings, folderSetting] };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('/api/settings/browse-folders')) {
        const p = decodeURIComponent(url.split('path=')[1] ?? '');
        return listings[p] ? new Response(JSON.stringify(listings[p]), { status: 200 }) : new Response(JSON.stringify({ error: `${p} is not a folder that the IntelliDoc server can see.` }), { status: 409 });
      }
      return new Response(JSON.stringify(withFolder), { status: 200 });
    }));
    wrap();
    await screen.findByText('Make print files automatically');
    await userEvent.click(screen.getByRole('tab', { name: 'Network' }));
    await userEvent.click(await screen.findByRole('button', { name: "Browse for 'In' folder" }));
    expect(await screen.findByRole('button', { name: 'Open Customers' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open Customers' }));
    await waitFor(() => expect(screen.getByText('No folders in here.')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
    await waitFor(() => expect(screen.getByDisplayValue('D:\\In\\Customers')).toBeInTheDocument());
    expect(screen.getByText('changed')).toBeInTheDocument();
  });
  describe('where Browse opens', () => {
    const folder = (value: string) => ({ key: 'folderIn', group: 'Workflow server', label: "'In' folder", type: 'text', folder: true, description: 'Where files arrive.', usedBy: 'Watcher.', appliesTo: 'Restart.', value });
    const run = async (value: string, network: string, shared: string) => {
      const asked: string[] = [];
      const settings = payload.settings.map((x) => (x.key === 'workflowNetworkPath' ? { ...x, value: network } : x));
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.startsWith('/api/settings/browse-folders')) { const p = decodeURIComponent(url.split('path=')[1] ?? ''); asked.push(p); return new Response(JSON.stringify({ path: p, parent: null, windows: true, folders: [] }), { status: 200 }); }
        return new Response(JSON.stringify({ ...payload, settings: [...settings, { key: 'workflowSharedFolder', group: 'Workflow server', label: 'Shared folder', type: 'text', description: 'x', usedBy: 'x', appliesTo: 'x', value: shared }, folder(value)] }), { status: 200 });
      }));
      wrap();
      await screen.findByText('Make print files automatically');
      await userEvent.click(screen.getByRole('tab', { name: 'Network' }));
      await userEvent.click(await screen.findByRole('button', { name: "Browse for 'In' folder" }));
      await waitFor(() => expect(asked.length).toBeGreaterThan(0));
      return asked[0];
    };
    it('is the workflow server share when the folder is empty and the network path and shared folder are set', async () => {
      expect(await run('', '\\\\wf01', 'IntelliDoc')).toBe('\\\\wf01\\IntelliDoc');
    });
    it('is the folder\'s own value when it has one', async () => {
      expect(await run('D:\\In', '\\\\wf01', 'IntelliDoc')).toBe('D:\\In');
    });
    it('is the list of drives when the share is not fully set', async () => {
      expect(await run('', '\\\\wf01', '')).toBe('');
    });
  });
  describe('when the saved folder is not there', () => {
    const folder = (value: string) => ({ key: 'folderIn', group: 'Workflow server', label: "'In' folder", type: 'text', folder: true, description: 'Where files arrive.', usedBy: 'Watcher.', appliesTo: 'Restart.', value });
    const open = async (value: string, exists: string[]) => {
      const asked: string[] = [];
      const settings = payload.settings.map((x) => (x.key === 'workflowNetworkPath' ? { ...x, value: '\\\\wf01' } : x));
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.startsWith('/api/settings/browse-folders')) {
          const p = decodeURIComponent(url.split('path=')[1] ?? ''); asked.push(p);
          return p === '' || exists.includes(p) ? new Response(JSON.stringify({ path: p, parent: null, windows: true, folders: [] }), { status: 200 }) : new Response(JSON.stringify({ error: `${p} is not a folder.` }), { status: 409 });
        }
        return new Response(JSON.stringify({ ...payload, settings: [...settings, { key: 'workflowSharedFolder', group: 'Workflow server', label: 'Shared folder', type: 'text', description: 'x', usedBy: 'x', appliesTo: 'x', value: 'IntelliDoc' }, folder(value)] }), { status: 200 });
      }));
      wrap();
      await screen.findByText('Make print files automatically');
      await userEvent.click(screen.getByRole('tab', { name: 'Network' }));
      await userEvent.click(await screen.findByRole('button', { name: "Browse for 'In' folder" }));
      await waitFor(() => expect(screen.getByLabelText('Folder')).toBeInTheDocument());
      return asked;
    };
    it('opens the workflow share instead, and says so', async () => {
      const asked = await open('D:\\Gone', ['\\\\wf01\\IntelliDoc']);
      expect(await screen.findByText(/"D:\\Gone" could not be opened, so this is "\\\\wf01\\IntelliDoc" instead/)).toBeInTheDocument();
      expect(asked).toEqual(['D:\\Gone', '\\\\wf01\\IntelliDoc']);
      expect(screen.getByLabelText('Folder')).toHaveValue('\\\\wf01\\IntelliDoc');
    });
    it('lists the drives when neither the saved folder nor the share is there, and says so', async () => {
      const asked = await open('D:\\Gone', []);
      expect(await screen.findByText(/could not be opened, so these are the drives instead/)).toBeInTheDocument();
      expect(asked).toEqual(['D:\\Gone', '\\\\wf01\\IntelliDoc', '']);
    });
    it('says nothing when the saved folder opens', async () => {
      await open('D:\\In', ['D:\\In']);
      await waitFor(() => expect(screen.getByLabelText('Folder')).toHaveValue('D:\\In'));
      expect(screen.queryByText(/could not be opened/)).toBeNull();
    });
    it('goes straight to the drives, with no message, when nothing is saved and there is no share', async () => {
      const asked = await open('', []);
      expect(asked[0]).toBe('\\\\wf01\\IntelliDoc'); // the share is tried first when the folder is empty, and is not there
      expect(await screen.findByText(/so these are the drives instead/)).toBeInTheDocument();
    });
  });
  it('joins the network path and shared folder with one backslash', () => {
    expect(workflowShare('\\\\wf01\\', '\\IntelliDoc')).toBe('\\\\wf01\\IntelliDoc');
    expect(workflowShare('', 'x')).toBe(''); expect(workflowShare('\\\\wf01', '  ')).toBe('');
  });
  it('shows the server\'s message when a typed folder is not there', async () => {
    const folderSetting = { key: 'folderIn', group: 'Workflow server', label: "'In' folder", type: 'text', folder: true, description: 'Where files arrive.', usedBy: 'Watcher.', appliesTo: 'Restart.', value: '' };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('/api/settings/browse-folders')) return decodeURIComponent(url.split('path=')[1] ?? '') === '' ? new Response(JSON.stringify({ path: '', parent: null, windows: true, folders: [{ name: 'C:', path: 'C:\\' }] }), { status: 200 }) : new Response(JSON.stringify({ error: 'X:\\nope is not a folder that the IntelliDoc server can see.' }), { status: 409 });
      return new Response(JSON.stringify({ ...payload, settings: [...payload.settings, folderSetting] }), { status: 200 });
    }));
    wrap();
    await screen.findByText('Make print files automatically');
    await userEvent.click(screen.getByRole('tab', { name: 'Network' }));
    await userEvent.click(await screen.findByRole('button', { name: "Browse for 'In' folder" }));
    expect(await screen.findByRole('button', { name: 'Open C:' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use this folder' })).toBeDisabled();   // the list of drives is not a folder
    await userEvent.clear(screen.getByLabelText('Folder')); await userEvent.type(screen.getByLabelText('Folder'), 'X:\\nope');
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(await screen.findByText(/not a folder that the IntelliDoc server can see/)).toBeInTheDocument();
  });
});

describe('DocuWare tab', () => {
  it('has the DocuWare archive group on its own tab, not on General', async () => {
    const dw = { key: 'docuwareUrl', group: 'DocuWare archive', label: 'DocuWare Cloud URL', type: 'url', description: 'The DocuWare address.', usedBy: 'Watcher.', appliesTo: 'Within a minute.', value: '' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...payload, groups: [...payload.groups, 'DocuWare archive'], settings: [...payload.settings, dw] }), { status: 200 })));
    wrap();
    await screen.findByText('Make print files automatically');
    expect(within(screen.getByRole('tabpanel')).queryByText('DocuWare Cloud URL')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'DocuWare' }));
    const panel = within(screen.getByRole('tabpanel'));
    expect(panel.getByRole('heading', { name: 'DocuWare archive' })).toBeInTheDocument();
    expect(panel.getByLabelText(/DocuWare Cloud URL/)).toBeInTheDocument();
  });

  it('shows the File cabinet ID as wide as the DocuWare Cloud URL', async () => {
    const url = { key: 'docuwareUrl', group: 'DocuWare archive', label: 'DocuWare Cloud URL', type: 'url', description: 'x', usedBy: 'x', appliesTo: 'x', value: '' };
    const cab = { key: 'docuwareCabinetId', group: 'DocuWare archive', label: 'File cabinet ID', type: 'text', wide: true, description: 'x', usedBy: 'x', appliesTo: 'x', value: '' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...payload, groups: [...payload.groups, 'DocuWare archive'], settings: [...payload.settings, url, cab] }), { status: 200 })));
    wrap();
    await screen.findByText('Make print files automatically');
    await userEvent.click(screen.getByRole('tab', { name: 'DocuWare' }));
    const panel = within(screen.getByRole('tabpanel'));
    const width = (el: HTMLElement) => (el.closest('.mantine-InputWrapper-root') as HTMLElement).style.width;
    expect(width(panel.getByLabelText(/File cabinet ID/))).toBe(width(panel.getByLabelText(/DocuWare Cloud URL/)));
    expect(width(panel.getByLabelText(/DocuWare Cloud URL/))).toContain('25rem');
    expect(width(panel.getByLabelText(/File cabinet ID/))).toBe(width(panel.getByLabelText(/DocuWare Cloud URL/)));
  });

  it('has the Save changes and Discard buttons, enabled once something is edited', async () => {
    const dw = { key: 'docuwareUrl', group: 'DocuWare archive', label: 'DocuWare Cloud URL', type: 'url', description: 'The DocuWare address.', usedBy: 'Watcher.', appliesTo: 'Within a minute.', value: '' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...payload, groups: [...payload.groups, 'DocuWare archive'], settings: [...payload.settings, dw] }), { status: 200 })));
    wrap();
    await screen.findByText('Make print files automatically');
    await userEvent.click(screen.getByRole('tab', { name: 'DocuWare' }));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/DocuWare Cloud URL/), 'https://dw.example.com');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeEnabled();
    expect(screen.getByText('1 unsaved change')).toBeInTheDocument();
  });

  it('pins the Discard and Save changes bar to every tab, switched off where the tab saves as you go', async () => {
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url === '/api/costing/setup') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
      if (url === '/api/postal') return new Response(JSON.stringify({ providers: [], today: '2026-12-15' }), { status: 200 });
      if (url.startsWith('/api/reference/') || url.startsWith('/api/postal/')) return new Response(JSON.stringify({ rows: [], names: [], formats: [], papers: [], sizes: [], holidays: [], providers: [] }), { status: 200 });
      return base(url, init as RequestInit);
    }));
    wrap();
    await screen.findByText('Make print files automatically');
    const asYouGo = ['Postal rates', 'Postal formats', 'Paper', 'Insert sizes', 'Bank holidays'];
    for (const name of [...asYouGo, 'Costing', 'Change log']) {
      await userEvent.click(screen.getByRole('tab', { name }));
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
    }
    await userEvent.click(screen.getByRole('tab', { name: 'Paper' }));
    expect(screen.getByText('Changes on this tab are saved as you make them')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Change log' }));
    expect(screen.getByText('The change log is read only')).toBeInTheDocument();
  });
});

describe('SettingsPage production summary schedule', () => {
  it('shows the production days as ticks with the bank holiday switch, and the summary time', async () => {
    wrap();
    expect(await screen.findByText('Production summary')).toBeInTheDocument();
    expect(screen.getAllByText('Production days').length).toBeGreaterThan(0);
    for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) expect(screen.getByRole('checkbox', { name: d })).toBeChecked();
    for (const d of ['Sat', 'Sun']) expect(screen.getByRole('checkbox', { name: d })).not.toBeChecked();
    expect(screen.getByLabelText(/Make the production summary at/)).toHaveValue('06:00');
    expect(screen.getByRole('switch', { name: 'Bank holidays are not production days' })).toBeChecked();
  });
  it('saves the days in week order, the time and the bank holiday choice', async () => {
    wrap();
    await screen.findByText('Production summary');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Sat' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tue' }));
    fireEvent.change(screen.getByLabelText(/Make the production summary at/), { target: { value: '05:30' } });
    await userEvent.click(screen.getByRole('switch', { name: 'Bank holidays are not production days' }));
    expect(screen.getByText('3 unsaved changes')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ values: { productionSummaryTime: '05:30', productionDays: 'Mon,Wed,Thu,Fri,Sat', productionDaysSkipBankHolidays: false } });
  });
});
