import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { MarksPreviewPage, SettingValue } from '../api/settings';
import { dotBox, isInside, intersect, moveBox, moveTurned, resizeBox, stretchTurned, resizeDot, SNAP_MM, toLocal, turnedBox, type Box, type Handle, type Limits } from './marksEditor';

/** The marks that can be dragged: which settings give each box, and whether it is kept square or inside the envelope window. */
interface Item { id: string; label: string; pages: MarksPreviewPage[]; kind: 'box' | 'dot'; square?: boolean; inWindow?: boolean; /** The setting that turns the box clockwise about its top left corner. */ rotationKey?: string; keys: { left: string; top: string; width: string; height: string } | { x: string; y: string; d: string } }
const box = (p: string) => ({ left: `${p}LeftMm`, top: `${p}TopMm`, width: `${p}WidthMm`, height: `${p}HeightMm` });
export const ITEMS: Item[] = [
  { id: 'window', label: 'envelope window', pages: ['window'], kind: 'box', keys: { left: 'windowLeftMm', top: 'windowTopMm', width: 'windowWidthMm', height: 'windowHeightMm' } },
  { id: 'seq', label: 'sequence number', pages: ['window'], kind: 'box', inWindow: true, keys: box('markSeq') },
  { id: 'dm', label: 'Data Matrix', pages: ['window'], kind: 'box', square: true, inWindow: true, keys: box('markDm') },
  { id: 'dot', label: 'pack start dot', pages: ['window'], kind: 'dot', keys: { x: 'markDotXMm', y: 'markDotYMm', d: 'markDotDiameterMm' } },
  { id: 'mrdfDm', label: 'MRDF Data Matrix', pages: ['window', 'mrdf'], kind: 'box', square: true, keys: box('mrdfDm') },
  { id: 'mrdfOcr', label: 'MRDF OCR code', pages: ['window', 'mrdf'], kind: 'box', rotationKey: 'mrdfOcrRotationDeg', keys: box('mrdfOcr') },
];
const HANDLES: Array<[Handle, number, number, string]> = [['nw', 0, 0, 'nwse'], ['n', 0.5, 0, 'ns'], ['ne', 1, 0, 'nesw'], ['e', 1, 0.5, 'ew'], ['se', 1, 1, 'nwse'], ['s', 0.5, 1, 'ns'], ['sw', 0, 1, 'nesw'], ['w', 0, 0.5, 'ew']];

const num = (values: Record<string, SettingValue>, key: string): number | null => { const v = values[key]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };

/** The box an item occupies now (a square item is drawn as its shorter side), or null when its settings are not all numbers. */
export function boxOf(item: Item, values: Record<string, SettingValue>): Box | null {
  if (item.kind === 'dot') {
    const k = item.keys as { x: string; y: string; d: string }; const [x, y, d] = [num(values, k.x), num(values, k.y), num(values, k.d)];
    return x === null || y === null || d === null ? null : dotBox(x, y, d);
  }
  const k = item.keys as { left: string; top: string; width: string; height: string };
  const [left, top, width, height] = [num(values, k.left), num(values, k.top), num(values, k.width), num(values, k.height)];
  if (left === null || top === null || width === null || height === null) return null;
  const side = item.square ? Math.min(width, height) : 0;
  return item.square ? { left, top, width: side, height: side } : { left, top, width, height };
}
/** How far the item is turned (0, 90, 180 or 270), clockwise about its top left corner. */
export const rotationOf = (item: Item, values: Record<string, SettingValue>): number => { const v = item.rotationKey ? num(values, item.rotationKey) : null; return v === null ? 0 : ((v % 360) + 360) % 360; };
/** The settings to change so that the item occupies `b`. */
export function updatesFor(item: Item, b: Box): Record<string, number> {
  if (item.kind === 'dot') { const k = item.keys as { x: string; y: string; d: string }; return { [k.x]: round(b.left + b.width / 2), [k.y]: round(b.top + b.height / 2), [k.d]: round(b.width) }; }
  const k = item.keys as { left: string; top: string; width: string; height: string };
  return { [k.left]: round(b.left), [k.top]: round(b.top), [k.width]: round(b.width), [k.height]: round(b.height) };
}
const round = (v: number): number => Math.round(v * 1000) / 1000;

