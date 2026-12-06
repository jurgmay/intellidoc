import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Group, Loader, Modal, ScrollArea, Stack, Text, TextInput, UnstyledButton } from '@mantine/core';
import { IconAlertCircle, IconArrowUp, IconFolder } from '@tabler/icons-react';
import { browseFolders, type FolderListing } from '../api/settings';

interface Props { opened: boolean; onClose: () => void; title: string; /** The folder to open first (the value in the box). */ start: string; onPick: (path: string) => void }

/**
 * Lists the folders on the IntelliDoc server (not on the computer the browser is on), because that is where the watcher and the API read and write them.
 * Click a folder to open it, "Use this folder" to choose the one that is open. A path can also be typed (a network share like \\server\share can only be reached that way).
 */
export function FolderPickerModal({ opened, onClose, title, start, onPick }: Props) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const go = useCallback(async (path: string, fallbackToRoot = false) => {
    setLoading(true); setError(null);
    try { const l = await browseFolders(path); setListing(l); setTyped(l.path); }
    catch (e) {
      if (fallbackToRoot) { try { const l = await browseFolders(''); setListing(l); setTyped(l.path); setError(`${(e as Error).message}`); setLoading(false); return; } catch { /* fall through to the message */ } }
      setError((e as Error).message);
    }
    setLoading(false);
  }, []);

  useEffect(() => { if (opened) { setListing(null); setTyped(start); void go(start.trim(), true); } }, [opened]);   // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Modal opened={opened} onClose={onClose} title={`Choose a folder: ${title}`} size="lg">
      <Stack gap="sm">
        <Text size="xs" c="dimmed">These are the folders on the IntelliDoc server, which is where the watcher and the API use them.</Text>
        <Group gap="xs" align="flex-end" wrap="nowrap">
          <Button variant="default" leftSection={<IconArrowUp size={16} />} disabled={!listing || listing.parent === null || loading} onClick={() => listing && listing.parent !== null && void go(listing.parent)}>Up</Button>
          <TextInput label="Folder" value={typed} onChange={(e) => setTyped(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') void go(typed.trim()); }} style={{ flex: 1 }} autoComplete="off" />
          <Button variant="default" onClick={() => void go(typed.trim())} disabled={loading}>Go</Button>
        </Group>
        {error && <Alert color="red" icon={<IconAlertCircle size={16} />}>{error}</Alert>}
        <ScrollArea h={280} type="auto" style={{ border: '1px solid var(--mantine-color-gray-3)', borderRadius: 4 }}>
          {loading && !listing ? <Group justify="center" p="md"><Loader size="sm" /></Group> : (
            <Stack gap={0} p={4}>
              {listing && listing.folders.length === 0 && <Text size="sm" c="dimmed" p="xs">{listing.path === '' ? 'No drives found.' : 'No folders in here.'}</Text>}
              {listing?.folders.map((f) => (
                <UnstyledButton key={f.path} onClick={() => void go(f.path)} p="xs" style={{ borderRadius: 4 }} aria-label={`Open ${f.name}`}>
                  <Group gap="xs" wrap="nowrap"><IconFolder size={16} /><Text size="sm">{f.name}</Text></Group>
                </UnstyledButton>
              ))}
            </Stack>
          )}
        </ScrollArea>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button disabled={!listing || listing.path === ''} onClick={() => listing && onPick(listing.path)}>Use this folder</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
