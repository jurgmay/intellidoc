import { Badge, Box, Button, Checkbox, Flex, Group, NumberInput, Select, Stack, Switch, Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import type { SettingValue, SettingView } from '../api/settings';
import { FolderPickerModal } from './FolderPickerModal';
import { SecretInput } from './SecretInput';

interface Props { setting: SettingView; value: SettingValue; changed: boolean; error?: string; onChange: (v: SettingValue) => void; /** For a secret that is saved: removes it. */ onRemoveSecret?: () => void; /** Where Browse opens for a folder setting that is empty (the workflow server's share, when it is set). */ browseFrom?: string; /** Just the field, with no description beside it (for the marks preview). */ compact?: boolean }

/** Fixed control widths (px): numbers all 140, medium for short text and choices, wide for addresses and passwords (the left column is at most 400 px). Folders fill the row. */
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const W = { small: 140, withUnit: 140, medium: 240, wide: 400 };

/** The label and any error may use the full 400 px column even when the field itself is narrower. */
const FULL = { label: { width: 'max-content', maxWidth: 400 }, error: { width: 'max-content', maxWidth: 400 } } as const;

/** The workflow server's share as one path (`\\server` and `Share` make `\\server\Share`), or '' unless both are set. */
export function workflowShare(networkPath: string, sharedFolder: string): string {
  const server = networkPath.trim().replace(/[\\/]+$/, ''); const share = sharedFolder.trim().replace(/^[\\/]+/, '');
  return server && share ? `${server}\\${share}` : '';
}

export function SettingRow({ setting: s, value, changed, error, onChange, onRemoveSecret, browseFrom, compact }: Props) {
  const [picking, setPicking] = useState(false);
  const label = (
    <Group gap="xs">
      <span>{s.label}</span>
      {changed && <Badge size="xs" color="orange" variant="light">changed</Badge>}
    </Group>
  );
  let control;
  switch (s.type) {
    case 'boolean':
      control = <Switch label={label} checked={value as boolean} onChange={(e) => onChange(e.currentTarget.checked)} aria-label={s.label} />;
      break;
    case 'number':
    case 'integer':
      control = s.allowed ? (
        <Select w={W.small} maw="100%" styles={FULL} label={label} data={s.allowed.map((n) => ({ value: String(n), label: `${n}${s.unit ?? ''}` }))} value={String(value)} onChange={(v) => v !== null && onChange(Number(v))}
          allowDeselect={false} error={error} />
      ) : (
        <NumberInput w={s.unit ? W.withUnit : W.small} maw="100%" styles={FULL} label={label} value={value as number} onChange={(v) => onChange(v as number)} min={s.min} max={s.max} step={s.step ?? 1}
          decimalScale={s.type === 'integer' ? 0 : 3} rightSection={<Text size="xs" c="dimmed" pr="xs">{s.unit}</Text>} rightSectionWidth={s.unit ? 76 : undefined}
          error={error} allowNegative={false} />
      );
      break;
    case 'select':
      control = <Select w={W.medium} maw="100%" styles={FULL} label={label} data={s.options ?? []} value={value as string} onChange={(v) => v && onChange(v)} allowDeselect={false} error={error} />;
      break;
    case 'text':
      if (s.folder) {
        control = (
          <>
            <Group gap="xs" align="flex-end" wrap="nowrap">
              <TextInput label={label} value={value as string} onChange={(e) => onChange(e.currentTarget.value)} error={error} autoComplete="off" style={{ flex: 1 }} />
              <Button variant="default" onClick={() => setPicking(true)} aria-label={`Browse for ${s.label}`}>Browse…</Button>
            </Group>
            <FolderPickerModal opened={picking} onClose={() => setPicking(false)} title={s.label} starts={[value as string, browseFrom ?? '']} onPick={(p) => { onChange(p); setPicking(false); }} />
          </>
        );
        break;
      }
      control = <TextInput w={s.wide ? W.wide : W.medium} maw="100%" styles={FULL} label={label} value={value as string} onChange={(e) => onChange(e.currentTarget.value)} error={error} autoComplete="off" />;
      break;
    case 'email':
    case 'url':
      control = <TextInput w={W.wide} maw="100%" styles={FULL} label={label} value={value as string} onChange={(e) => onChange(e.currentTarget.value)} error={error} autoComplete="off" />;
      break;
    case 'secret':
      control = (
        <Stack gap={6}>
          <SecretInput w={W.wide} maw="100%" styles={FULL} label={label} value={value as string} isSet={s.isSet} onChange={(v) => onChange(v)} error={error} autoComplete="new-password" />
          {s.isSet && onRemoveSecret && <Button variant="subtle" color="red" size="compact-sm" w="fit-content" onClick={onRemoveSecret}>Remove saved password</Button>}
        </Stack>
      );
      break;
    case 'time':
      control = <TextInput type="time" w={W.small} maw="100%" styles={FULL} label={label} value={value as string} onChange={(e) => onChange(e.currentTarget.value)} error={error}
        rightSection={s.unit ? <Text size="xs" c="dimmed" pr="xs">{s.unit}</Text> : undefined} rightSectionWidth={s.unit ? 70 : undefined} />;
      break;
    case 'weekdays': {
      const chosen = String(value).split(',').filter(Boolean);
      control = (
        <Checkbox.Group label={label} value={chosen} onChange={(v) => onChange(DAYS.filter((d) => v.includes(d)).join(','))} error={error}>
          <Group mt="xs" gap="md">{DAYS.map((d) => <Checkbox key={d} value={d} label={d} />)}</Group>
        </Checkbox.Group>
      );
      break;
    }
    case 'emails':
      control = <TextInput w={W.wide} maw="100%" styles={FULL} label={label} value={value as string} onChange={(e) => onChange(e.currentTarget.value)} placeholder="name@latcham.co.uk, name2@latcham.co.uk" error={error} />;
      break;
  }
  if (compact) return <Box>{control}</Box>;
  return (
    <Flex columnGap="3rem" rowGap="lg" align="flex-start" direction={{ base: 'column', md: s.folder ? 'column' : 'row' }}>
      <Box w={{ base: '100%', md: s.folder ? '100%' : 400 }} style={{ flex: 'none' }}>
        {control}
        {s.type === 'boolean' && error && <Text size="xs" c="red">{error}</Text>}
      </Box>
      <Box style={{ flex: 1, minWidth: 0 }}>
        <Stack gap={4}>
          <Text size="sm">{s.description}</Text>
          <Text size="xs" c="dimmed"><b>Used by:</b> {s.usedBy}</Text>
          <Text size="xs" c="dimmed"><b>Takes effect:</b> {s.appliesTo}</Text>
        </Stack>
      </Box>
    </Flex>
  );
}
