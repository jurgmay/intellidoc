import { Button, Group, Paper, Text } from '@mantine/core';

/**
 * The bar pinned to the bottom of every Settings tab: how many changes are waiting, and Discard and Save changes.
 * A tab whose edits save as they are made (each in its own dialog) has nothing to wait for, so it passes `note` to say so;
 * the bar then shows the note and the buttons stay off.
 */
export function SettingsSaveBar({ unsaved = 0, saving = false, note, onDiscard, onSave }: {
  unsaved?: number; saving?: boolean; note?: string; onDiscard?: () => void; onSave?: () => void;
}) {
  const waiting = unsaved > 0;
  return (
    <Paper withBorder p="md" mt="lg" pos="sticky" bottom={0} style={{ zIndex: 5 }}>
      <Group justify="space-between">
        <Text size="sm" c={waiting ? undefined : 'dimmed'}>
          {waiting ? `${unsaved} unsaved change${unsaved === 1 ? '' : 's'}` : note ?? 'No unsaved changes'}
        </Text>
        <Group>
          <Button variant="default" disabled={!waiting || saving} onClick={onDiscard}>Discard</Button>
          <Button disabled={!waiting} loading={saving} onClick={onSave}>Save changes</Button>
        </Group>
      </Group>
    </Paper>
  );
}
