import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Group, Loader, Paper, ScrollArea, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { IconAlertCircle, IconCheck, IconRefresh, IconTrash } from '@tabler/icons-react';
import { confirmDocketed, listPendingBatches, lookupBatches, type DocketBatch, type DocketOutcome } from '../api/dockets';
import { ukDate } from '../dates';
import { formatSequences } from '../sequences';
import { DocketScanModal } from './DocketScanModal';
import type { PendingChange } from './PostageChangeEditor';
import { MakeDocketsPanel } from './MakeDocketsPanel';

/** What each kind of data file is called on the screen. */
const DATA_LABEL = { SignedForData: 'Signed for', TrackedData: 'Tracked', RecordedData: 'Recorded' } as const;

/** The weight band column: the maximum weight of each band the batch is posted in, e.g. "100g" or "100g, 250g". */
const weightBand = (b: Pick<DocketBatch, 'weightBandsG'>): string => b.weightBandsG.map((g) => `${g}g`).join(', ');

/** A batch in the list to be docketed, with the mailpieces (by sequence number) to leave off its docket. */
type Queued = DocketBatch & { hold: number[]; changes: PendingChange[] };
/** A docketed batch with mailpieces left off its docket: confirming it dockets those, not the batch. */
const isRelease = (b: DocketBatch): boolean => b.status === 'Docketed' && b.heldSequences.length > 0;

