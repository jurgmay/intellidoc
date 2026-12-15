import { useEffect, useState } from 'react';
import { notifications } from '@mantine/notifications';
import { Link } from 'react-router-dom';
import { ActionIcon, Alert, Anchor, Badge, Button, Group, Loader, Paper, Popover, Progress, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { IconAlertCircle, IconChevronDown, IconChevronRight, IconChevronsUp, IconPlayerPlay, IconRefresh, IconTrash } from '@tabler/icons-react';
import { composeJob } from '../api/jobs';
import { useIsAdmin } from '../auth';
import { deleteJob, dismissActivity, getActivity, prioritiseWork, retryActivity, startCollecting, unprioritiseWork, type ActivityData } from '../api/activity';
import { buildLines, clock, COLOUR, durationText, elapsed, ORDER, sizeText, type ActivityLine, type Stage } from './activityLines';

/** Badges that always show all their text: Mantine's badge shortens its text with an ellipsis when its cell is narrow. */
const BADGE_FULL = { root: { overflow: 'visible', maxWidth: 'none' }, label: { overflow: 'visible', textOverflow: 'clip' } } as const;

/** What the watcher is doing: the inbox, what is being imported or printed, and what has finished. Refreshes itself. */
/** Takes every failed attempt a row stands for off the list (`skipNewest` when the server already did that for the newest). A failure here must not undo the retry. */
async function clearAttempts(r: NonNullable<ActivityLine['retry']>, skipNewest = false): Promise<void> {
  await Promise.allSettled(r.ids.filter((id) => !(skipNewest && id === r.id)).map((id) => dismissActivity(id)));
}

/** Tries a failed row again: an import or PDF check goes back in the inbox; print files are made again for the job (only the batches that have none). */
async function retryFailed(r: NonNullable<ActivityLine['retry']>): Promise<void> {
  if (r.kind === 'Print files') {
    if (r.jobId === null) throw new Error('This row does not say which job it was for.');
    await composeJob(r.jobId, true);
    await clearAttempts(r);
    notifications.show({ color: 'green', title: 'Print files made', message: `Job ${r.jobId}` });
  } else {
    const { restored } = await retryActivity(r.id);
    await clearAttempts(r, true);
    notifications.show({ color: 'green', title: 'Back in the inbox', message: restored.join(', ') });
  }
}

function RetryButton({ line, onDone }: { line: ActivityLine; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const r = line.retry!;
  const go = async () => {
    setBusy(true);
    try { await retryFailed(r); onDone(); }
    catch (e) { notifications.show({ color: 'red', title: 'Could not retry', message: (e as Error).message, autoClose: false }); }
    finally { setBusy(false); }
  };
  return (
    <Tooltip label={r.kind === 'Print files' ? 'Make the print files again' : 'Put the files back in the inbox'}>
      <ActionIcon variant="subtle" color="red" loading={busy} onClick={() => { void go(); }} aria-label={`Retry ${line.name}`}><IconRefresh size={18} /></ActionIcon>
    </Tooltip>
  );
}

export const ACTIVE_REFRESH_MS = 1500;
export const IDLE_REFRESH_MS = 3000;

/** Active means something is waiting in the inbox or being worked on now. */
export const isBusy = (d: ActivityData | null): boolean => d !== null && (d.inbox.length > 0 || d.running.length > 0 || (d.collecting?.length ?? 0) > 0);

/** What the watcher is doing: the inbox, what is being imported or printed, and what has finished. Refreshes itself: quicker while busy, slower when idle. `refreshMs` forces one rate (used by tests). */
export function ActivityPage({ refreshMs }: { refreshMs?: number }) {
  const [data, setData] = useState<ActivityData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const isAdmin = useIsAdmin();
  /** Failed rows (by line key) whose earlier attempts are showing. */
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(key)) n.add(key); return n; });

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    // The next refresh is booked only when the last one has finished, so slow answers never pile up.
    const load = async () => {
      try { const d = await getActivity(); if (live) { setData(d); setError(null); setNow(Date.now()); busy = isBusy(d); } }
      catch (e) { if (live) setError((e as Error).message); }
      if (live) timer = setTimeout(() => { void load(); }, refreshMs ?? (busy ? ACTIVE_REFRESH_MS : IDLE_REFRESH_MS));
    };
    void load();
    return () => { live = false; clearTimeout(timer); };
  }, [refreshMs]);

  /** Lines whose "Do next" request is being sent, so a second click cannot overlap the first. */
  const [asking, setAsking] = useState<Set<string>>(new Set());
  const doNext = async (l: ActivityLine) => {
    if (l.stem === undefined || asking.has(l.key)) return;
    setAsking((a) => new Set(a).add(l.key));
    try {
      if (l.prioritised) await unprioritiseWork(l.stem); else await prioritiseWork(l.stem);
      await refresh();
    } catch (e) { notifications.show({ color: 'red', title: 'Could not change the order', message: (e as Error).message }); }
    finally { setAsking((a) => { const n = new Set(a); n.delete(l.key); return n; }); }
  };
  /** The waiting job whose Start now is being confirmed. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const startNow = async (l: ActivityLine) => {
    if (l.collectKey === undefined || asking.has(l.key)) return;
    setConfirming(null);
    setAsking((a) => new Set(a).add(l.key));
    try { await startCollecting(l.collectKey); await refresh(); }
    catch (e) { notifications.show({ color: 'red', title: 'Could not start the job', message: (e as Error).message }); await refresh().catch(() => undefined); }
    finally { setAsking((a) => { const n = new Set(a); n.delete(l.key); return n; }); }
  };
  /** The waiting job whose Delete is being confirmed. */
  const [deleting, setDeleting] = useState<string | null>(null);
  const removeJob = async (l: ActivityLine) => {
    if (l.deleteJobId === undefined || asking.has(l.key)) return;
    setDeleting(null);
    setAsking((a) => new Set(a).add(l.key));
    try {
      const r = await deleteJob(l.deleteJobId);
      notifications.show({ color: 'green', title: 'Job deleted', message: `${r.baseName} (${r.customer}): ${r.packs} pack${r.packs === 1 ? '' : 's'}` });
      await refresh();
    } catch (e) { notifications.show({ color: 'red', title: 'Could not delete the job', message: (e as Error).message, autoClose: false }); await refresh().catch(() => undefined); }
    finally { setAsking((a) => { const n = new Set(a); n.delete(l.key); return n; }); }
  };
  /** One extra refresh now (after a retry), so the failed row goes at once rather than at the next tick. */
  const refresh = async () => { try { setData(await getActivity()); setNow(Date.now()); } catch { /* the next scheduled refresh shows any error */ } };

  const lines = data ? buildLines(data, now) : [];
  const count = (s: Stage) => lines.filter((l) => l.stage === s).length;
  return (
    <Stack>
      <Group justify="space-between"><Title order={2} c="brand.6">Activity</Title></Group>
      <Text size="sm" c="dimmed">Updates every second or two while busy, and every few seconds when idle. The inbox is taken smallest XML first.</Text>
      {error && <Alert color="red" icon={<IconAlertCircle size={16} />}>{error}</Alert>}
      {data && data.autoCompose === false && (
        <Alert color="yellow" icon={<IconAlertCircle size={16} />} title="Print files are not made automatically">
          "Make print files automatically" is off, so jobs wait until someone presses Make print files on the Jobs screen. Turn it on in <Anchor component={Link} to="/settings">Settings</Anchor> (Print production settings).
        </Alert>
      )}
      {data?.inboxUnavailable && <Alert color="yellow" icon={<IconAlertCircle size={16} />} title="The inbox cannot be shown">{data.inboxUnavailable}</Alert>}
      {data && (
        <Group gap="xs">
          {ORDER.map((s) => <Badge key={s} color={COLOUR[s]} variant="light">{count(s)} {s.toLowerCase()}</Badge>)}
        </Group>
      )}
      {(
        <Paper withBorder>
          <Table highlightOnHover>
            <Table.Thead><Table.Tr><Table.Th data-min-width={180} ta="center" style={{ whiteSpace: 'nowrap' }}>Status</Table.Th><Table.Th data-min-width={300}>Account</Table.Th><Table.Th>Progress</Table.Th><Table.Th ta="center" style={{ whiteSpace: 'nowrap' }}>PDF size</Table.Th><Table.Th ta="center" style={{ whiteSpace: 'nowrap' }}>Start time</Table.Th><Table.Th ta="center" style={{ whiteSpace: 'nowrap' }}>End time</Table.Th><Table.Th ta="center">Duration</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {lines.flatMap((l) => [(
                <Table.Tr key={l.key}>
                  <Table.Td ta="center" style={{ whiteSpace: 'nowrap' }}><Group gap={6} justify="center" wrap="nowrap">{l.attempts && <Tooltip label={open.has(l.key) ? 'Hide the attempts' : 'Show every attempt'}><ActionIcon variant="subtle" color="gray" onClick={() => toggle(l.key)} aria-expanded={open.has(l.key)} aria-label={`${open.has(l.key) ? 'Hide' : 'Show'} ${l.attempts.length} attempts for ${l.name}`}>{open.has(l.key) ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}</ActionIcon></Tooltip>}<Badge color={COLOUR[l.stage]} variant={l.stage === 'Completed' ? 'light' : 'filled'} styles={BADGE_FULL}>{l.stage}</Badge>{l.attempts && <Badge color="red" variant="outline" styles={BADGE_FULL}>{l.attempts.length} attempts</Badge>}{l.retry && <RetryButton line={l} onDone={() => { void refresh(); }} />}</Group></Table.Td>
                  <Table.Td>{l.account}</Table.Td>
                  <Table.Td miw={260}>
                    <Group justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
                    <div style={{ flex: 1, minWidth: 0 }}>
                    {l.progress && <Progress value={l.progress.total ? (l.progress.done / l.progress.total) * 100 : 0} mb={4} animated aria-label={`${l.progress.done} of ${l.progress.total} ${l.progress.unit}`} />}
                    {!l.progress && (l.stage === 'Processing' || l.stage === 'Making print files') && !l.stalled && <Progress value={100} animated mb={4} />}
                    <Text size="sm" c={l.stalled || l.stage === 'Failed' ? 'red' : undefined}>{l.detail}</Text>
                    <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>{l.name}</Text>
                    </div>
                    {l.collectKey !== undefined && (
                      <Popover opened={confirming === l.key && !l.starting} onChange={(o) => { if (!o) setConfirming(null); }} position="bottom-end" withArrow shadow="md" width={280}>
                        <Popover.Target>
                          <Tooltip multiline w={240} label={l.starting ? 'Starting now, as requested.' : 'Start now: do not wait for more chunks.'}>
                            <span>
                              <ActionIcon variant="subtle" color="violet" disabled={!!l.starting} loading={asking.has(l.key)} aria-label={`Start the job for ${l.account ?? 'this customer'} now`} onClick={() => setConfirming(confirming === l.key ? null : l.key)}><IconPlayerPlay size={16} /></ActionIcon>
                            </span>
                          </Tooltip>
                        </Popover.Target>
                        <Popover.Dropdown>
                          <Text size="sm" mb="xs">Start this job now with the {l.name}? A chunk that arrives after this becomes a separate job.</Text>
                          <Group justify="flex-end" gap="xs">
                            <Button size="xs" variant="default" onClick={() => setConfirming(null)}>Cancel</Button>
                            <Button size="xs" color="violet" onClick={() => { void startNow(l); }}>Start now</Button>
                          </Group>
                        </Popover.Dropdown>
                      </Popover>
                    )}
                    {l.stem !== undefined && (l.stage === 'Waiting' || l.stage === 'Awaiting PDF') && (
                      <Tooltip multiline w={240} label={l.prioritiseBlocked ?? (l.prioritised ? `Next in line (${l.prioritised}). Click to cancel.` : 'Do this next. Anything already running finishes first.')}>
                        <span>
                          <ActionIcon variant={l.prioritised ? 'filled' : 'subtle'} color={l.prioritised ? 'orange' : 'gray'} disabled={!!l.prioritiseBlocked} loading={asking.has(l.key)} onClick={() => { void doNext(l); }}
                            aria-pressed={!!l.prioritised} aria-label={l.prioritised ? `Cancel doing ${l.name} next` : `Do ${l.name} next`}><IconChevronsUp size={16} /></ActionIcon>
                        </span>
                      </Tooltip>
                    )}
                    {isAdmin && l.deleteJobId !== undefined && (
                      <Popover opened={deleting === l.key} onChange={(o) => { if (!o) setDeleting(null); }} position="bottom-end" withArrow shadow="md" width={300}>
                        <Popover.Target>
                          <Tooltip label="Delete this job (administrators only)">
                            <span>
                              <ActionIcon variant="subtle" color="red" loading={asking.has(l.key)} aria-label={`Delete ${l.name}`} onClick={() => setDeleting(deleting === l.key ? null : l.key)}><IconTrash size={16} /></ActionIcon>
                            </span>
                          </Tooltip>
                        </Popover.Target>
                        <Popover.Dropdown>
                          <Text size="sm" mb="xs">Delete {l.name}{l.account ? ` (${l.account})` : ''}? Its packs and mailpieces are removed and cannot be brought back. The XML and PDF files stay in the Processed folder.</Text>
                          <Group justify="flex-end" gap="xs">
                            <Button size="xs" variant="default" onClick={() => setDeleting(null)}>Cancel</Button>
                            <Button size="xs" color="red" onClick={() => { void removeJob(l); }}>Delete job</Button>
                          </Group>
                        </Popover.Dropdown>
                      </Popover>
                    )}
                    </Group>
                  </Table.Td>
                  <Table.Td ta="center" style={{ whiteSpace: 'nowrap' }}>{sizeText(l.pdfBytes)}</Table.Td>
                  <Table.Td ta="center" style={{ whiteSpace: 'nowrap' }}>{clock(l.start)}</Table.Td>
                  <Table.Td ta="center" style={{ whiteSpace: 'nowrap' }}>{clock(l.end)}</Table.Td>
                  <Table.Td ta="center" style={{ whiteSpace: 'nowrap' }}>{durationText(l, now)}</Table.Td>
                </Table.Tr>
                ),
                ...(l.attempts && open.has(l.key) ? l.attempts.map((a, i) => (
                  <Table.Tr key={`${l.key}:${a.id}`} bg="var(--mantine-color-gray-0)">
                    <Table.Td ta="center"><Text size="xs" c="dimmed">Attempt {l.attempts!.length - i}</Text></Table.Td>
                    <Table.Td />
                    <Table.Td><Text size="sm" c="red">{a.detail}</Text></Table.Td>
                    <Table.Td />
                    <Table.Td ta="center" style={{ whiteSpace: 'nowrap' }}>{clock(a.start)}</Table.Td>
                    <Table.Td ta="center" style={{ whiteSpace: 'nowrap' }}>{clock(a.end)}</Table.Td>
                    <Table.Td ta="center" style={{ whiteSpace: 'nowrap' }}>{elapsed(a.start, Date.parse(a.end))}</Table.Td>
                  </Table.Tr>
                )) : []),
              ])}
              {!data && !error && <Table.Tr><Table.Td colSpan={7}><Group justify="center" gap="xs" py="md" role="status"><Loader size="sm" /><Text c="dimmed">Loading…</Text></Group></Table.Td></Table.Tr>}
              {data && lines.length === 0 && <Table.Tr><Table.Td colSpan={7}><Text c="dimmed" ta="center">Nothing in the inbox and nothing running.</Text></Table.Td></Table.Tr>}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
    </Stack>
  );
}
