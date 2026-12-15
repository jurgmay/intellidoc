import { useState } from 'react';
import { Group, Paper, Table, Text, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';

type Row = { id: number | string; changedAt: string; changedBy: string; summary: string };

/** The "Recent changes" box at the foot of a Settings tab. It starts collapsed: click the heading to see the changes. */
export function RecentChanges({ rows, limit }: { rows: Row[]; limit: number }) {
  const [open, setOpen] = useState(false);
  if (rows.length === 0) return null;
  return (
    <Paper withBorder p="md" mt="md">
      <UnstyledButton aria-expanded={open} onClick={() => setOpen((o) => !o)} style={{ display: 'block', width: '100%' }}>
        <Group gap="xs">
          {open ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
          <Text fw={600}>Recent changes</Text>
        </Group>
      </UnstyledButton>
      {open && (
        <Table verticalSpacing="xs" mt="xs">
          <Table.Tbody>
            {rows.slice(0, limit).map((h) => (
              <Table.Tr key={h.id}><Table.Td w={170}>{new Date(h.changedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</Table.Td><Table.Td w={140}>{h.changedBy}</Table.Td><Table.Td>{h.summary}</Table.Td></Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Paper>
  );
}
