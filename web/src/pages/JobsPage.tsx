import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Box, Button, Group, Loader, Modal, Paper, Select, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertCircle, IconChevronRight } from '@tabler/icons-react';
import { listBatchMailpieces, type RecipientRow } from '../api/recipients';
import { Field, MailpieceCard } from './MailpieceCard';
import { MailpiecePriceModal } from './MailpiecePriceModal';
import { PERIODS, periodByKey, ukToday } from './jobPeriods';
import { composeJob, emailRunSheets, getJob, JOB_STATUSES, listJobs, runSheetsUrl, type JobBatch, type JobDetail, type JobRow, type RunSheetEmail } from '../api/jobs';

const PAGE = 50;
const STATUS_COLOUR: Record<string, string> = { Received: 'green', 'Awaiting PDF': 'yellow', 'PDF Rejected': 'red' };
const when = (iso: string): string => new Date(iso).toLocaleString('en-GB', { timeZone: 'Europe/London', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const money = (n: number): string => `£${n.toFixed(2)}`;
/** One entry per line: envelope description, postal provider, postal service, weight(s) in g, e.g. "100g" (blank ones left out). */
export function batchSummaryLines(b: Pick<JobBatch, 'envelope' | 'postalProvider' | 'postalService' | 'weightBandsG'>): string[] {
  return [b.envelope, b.postalProvider, b.postalService, b.weightBandsG.length ? b.weightBandsG.map((g) => `${g}g`).join(', ') : ''].filter((x) => x.trim() !== '');
}
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Who the run sheets went to, for a notification. */
export function emailSummary(r: RunSheetEmail): string {
  return `${r.testMode ? 'Test mode: ' : ''}${[...r.to, ...r.cc].join(', ')}`;
}

/** The notification for the e-mail sent as the print files were made, or null when none was attempted. */
function batches_email(res: { runSheetEmail: RunSheetEmail | null }): { color: string; title: string; message: string; autoClose?: false } | null {
  const r = res.runSheetEmail;
  if (!r) return null;
  return r.sent ? { color: 'green', title: 'Run sheets e-mailed', message: emailSummary(r) } : { color: 'orange', title: 'Run sheets not e-mailed', message: r.error ?? 'Unknown problem', autoClose: false };
}

/** Jobs received from the customers' exports, and the button that makes their print files. */
export function JobsPage() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const rangeError = from !== '' && to !== '' && from > to ? 'The end date is before the start date' : null;
  const [rows, setRows] = useState<JobRow[] | null>(null);
  const [can, setCan] = useState<{ ok: boolean; why: string | null }>({ ok: true, why: null });
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<number | null>(null);
  const [open, setOpen] = useState<JobDetail | null>(null);
  const [confirm, setConfirm] = useState<JobRow | null>(null);
  // the drill-down: a job shows its batches, a batch its mailpieces, a mailpiece its letters
  const [openJobs, setOpenJobs] = useState<number[]>([]);
  const [details, setDetails] = useState<Record<number, JobDetail>>({});
  const [openBatches, setOpenBatches] = useState<number[]>([]);
  const [pieces, setPieces] = useState<Record<number, { rows: RecipientRow[]; more: boolean }>>({});
  const [openPieces, setOpenPieces] = useState<number[]>([]);
  const [loading, setLoading] = useState<string[]>([]);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [priceOf, setPriceOf] = useState<number | null>(null);
  const flag = (key: string, on: boolean) => setLoading((l) => (on ? [...l, key] : l.filter((x) => x !== key)));
  const fail = (key: string, message: string | null) => setProblems((p) => { const { [key]: _gone, ...rest } = p; return message === null ? rest : { ...rest, [key]: message }; });

  const load = useCallback(async () => {
    if (rangeError) return;
    try { const r = await listJobs(search, status, from, to); setRows(r.rows); setCan({ ok: r.canCompose, why: r.composeUnavailable }); setError(null); }
    catch (e) { setError((e as Error).message); }
  }, [search, status, from, to, rangeError]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 250); return () => clearTimeout(t); }, [load]);

  /** A ready-made period fills in both dates; clearing it clears them. Typing a date makes it a custom range. */
  function pickPeriod(key: string | null) {
    setPeriod(key);
    const r = key ? periodByKey(key)?.range(ukToday()) : undefined;
    setFrom(r?.from ?? ''); setTo(r?.to ?? '');
  }
  const typeFrom = (v: string) => { setPeriod(null); setFrom(v); };
  const typeTo = (v: string) => { setPeriod(null); setTo(v); };

  /** After print files or run sheets change, show the new state in the details box and in an opened job. */
  async function refreshDetail(id: number) {
    if (open?.id === id) setOpen(await getJob(id));
    if (details[id]) { const d = await getJob(id); setDetails((x) => ({ ...x, [id]: d })); }
  }

  async function loadDetail(id: number) {
    flag(`job${id}`, true); fail(`job${id}`, null);
    try { const d = await getJob(id); setDetails((x) => ({ ...x, [id]: d })); }
    catch (e) { fail(`job${id}`, (e as Error).message); }
    finally { flag(`job${id}`, false); }
  }
  function toggleJob(id: number) {
    const opening = !openJobs.includes(id);
    setOpenJobs((o) => (opening ? [...o, id] : o.filter((x) => x !== id)));
    if (opening) void loadDetail(id);
  }

  /** Fetches the next page of a batch's mailpieces, in the customer's account. */
  async function loadPieces(accountId: number, batchId: number, offset: number) {
    const key = `batch${batchId}`;
    flag(key, true); fail(key, null);
    try {
      const r = await listBatchMailpieces(accountId, batchId, offset, PAGE);
      setPieces((p) => ({ ...p, [batchId]: { rows: [...(offset === 0 ? [] : p[batchId]?.rows ?? []), ...r.rows], more: r.truncated } }));
    } catch (e) { fail(key, (e as Error).message); }
    finally { flag(key, false); }
  }
  function toggleBatch(accountId: number, batchId: number) {
    const opening = !openBatches.includes(batchId);
    setOpenBatches((o) => (opening ? [...o, batchId] : o.filter((x) => x !== batchId)));
    if (opening && !pieces[batchId]) void loadPieces(accountId, batchId, 0);
  }
  const togglePiece = (id: number) => setOpenPieces((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]));

  /** A header band that shows or hides what is under it, by click or by Enter or Space (as on the Batches page). */
  const bandProps = (open: boolean, label: string, onToggle: () => void) => ({
    role: 'button' as const, tabIndex: 0, 'aria-expanded': open, 'aria-label': `${open ? 'Hide' : 'Show'} ${label}`,
    style: { cursor: 'pointer', borderBottom: open ? '1px solid var(--mantine-color-default-border)' : undefined },
    onClick: onToggle,
    onKeyDown: (e: React.KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onToggle(); } },
  });
  const chevron = (open: boolean) => <IconChevronRight size={18} style={{ flex: 'none', marginTop: 4, transition: 'transform 150ms', transform: open ? 'rotate(90deg)' : undefined }} aria-hidden />;

  async function make(j: JobRow, onlyNew: boolean) {
    setConfirm(null); setWorking(j.id);
    try {
      const res = await composeJob(j.id, onlyNew); const { batches } = res;
      const made = batches.filter((b) => b.files.length > 0);
      notifications.show({ color: 'green', title: `Print files made for job ${j.id}`, message: `${plural(made.length, 'batch', 'batches')}, ${plural(made.flatMap((b) => b.files).length, 'file', 'files')}${batches.some((b) => b.skipped) ? `; ${batches.filter((b) => b.skipped).length} left alone` : ''}.` });
      if (batches_email(res)) notifications.show(batches_email(res)!);
      await load();
      await refreshDetail(j.id);
    } catch (e) { notifications.show({ color: 'red', title: 'Print files not made', message: (e as Error).message, autoClose: false }); }
    finally { setWorking(null); }
  }

  async function sendRunSheets(j: JobRow) {
    setWorking(j.id);
    try {
      const r = await emailRunSheets(j.id);
      notifications.show({ color: 'green', title: `Run sheets e-mailed for job ${j.id}`, message: emailSummary(r) });
      await load();
      await refreshDetail(j.id);
    } catch (e) { notifications.show({ color: 'red', title: 'Run sheets not e-mailed', message: (e as Error).message, autoClose: false }); }
    finally { setWorking(null); }
  }

  async function show(j: JobRow) {
    try { setOpen(await getJob(j.id)); } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
  }

  return (
    <Stack>
      <Title order={2} c="brand.6">Jobs</Title>
      <Paper withBorder p="md">
        <Group align="flex-end">
          <TextInput label="Search" placeholder="Customer or file name" style={{ flex: 1 }} value={search} onChange={(e) => setSearch(e.currentTarget.value)} />
          <Select label="Status" placeholder="All" clearable data={JOB_STATUSES} value={status} onChange={setStatus} w={200} />
        </Group>
        <Group align="flex-start" mt="sm">
          <Select label="Period" placeholder="Any time" clearable clearButtonProps={{ 'aria-label': 'Clear period' }} searchable data={PERIODS.map((p) => ({ value: p.key, label: p.label }))} value={period} onChange={pickPeriod} w={200} />
          <TextInput label="Received from" type="date" value={from} onChange={(e) => typeFrom(e.currentTarget.value)} max={to || undefined} w={170} />
          <TextInput label="Received to" type="date" value={to} onChange={(e) => typeTo(e.currentTarget.value)} min={from || undefined} error={rangeError} w={170} />
        </Group>
        <Text size="xs" c="dimmed" mt="xs">A to Z by customer. {from || to ? 'Up to 500 jobs received in the dates chosen (for a single day, put the same date in both).' : 'The newest 100 jobs.'} Print files are made automatically when that is switched on in Settings; use the button to make them now, or to make them again after a change to the customer.</Text>
      </Paper>
      {error && <Alert color="red" icon={<IconAlertCircle size={16} />}>{error}</Alert>}
      {!can.ok && <Alert color="yellow" icon={<IconAlertCircle size={16} />} title="Print files cannot be made from here">{can.why}</Alert>}
      {!rows && !error && <Loader size="sm" />}
      {rows && (
        <Stack gap="xs">
          {rows.map((j) => {
            const isOpen = openJobs.includes(j.id);
            const d = details[j.id];
            return (
              <Paper key={j.id} withBorder data-testid="job" aria-label={`Job ${j.id}`}>
                <Group {...bandProps(isOpen, `the batches in job ${j.id}`, () => toggleJob(j.id))} justify="space-between" align="flex-start" wrap="nowrap" p="sm" bg="var(--mantine-color-default-hover)">
                  {chevron(isOpen)}
                  <div style={{ minWidth: 0, flex: '1 1 14rem' }}>
                    <Group gap="xs" wrap="nowrap"><Text fw={600}>{j.customerName}</Text><Badge size="xs" color={STATUS_COLOUR[j.status] ?? 'gray'} variant="light" title={j.pdfError ?? undefined}>{j.status}</Badge></Group>
                    <Text size="sm" c="dimmed">Job {j.id}</Text>
                  </div>
                  <div style={{ flex: '3 1 28rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(9.5rem, 1fr))', gap: 'var(--mantine-spacing-sm) var(--mantine-spacing-xl)', alignItems: 'start' }}>
                    <Field label="Received">{when(j.receivedAt)}</Field>
                    <Field label="Mailpieces">{j.mailpieceCount}</Field>
                    <Field label="Pages">{j.pageCount ?? ''}</Field>
                    <Field label="Batches">{plural(j.batchCount, 'batch', 'batches')}</Field>
                    <Field label="Sell price">{money(j.priceSell)}{j.unpriced > 0 && <Text size="xs" c="orange">{j.unpriced} not priced</Text>}</Field>
                  </div>
                  <Group gap="xs" wrap="nowrap" justify="flex-end">
                    <Button size="xs" variant="subtle" onClick={(e) => { e.stopPropagation(); void show(j); }}>Details</Button>
                    {j.status === 'Received' && j.batchCount > 0 && (
                      <Button size="xs" loading={working === j.id} disabled={!can.ok || working !== null} variant={j.composedBatchCount === 0 ? 'filled' : 'default'}
                        onClick={(e) => { e.stopPropagation(); if (j.composedBatchCount === 0) void make(j, false); else setConfirm(j); }}>
                        {j.composedBatchCount === 0 ? 'Make print files' : 'Make again'}
                      </Button>
                    )}
                  </Group>
                </Group>
                {isOpen && (
                  <Stack gap="xs" p="sm">
                    {loading.includes(`job${j.id}`) && !d && <Loader size="sm" aria-label="Loading batches" />}
                    {problems[`job${j.id}`] && <Alert color="red" icon={<IconAlertCircle size={16} />}>{problems[`job${j.id}`]} <Button size="compact-xs" variant="subtle" onClick={() => { void loadDetail(j.id); }}>Try again</Button></Alert>}
                    {d && d.batches.length === 0 && <Text size="sm" c="dimmed">No batches in this job.</Text>}
                    {d?.batches.map((b) => {
                      const bOpen = openBatches.includes(b.id);
                      const got = pieces[b.id];
                      const key = `batch${b.id}`;
                      return (
                        <Paper key={b.id} withBorder data-testid="job-batch" aria-label={`Batch ${b.batchCode}`}>
                          <Group {...bandProps(bOpen, `the mailpieces in batch ${b.batchCode}`, () => toggleBatch(j.accountId, b.id))} justify="space-between" align="flex-start" wrap="nowrap" p="sm" bg="var(--mantine-color-default-hover)">
                            {chevron(bOpen)}
                            <div style={{ minWidth: 0, flex: '1 1 14rem' }}>
                              <Group gap="xs" wrap="nowrap"><Text fw={600}>Batch {b.batchCode}</Text><Badge size="xs" variant="light" color={b.status === 'Cancelled' ? 'red' : undefined}>{b.status}</Badge></Group>
                              {batchSummaryLines(b).map((line, i) => <Text key={i} size="sm" c="dimmed">{line}</Text>)}
                            </div>
                            <Group gap="xl" align="flex-start" wrap="wrap" style={{ flex: '3 1 28rem' }}>
                              <Field label="Print files">{b.files.length === 0 ? <Text span c="dimmed" size="sm">None yet</Text> : b.files.map((f) => <div key={f.fileName}>{f.fileName}</div>)}</Field>
                              <Field label="Mailpieces">{b.mailpieceCount}</Field>
                              <Field label="Pages">{b.pageCount}</Field>
                              <Field label="Sell price">{money(b.priceSell)}{b.unpriced > 0 && <Text size="xs" c="orange">{b.unpriced} not priced</Text>}</Field>
                            </Group>
                          </Group>
                          {bOpen && (
                            <Stack gap="xs" p="sm">
                              {loading.includes(key) && !got && <Loader size="sm" aria-label="Loading mailpieces" />}
                              {problems[key] && <Alert color="red" icon={<IconAlertCircle size={16} />}>{problems[key]} <Button size="compact-xs" variant="subtle" onClick={() => { void loadPieces(j.accountId, b.id, got?.rows.length ?? 0); }}>Try again</Button></Alert>}
                              {got && got.rows.length === 0 && <Text size="sm" c="dimmed">No mailpieces in this batch.</Text>}
                              {got?.rows.map((r) => <MailpieceCard key={r.mailpieceId} row={r} showSequence open={openPieces.includes(r.mailpieceId)} onToggle={() => togglePiece(r.mailpieceId)} onPrice={setPriceOf} />)}
                              {got?.more && <Box><Button variant="default" size="compact-sm" loading={loading.includes(key)} onClick={() => { void loadPieces(j.accountId, b.id, got.rows.length); }}>Show more mailpieces</Button></Box>}
                            </Stack>
                          )}
                        </Paper>
                      );
                    })}
                  </Stack>
                )}
              </Paper>
            );
          })}
          {rows.length === 0 && <Text c="dimmed" ta="center">No jobs match.</Text>}
        </Stack>
      )}
      <MailpiecePriceModal mailpieceId={priceOf} onClose={() => setPriceOf(null)} />

      <Modal opened={confirm !== null} onClose={() => setConfirm(null)} title={`Make the print files for job ${confirm?.id} again?`}>
        <Stack>
          <Text size="sm">This replaces the print files already made for every batch of this job that is still Created. Batches that have moved on (printed or later) are left alone. Mailpiece sequence numbers already given do not change.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirm(null)}>Cancel</Button>
            {confirm && confirm.composedBatchCount < confirm.batchCount && <Button variant="default" onClick={() => { void make(confirm, true); }}>Only the batches without files</Button>}
            <Button onClick={() => { if (confirm) void make(confirm, false); }}>Make them again</Button>
          </Group>
        </Stack>
      </Modal>

      <Modal opened={open !== null} onClose={() => setOpen(null)} size="lg" title={open ? `Job ${open.id}: ${open.pdfFileName}` : ''}>
        {open && (
          <Stack>
            <Text size="sm">{open.customerName} ({open.customerCode}), received {when(open.receivedAt)}. Status: {open.status}.</Text>
            {open.batchCount > 0 && (
              <Group justify="space-between">
                <Text size="sm">{open.runSheetsEmailedAt ? `Run sheets e-mailed ${when(open.runSheetsEmailedAt)}.` : 'Run sheets not e-mailed yet.'}</Text>
                <Group gap="xs">
                  <Button component="a" href={runSheetsUrl(open.id)} size="xs" variant="default">Download run sheets</Button>
                  <Button size="xs" variant="default" loading={working === open.id} disabled={working !== null} onClick={() => { void sendRunSheets(open); }}>
                    {open.runSheetsEmailedAt ? 'Resend run sheets' : 'E-mail run sheets'}
                  </Button>
                </Group>
              </Group>
            )}
            {open.pdfError && <Alert color="red" icon={<IconAlertCircle size={16} />}>{open.pdfError}</Alert>}
            <Table withTableBorder>
              <Table.Thead><Table.Tr><Table.Th ta="center">Batch</Table.Th><Table.Th>Status</Table.Th><Table.Th ta="right">Mailpieces</Table.Th><Table.Th>Print files</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>
                {open.batches.map((b) => (
                  <Table.Tr key={b.id}>
                    <Table.Td ta="center">{b.batchCode}</Table.Td><Table.Td>{b.status}</Table.Td><Table.Td ta="right">{b.mailpieceCount}</Table.Td>
                    <Table.Td>{b.files.length === 0 ? <Text span c="dimmed">None yet</Text> : b.files.map((f) => <div key={f.fileName}>{f.fileName} <Text span c="dimmed" size="xs">({plural(f.mailpieces, 'mailpiece', 'mailpieces')}, {plural(f.pages, 'page', 'pages')})</Text></div>)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
