/** The sums behind dragging and resizing the marks on the preview. Everything is in millimetres from the top left of the page. */
export interface Box { left: number; top: number; width: number; height: number }
export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const SNAP_MM = 0.5;
/** The smallest a box may be made. */
export const MIN_MM = 0.5;

export const snapMm = (v: number, on: boolean): number => (on ? Math.round(v / SNAP_MM) * SNAP_MM : Math.round(v * 1000) / 1000);
const round = (v: number): number => Math.round(v * 1000) / 1000;
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), Math.max(lo, hi));

export const intersect = (a: Box, b: Box): Box => {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
  const right = Math.min(a.left + a.width, b.left + b.width), bottom = Math.min(a.top + a.height, b.top + b.height);
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
};
/** Whether `inner` lies wholly inside `outer` (to within a hundredth of a millimetre). */
export const isInside = (inner: Box, outer: Box): boolean => inner.left >= outer.left - 0.01 && inner.top >= outer.top - 0.01 && inner.left + inner.width <= outer.left + outer.width + 0.01 && inner.top + inner.height <= outer.top + outer.height + 0.01;

export interface Limits { snap: boolean; /** The box may not leave this one (the page, or the envelope window). */ bounds: Box }

/** Moves a box by (dx, dy), snapped and kept inside the bounds. A box larger than the bounds sits at their top left. */
export function moveBox(box: Box, dx: number, dy: number, { snap, bounds }: Limits): Box {
  const left = clamp(snapMm(box.left + dx, snap), bounds.left, bounds.left + bounds.width - box.width);
  const top = clamp(snapMm(box.top + dy, snap), bounds.top, bounds.top + bounds.height - box.height);
  return { ...box, left: round(left), top: round(top) };
}

/**
 * Drags one edge or corner by (dx, dy). The edges that move are snapped, kept inside the bounds and never closer than MIN_MM to the opposite edge.
 * With `square` the box stays square: the side follows the larger movement and the opposite corner stays put.
 */
export function resizeBox(box: Box, handle: Handle, dx: number, dy: number, { snap, bounds }: Limits, square = false): Box {
  const b = { l: bounds.left, t: bounds.top, r: bounds.left + bounds.width, b: bounds.top + bounds.height };
  let l = box.left, t = box.top, r = box.left + box.width, bt = box.top + box.height;
  if (square) {
    const west = handle.includes('w'), north = handle.includes('n');
    const dw = handle === 'n' || handle === 's' ? 0 : west ? -dx : dx;
    const dh = handle === 'e' || handle === 'w' ? 0 : north ? -dy : dy;
    const grow = Math.abs(dw) >= Math.abs(dh) ? dw : dh;
    const availX = west ? r - b.l : b.r - l, availY = north ? bt - b.t : b.b - t;
    const side = clamp(snapMm(box.width + grow, snap), MIN_MM, Math.min(availX, availY));
    if (west) l = r - side; else r = l + side;
    if (north) t = bt - side; else bt = t + side;
    return { left: round(l), top: round(t), width: round(r - l), height: round(bt - t) };
  }
  if (handle.includes('w')) l = clamp(snapMm(l + dx, snap), b.l, r - MIN_MM);
  if (handle.includes('e')) r = clamp(snapMm(r + dx, snap), l + MIN_MM, b.r);
  if (handle.includes('n')) t = clamp(snapMm(t + dy, snap), b.t, bt - MIN_MM);
  if (handle.includes('s')) bt = clamp(snapMm(bt + dy, snap), t + MIN_MM, b.b);
  return { left: round(l), top: round(t), width: round(r - l), height: round(bt - t) };
}

/** The pack start dot is a circle given by its centre and diameter: the box it fits in. */
export const dotBox = (x: number, y: number, d: number): Box => ({ left: x - d / 2, top: y - d / 2, width: d, height: d });
/** Drags the dot's handle: the diameter changes about the centre, which stays where it is. */
export function resizeDot(x: number, y: number, d: number, dx: number, dy: number, { snap, bounds }: Limits): number {
  const grow = 2 * Math.max(dx, dy);
  const room = 2 * Math.min(x - bounds.left, bounds.left + bounds.width - x, y - bounds.top, bounds.top + bounds.height - y);
  return round(clamp(snapMm(d + grow, snap), MIN_MM, room));
}

/**
 * A box turned clockwise by `deg` about its own top left corner (the pivot), as the OCR code is. `turnedBox` is the smallest upright box that holds it.
 */
export function turnedBox(b: Box, deg: number): Box {
  const a = (deg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const xs = [0, b.width, b.width, 0].map((u, i) => u * cos - [0, 0, b.height, b.height][i]! * sin);
  const ys = [0, b.width, b.width, 0].map((u, i) => u * sin + [0, 0, b.height, b.height][i]! * cos);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { left: round(b.left + x0), top: round(b.top + y0), width: round(x1 - x0), height: round(y1 - y0) };
}
/** Moves a turned box by (dx, dy): the pivot (Left, Top) is snapped, and the box as turned is kept inside the bounds. */
export function moveTurned(b: Box, deg: number, dx: number, dy: number, { snap, bounds }: Limits): Box {
  const t = turnedBox(b, deg), ox = t.left - b.left, oy = t.top - b.top;
  const shifted: Box = { left: bounds.left - ox, top: bounds.top - oy, width: bounds.width, height: bounds.height };
  const m = moveBox({ left: b.left, top: b.top, width: t.width, height: t.height }, dx, dy, { snap, bounds: shifted });
  return { ...b, left: m.left, top: m.top };
}
/** A movement on the page (dx, dy), as along the box's own turned width and height. */
export function toLocal(dx: number, dy: number, deg: number): [number, number] {
  const a = (-deg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  return [dx * cos - dy * sin, dx * sin + dy * cos];
}
/** Stretches a turned box along its own width and height by the local movement (lx, ly): the pivot stays put and the new width and height are snapped. */
export function stretchTurned(b: Box, handle: Handle, lx: number, ly: number, snap: boolean): Box {
  const g = resizeBox({ left: 0, top: 0, width: b.width, height: b.height }, handle, lx, ly, { snap, bounds: { left: 0, top: 0, width: 1e6, height: 1e6 } });
  return { left: b.left, top: b.top, width: g.width, height: g.height };
}
