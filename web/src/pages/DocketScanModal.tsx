import { Alert, Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import { IconAlertCircle } from '@tabler/icons-react';
import { useState } from 'react';
import type { DocketBatch } from '../api/dockets';
import { ukDate } from '../dates';

interface Props {
  /** The batch just scanned. The page mounts the dialog only while one is open, so each scan starts with an empty box. */
  batch: DocketBatch;
  /** The batch is confirmed: it joins the list to be docketed. */
  onConfirm: (b: DocketBatch) => void;
  onCancel: () => void;
}

/**
 * Opens when a batch that is waiting to be docketed is scanned. Most batches need nothing doing, so scanning the same batch code a second time confirms the dialog:
 * the operator stays on the scanner. The box takes the second scan; Enter is what the scanner sends after the code.
 */
export function DocketScanModal({ batch, onConfirm, onCancel }: Props) {
  const [text, setText] = useState('');
  const [wrong, setWrong] = useState<string | null>(null);
  const check = () => {
    const t = text.trim(); setText('');
    if (!t) return;
    if (t === String(batch.batchCode)) { setWrong(null); onConfirm(batch); } else setWrong(`That is "${t}", not batch ${batch.batchCode}. Scan batch ${batch.batchCode} again to confirm, or press Escape to cancel.`);
  };
  return (
    <Modal opened onClose={onCancel} title={`Batch ${batch.batchCode}`} size="lg" closeOnClickOutside={false} trapFocus>
      <Stack gap="sm">
        <Text size="sm">{batch.customer} &middot; {batch.job}</Text>
        <Group gap="xl">
          <Text size="sm"><b>Service:</b> {batch.service}</Text>
          <Text size="sm"><b>Mailing date:</b> {ukDate(batch.mailingDate)}</Text>
          <Text size="sm"><b>Mailpieces:</b> {batch.mailpieces}</Text>
        </Group>
        {batch.warning && <Alert color="yellow" icon={<IconAlertCircle size={16} />}>{batch.warning}</Alert>}
        {wrong && <Alert color="red" icon={<IconAlertCircle size={16} />}>{wrong}</Alert>}
        <TextInput data-autofocus label="Scan the batch code again to confirm" placeholder="Scan again" value={text} onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') check(); }} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>Cancel</Button>
          <Button onClick={() => onConfirm(batch)}>Confirm</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
