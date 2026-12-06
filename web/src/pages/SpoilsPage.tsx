import { Stack, Title } from '@mantine/core';
import { SpoilsPanel } from './SpoilsPanel';

/** Spoils: scan the batch code of the reprints of spoilt letters to docket them (it used to be a panel at the bottom of the Docketing page). */
export function SpoilsPage() {
  return (
    <Stack gap="md">
      <Title order={2} c="brand.6">Spoils</Title>
      <SpoilsPanel />
    </Stack>
  );
}
