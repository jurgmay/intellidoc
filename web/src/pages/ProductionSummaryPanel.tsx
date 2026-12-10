import { useState, type ReactNode } from 'react';
import { Alert, Button, Group, Paper, SimpleGrid, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconAlertCircle, IconFileTypePdf } from '@tabler/icons-react';
import { ApiError } from '../api/client';
import { getProductionSummary, productionSummaryPdfUrl, type ProductionSummary } from '../api/reports';
import { ukToday } from '../dates';
import { nf, shortDay } from './reportFormat';

/** The production summary: the batches to be mailed on one date, by customer and brand, for production. The watcher can make the same report each morning (Settings, Production summary). */
export function ProductionSummaryPanel({ header }: { header: ReactNode }) {
  const [date, setDate] = useState(ukToday());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<ProductionSummary | null>(null);
  const [busy, setBusy] = useState(false);

  async function show(e: { preventDefault: () => void }) {
    e.preventDefault();
    setError(null); setErrors({});
    setBusy(true);
    try { setShown(await getProductionSummary(date)); }
    catch (err) { setShown(null); if (err instanceof ApiError && err.fieldErrors) setErrors(err.fieldErrors); else setError((err as Error).message); }
    finally { setBusy(false); }
  }

  const customers = shown ? new Set(shown.groups.map((g) => g.customer)).size : 0;
  return (
    <Stack>
      <Paper withBorder p="md">
        <form onSubmit={show}>
          <Group align="flex-end">
            {header}
            <TextInput label="Mailing date" type="date" value={date} onChange={(e) => setDate(e.currentTarget.value)} error={errors['date']} />
            <Button type="submit" loading={busy}>Show report</Button>
            <Button component="a" variant="default" leftSection={<IconFileTypePdf size={16} />} target="_blank" rel="noreferrer" href={date ? productionSummaryPdfUrl(date) : undefined} disabled={!date}>PDF</Button>
          </Group>
        </form>
        <Text size="xs" c="dimmed" mt="xs">The batches whose mailing date is the date chosen, whatever stage they have reached. Cancelled batches and mailpieces are left out. ME is machine enclosing, HP hand enclosing and RC reception.</Text>
      </Paper>

      {error && <Alert color="red" icon={<IconAlertCircle size={16} />}>{error}</Alert>}

      {shown && (
        <>
          <SimpleGrid cols={{ base: 1, sm: 3 }}>
            {([['Customers', customers], ['Batches', shown.batches], ['Mailpieces', shown.mailpieces]] as const).map(([label, v]) => (
              <Paper key={label} withBorder p="md"><Text size="sm" c="dimmed">{label}</Text><Text size="xl" fw={700}>{nf(v)}</Text></Paper>
            ))}
          </SimpleGrid>
          {shown.groups.length === 0 ? (
            <Text c="dimmed">No batches are due to be mailed on {shortDay(shown.mailingDate)}.</Text>
          ) : (
            <Table withTableBorder aria-label="Production summary">
              <Table.Thead>
                <Table.Tr><Table.Th>Batch</Table.Th><Table.Th>Enclosing</Table.Th><Table.Th>Postal provider</Table.Th><Table.Th>Format</Table.Th><Table.Th>Service</Table.Th><Table.Th ta="right">Mailpieces</Table.Th></Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {shown.groups.flatMap((g) => [
                  <Table.Tr key={`${g.customer}|${g.brand ?? ''}`} bg="gray.0">
                    <Table.Td colSpan={6}><Text fw={600} c="brand.6" component="span">{g.customer}</Text>{g.brand && <Text fw={600} c="teal.7" component="span"> / {g.brand}</Text>}</Table.Td>
                  </Table.Tr>,
                  ...g.rows.map((r) => (
                    <Table.Tr key={r.batchCode}>
                      <Table.Td>{r.batchCode}</Table.Td><Table.Td>{r.enclosing}</Table.Td><Table.Td>{r.provider}</Table.Td><Table.Td>{r.format}</Table.Td><Table.Td>{r.service}</Table.Td><Table.Td ta="right">{nf(r.mailpieces)}</Table.Td>
                    </Table.Tr>
                  )),
                ])}
              </Table.Tbody>
            </Table>
          )}
        </>
      )}
    </Stack>
  );
}
