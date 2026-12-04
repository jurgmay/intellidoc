import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Group, Loader, Paper, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconAlertCircle, IconCheck } from '@tabler/icons-react';
import { listDocketFiles, makeDockets, type DocketFileInfo, type MakeDocketsOutcome } from '../api/dockets';
import { ukDate, ukDateTimeFromUtc, ukToday } from '../dates';

const KIND: Record<string, string> = { MailingSummary: 'Mailing summary', InternationalDocket: 'International docket', SignedForData: 'Signed for data', TrackedData: 'Tracked data', RecordedData: 'Recorded data' };
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * The postal dockets: the mailing summary for each postal provider and service and an international docket for each international batch, made from the batches docketed on a day.
 * The watcher makes them by itself on working days when Settings says so; this makes them by hand for any day, and again if a batch was docketed late. Nothing about the batches changes.
 */
export function MakeDocketsPanel() {
  const [date, setDate] = useState(ukToday());
  const [email, setEmail] = useState(false);
  const [files, setFiles] = useState<DocketFileInfo[] | null>(null);
  const [result, setResult] = useState<MakeDocketsOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date);

  useEffect(() => {
    if (!valid) return;
    let live = true;
    setFiles(null);
    listDocketFiles(date).then((r) => { if (live) setFiles(r.files); }).catch((e: Error) => { if (live) { setFiles([]); setError(e.message); } });
    return () => { live = false; };
  }, [date, valid]);

  async function make() {
    setBusy(true); setError(null); setResult(null);
    try {
      setResult(await makeDockets(date, email));
      setFiles((await listDocketFiles(date)).files);
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }

  const trouble = result?.groups.some((g) => g.error !== null || (g.email !== null && !g.email.sent)) ?? false;
  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Text fw={600}>Postal dockets</Text>
        <Text size="sm" c="dimmed">The mailing summary for each postal provider and service, and an international docket for each international batch, made from the batches docketed on the day; the signed for, tracked and recorded data files of those batches are made again too. They are saved in the postal dockets folder (Settings). The watcher makes them each working day when that is switched on in Settings; use this for another day, or to make them again if a batch was docketed late. Making them again replaces the files and changes nothing about the batches.</Text>
        <Group align="flex-end">
          <TextInput label="Posting date" type="date" value={date} onChange={(e) => { setDate(e.currentTarget.value); setResult(null); setError(null); }} w={180} />
          <Checkbox label="E-mail them to the docket recipients (Settings)" checked={email} onChange={(e) => setEmail(e.currentTarget.checked)} mb={6} />
          <Button onClick={() => void make()} disabled={busy || !valid}>{email ? 'Make and e-mail dockets' : 'Make dockets'}</Button>
          {busy && <Loader size="sm" />}
        </Group>
        {error && <Alert color="red" icon={<IconAlertCircle size={16} />}>{error}</Alert>}
        {result && result.groups.length === 0 && <Alert color="blue" icon={<IconAlertCircle size={16} />}>{`No batches were docketed on ${ukDate(result.postingDate)}, so there is nothing to make.`}</Alert>}
        {result && result.groups.length > 0 && (
          <Alert color={trouble ? 'yellow' : 'green'} icon={<IconCheck size={16} />} title={`Dockets for ${ukDate(result.postingDate)}`}>
            {result.groups.map((g) => (
              <Text size="sm" key={`${g.provider}|${g.service}`}>
                <b>{g.provider} - {g.service}</b>: {plural(g.batches, 'batch', 'batches')}, {plural(g.mailpieces, 'mailpiece', 'mailpieces')}.{' '}
                {g.error ?? `${g.summaryFile}${g.internationalFiles.length ? ` and ${plural(g.internationalFiles.length, 'international docket', 'international dockets')}` : ''}.`}{' '}
                {g.email && (g.email.sent ? `E-mailed to ${[...g.email.to, ...g.email.cc].join(', ')}.` : `Not e-mailed: ${g.email.error}`)}
              </Text>
            ))}
          </Alert>
        )}
        {result && (result.dataFiles.files.length > 0 || result.dataFiles.problems.length > 0) && (
          <Alert color={result.dataFiles.problems.length ? 'yellow' : 'green'} icon={<IconCheck size={16} />} title="Data files">
            {result.dataFiles.files.length > 0 && <Text size="sm">{`${plural(result.dataFiles.files.length, 'data file', 'data files')} made: ${result.dataFiles.files.map((f) => f.fileName).join(', ')}.`}</Text>}
            {result.dataFiles.problems.map((p) => <Text size="sm" key={p}>{p}</Text>)}
          </Alert>
        )}
        {valid && files === null && <Loader size="sm" />}
        {files !== null && (files.length === 0
          ? <Text size="sm" c="dimmed">{`No dockets have been made for ${ukDate(date)} yet.`}</Text>
          : (
            <Table withTableBorder striped verticalSpacing="xs" aria-label={`Dockets made for ${ukDate(date)}`}>
              <Table.Thead><Table.Tr><Table.Th>File</Table.Th><Table.Th>Kind</Table.Th><Table.Th>Made</Table.Th><Table.Th>E-mailed</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>
                {files.map((f) => (
                  <Table.Tr key={f.id}>
                    <Table.Td>{f.fileName}</Table.Td><Table.Td>{KIND[f.kind] ?? f.kind}</Table.Td>
                    <Table.Td>{ukDateTimeFromUtc(f.createdAt)} by {f.createdBy ?? 'the watcher'}</Table.Td>
                    <Table.Td>{f.emailedAt ? ukDateTimeFromUtc(f.emailedAt) : 'No'}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          ))}
      </Stack>
    </Paper>
  );
}
