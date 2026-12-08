import { fireEvent, render, screen } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { describe, expect, it, vi } from 'vitest';
import { theme } from '../theme';
import { boxOf, ITEMS, MarksOverlay, updatesFor, windowWarnings } from './MarksOverlay';

const values = {
  pageWidthMm: 210, pageHeightMm: 297,
  windowLeftMm: 20, windowTopMm: 40, windowWidthMm: 90, windowHeightMm: 40,
  markSeqLeftMm: 25, markSeqTopMm: 45, markSeqWidthMm: 30, markSeqHeightMm: 6, markSeqFontPt: 8,
  markDmLeftMm: 60, markDmTopMm: 50, markDmWidthMm: 12, markDmHeightMm: 10,
  markDotXMm: 5, markDotYMm: 5, markDotDiameterMm: 3,
  mrdfDmLeftMm: 100, mrdfDmTopMm: 10, mrdfDmWidthMm: 8, mrdfDmHeightMm: 8, mrdfOcrLeftMm: 120, mrdfOcrTopMm: 10, mrdfOcrWidthMm: 30, mrdfOcrHeightMm: 5,
};
const PX_PER_MM = 4;
const item = (id: string) => ITEMS.find((i) => i.id === id)!;

function show(over: Partial<{ page: 'window' | 'mrdf'; keep: boolean; v: Record<string, number> }> = {}) {
  const onEdit = vi.fn();
  render(<MantineProvider theme={theme}><div style={{ position: 'relative' }}>
    <MarksOverlay page={over.page ?? 'window'} values={{ ...values, ...(over.v ?? {}) }} keepInWindow={over.keep ?? true} onEdit={onEdit} />
  </div></MantineProvider>);
  // jsdom has no layout: say that the page is 4 px to the millimetre
  vi.spyOn(screen.getByTestId('marks-overlay'), 'getBoundingClientRect').mockReturnValue({ width: 210 * PX_PER_MM, height: 297 * PX_PER_MM, left: 0, top: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) });
  return onEdit;
}
const drag = (el: Element, from: [number, number], to: [number, number], mods: { altKey?: boolean } = {}) => {
  fireEvent.pointerDown(el, { clientX: from[0], clientY: from[1], pointerId: 1 });
  fireEvent.pointerMove(el, { clientX: to[0], clientY: to[1], pointerId: 1, ...mods });
  fireEvent.pointerUp(el, { clientX: to[0], clientY: to[1], pointerId: 1, ...mods });
};

describe('boxOf and updatesFor', () => {
  it('draws the Data Matrix as a square of its shorter side, and the dot as the box around its centre', () => {
    expect(boxOf(item('dm'), values)).toEqual({ left: 60, top: 50, width: 10, height: 10 });
    expect(boxOf(item('dot'), values)).toEqual({ left: 3.5, top: 3.5, width: 3, height: 3 });
    expect(updatesFor(item('dot'), { left: 3.5, top: 3.5, width: 3, height: 3 })).toEqual({ markDotXMm: 5, markDotYMm: 5, markDotDiameterMm: 3 });
    expect(updatesFor(item('dm'), { left: 61, top: 51, width: 9, height: 9 })).toEqual({ markDmLeftMm: 61, markDmTopMm: 51, markDmWidthMm: 9, markDmHeightMm: 9 });
  });
  it('has no box for a setting that is not a number yet', () => { expect(boxOf(item('seq'), { ...values, markSeqLeftMm: undefined as never })).toBeNull(); });
});

