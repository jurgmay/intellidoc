import { describe, expect, it } from 'vitest';
import { dotBox, intersect, isInside, moveBox, resizeBox, resizeDot, snapMm, type Box } from './marksEditor';

const page: Box = { left: 0, top: 0, width: 210, height: 297 };
const win: Box = { left: 20, top: 40, width: 90, height: 40 };
const box: Box = { left: 25, top: 45, width: 20, height: 10 };
const free = { snap: true, bounds: page };

describe('snapMm', () => {
  it('rounds to the nearest half millimetre, or to a thousandth when snapping is off', () => {
    expect(snapMm(10.24, true)).toBe(10); expect(snapMm(10.26, true)).toBe(10.5); expect(snapMm(10.74, true)).toBe(10.5); expect(snapMm(10.75, true)).toBe(11);
    expect(snapMm(10.2345, false)).toBe(10.235);
  });
});
describe('moveBox', () => {
  it('moves by the distance, snapped', () => {
    expect(moveBox(box, 3.3, -1.1, free)).toMatchObject({ left: 28.5, top: 44, width: 20, height: 10 });
  });
  it('moves freely when snapping is off', () => { expect(moveBox(box, 3.3, 0, { ...free, snap: false }).left).toBe(28.3); });
  it('stays on the page', () => {
    expect(moveBox(box, -100, -100, free)).toMatchObject({ left: 0, top: 0 });
    expect(moveBox(box, 1000, 1000, free)).toMatchObject({ left: 190, top: 287 });
  });
  it('stays inside the window when the window is the bounds', () => {
    const c = { snap: true, bounds: win };
    expect(moveBox(box, -100, -100, c)).toMatchObject({ left: 20, top: 40 });
    expect(moveBox(box, 1000, 1000, c)).toMatchObject({ left: 90, top: 70 });
  });
  it('puts a box larger than the bounds at their top left', () => {
    expect(moveBox({ left: 0, top: 0, width: 100, height: 50 }, 30, 30, { snap: true, bounds: win })).toMatchObject({ left: 20, top: 40 });
  });
});
describe('resizeBox', () => {
  it('drags the east and south edges', () => {
    expect(resizeBox(box, 'e', 4.2, 9, free)).toEqual({ left: 25, top: 45, width: 24, height: 10 });
    expect(resizeBox(box, 's', 9, 2.3, free)).toEqual({ left: 25, top: 45, width: 20, height: 12.5 });
  });
  it('drags the west and north edges, keeping the opposite edge still', () => {
    expect(resizeBox(box, 'w', -5, 0, free)).toEqual({ left: 20, top: 45, width: 25, height: 10 });
    expect(resizeBox(box, 'nw', -5, -5, free)).toEqual({ left: 20, top: 40, width: 25, height: 15 });
  });
  it('never makes a box smaller than 0.5 mm, or turns it inside out', () => {
    expect(resizeBox(box, 'e', -500, 0, free).width).toBe(0.5);
    expect(resizeBox(box, 'w', 500, 0, free)).toMatchObject({ left: 44.5, width: 0.5 });
  });
  it('keeps the edges inside the bounds', () => {
    expect(resizeBox(box, 'se', 1000, 1000, { snap: true, bounds: win })).toEqual({ left: 25, top: 45, width: 85, height: 35 });
    expect(resizeBox(box, 'nw', -1000, -1000, { snap: true, bounds: win })).toEqual({ left: 20, top: 40, width: 25, height: 15 });
  });
  it('keeps a square square, following the larger movement, with the far corner fixed', () => {
    const sq: Box = { left: 30, top: 50, width: 10, height: 10 };
    expect(resizeBox(sq, 'se', 4, 1, free, true)).toEqual({ left: 30, top: 50, width: 14, height: 14 });
    expect(resizeBox(sq, 'nw', -3, -6, free, true)).toEqual({ left: 24, top: 44, width: 16, height: 16 });
    expect(resizeBox(sq, 'e', 5, 0, free, true)).toEqual({ left: 30, top: 50, width: 15, height: 15 });
  });
  it('stops a square growing past the bounds', () => {
    const sq: Box = { left: 30, top: 50, width: 10, height: 10 };
    expect(resizeBox(sq, 'se', 1000, 1000, { snap: true, bounds: win }, true)).toEqual({ left: 30, top: 50, width: 30, height: 30 });
  });
});
describe('the dot', () => {
  it('is the box around its centre', () => { expect(dotBox(20, 30, 4)).toEqual({ left: 18, top: 28, width: 4, height: 4 }); });
  it('changes its diameter about its centre, and stays on the page', () => {
    expect(resizeDot(20, 30, 4, 1, 0.5, free)).toBe(6);
    expect(resizeDot(1, 30, 4, 50, 50, free)).toBe(2);
    expect(resizeDot(20, 30, 4, -50, -50, free)).toBe(0.5);
  });
});
describe('intersect and isInside', () => {
  it('finds the overlap of two boxes', () => { expect(intersect(page, win)).toEqual(win); expect(intersect(win, { left: 100, top: 0, width: 50, height: 50 })).toEqual({ left: 100, top: 40, width: 10, height: 10 }); });
  it('says whether a box lies inside another', () => { expect(isInside(box, win)).toBe(true); expect(isInside({ ...box, left: 10 }, win)).toBe(false); expect(isInside(win, win)).toBe(true); });
});