/** Docketing: scan the batch code from each run sheet (or type it), check the list, and confirm. Confirming marks every batch that can be docketed as Docketed. */
export function DocketPage() {
  const [rows, setRows] = useState<Queued[]>([]);
  const [code, setCode] = useState('');
  const [note, setNote] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [outcome, setOutcome] = useState<DocketOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  /** Batches waiting to be docketed, and the one a scan has just opened the dialog for. */
  const [pending, setPending] = useState<DocketBatch[] | null>(null);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DocketBatch | null>(null);
  const loadPending = useCallback(async () => {
    try { setPending((await listPendingBatches()).batches); setPendingError(null); } catch (e) { setPendingError((e as Error).message); }
  }, []);
  useEffect(() => { void loadPending(); }, [loadPending]);
  const closeDialog = () => { setDialog(null); setTimeout(() => input.current?.focus(), 0); };

  const ready = rows.filter((r) => r.canDocket);
  async function add() {
    const text = code.trim();
    if (!text) return;
    setCode(''); setOutcome(null);
    if (!/^\d{1,15}$/.test(text) || Number(text) < 1) { setNote({ kind: 'error', text: `"${text}" is not a batch code. A batch code is a whole number.` }); input.current?.focus(); return; }
    const n = Number(text);
    if (rows.some((r) => r.batchCode === n)) { setNote({ kind: 'info', text: `Batch ${n} is already in the list.` }); input.current?.focus(); return; }
    const waiting = pending?.find((b) => b.batchCode === n);
    if (waiting) { setNote(null); setDialog(waiting); return; }   // on the list of batches waiting: the dialog opens, and a second scan confirms it
    setBusy(true);
    try {
      const r = await lookupBatches([n]);
      if (r.batches[0]) { setRows((cur) => [{ ...r.batches[0]!, hold: [], changes: [] }, ...cur]); setNote(null); } else setNote({ kind: 'error', text: `No batch has the code ${n}.` });
    } catch (e) { setNote({ kind: 'error', text: (e as Error).message }); }
    setBusy(false); input.current?.focus();
  }
  async function confirm() {
    setBusy(true); setNote(null);
    try {
      const r = await confirmDocketed(ready.map((x) => x.batchCode), Object.fromEntries(ready.filter((x) => x.hold.length).map((x) => [x.batchCode, x.hold])),
        Object.fromEntries(ready.filter((x) => x.changes.length).map((x) => [x.batchCode, x.changes.map(({ sequences, rateId }) => ({ sequences, rateId }))])));
      setOutcome(r);
      const refused = new Map(r.refused.map((x) => [x.code, x.reason]));
      // what was docketed leaves the list; anything refused stays, with the reason it was given
      void loadPending();
      setRows((cur) => cur.filter((x) => !r.docketed.includes(x.batchCode) && !r.released.some((y) => y.code === x.batchCode)).map((x) => (refused.has(x.batchCode) ? { ...x, canDocket: false, reason: refused.get(x.batchCode)!, warning: null } : x)));
    } catch (e) { setNote({ kind: 'error', text: (e as Error).message }); }
    setBusy(false); input.current?.focus();
  }

  return (
    <Stack gap="md">
      <Title order={2} c="brand.6">Docketing</Title>
      <Text size="sm" c="dimmed">Scan the batch code from each run sheet as the batches go to the carrier, or type it and press Enter. Confirming marks the batches in the list as docketed, which is when they count as posted. A batch cannot be docketed twice, after it was cancelled, or before the PDF of its job has arrived.</Text>
      <Paper withBorder p="md">
        <Group align="flex-end">
          <TextInput ref={input} label="Batch code" placeholder="Scan or type" value={code} onChange={(e) => setCode(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') void add(); }} w={260} />
          <Button onClick={() => void add()} disabled={busy || !code.trim()}>Add</Button>
          {busy && <Loader size="sm" />}
        </Group>
      </Paper>
      {note && <Alert color={note.kind === 'error' ? 'red' : 'blue'} icon={<IconAlertCircle size={16} />}>{note.text}</Alert>}
      {outcome && (
        <Alert color={outcome.refused.length || outcome.dataFiles?.problems.length ? 'yellow' : 'green'} icon={<IconCheck size={16} />} title={`Docketed ${outcome.docketed.length} ${outcome.docketed.length === 1 ? 'batch' : 'batches'}${outcome.released.length ? `, and the mailpieces left off ${outcome.released.length} ${outcome.released.length === 1 ? 'batch' : 'batches'}` : ''}`}>
          {outcome.docketed.length > 0 && <Text size="sm">{outcome.docketed.join(', ')}</Text>}
          {outcome.held.map((x) => <Text size="sm" key={`h${x.code}`}>{`Batch ${x.code}: ${x.mailpieces} ${x.mailpieces === 1 ? 'mailpiece was' : 'mailpieces were'} left off its docket. Scan the batch again to docket ${x.mailpieces === 1 ? 'it' : 'them'}.`}</Text>)}
          {outcome.released.map((x) => <Text size="sm" key={`r${x.code}`}>{`Batch ${x.code}: ${x.mailpieces} ${x.mailpieces === 1 ? 'mailpiece' : 'mailpieces'} left off earlier ${x.mailpieces === 1 ? 'is' : 'are'} now docketed${x.postingDate ? ` on ${ukDate(x.postingDate)}` : ''}.`}</Text>)}
          {outcome.changed?.map((x) => <Text size="sm" key={`c${x.code}`}>{`Batch ${x.code}: the postage of ${x.mailpieces} ${x.mailpieces === 1 ? 'mailpiece' : 'mailpieces'} was changed.${x.warnings.length ? ` ${x.warnings.join(' ')}` : ''}`}</Text>)}
          {outcome.refused.map((x) => <Text size="sm" key={x.code}>Batch {x.code} was not docketed: {x.reason}</Text>)}
          {outcome.dataFiles && outcome.dataFiles.files.length > 0 && <Text size="sm">{`Data files made: ${outcome.dataFiles.files.map((f) => `${DATA_LABEL[f.kind]} ${f.fileName}`).join('; ')}.`}</Text>}
          {outcome.dataFiles?.problems.map((p) => <Text size="sm" key={p}>{p} The batches are docketed; make the dockets for the day again from the panel below once it is put right.</Text>)}
        </Alert>
      )}
      <Paper withBorder p="md">
        <Group justify="space-between" mb="sm">
          <Text fw={600}>{rows.length === 0 ? 'No batches in the list' : `${rows.length} ${rows.length === 1 ? 'batch' : 'batches'} in the list, ${ready.length} can be docketed`}</Text>
          <Group>
            <Button variant="subtle" color="gray" onClick={() => { setRows([]); setOutcome(null); setNote(null); input.current?.focus(); }} disabled={rows.length === 0 || busy}>Clear list</Button>
            <Button onClick={() => void confirm()} disabled={ready.length === 0 || busy}>{`Docket ${ready.length} ${ready.length === 1 ? 'batch' : 'batches'}`}</Button>
          </Group>
        </Group>
        {rows.length > 0 && (
          <Table withTableBorder striped verticalSpacing="xs">
            <Table.Thead><Table.Tr><Table.Th>Batch</Table.Th><Table.Th>Customer</Table.Th><Table.Th>Postal provider</Table.Th><Table.Th>Postal service</Table.Th><Table.Th>Postal format</Table.Th><Table.Th>Weight band</Table.Th><Table.Th>Mailing date</Table.Th><Table.Th ta="right">Mailpieces</Table.Th><Table.Th>Status</Table.Th><Table.Th>Left off</Table.Th><Table.Th>Postage changed</Table.Th><Table.Th>Check</Table.Th><Table.Th /></Table.Tr></Table.Thead>
            <Table.Tbody>
              {rows.map((r) => (
                <Table.Tr key={r.batchCode}>
                  <Table.Td>{r.batchCode}</Table.Td><Table.Td>{r.customer}</Table.Td><Table.Td>{r.provider}</Table.Td><Table.Td>{r.postalService}</Table.Td><Table.Td>{r.postalFormat}</Table.Td><Table.Td>{weightBand(r)}</Table.Td><Table.Td>{ukDate(r.mailingDate)}</Table.Td>
                  <Table.Td ta="right">{r.mailpieces}</Table.Td>
                  <Table.Td><Badge variant="light" color={r.status === 'Docketed' ? 'green' : r.status === 'Cancelled' ? 'gray' : 'blue'}>{r.status}</Badge></Table.Td>
                  <Table.Td>{isRelease(r) ? <Text size="sm">{`Docketing ${formatSequences(r.heldSequences)}`}</Text> : r.hold.length ? <Text size="sm">{formatSequences(r.hold)}</Text> : ''}</Table.Td>
                  <Table.Td>{r.changes.length ? <Text size="sm">{r.changes.map((c) => `${formatSequences(c.sequences)}: ${c.label}`).join('; ')}</Text> : ''}</Table.Td>
                  <Table.Td>{r.canDocket ? (r.warning ? <Text size="sm" c="orange.8">{r.warning}</Text> : <Text size="sm" c="green.8">Ready</Text>) : <Text size="sm" c="red.8">{r.reason}</Text>}</Table.Td>
                  <Table.Td><Button size="xs" variant="subtle" color="red" aria-label={`Remove batch ${r.batchCode}`} leftSection={<IconTrash size={14} />} onClick={() => setRows((cur) => cur.filter((x) => x.batchCode !== r.batchCode))}>Remove</Button></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Paper>
      <Paper withBorder p="md">
        <Group justify="space-between" mb="sm">
          <Text fw={600}>{pending === null ? 'Batches waiting to be docketed' : `${pending.length} ${pending.length === 1 ? 'batch' : 'batches'} waiting to be docketed`}</Text>
          <Button variant="subtle" leftSection={<IconRefresh size={14} />} onClick={() => void loadPending()}>Refresh</Button>
        </Group>
        {pendingError && <Alert color="red" icon={<IconAlertCircle size={16} />} mb="sm">The list could not be loaded: {pendingError}</Alert>}
        {pending && pending.length === 0 && <Text size="sm" c="dimmed">Every batch has been docketed.</Text>}
        {pending && pending.length > 0 && (
          <ScrollArea.Autosize mah={420}>
            <Table withTableBorder striped verticalSpacing="xs" stickyHeader>
              <Table.Thead><Table.Tr><Table.Th>Batch</Table.Th><Table.Th>Customer</Table.Th><Table.Th>Postal provider</Table.Th><Table.Th>Postal service</Table.Th><Table.Th>Postal format</Table.Th><Table.Th>Weight band</Table.Th><Table.Th>Mailing date</Table.Th><Table.Th ta="right">Mailpieces</Table.Th><Table.Th>Status</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {pending.map((p) => (
                  <Table.Tr key={p.batchCode}>
                    <Table.Td>{p.batchCode}</Table.Td><Table.Td>{p.customer}</Table.Td><Table.Td>{p.provider}</Table.Td><Table.Td>{p.postalService}</Table.Td><Table.Td>{p.postalFormat}</Table.Td><Table.Td>{weightBand(p)}</Table.Td><Table.Td>{ukDate(p.mailingDate)}</Table.Td>
                    <Table.Td ta="right">{p.mailpieces}</Table.Td>
                    <Table.Td><Badge variant="light" color="blue">{p.status}</Badge></Table.Td>
                    <Table.Td>{rows.some((r) => r.batchCode === p.batchCode)
                      ? <Badge variant="light" color="green">In list</Badge>
                      : <Button size="xs" variant="subtle" aria-label={`Open batch ${p.batchCode}`} onClick={() => setDialog(p)}>Open</Button>}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea.Autosize>
        )}
      </Paper>
      {dialog && <DocketScanModal key={dialog.batchCode} batch={dialog} onCancel={closeDialog}
        onConfirm={(b, hold, changes) => { setRows((cur) => (cur.some((r) => r.batchCode === b.batchCode) ? cur : [{ ...b, hold, changes }, ...cur])); setNote(null); setOutcome(null); closeDialog(); }} />}
      <MakeDocketsPanel />
    </Stack>
  );
}