describe('MarksOverlay', () => {
  it('shows the window marks on the first page and the MRDF marks on both pages', () => {
    show();
    for (const id of ['window', 'seq', 'dm', 'dot', 'mrdfDm', 'mrdfOcr']) expect(screen.getByTestId(`mark-${id}`)).toBeInTheDocument();
  });
  it('shows only the MRDF marks on the MRDF page', () => {
    show({ page: 'mrdf' });
    expect(screen.queryByTestId('mark-dm')).toBeNull(); expect(screen.getByTestId('mark-mrdfOcr')).toBeInTheDocument();
  });
  it('places each box by its position on the page', () => {
    show();
    const el = screen.getByTestId('mark-window');
    expect(parseFloat(el.style.left)).toBeCloseTo((20 / 210) * 100, 3); expect(parseFloat(el.style.width)).toBeCloseTo((90 / 210) * 100, 3); expect(parseFloat(el.style.top)).toBeCloseTo((40 / 297) * 100, 3);
  });
  it('moves a box by the distance dragged, snapped to 0.5 mm', () => {
    const onEdit = show();
    drag(screen.getByTestId('mark-mrdfOcr'), [0, 0], [4 * 3.3, 4 * 2.2]);   // 3.3 mm right, 2.2 mm down
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith({ mrdfOcrLeftMm: 123.5, mrdfOcrTopMm: 12, mrdfOcrWidthMm: 30, mrdfOcrHeightMm: 5 });
  });
  it('moves without snapping while Alt is held', () => {
    const onEdit = show();
    drag(screen.getByTestId('mark-mrdfOcr'), [0, 0], [4 * 3.3, 0], { altKey: true });
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ mrdfOcrLeftMm: 123.3 }));
  });
  it('keeps the Data Matrix inside the envelope window', () => {
    const onEdit = show();
    drag(screen.getByTestId('mark-dm'), [0, 0], [4 * 500, 4 * 500]);
    expect(onEdit).toHaveBeenCalledWith({ markDmLeftMm: 100, markDmTopMm: 70, markDmWidthMm: 10, markDmHeightMm: 10 });   // the window ends at 110 across and 80 down
  });
  it('lets the Data Matrix leave the window when keeping it inside is off, but not the page', () => {
    const onEdit = show({ keep: false });
    drag(screen.getByTestId('mark-dm'), [0, 0], [4 * 500, 4 * 500]);
    expect(onEdit).toHaveBeenCalledWith({ markDmLeftMm: 200, markDmTopMm: 287, markDmWidthMm: 10, markDmHeightMm: 10 });
  });
  it('does not hold the other marks to the window', () => {
    const onEdit = show();
    drag(screen.getByTestId('mark-mrdfDm'), [0, 0], [4 * 500, 0]);
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ mrdfDmLeftMm: 202 }));
  });
  it('shows handles on the selected box only, and resizes by one', () => {
    const onEdit = show();
    expect(screen.queryByTestId('handle-seq-e')).toBeNull();
    fireEvent.pointerDown(screen.getByTestId('mark-seq'), { clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByTestId('mark-seq'), { clientX: 0, clientY: 0, pointerId: 1 });
    expect(onEdit).not.toHaveBeenCalled();   // a click is not a move
    const handle = screen.getByTestId('handle-seq-e');
    drag(handle, [0, 0], [4 * 10.2, 0]);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith({ markSeqLeftMm: 25, markSeqTopMm: 45, markSeqWidthMm: 40, markSeqHeightMm: 6 });
  });
  it('keeps the Data Matrix square when it is resized, and inside the window', () => {
    const onEdit = show();
    fireEvent.focus(screen.getByTestId('mark-dm'));
    drag(screen.getByTestId('handle-dm-se'), [0, 0], [4 * 500, 4 * 3]);
    expect(onEdit).toHaveBeenCalledWith({ markDmLeftMm: 60, markDmTopMm: 50, markDmWidthMm: 30, markDmHeightMm: 30 });   // 50 mm of room to the window's right edge, 30 below to its bottom
  });
  it('gives the dot one handle, which changes its diameter about its centre', () => {
    const onEdit = show();
    fireEvent.focus(screen.getByTestId('mark-dot'));
    expect(screen.queryByTestId('handle-dot-n')).toBeNull();
    drag(screen.getByTestId('handle-dot-se'), [0, 0], [4 * 1, 0]);
    expect(onEdit).toHaveBeenCalledWith({ markDotXMm: 5, markDotYMm: 5, markDotDiameterMm: 5 });
  });
  it('nudges a box with the arrow keys, by 0.5 mm, or 5 mm with Shift', () => {
    const onEdit = show();
    fireEvent.keyDown(screen.getByTestId('mark-seq'), { key: 'ArrowRight' });
    expect(onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ markSeqLeftMm: 25.5 }));
    fireEvent.keyDown(screen.getByTestId('mark-seq'), { key: 'ArrowDown', shiftKey: true });
    expect(onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ markSeqTopMm: 50 }));
    fireEvent.keyDown(screen.getByTestId('mark-seq'), { key: 'ArrowRight', ctrlKey: true });
    expect(onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ markSeqWidthMm: 30.5 }));
  });
});

