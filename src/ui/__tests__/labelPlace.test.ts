import { describe, expect, it } from 'vitest';
import { type Box, LABEL_EDGE, type Size, labelMaxWidth, placeSetLabel } from '../labelPlace.ts';

// A 390px phone: the table is about 370 x 420 px, cells 45 x 71 px (40 px tiles).
const AREA: Size = { w: 370, h: 420 };
const CW = 45;
const CH = 71;
const set = (r: number, c: number, len: number): Box => ({ x: c * CW, y: r * CH + 10, w: len * CW, h: CH - 10 });
// "Joker = 7 (the higher-scoring reading counts)" on one line, and wrapped to two.
const LONG: Size = { w: 268, h: 17 };
const TWO_LINES: Size = { w: 300, h: 32 };

const inside = (spot: { x: number; y: number }, label: Size, area: Size) =>
  spot.x >= LABEL_EDGE && spot.y >= LABEL_EDGE && spot.x + label.w <= area.w - LABEL_EDGE && spot.y + label.h <= area.h - LABEL_EDGE;
const overlaps = (spot: { x: number; y: number }, label: Size, b: Box) =>
  spot.x < b.x + b.w && spot.x + label.w > b.x && spot.y < b.y + b.h && spot.y + label.h > b.y;

describe('placeSetLabel', () => {
  it('puts the label under the set, at its left edge, when there is room', () => {
    const s = set(1, 1, 3);
    expect(placeSetLabel(s, { w: 60, h: 17 }, AREA)).toEqual({ x: s.x, y: s.y + s.h, side: 'below' });
  });

  it('slides a long label left to stay inside a set at the right edge', () => {
    const s = set(1, 5, 3); // tiles end at 360 of 370
    const spot = placeSetLabel(s, LONG, AREA);
    expect(spot.side).toBe('below');
    expect(spot.x + LONG.w).toBe(AREA.w - LABEL_EDGE);
    expect(inside(spot, LONG, AREA)).toBe(true);
    expect(overlaps(spot, LONG, s)).toBe(false);
  });

  it('keeps the left edge in for a set at the left edge', () => {
    const spot = placeSetLabel(set(2, 0, 3), LONG, AREA);
    expect(spot.x).toBe(LABEL_EDGE);
    expect(inside(spot, LONG, AREA)).toBe(true);
  });

  it('flips above a set in the bottom row, off its tiles', () => {
    const s = set(4, 5, 3); // bottom of this row is the table's bottom (5 x 71 = 355 + ... )
    const area = { w: AREA.w, h: 5 * CH };
    for (const label of [LONG, TWO_LINES]) {
      const spot = placeSetLabel(s, label, area);
      expect(spot.side).toBe('above');
      expect(inside(spot, label, area)).toBe(true);
      expect(overlaps(spot, label, s)).toBe(false);
    }
  });

  it('goes beside the tiles on a table one row tall, and stays inside it', () => {
    const area = { w: 600, h: CH };
    const s = set(0, 0, 3);
    const spot = placeSetLabel(s, { w: 200, h: 17 }, area);
    expect(spot.side).toBe('right');
    expect(inside(spot, { w: 200, h: 17 }, area)).toBe(true);
    expect(overlaps(spot, { w: 200, h: 17 }, s)).toBe(false);
    const r = set(0, 10, 3);
    const left = placeSetLabel(r, { w: 200, h: 17 }, area);
    expect(left.side).toBe('left');
    expect(overlaps(left, { w: 200, h: 17 }, r)).toBe(false);
  });

  it('stays inside the table even when nowhere is free', () => {
    const area = { w: 140, h: CH };
    const spot = placeSetLabel(set(0, 0, 3), { w: 136, h: 17 }, area);
    expect(spot.side).toBe('over');
    expect(inside(spot, { w: 136, h: 17 }, area)).toBe(true);
  });

  it('every placement on a 390px table stays inside it, at every cell', () => {
    const cols = Math.floor(AREA.w / CW);
    const rows = Math.floor(AREA.h / CH);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c + 3 <= cols; c++)
        for (const label of [LONG, TWO_LINES, { w: 40, h: 17 }]) {
          const spot = placeSetLabel(set(r, c, 3), label, { w: AREA.w, h: rows * CH });
          expect(inside(spot, label, { w: AREA.w, h: rows * CH })).toBe(true);
          expect(overlaps(spot, label, set(r, c, 3))).toBe(false);
        }
  });

  it('caps the label width at the table width less the edges', () => {
    expect(labelMaxWidth(370)).toBe(370 - 2 * LABEL_EDGE);
    expect(labelMaxWidth(0)).toBe(0);
  });
});
