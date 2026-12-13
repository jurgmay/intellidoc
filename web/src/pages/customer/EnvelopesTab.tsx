import { useState } from 'react';
import { Alert, Autocomplete, Badge, Button, Group, Modal, Paper, Select, Stack, Switch, Table, Text, TextInput } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { addEnvelope, deleteEnvelope, updateEnvelope, type EnvelopeInput, type EnvelopeView } from '../../api/customers';
import { ModeSelect } from './ModeSelect';
import { orNull, run, type TabProps } from './shared';

interface Form { brandId: string | null; deliveryBand: string; postalRateId: string | null; stockItemId: string | null; reference: string; externalName: string; isOversticker: boolean }
const EMPTY: Form = { brandId: null, deliveryBand: '', postalRateId: null, stockItemId: null, reference: '', externalName: '', isOversticker: false };

// The envelope tables have many columns, so they may be wider than the rest of the page: as wide as their contents need on one line,
// up to the width of the window (and scrolling sideways beyond that).
const WIDE_TABLE = { width: 'max-content', minWidth: 'min(100%, 1100px)', maxWidth: '100%', overflowX: 'auto' } as const;
const ONE_LINE = { whiteSpace: 'nowrap' } as const;

export function EnvelopesTab({ detail, lookups, reload }: TabProps) {
  const [editing, setEditing] = useState<EnvelopeView | 'new' | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<EnvelopeView | null>(null);
  // Brand filter: 'all', 'none' (settings with no brand) or a brand id. It only changes what is listed.
  const [brandFilter, setBrandFilter] = useState<string>('all');

  const open = (e: EnvelopeView | 'new') => {
    setEditing(e); setErrors({}); setGeneral(null);
    setForm(e === 'new' ? EMPTY : { brandId: e.brandId === null ? null : String(e.brandId), deliveryBand: e.deliveryBand, postalRateId: String(e.postalRateId), stockItemId: String(e.stockItemId), reference: e.reference ?? '', externalName: e.externalName ?? '', isOversticker: e.isOversticker });
  };
  const save = async () => {
    const body: EnvelopeInput = {
      brandId: form.brandId === null ? null : Number(form.brandId), deliveryBand: form.deliveryBand.trim(), postalRateId: Number(form.postalRateId), stockItemId: Number(form.stockItemId),
      reference: orNull(form.reference), externalName: orNull(form.externalName), isOversticker: form.isOversticker,
    };
    if (form.postalRateId === null || form.stockItemId === null) {
      setErrors({ ...(form.postalRateId === null ? { postalRateId: 'Choose a postal service and weight band' } : {}), ...(form.stockItemId === null ? { stockItemId: 'Choose an envelope' } : {}) });
      return;
    }
    const res = await run(() => (editing === 'new' ? addEnvelope(detail.id, body) : updateEnvelope((editing as EnvelopeView).id, { ...body, rowVersion: (editing as EnvelopeView).rowVersion })), 'Envelope saved');
    if (res.ok || res.stale) { setEditing(null); await reload(); }
    else if (res.fieldErrors) setErrors(res.fieldErrors);
    else setGeneral(res.message ?? 'Not saved');
  };
  const remove = async () => {
    const e = confirm!; setConfirm(null);
    const res = await run(() => deleteEnvelope(e.id), 'Envelope setting removed');
    if (res.ok) await reload();
  };

  const mode = detail.modes.envelopes;
  const filterName = brandFilter === 'all' || brandFilter === 'none' ? null : detail.brands.find((b) => String(b.id) === brandFilter)?.name.toLowerCase() ?? null;
  const shown = detail.envelopes.filter((e) => brandFilter === 'all' || (brandFilter === 'none' ? e.brandId === null : String(e.brandId) === brandFilter));
  // A parent's settings belong to the parent's brands, so they are matched by brand name.
  const shownInherited = detail.inheritedEnvelopes.filter((e) => brandFilter === 'all' || (brandFilter === 'none' ? e.brandName === null : e.brandName?.toLowerCase() === filterName));
  const filtering = brandFilter !== 'all';
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const stockLabel = (s: { code: string | null; description: string; size: string | null }) => `${s.code ?? 'no code'} – ${s.description}${s.size ? ` (${s.size})` : ''}`;
  // Keep the saved choice visible even if it is no longer in the current lists.
  const rates = lookups.postalRates.map((r) => ({ value: String(r.id), label: r.label }));
  if (editing !== 'new' && editing && !rates.some((r) => r.value === String(editing.postalRateId))) rates.push({ value: String(editing.postalRateId), label: editing.rateLabel });

  return (
    <Stack>
      <Stack maw={1100}>
        <ModeSelect detail={detail} setting="envelopes" label="Where the envelope list comes from" noun="list" reload={reload}
          hint="A setting here with the same brand, delivery band, service and reference replaces the parent's.">
          {mode === 'INHERIT' && detail.envelopes.length > 0 && <Alert color="yellow" variant="light" mt="sm">This customer's own envelope settings are kept but not used while it takes the parent's list.</Alert>}
        </ModeSelect>
        <Group justify="space-between" align="flex-start">
          <Text size="sm" c="dimmed">
            Which outer envelope is used for each brand, delivery band and postal service weight band. When a mailpiece is weighed, the importer picks the setting whose weight band covers it. A setting with no brand is used for packs that have no brand.
          </Text>
          <Button leftSection={<IconPlus size={16} />} onClick={() => open('new')} disabled={mode === 'INHERIT'}>Add envelope</Button>
        </Group>
        {(detail.brands.length > 0 || detail.inheritedEnvelopes.some((e) => e.brandName !== null)) && (
          <Group align="flex-end">
            <Select label="Show brand" w={260} allowDeselect={false} value={brandFilter} onChange={(v) => setBrandFilter(v ?? 'all')}
              data={[{ value: 'all', label: 'All brands' }, { value: 'none', label: 'No brand (any brand)' }, ...detail.brands.map((b) => ({ value: String(b.id), label: b.name }))]} />
            {filtering && <Text size="sm" c="dimmed" pb={6}>Showing {shown.length} of {detail.envelopes.length}</Text>}
          </Group>
        )}
      </Stack>
      <Paper withBorder style={WIDE_TABLE}>
        <Table verticalSpacing="sm" style={ONE_LINE}>
          <Table.Thead><Table.Tr><Table.Th>Brand</Table.Th><Table.Th>Delivery band</Table.Th><Table.Th>Postal provider</Table.Th><Table.Th>Postal service</Table.Th><Table.Th>Postal format</Table.Th><Table.Th>Weight band</Table.Th><Table.Th>Stock code</Table.Th><Table.Th>Description</Table.Th><Table.Th>Reference</Table.Th><Table.Th /></Table.Tr></Table.Thead>
          <Table.Tbody>
            {shown.map((e) => (
              <Table.Tr key={e.id}>
                <Table.Td>{e.brandName ?? <Text span c="dimmed">Any brand</Text>}</Table.Td>
                <Table.Td>{e.deliveryBand}</Table.Td>
                <Table.Td>{e.postalProvider}</Table.Td><Table.Td>{e.postalService}</Table.Td><Table.Td>{e.postalFormat}</Table.Td><Table.Td>{e.maxWeightG}g</Table.Td>
                <Table.Td>{e.stockCode ?? 'no code'}</Table.Td>
                <Table.Td>{e.stockDescription} {e.isOversticker && <Badge ml="xs" variant="light">Oversticker</Badge>}</Table.Td>
                <Table.Td>{e.reference ?? <Text span c="dimmed">–</Text>}</Table.Td>
                <Table.Td><Group justify="flex-end" gap="xs" wrap="nowrap"><Button size="xs" variant="default" onClick={() => open(e)}>Edit</Button><Button size="xs" variant="subtle" color="red" onClick={() => setConfirm(e)}>Remove</Button></Group></Table.Td>
              </Table.Tr>
            ))}
            {shown.length === 0 && <Table.Tr><Table.Td colSpan={10}><Text c="dimmed" ta="center" py="md">{filtering && detail.envelopes.length > 0 ? 'No envelope settings for this brand.' : mode === 'OWN' ? 'No envelope settings. Files for this customer cannot be given an envelope until one is added.' : 'No envelope settings of its own.'}</Text></Table.Td></Table.Tr>}
          </Table.Tbody>
        </Table>
      </Paper>
      {shownInherited.length > 0 && (
        <Paper withBorder style={WIDE_TABLE}>
          <Text fw={600} px="md" pt="sm">From the parent</Text>
          <Table verticalSpacing="sm" c="dimmed" style={ONE_LINE}>
            <Table.Thead><Table.Tr><Table.Th>Brand</Table.Th><Table.Th>Delivery band</Table.Th><Table.Th>Postal provider</Table.Th><Table.Th>Postal service</Table.Th><Table.Th>Postal format</Table.Th><Table.Th>Weight band</Table.Th><Table.Th>Stock code</Table.Th><Table.Th>Description</Table.Th><Table.Th>Reference</Table.Th><Table.Th>From</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>
              {shownInherited.map((e) => (
                <Table.Tr key={`i${e.id}`}>
                  <Table.Td>{e.brandName ?? 'Any brand'}</Table.Td><Table.Td>{e.deliveryBand}</Table.Td>
                  <Table.Td>{e.postalProvider}</Table.Td><Table.Td>{e.postalService}</Table.Td><Table.Td>{e.postalFormat}</Table.Td><Table.Td>{e.maxWeightG}g</Table.Td>
                  <Table.Td>{e.stockCode ?? 'no code'}</Table.Td><Table.Td>{e.stockDescription}</Table.Td><Table.Td>{e.reference ?? '–'}</Table.Td><Table.Td>{e.from.name}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
      <Modal opened={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'Add envelope' : 'Edit envelope'} size="lg">
        <Stack>
          {general && <Alert color="red">{general}</Alert>}
          <Select label="Brand" placeholder="Any brand" clearable data={detail.brands.map((b) => ({ value: String(b.id), label: b.name }))} value={form.brandId} onChange={(v) => set('brandId', v)} error={errors['brandId']} />
          <Autocomplete label="Delivery band" description="The customer-facing service, for example 1st Class." data={lookups.deliveryBands} value={form.deliveryBand} onChange={(v) => set('deliveryBand', v)} error={errors['deliveryBand']} />
          <Select label="Postal service and weight band" searchable data={rates} value={form.postalRateId} onChange={(v) => set('postalRateId', v)} error={errors['postalRateId']} />
          <Select label="Envelope" searchable data={lookups.envelopeStock.map((s) => ({ value: String(s.id), label: stockLabel(s) }))} value={form.stockItemId} onChange={(v) => set('stockItemId', v)} error={errors['stockItemId']} />
          <Group grow align="flex-start">
            <TextInput label="Reference" value={form.reference} onChange={(e) => set('reference', e.currentTarget.value)} error={errors['reference']} />
            <TextInput label="External name" value={form.externalName} onChange={(e) => set('externalName', e.currentTarget.value)} error={errors['externalName']} />
          </Group>
          <Switch label="Oversticker" checked={form.isOversticker} onChange={(e) => set('isOversticker', e.currentTarget.checked)} />
          <Group justify="flex-end"><Button variant="default" onClick={() => setEditing(null)}>Cancel</Button><Button onClick={save}>Save</Button></Group>
        </Stack>
      </Modal>
      <Modal opened={confirm !== null} onClose={() => setConfirm(null)} title="Remove envelope setting">
        <Stack>
          <Text>Remove the {confirm?.deliveryBand} setting for {confirm?.brandName ?? 'any brand'} ({confirm?.rateLabel})? Files already imported keep the envelope they were given.</Text>
          <Group justify="flex-end"><Button variant="default" onClick={() => setConfirm(null)}>Cancel</Button><Button color="red" onClick={remove}>Remove</Button></Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
