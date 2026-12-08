import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionIcon, Alert, Box, Button, Center, Group, Loader, Modal, Stack, Switch, Text, Title, Tooltip, UnstyledButton } from '@mantine/core';
import { IconAlertCircle, IconChevronDown, IconChevronRight, IconZoomIn, IconZoomOut } from '@tabler/icons-react';
import { getMarksPreview, type MarksPreviewPage, type SettingsPayload, type SettingValue } from '../api/settings';
import { SettingRow } from './SettingRow';
import { MarksOverlay, windowWarnings } from './MarksOverlay';

/** The magnifications, 1 = the whole page fits the box. Each click (or notch of the wheel) moves to the next one. */
export const ZOOM_LEVELS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5] as const;
const MIN_ZOOM = ZOOM_LEVELS[0], MAX_ZOOM = ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!;
/**
 * The width at which the whole page fits a box of the given OUTER size (borders included). The outer size is used, not the inside, because the inside shrinks by the width of a
 * scroll bar as soon as one appears: the fit width then changed, the picture got smaller, the scroll bar went away, the inside grew again, and the picture flickered between the two sizes.
 */
export function fitWidthFor(outerWidth: number, outerHeight: number, naturalWidth: number, naturalHeight: number): number {
  const room = 4;   // the two 1px borders and a little air, so a page at 100% never needs a scroll bar
  return Math.floor(Math.min(outerWidth - room, (outerHeight - room) * naturalWidth / naturalHeight));
}
/** The next level above `z` (or `z` at the top), and the next level below it (or `z` at the bottom). */
export const zoomUp = (z: number): number => ZOOM_LEVELS.find((l) => l > z + 1e-9) ?? MAX_ZOOM;
export const zoomDown = (z: number): number => [...ZOOM_LEVELS].reverse().find((l) => l < z - 1e-9) ?? MIN_ZOOM;

interface Props {
  opened: boolean; onClose: () => void;
  /** Every Control marks setting, so each can be edited here. */
  fields: SettingsPayload['settings'];
  /** The values on screen, saved or not. */
  values: Record<string, SettingValue>;
  /** The keys whose values differ from what is saved, and the problems found when saving. */
  changed: string[]; errors: Record<string, string>;
  onChange: (key: string, value: SettingValue) => void;
}