interface Drag { id: string; mode: 'move' | Handle; startX: number; startY: number; start: Box; now: Box }
interface Props {
  page: MarksPreviewPage;
  values: Record<string, SettingValue>;
  /** Keep the Data Matrix and the sequence number inside the envelope window. */
  keepInWindow: boolean;
  /** Called with the new values when a drag or a key press ends. */
  onEdit: (updates: Record<string, number>) => void;
}

/** Boxes laid over the picture, one for each mark, that can be dragged, resized by their handles, or nudged with the arrow keys. They hold no state of their own: the settings are the truth. */
export function MarksOverlay({ page, values, keepInWindow, onEdit }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const pageW = num(values, 'pageWidthMm'), pageH = num(values, 'pageHeightMm');
  if (!pageW || !pageH) return null;
  const pageBox: Box = { left: 0, top: 0, width: pageW, height: pageH };
  const win = (() => { const it = ITEMS[0]!; return boxOf(it, values); })();
  const limitsFor = (item: Item, snap: boolean): Limits => ({ snap, bounds: item.inWindow && keepInWindow && win ? intersect(win, pageBox) : pageBox });

  const items = ITEMS.filter((i) => i.pages.includes(page)).flatMap((i) => { const b = boxOf(i, values); return b ? [{ item: i, box: drag?.id === i.id ? drag.now : b }] : []; });
  const mmPerPx = (): number => { const w = ref.current?.getBoundingClientRect().width ?? 0; return w > 0 ? pageW / w : 0; };

  const compute = (item: Item, d: Pick<Drag, 'mode' | 'start' | 'startX' | 'startY' | 'now'>, x: number, y: number, snap: boolean): Box => {
    const k = mmPerPx(); const dx = (x - d.startX) * k, dy = (y - d.startY) * k; const lim = limitsFor(item, snap); const deg = rotationOf(item, values);
    if (deg !== 0) { // turned: move the pivot, or stretch along the box's own axes (only the edges away from the pivot, so it stays put)
      if (d.mode === 'move') return moveTurned(d.start, deg, dx, dy, lim);
      const [lx, ly] = toLocal(dx, dy, deg);
      const grown = stretchTurned(d.start, d.mode, lx, ly, snap);
      return isInside(turnedBox(grown, deg), lim.bounds) ? grown : d.now;
    }
    if (d.mode === 'move') return moveBox(d.start, dx, dy, lim);
    if (item.kind === 'dot') { const c = { x: d.start.left + d.start.width / 2, y: d.start.top + d.start.height / 2 }; return dotBox(c.x, c.y, resizeDot(c.x, c.y, d.start.width, dx, dy, lim)); }
    return resizeBox(d.start, d.mode, dx, dy, lim, item.square);
  };
  const begin = (item: Item, b: Box, mode: Drag['mode'], e: PointerEvent): void => {
    e.stopPropagation(); setSelected(item.id);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setDrag({ id: item.id, mode, startX: e.clientX, startY: e.clientY, start: b, now: b });
  };
  const move = (item: Item, e: PointerEvent): void => { if (drag?.id === item.id) setDrag({ ...drag, now: compute(item, drag, e.clientX, e.clientY, !e.altKey) }); };
  const end = (item: Item, e: PointerEvent): void => {
    if (drag?.id !== item.id) return;
    const done = compute(item, drag, e.clientX, e.clientY, !e.altKey); setDrag(null);
    const was = drag.start;
    if (done.left !== was.left || done.top !== was.top || done.width !== was.width || done.height !== was.height) onEdit(updatesFor(item, done));
  };
  const nudge = (item: Item, b: Box, e: KeyboardEvent): void => {
    const step = e.shiftKey ? 10 * SNAP_MM : SNAP_MM;
    const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const m = d[e.key]; if (!m) return;
    e.preventDefault();
    const deg = rotationOf(item, values);
    if (deg !== 0) {
      const lim = limitsFor(item, true), [lx, ly] = toLocal(m[0], m[1], deg);
      const grown = stretchTurned(b, 'se', lx, ly, true);
      const next = e.ctrlKey || e.metaKey ? (isInside(turnedBox(grown, deg), lim.bounds) ? grown : b) : moveTurned(b, deg, m[0], m[1], lim);
      onEdit(updatesFor(item, next)); return;
    }
    const next = e.ctrlKey || e.metaKey ? (item.kind === 'dot' ? dotBox(b.left + b.width / 2, b.top + b.height / 2, resizeDot(b.left + b.width / 2, b.top + b.height / 2, b.width, m[0], m[1], limitsFor(item, true))) : resizeBox(b, 'se', m[0], m[1], limitsFor(item, true), item.square)) : moveBox(b, m[0], m[1], limitsFor(item, true));
    onEdit(updatesFor(item, next));
  };
  const pct = (v: number, of: number): string => `${(v / of) * 100}%`;

  return (
    <div ref={ref} data-testid="marks-overlay" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      {items.map(({ item, box: b }) => {
        const on = selected === item.id, deg = rotationOf(item, values);
        const handles = HANDLES.filter(([h]) => (item.kind === 'dot' ? h === 'se' : deg === 0 || h === 'e' || h === 's' || h === 'se'));
        return (
          <div key={item.id} role="button" tabIndex={0} aria-label={`Move the ${item.label}`} aria-pressed={on} data-testid={`mark-${item.id}`}
            title={`${item.label}: drag to move${on ? ', or use the handles to resize' : ''}. Hold Alt to turn snapping off.`}
            onPointerDown={(e) => begin(item, b, 'move', e)} onPointerMove={(e) => move(item, e)} onPointerUp={(e) => end(item, e)} onPointerCancel={() => setDrag(null)}
            onFocus={() => setSelected(item.id)} onKeyDown={(e) => nudge(item, b, e)}
            style={{ position: 'absolute', left: pct(b.left, pageW), top: pct(b.top, pageH), width: pct(b.width, pageW), height: pct(b.height, pageH), transform: deg ? `rotate(${deg}deg)` : undefined, transformOrigin: '0 0', pointerEvents: 'auto', cursor: drag?.id === item.id ? 'grabbing' : 'grab', touchAction: 'none',
              borderRadius: item.kind === 'dot' ? '50%' : 2, outline: on ? '2px solid var(--mantine-color-brand-6)' : undefined, outlineOffset: 1, background: on || drag?.id === item.id ? 'rgba(34,139,230,0.12)' : 'transparent' }}>
            {on && handles.map(([h, fx, fy, cursor]) => (
              <span key={h} data-testid={`handle-${item.id}-${h}`} aria-hidden onPointerDown={(e) => begin(item, b, h, e)}
                style={{ position: 'absolute', left: `${fx * 100}%`, top: `${fy * 100}%`, width: 10, height: 10, marginLeft: -5, marginTop: -5, background: 'white', border: '1.5px solid var(--mantine-color-brand-6)', borderRadius: 2, cursor: `${cursor}-resize`, touchAction: 'none' }} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** What is wrong with where the marks are: the Data Matrix or sequence number outside the window, or a window too small to hold them. Empty when keeping them inside is off. */
export function windowWarnings(values: Record<string, SettingValue>, keepInWindow: boolean): string[] {
  if (!keepInWindow) return [];
  const win = boxOf(ITEMS[0]!, values); if (!win) return [];
  const out: string[] = [];
  for (const item of ITEMS.filter((i) => i.inWindow)) {
    const b = boxOf(item, values); if (!b) continue;
    if (b.width > win.width + 0.01 || b.height > win.height + 0.01) out.push(`The envelope window is smaller than the ${item.label} box.`);
    else if (!isInside(b, win)) out.push(`The ${item.label} is not inside the envelope window.`);
  }
  return out;
}
