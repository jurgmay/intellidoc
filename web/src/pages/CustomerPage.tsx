import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Alert, Anchor, Badge, Box, Group, Loader, Stack, Tabs, Text, Title } from '@mantine/core';
import { IconAlertCircle, IconArrowLeft } from '@tabler/icons-react';
import { getCustomer, getLookups, saveDetails, type CustomerDetail, type DetailsInput, type Lookups } from '../api/customers';
import { AccountsTab } from './customer/AccountsTab';
import { BrandsTab } from './customer/BrandsTab';
import { CostingTab } from './customer/CostingTab';
import { DetailsTab } from './customer/DetailsTab';
import { EnvelopesTab } from './customer/EnvelopesTab';
import { InsertsTab } from './customer/InsertsTab';
import { HistoryTab } from './customer/HistoryTab';
import { MatchingTab } from './customer/MatchingTab';
import { NotificationsTab } from './customer/NotificationsTab';
import { ReadOnlyUnlessAdmin } from './customer/ReadOnlyUnlessAdmin';
import { run, type TabProps } from './customer/shared';
import { useIsAdmin } from '../auth';

/** Each part of the page keeps to this width; only the tables on the Envelopes tab may go wider. */
const PAGE_WIDTH = 1100;

export function CustomerPage() {
  const id = Number(useParams().id);
  const isAdmin = useIsAdmin();
  const [detail, setDetail] = useState<CustomerDetail | null>(null);
  const [lookups, setLookups] = useState<Lookups | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const reload = useCallback(async () => {
    setDetail(await getCustomer(id));
    setLookups(await getLookups()); // new passthrough keys and delivery bands appear as they are used
    setVersion((v) => v + 1);
  }, [id]);

  useEffect(() => { reload().catch((e: Error) => setError(e.message)); }, [reload]);

  if (error) return <Alert color="red" icon={<IconAlertCircle />} title="Could not load this customer">{error}</Alert>;
  if (!detail || !lookups) return <Loader />;

  const patchDetails = async (patch: Partial<DetailsInput>): Promise<void> => {
    const body: DetailsInput = {
      rowVersion: detail.rowVersion, code: detail.code, name: detail.name, misJobNumber: detail.misJobNumber, pendingJobNumber: detail.pendingJobNumber, jobNumberRolloverDay: detail.jobNumberRolloverDay, returnAddress: detail.returnAddress, archiveCustomerTag: detail.archiveCustomerTag, archiveProviderTag: detail.archiveProviderTag, archiveDirectoryTag: detail.archiveDirectoryTag, logo1: detail.logo1, logo2: detail.logo2, recipientRetentionMonths: detail.recipientRetentionMonths, colourMode: detail.colourMode,
      flags: detail.flags, batchingKey: detail.batchingKey, packSequenceKey: detail.packSequenceKey, parentId: detail.parent?.id ?? null, invoicingAccountId: detail.invoicing?.id ?? null, ...patch,
    };
    const res = await run(() => saveDetails(id, body), 'Customer saved');
    if (res.stale) await reload();
    if (!res.ok) throw Object.assign(new Error(res.message), { fieldErrors: res.fieldErrors });
    await reload();
  };
  const props: TabProps = { detail, lookups, reload, patchDetails };

  return (
    <Stack gap="lg">
      <Box maw={PAGE_WIDTH}>
        <Anchor component={Link} to="/customers" size="sm"><Group gap={4}><IconArrowLeft size={14} />All customers</Group></Anchor>
        <Group mt="xs" gap="sm">
          <Title order={2} c="brand.6">{detail.name}</Title>
          <Badge variant="outline">{detail.code}</Badge>
          {detail.flags.isDeleted && <Badge color="gray">Deleted</Badge>}
        </Group>
        {detail.parent && <Text size="sm" mt={4}>Part of <Anchor component={Link} to={`/customers/${detail.parent.id}`}>{detail.parent.name}</Anchor> ({detail.parent.code})</Text>}
        {!isAdmin && <Alert color="blue" mt="xs" icon={<IconAlertCircle />}>You can look at customers, but only an administrator can change them.</Alert>}
        <Text c="dimmed" size="sm">Changes are saved as soon as you press Save on a tab, and take effect for the next file imported.</Text>
      </Box>
      <Tabs defaultValue="details" keepMounted={false}>
        <Tabs.List maw={PAGE_WIDTH}>
          <Tabs.Tab value="details">Details</Tabs.Tab>
          <Tabs.Tab value="accounts">Accounts ({detail.accounts.filter((a) => !a.isDeleted).length + detail.children.filter((c) => !c.isDeleted).length})</Tabs.Tab>
          <Tabs.Tab value="brands">Brands ({detail.brands.length})</Tabs.Tab>
          <Tabs.Tab value="envelopes">Envelopes ({detail.envelopes.length})</Tabs.Tab>
          <Tabs.Tab value="inserts">Inserts ({detail.inserts.length})</Tabs.Tab>
          <Tabs.Tab value="matching">Matching &amp; batching</Tabs.Tab>
          <Tabs.Tab value="costing">Costing</Tabs.Tab>
          <Tabs.Tab value="notifications">Notifications</Tabs.Tab>
          <Tabs.Tab value="history">History</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="details" pt="lg" maw={PAGE_WIDTH}><ReadOnlyUnlessAdmin><DetailsTab key={version} {...props} /></ReadOnlyUnlessAdmin></Tabs.Panel>
        <Tabs.Panel value="accounts" pt="lg" maw={PAGE_WIDTH}><ReadOnlyUnlessAdmin><AccountsTab {...props} /></ReadOnlyUnlessAdmin></Tabs.Panel>
        <Tabs.Panel value="brands" pt="lg" maw={PAGE_WIDTH}><ReadOnlyUnlessAdmin><BrandsTab {...props} /></ReadOnlyUnlessAdmin></Tabs.Panel>
        <Tabs.Panel value="envelopes" pt="lg"><ReadOnlyUnlessAdmin><EnvelopesTab {...props} /></ReadOnlyUnlessAdmin></Tabs.Panel>
        <Tabs.Panel value="inserts" pt="lg" maw={PAGE_WIDTH}><ReadOnlyUnlessAdmin><InsertsTab {...props} /></ReadOnlyUnlessAdmin></Tabs.Panel>
        <Tabs.Panel value="matching" pt="lg" maw={PAGE_WIDTH}><ReadOnlyUnlessAdmin><MatchingTab key={version} {...props} /></ReadOnlyUnlessAdmin></Tabs.Panel>
        <Tabs.Panel value="costing" pt="lg" maw={PAGE_WIDTH}><ReadOnlyUnlessAdmin><CostingTab key={version} {...props} /></ReadOnlyUnlessAdmin></Tabs.Panel>
        <Tabs.Panel value="notifications" pt="lg" maw={PAGE_WIDTH}><ReadOnlyUnlessAdmin><NotificationsTab key={version} {...props} /></ReadOnlyUnlessAdmin></Tabs.Panel>
        <Tabs.Panel value="history" pt="lg" maw={PAGE_WIDTH}><HistoryTab key={version} customerId={id} /></Tabs.Panel>
      </Tabs>
    </Stack>
  );
}