/** A group of fields under its title, opened and closed by clicking the title. Its fields are only built while it is open. */
function FieldGroup({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <Box style={{ borderBottom: '1px solid var(--mantine-color-gray-3)' }}>
      <UnstyledButton onClick={onToggle} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${title}`} w="100%" py={8}>
        <Group gap="xs" wrap="nowrap">
          {open ? <IconChevronDown size={16} aria-hidden /> : <IconChevronRight size={16} aria-hidden />}
          <Title order={5} c="brand.6">{title}</Title>
        </Group>
      </UnstyledButton>
      {open && <Stack gap="sm" pb="sm" pl="lg">{children}</Stack>}
    </Box>
  );
}

/** A picture of the page with the envelope window and the control marks where the settings put them, drawn by the same code that makes the print files. */
export function MarksPreviewModal({ opened, onClose, fields, values, changed, errors, onChange }: Props) {
  /** The first page of a mailpiece shows every mark, the MRDF ones included, so there is only the one picture. */
  const page: MarksPreviewPage = 'window';
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 1 = the whole page fits in the box; larger values enlarge it and the box scrolls. */
  const [zoom, setZoom] = useState(1);
  /** The width in pixels at which the whole page fits the box; 0 until the picture has loaded and been measured. */
  const [fitWidth, setFitWidth] = useState(0);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  /** The groups that are open: none when the window opens. */
  const [openGroups, setOpenGroups] = useState<string[]>([]);
  /** The values the picture was last asked for; null until something is edited, when the values from the moment the window opened are used. */
  const [drawn, setDrawn] = useState<Record<string, SettingValue> | null>(null);
  const drawnRef = useRef<string>('');
  const valuesRef = useRef(values); valuesRef.current = values;
  const urlRef = useRef<string | null>(null);
  /** Keep the Data Matrix and the sequence number inside the envelope window while they are dragged. On whenever the window opens. */
  const [keepInWindow, setKeepInWindow] = useState(true);
  const groupNames = [...new Set(fields.map((f) => f.group))];
  const imgRef = useRef<HTMLImageElement | null>(null);

  const measure = useCallback(() => {
    const img = imgRef.current;
    if (!box || !img || !img.naturalWidth || !box.offsetWidth || !box.offsetHeight) return;
    setFitWidth(fitWidthFor(box.offsetWidth, box.offsetHeight, img.naturalWidth, img.naturalHeight));
  }, [box]);

  // Ctrl (or Cmd) and the mouse wheel zoom the picture instead of the browser page. Added by hand because React's wheel handler cannot prevent the default.
  useEffect(() => {
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => (e.deltaY < 0 ? zoomUp(z) : zoomDown(z)));
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    // The page is fitted to the box again when the window changes size.
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    resized?.observe(box);
    return () => { box.removeEventListener('wheel', onWheel); resized?.disconnect(); };
  }, [box, measure]);

  // Opening the window (or changing the page) starts again: every group closed, a fresh picture of the values on screen.
  useEffect(() => {
    if (opened) { setOpenGroups([]); setKeepInWindow(true); drawnRef.current = JSON.stringify(valuesRef.current); }
    else setDrawn(null);
  }, [opened]);
  useEffect(() => { if (opened) { setUrl(null); setError(null); } }, [opened, page]);

  // The picture is drawn when the window opens, the page is changed, or an edit is finished (see `commit`). The old picture stays until the new one is ready.
  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    getMarksPreview(page, drawn ?? valuesRef.current).then((blob) => {
      if (cancelled) return;
      const made = URL.createObjectURL(blob);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = made; setUrl(made); setError(null);
    }).catch((e: Error) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, page, drawn]);
  useEffect(() => { if (!opened && urlRef.current) { URL.revokeObjectURL(urlRef.current); urlRef.current = null; } }, [opened]);

  /** Draws the picture again when the values on screen differ from those it shows. Called when a field loses focus, after the field has handed over its final value. */
  const commit = (): void => {
    setTimeout(() => {
      const now = valuesRef.current; const text = JSON.stringify(now);
      if (text === drawnRef.current) return;
      drawnRef.current = text; setDrawn({ ...now });
    }, 0);
  };
  /** Dropdowns and switches have no moment of 'leaving' that the user notices, so they redraw as soon as they change. */
  const edit = (f: SettingsPayload['settings'][number], value: SettingValue): void => {
    onChange(f.key, value);
    if (f.type === 'select' || f.type === 'boolean' || f.allowed) {
      const next = { ...valuesRef.current, [f.key]: value };
      drawnRef.current = JSON.stringify(next); setDrawn(next);
    }
  };

  /** A drag or a key press ended: the settings change and the picture is drawn again. */
  const editBy = (updates: Record<string, number>): void => {
    for (const [k, v] of Object.entries(updates)) onChange(k, v);
    const next = { ...valuesRef.current, ...updates };
    drawnRef.current = JSON.stringify(next); setDrawn(next);
  };
  const warnings = windowWarnings(values, keepInWindow);

  return (
    <Modal opened={opened} onClose={onClose} title="Where the control marks fall" size="min(1200px, 95vw)" yOffset={0}
      styles={{ content: { height: '100dvh', maxHeight: '100dvh', display: 'flex', flexDirection: 'column' }, body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } }}>
      <Group align="stretch" gap="md" wrap="nowrap" style={{ flex: 1, minHeight: 0 }}>
      <Box w={380} style={{ flex: 'none', display: 'flex', flexDirection: 'column', minHeight: 0 }} aria-label="Control marks settings" role="group" pr="xs">
        <Box style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {groupNames.map((g) => (
          <FieldGroup key={g} title={g} open={openGroups.includes(g)} onToggle={() => setOpenGroups((o) => (o.includes(g) ? o.filter((x) => x !== g) : [...o, g]))}>
            <Box onBlur={commit}>
              <Stack gap="sm">
                {fields.filter((f) => f.group === g).map((f) => (
                  <SettingRow key={f.key} compact setting={f} value={values[f.key]!} changed={changed.includes(f.key)} error={errors[f.key]} onChange={(v) => edit(f, v)} />
                ))}
              </Stack>
            </Box>
          </FieldGroup>
        ))}
        </Box>
        <Text size="xs" c="dimmed" pt="sm" data-testid="marks-help" style={{ flex: 'none', borderTop: '1px solid var(--mantine-color-gray-3)' }}>
          The picture is drawn from the values on screen, including changes you have not saved; it is redrawn when you leave a field. The blue box is the envelope window and the orange dashes are the boxes the marks are fitted in. The OCR box turns with its text about its top left corner (Left, Top), and its heavier edge is where the text starts. The grid starts at the top left of the page: faint lines every 1 mm, stronger lines every 10 mm.
          {' '}Drag a box on the picture to move it, and drag the handles on the selected box to resize it. Positions snap to 0.5 mm; hold Alt to turn snapping off. With a box selected the arrow keys move it by 0.5 mm (Shift: 5 mm; Ctrl: resize). Use the buttons, or hold Ctrl and turn the mouse wheel, to zoom.
        </Text>
      </Box>
      <Stack gap="sm" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
        {error && <Alert color="red" icon={<IconAlertCircle />} title="Could not draw the preview">{error}</Alert>}
        {!error && !url && <Center h={300} style={{ flex: 1 }}><Loader /></Center>}
        {url && (
          <>
            <Group gap="xs" justify="space-between">
              <Switch size="sm" checked={keepInWindow} onChange={(e) => setKeepInWindow(e.currentTarget.checked)} label="Keep the Data Matrix and sequence number inside the envelope window" />
              <Group gap="xs">
              <Tooltip label="Zoom out"><ActionIcon variant="default" aria-label="Zoom out" disabled={zoom <= MIN_ZOOM} onClick={() => setZoom(zoomDown)}><IconZoomOut size={18} /></ActionIcon></Tooltip>
              <Text size="sm" w={48} ta="center" aria-label="Zoom level">{Math.round(zoom * 100)}%</Text>
              <Tooltip label="Zoom in"><ActionIcon variant="default" aria-label="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => setZoom(zoomUp)}><IconZoomIn size={18} /></ActionIcon></Tooltip>
              <Button variant="default" size="compact-sm" disabled={zoom === 1} onClick={() => setZoom(1)}>Fit page</Button>
              </Group>
            </Group>
            {warnings.map((w) => <Alert key={w} color="yellow" py={4} icon={<IconAlertCircle size={16} />}>{w}</Alert>)}
            <Box ref={setBox} mih={200} style={{ flex: 1, minHeight: 0, overflow: 'auto', border: '1px solid var(--mantine-color-gray-4)', background: 'var(--mantine-color-gray-0)' }}>
              <div data-testid="page-frame" style={{ position: 'relative', margin: '0 auto', width: fitWidth ? fitWidth * zoom : `${zoom * 100}%` }}>
                <img ref={imgRef} src={url} onLoad={measure} style={{ display: 'block', maxWidth: 'none', width: '100%' }}
                  alt={page === 'window' ? 'The first page of a mailpiece with the envelope window and control marks' : 'A sheet front with the MRDF page codes'} />
                <MarksOverlay page={page} values={values} keepInWindow={keepInWindow} onEdit={editBy} />
              </div>
            </Box>
          </>
        )}
      </Stack>
      </Group>
    </Modal>
  );
}
