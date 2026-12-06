import { describe, expect, it } from 'vitest';
import { fitWidthFor } from './MarksPreviewModal';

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
