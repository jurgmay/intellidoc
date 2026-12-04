import { useRef, useState } from 'react';
import { Alert, Badge, Button, Group, Loader, Paper, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconAlertCircle, IconCheck } from '@tabler/icons-react';
import { docketSpoils, lookupSpoils, makeDockets, type MakeDocketsOutcome, type SpoilsDocketResult, type SpoilsInfo } from '../api/dockets';
import { ukDate } from '../dates';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** "2026-12-04T10:30:00" as 04/12/2026 10:30 (the times are already UK time). */
const ukStamp = (iso: string): string => `${ukDate(iso.slice(0, 10))} ${iso.slice(11, 16)}`;

/** What the inserter has done with the batch, in words. */
export function inserterText(b: SpoilsInfo): string {
  if (b.running) return 'Running on the inserter now';
  if (b.output) return `Finished: ${b.output.good} good, ${b.output.bad} bad`;
  return 'No inserter output yet';
}

/**
 * Spoils: the mailpieces the inserter rejected are regenerated as a spoils run. When the reprints reach the despatch area, scan the batch code on the spoils run sheet here. They then count as
 * docketed today, under the batch's own code: on the same docket as the batch when it was docketed today (so the batch is complete again), otherwise as an entry of their own.
 */
export function SpoilsPanel() {
  const [rows, setRows] = useState<SpoilsInfo[]>([]);
  const [code, setCode] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [results, setResults] = useState<SpoilsDocketResult[]>([]);
  const [made, setMade] = useState<MakeDocketsOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const waiting = (b: SpoilsInfo) => b.runs.filter((r) => r.docketedAt === null).length;
  async function add() {
    const text = code.trim();
    if (!text) return;
    setCode(''); setResults([]); setMade(null); setError(null);
    if (!/^\d{1,15}$/.test(text) || Number(text) < 1) { setNote(`"${text}" is not a batch code. A batch code is a whole number.`); input.current?.focus(); return; }
    const n = Number(text);
    setBusy(true);
    try {
      const r = await lookupSpoils([n]);
      const b = r.batches[0];
      if (!b) setNote(`No batch has the code ${n}.`);
      else {
        setNote(b.runs.length === 0 ? `Batch ${n} has no spoils run.` : null);
        setRows((cur) => [b, ...cur.filter((x) => x.batchCode !== n)]);
      }
    } catch (e) { setError((e as Error).message); }
    setBusy(false); input.current?.focus();
  }
  async function scan() {
    setBusy(true); setError(null); setMade(null);
    try {
      const codes = rows.filter((b) => waiting(b) > 0).map((b) => b.batchCode);
      const r = await docketSpoils(codes);
      setResults(r.results);
      const fresh = await lookupSpoils(codes);   // show the runs as they are now
      setRows((cur) => cur.map((b) => fresh.batches.find((x) => x.batchCode === b.batchCode) ?? b));
    } catch (e) { setError((e as Error).message); }
    setBusy(false); input.current?.focus();
  }
  async function makeAgain(date: string) {
    setBusy(true); setError(null);
    try { setMade(await makeDockets(date, false)); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }

  const ready = rows.filter((b) => waiting(b) > 0);
  const whole = [...new Set(results.filter((r) => r.problem === null && r.withBatch && r.postingDate).map((r) => r.postingDate!))];
  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Text fw={600}>Spoils</Text>
        <Text size="sm" c="dimmed">When the reprints of spoilt letters arrive, scan the batch code from the spoils run sheet. They are then docketed today under the batch's own code: on the batch's docket if it was docketed today (the batch is then complete, and you can make the day's dockets again for a new sheet), otherwise as an entry of their own. The batch's docket does not include spoilt letters until their reprints are scanned.</Text>
        <Group align="flex-end">
          <TextInput ref={input} label="Batch code of the reprints" placeholder="Scan or type" value={code} onChange={(e) => setCode(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') void add(); }} w={260} />
          <Button onClick={() => void add()} disabled={busy || !code.trim()}>Show</Button>
          <Button onClick={() => void scan()} disabled={busy || ready.length === 0}>{`Docket reprints of ${plural(ready.length, 'batch', 'batches')}`}</Button>
          <Button variant="subtle" color="gray" onClick={() => { setRows([]); setResults([]); setMade(null); setNote(null); setError(null); }} disabled={busy || rows.length === 0}>Clear spoils list</Button>
          {busy && <Loader size="sm" />}
        </Group>
        {error && <Alert color="red" icon={<IconAlertCircle size={16} />}>{error}</Alert>}
        {note && <Alert color="blue" icon={<IconAlertCircle size={16} />}>{note}</Alert>}
        {results.map((r) => r.problem
          ? <Alert key={r.batchCode} color="yellow" icon={<IconAlertCircle size={16} />}>{`Batch ${r.batchCode}: ${r.problem}`}</Alert>
          : (
            <Alert key={r.batchCode} color={r.dataFiles.problems.length ? 'yellow' : 'green'} icon={<IconCheck size={16} />} title={`Batch ${r.batchCode}: ${plural(r.docketed.reduce((n, d) => n + d.mailpieces, 0), 'reprint', 'reprints')} docketed`}>
              <Text size="sm">{r.withBatch ? `They are on the docket of the batch for ${ukDate(r.postingDate!)}, so it covers the whole batch.` : `They are on the docket for ${ukDate(r.postingDate!)} as an entry of their own.`}</Text>
              {r.dataFiles.files.length > 0 && <Text size="sm">{`Data files made: ${r.dataFiles.files.map((f) => f.fileName).join(', ')}.`}</Text>}
              {r.dataFiles.problems.map((p) => <Text size="sm" key={p}>{p} The reprints are docketed; make the dockets for the day again once it is put right.</Text>)}
            </Alert>
          ))}
        {whole.map((d) => (
          <Group key={d}>
            <Text size="sm">{`The dockets for ${ukDate(d)} were made before these reprints were added.`}</Text>
            <Button size="xs" onClick={() => void makeAgain(d)} disabled={busy}>{`Make the dockets for ${ukDate(d)} again`}</Button>
          </Group>
        ))}
        {made && <Alert color={made.groups.some((g) => g.error) ? 'yellow' : 'green'} icon={<IconCheck size={16} />} title={`Dockets for ${ukDate(made.postingDate)} made again`}>
          {made.groups.map((g) => <Text size="sm" key={`${g.provider}|${g.service}`}>{`${g.provider} - ${g.service}: ${g.error ?? g.summaryFile ?? 'made'}`}</Text>)}
        </Alert>}
        {rows.length > 0 && (
          <Table withTableBorder striped verticalSpacing="xs" aria-label="Batches with spoils">
            <Table.Thead><Table.Tr><Table.Th>Batch</Table.Th><Table.Th>Customer</Table.Th><Table.Th>Inserter</Table.Th><Table.Th ta="right">Spoilt</Table.Th><Table.Th>Spoils runs</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {rows.map((b) => (
                <Table.Tr key={b.batchCode}>
                  <Table.Td>{b.batchCode}</Table.Td><Table.Td>{b.customer}</Table.Td><Table.Td>{inserterText(b)}</Table.Td>
                  <Table.Td ta="right">{b.spoilt ?? 'None read'}</Table.Td>
                  <Table.Td>
                    {b.runs.length === 0 ? <Text size="sm" c="dimmed">None</Text> : b.runs.map((r) => (
                      <Group gap="xs" key={r.runNumber}>
                        <Text size="sm">{`Run ${r.runNumber}: ${plural(r.mailpieces, 'letter', 'letters')} (${r.sequences.join(', ')})`}</Text>
                        {r.docketedAt ? <Badge variant="light" color="green">{`Docketed ${ukStamp(r.docketedAt)}${r.docketedBy ? ` by ${r.docketedBy}` : ''}`}</Badge> : <Badge variant="light" color="orange">Not scanned yet</Badge>}
                      </Group>
                    ))}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Stack>
    </Paper>
  );
}
