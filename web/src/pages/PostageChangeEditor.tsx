import { Alert, Button, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconTrash } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import type { PostageProvider } from '../api/dockets';
import { formatSequences, parseSequences } from '../sequences';

/** A change the operator has set up: mailpieces and the weight band they move to (with its words, for the list). */
export interface PendingChange { sequences: number[]; rateId: number; label: string }

interface Props {
  providers: PostageProvider[];
  /** The batch's own service, so the boxes start there. */
  serviceId: number;
  changes: PendingChange[];
  onChange: (c: PendingChange[]) => void;
  /** How many mailpieces the batch has, to say when a number is beyond it. */
  mailpieces: number;
}

const bandLabel = (min: number, max: number): string => `${min}-${max} g`;

/** Choosing mailpieces and a provider, service and weight band for them. Several changes can be set up; a mailpiece is in one at most. */
export function PostageChangeEditor({ providers, serviceId, changes, onChange, mailpieces }: Props) {
  const start = useMemo(() => providers.find((p) => p.services.some((s) => s.id === serviceId)) ?? providers[0], [providers, serviceId]);
  const [text, setText] = useState('');
  const [providerId, setProviderId] = useState<string | null>(start ? String(start.id) : null);
  const [svcId, setSvcId] = useState<string | null>(start?.services.some((s) => s.id === serviceId) ? String(serviceId) : null);
  const [rateId, setRateId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const provider = providers.find((p) => String(p.id) === providerId);
  const service = provider?.services.find((s) => String(s.id) === svcId);
  const parsed = parseSequences(text);

  const add = () => {
    if (parsed.error) { setError(parsed.error); return; }
    if (parsed.sequences.length === 0) { setError('Name the mailpieces to change, by sequence number.'); return; }
    if (!provider || !service || !rateId) { setError('Choose a provider, a service and a weight band.'); return; }
    const beyond = parsed.sequences.filter((n) => n > mailpieces);
    if (beyond.length) { setError(`The batch has ${mailpieces} mailpieces; there is no mailpiece ${formatSequences(beyond)}.`); return; }
    const taken = parsed.sequences.filter((n) => changes.some((c) => c.sequences.includes(n)));
    if (taken.length) { setError(`Mailpiece ${formatSequences(taken)} is in a change already.`); return; }
    const band = service.bands.find((b) => String(b.rateId) === rateId)!;
    onChange([...changes, { sequences: parsed.sequences, rateId: band.rateId, label: `${provider.name} ${service.name}, ${bandLabel(band.minG, band.maxG)}` }]);
    setText(''); setError(null);
  };

  return (
    <Stack gap="xs">
      <Text size="sm" fw={500}>Change postage of some mailpieces</Text>
      {changes.map((c, i) => (
        <Group key={i} gap="xs" justify="space-between" wrap="nowrap">
          <Text size="sm">{`Mailpieces ${formatSequences(c.sequences)}: ${c.label}`}</Text>
          <Button size="compact-xs" variant="subtle" color="red" aria-label={`Remove change ${i + 1}`} leftSection={<IconTrash size={12} />} onClick={() => onChange(changes.filter((_, j) => j !== i))}>Remove</Button>
        </Group>
      ))}
      <Group align="flex-start" gap="xs" grow>
        <TextInput label="Mailpieces" placeholder="e.g. 12, 40-45" value={text} onChange={(e) => { setText(e.currentTarget.value); setError(null); }} error={parsed.error} />
        <Select label="Provider" data={providers.map((p) => ({ value: String(p.id), label: p.name }))} value={providerId} allowDeselect={false}
          onChange={(v) => { setProviderId(v); setSvcId(null); setRateId(null); setError(null); }} />
        <Select label="Service" data={(provider?.services ?? []).map((s) => ({ value: String(s.id), label: `${s.name} (${s.format})` }))} value={svcId} allowDeselect={false} placeholder="Choose"
          onChange={(v) => { setSvcId(v); setRateId(null); setError(null); }} />
        <Select label="Weight band" data={(service?.bands ?? []).map((b) => ({ value: String(b.rateId), label: bandLabel(b.minG, b.maxG) }))} value={rateId} allowDeselect={false} placeholder="Choose"
          onChange={(v) => { setRateId(v); setError(null); }} />
      </Group>
      {error && <Alert color="red" py={4}>{error}</Alert>}
      <Group justify="flex-end"><Button size="xs" variant="light" onClick={add}>Add change</Button></Group>
    </Stack>
  );
}
