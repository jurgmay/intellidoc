import { Alert, Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import { IconAlertCircle } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { getPostageOptions, type DocketBatch, type PostageProvider } from '../api/dockets';
import { PostageChangeEditor, type PendingChange } from './PostageChangeEditor';
import { ukDate } from '../dates';
import { formatSequences, parseSequences } from '../sequences';

interface Props {
  /** The batch just scanned. The page mounts the dialog only while one is open, so each scan starts with an empty box. */
  batch: DocketBatch;
  /** The batch is confirmed: it joins the list to be docketed, with the sequence numbers of mailpieces to leave off its docket. */
  onConfirm: (b: DocketBatch, hold: number[], changes: PendingChange[]) => void;
  onCancel: () => void;
}

/**
 * Opens when a batch that is waiting to be docketed is scanned. Most batches need nothing doing, so scanning the same batch code a second time confirms the dialog:
 * the operator stays on the scanner. The box takes the second scan; Enter is what the scanner sends after the code. Mailpieces that are not going with the batch are named by
 * sequence number, and the provider, service or weight band of chosen mailpieces can be changed. A batch docketed earlier without some mailpieces opens the dialog too: confirming it dockets those.
 */
export function DocketScanModal({ batch, onConfirm, onCancel }: Props) {
  const [text, setText] = useState('');
  const [holdText, setHoldText] = useState('');
  const [wrong, setWrong] = useState<string | null>(null);
  const scan = useRef<HTMLInputElement>(null);
  const [providers, setProviders] = useState<PostageProvider[]>([]);   // stays empty, and the section is not shown, when the server cannot change postage
  const [changes, setChanges] = useState<PendingChange[]>([]);
  useEffect(() => { void getPostageOptions().then((r) => setProviders(r.providers)).catch(() => undefined); }, []);
  const release = batch.status === 'Docketed' && batch.heldSequences.length > 0;
  const held = parseSequences(holdText);
  const tooMany = !release && held.error === null && held.sequences.length >= batch.mailpieces;
  const holdError = held.error ?? (tooMany ? `That is every mailpiece in the batch. Leave the batch undocketed instead.` : null);
  const confirm = () => { if (!holdError) onConfirm(batch, release ? [] : held.sequences, release ? [] : changes); };
  const check = () => {
    const t = text.trim(); setText('');
    if (!t) return;
    if (holdError) { setWrong(`Put right the mailpieces left off first: ${holdError}`); return; }
    if (t === String(batch.batchCode)) { setWrong(null); confirm(); } else setWrong(`That is "${t}", not batch ${batch.batchCode}. Scan batch ${batch.batchCode} again to confirm, or press Escape to cancel.`);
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
        {release
          ? <Text size="sm">{`${batch.heldSequences.length === 1 ? 'Mailpiece' : 'Mailpieces'} ${formatSequences(batch.heldSequences)} ${batch.heldSequences.length === 1 ? 'was' : 'were'} left off the docket of this batch. Confirming dockets ${batch.heldSequences.length === 1 ? 'it' : 'them'} now.`}</Text>
          : <TextInput label="Mailpieces not being docketed" description="Sequence numbers, for example 12, 40-45. Leave empty to docket the whole batch. Scan the batch again later to docket these."
              placeholder="None" value={holdText} onChange={(e) => setHoldText(e.currentTarget.value)} error={holdError}
              onKeyDown={(e) => { if (e.key === 'Enter') scan.current?.focus(); }} />}
        {!release && providers.length > 0 && <PostageChangeEditor providers={providers} serviceId={batch.postalServiceId} changes={changes} onChange={setChanges} mailpieces={batch.mailpieces} />}
        {wrong && <Alert color="red" icon={<IconAlertCircle size={16} />}>{wrong}</Alert>}
        <TextInput ref={scan} data-autofocus label="Scan the batch code again to confirm" placeholder="Scan again" value={text} onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') check(); }} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>Cancel</Button>
          <Button onClick={confirm} disabled={holdError !== null}>Confirm</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