describe('windowWarnings', () => {
  it('is quiet when the marks are inside the window', () => { expect(windowWarnings(values, true)).toEqual([]); });
  it('says when the Data Matrix or sequence number is outside the window, or the window is too small, and nothing when keeping inside is off', () => {
    expect(windowWarnings({ ...values, markDmLeftMm: 105 }, true)).toEqual(['The Data Matrix is not inside the envelope window.']);
    expect(windowWarnings({ ...values, windowWidthMm: 20, windowHeightMm: 20 }, true)).toContain('The envelope window is smaller than the sequence number box.');
    expect(windowWarnings({ ...values, markDmLeftMm: 105 }, false)).toEqual([]);
  });
});

describe('the MRDF OCR code turned about its top left corner', () => {
  const turned = (deg: number, extra: Record<string, number> = {}) => show({ page: 'mrdf', v: { mrdfOcrRotationDeg: deg, ...extra } });
  it('turns the box with the text, about Left/Top', () => {
    turned(270);
    const el = screen.getByTestId('mark-mrdfOcr');
    expect(el.style.transform).toBe('rotate(270deg)'); expect(el.style.transformOrigin).toBe('0px 0px');
    expect(parseFloat(el.style.left)).toBeCloseTo((120 / 210) * 100, 3); expect(parseFloat(el.style.width)).toBeCloseTo((30 / 210) * 100, 3);
  });
  it('is not turned at 0', () => { turned(0); expect(screen.getByTestId('mark-mrdfOcr').style.transform).toBe(''); });
  it('moves the pivot by the distance dragged', () => {
    const onEdit = turned(90);
    drag(screen.getByTestId('mark-mrdfOcr'), [0, 0], [4 * 3, 4 * 2]);
    expect(onEdit).toHaveBeenCalledWith({ mrdfOcrLeftMm: 123, mrdfOcrTopMm: 12, mrdfOcrWidthMm: 30, mrdfOcrHeightMm: 5 });
  });
  it('keeps the turned box on the page: at 90 it hangs to the left of Left and below Top', () => {
    const onEdit = turned(90, { mrdfOcrLeftMm: 20, mrdfOcrTopMm: 10 });
    drag(screen.getByTestId('mark-mrdfOcr'), [0, 0], [-4 * 500, -4 * 500]);
    expect(onEdit).toHaveBeenCalledWith({ mrdfOcrLeftMm: 5, mrdfOcrTopMm: 0, mrdfOcrWidthMm: 30, mrdfOcrHeightMm: 5 });   // the box is 5 mm across once turned
  });
  it('offers only the handles that leave the pivot alone', () => {
    turned(90); fireEvent.focus(screen.getByTestId('mark-mrdfOcr'));
    for (const h of ['e', 's', 'se']) expect(screen.getByTestId(`handle-mrdfOcr-${h}`)).toBeInTheDocument();
    for (const h of ['nw', 'n', 'ne', 'w', 'sw']) expect(screen.queryByTestId(`handle-mrdfOcr-${h}`)).toBeNull();
  });
  it('stretches along its own length: at 90 dragging down makes it longer', () => {
    const onEdit = turned(90); fireEvent.focus(screen.getByTestId('mark-mrdfOcr'));
    drag(screen.getByTestId('handle-mrdfOcr-e'), [0, 0], [0, 4 * 10]);   // 10 mm down the page is 10 mm along the box
    expect(onEdit).toHaveBeenCalledWith({ mrdfOcrLeftMm: 120, mrdfOcrTopMm: 10, mrdfOcrWidthMm: 40, mrdfOcrHeightMm: 5 });
  });
});
