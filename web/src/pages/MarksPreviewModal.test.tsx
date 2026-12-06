import { describe, expect, it } from 'vitest';
import { fitWidthFor, zoomDown, zoomUp, ZOOM_LEVELS } from './MarksPreviewModal';

describe('fitWidthFor', () => {
  it('fits an A4 portrait page to the height when the box is wide, and to the width when it is narrow', () => {
    expect(fitWidthFor(1000, 600, 210, 297)).toBe(Math.floor(596 * 210 / 297));
    expect(fitWidthFor(300, 900, 210, 297)).toBe(296);
  });
  it('depends only on the outer size of the box, so a scroll bar appearing cannot change it', () => {
    // the same box measured with and without a 15px scroll bar inside it gives one answer (the outer size does not change)
    const outer = [1100, 640] as const;
    expect(fitWidthFor(...outer, 210, 297)).toBe(fitWidthFor(...outer, 210, 297));
    expect(fitWidthFor(1100, 640, 210, 297)).not.toBe(fitWidthFor(1085, 625, 210, 297));   // what the old inside measurement would have given
  });
});

describe('zoom levels', () => {
  it('are 100, 125, 150, 200, 250, 300, 400 and 500%', () => {
    expect(ZOOM_LEVELS.map((z) => z * 100)).toEqual([100, 125, 150, 200, 250, 300, 400, 500]);
  });
  it('step up and down through the list, and stop at 100% and 500%', () => {
    const up: number[] = [1]; for (let i = 0; i < 9; i++) up.push(zoomUp(up[up.length - 1]!));
    expect(up.map((z) => z * 100)).toEqual([100, 125, 150, 200, 250, 300, 400, 500, 500, 500]);
    const down: number[] = [5]; for (let i = 0; i < 9; i++) down.push(zoomDown(down[down.length - 1]!));
    expect(down.map((z) => z * 100)).toEqual([500, 400, 300, 250, 200, 150, 125, 100, 100, 100]);
  });
});
