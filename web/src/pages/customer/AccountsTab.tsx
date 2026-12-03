import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Anchor, Badge, Button, Divider, Group, Modal, Paper, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { addAccount, makeCustomer, updateAccount, type AccountView } from '../../api/customers';
import { run, type TabProps } from './shared';

export function AccountsTab({ detail, reload }: TabProps) {
  const navigate = useNavigate();
  const [editing, setEditing] = useState<AccountView | 'new' | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const open = (a: AccountView | 'new') => { setEditing(a); setCode(a === 'new' ? '' : a.code); setName(a === 'new' ? '' : a.name); setErrors({}); };
  const save = async () => {
    const res = await run(() => (editing === 'new' ? addAccount(detail.id, code.trim(), name.trim()) : updateAccount((editing as AccountView).id, code.trim(), name.trim(), false, (editing as AccountView).rowVersion)), 'Account saved');
    if (res.ok || res.stale) { setEditing(null); await reload(); } else setErrors(res.fieldErrors ?? {});
  };
  const giveOwnSettings = async () => {
    const a = editing as AccountView;
    const res = await run(() => makeCustomer(a.id), `${a.name} now holds its own settings`);
    if (res.ok) { setEditing(null); navigate(`/customers/${a.id}`); }
  };
  const setDeleted = async (a: AccountView, isDeleted: boolean) => {
    const res = await run(() => updateAccount(a.id, a.code, a.name, isDeleted, a.rowVersion), isDeleted ? `${a.code} removed` : `${a.code} restored`);
    if (res.ok || res.stale) await reload();
  };

  return (
    <Stack gap="xl">
      {detail.children.length > 0 && (
        <Stack>
          <div>
            <Text fw={600}>Child customers</Text>
            <Text size="sm" c="dimmed" maw={700}>Customers placed under this one in the hierarchy. Each is a customer in its own right with its own settings; open one to edit it, or change its parent on its Details tab.</Text>
          </div>
          <Paper withBorder>
            <Table verticalSpacing="sm">
              <Table.Tbody>
                {detail.children.map((c) => (
                  <Table.Tr key={c.id}>
                    <Table.Td w={220}>{c.code}</Table.Td>
                    <Table.Td><Anchor component={Link} to={`/customers/${c.id}`}>{c.name}</Anchor> {c.isDeleted && <Badge color="gray" ml="xs">Deleted</Badge>}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Paper>
        </Stack>
      )}
      <Stack>
      <Group justify="space-between">
        <Text size="sm" c="dimmed" maw={700}>
          Sub-accounts are the account codes that appear as the owner in this customer&apos;s XML files. Settings (brands, envelopes, matching) are read from the customer, not the sub-account.
        </Text>
        <Button leftSection={<IconPlus size={16} />} onClick={() => open('new')}>Add account</Button>
      </Group>
      <Paper withBorder>
        <Table verticalSpacing="sm">
          <Table.Thead><Table.Tr><Table.Th>Account code</Table.Th><Table.Th>Name</Table.Th><Table.Th /></Table.Tr></Table.Thead>
          <Table.Tbody>
            {detail.accounts.map((a) => (
              <Table.Tr key={a.id}>
                <Table.Td>{a.code} {a.isDeleted && <Badge color="gray" ml="xs">Removed</Badge>}</Table.Td>
                <Table.Td c={a.isDeleted ? 'dimmed' : undefined}>{a.name}</Table.Td>
                <Table.Td>
                  <Group justify="flex-end" gap="xs">
                    {!a.isDeleted && <Button size="xs" variant="default" onClick={() => open(a)}>Edit</Button>}
                    <Button size="xs" variant="subtle" color={a.isDeleted ? 'brand' : 'red'} onClick={() => setDeleted(a, !a.isDeleted)}>{a.isDeleted ? 'Restore' : 'Remove'}</Button>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
            {detail.accounts.length === 0 && <Table.Tr><Table.Td colSpan={3}><Text c="dimmed" ta="center" py="md">No sub-accounts.</Text></Table.Td></Table.Tr>}
          </Table.Tbody>
        </Table>
      </Paper>
      <Modal opened={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'Add account' : 'Edit account'}>
        <Stack>
          <TextInput label="Account code" value={code} onChange={(e) => setCode(e.currentTarget.value)} error={errors['code']} data-autofocus />
          <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} error={errors['name']} />
          <Group justify="flex-end"><Button variant="default" onClick={() => setEditing(null)}>Cancel</Button><Button onClick={save}>Save</Button></Group>
          {editing !== null && editing !== 'new' && (
            <>
              <Divider />
              <Text size="sm" fw={600}>Its own settings</Text>
              <Text size="sm" c="dimmed">Make this account a customer in its own right, with its own brands, envelopes and rules. A customer that was a sub-account before gets its old settings back. Its invoicing account becomes itself unless you choose another on its Details tab.</Text>
              <Group><Button variant="default" onClick={giveOwnSettings}>Give it its own settings</Button></Group>
            </>
          )}
        </Stack>
      </Modal>
      </Stack>
    </Stack>
  );
}
