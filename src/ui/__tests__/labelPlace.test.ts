import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Box, LABEL_EDGE, LABEL_GAP, type LabelAsk, type LabelSpot, type Size, TILE_H, placeLabels, setBox, setGeometry } from '../labelPlace.ts';
import { cellSize } from '../Board.tsx';

// A 390px phone: the visible table is 378 x 486 px; 40px tiles in 45 x 71 px cells, so 8 columns and 6 rows.
const TW = 40;
const { cw: CW, ch: CH } = cellSize(TW);
const VIEW: Box = { x: 0, y: 0, w: 378, h: 486 };
const box = (r: number, c: number, len = 3) => setBox(r, c, len, CW, CH, TW);
// "Joker = 7 (the higher-scoring reading counts)" and its short form "Joker = 7"; an invalid set's reason.
const JOKER: [Size, Size] = [{ w: 268, h: 17 }, { w: 70, h: 17 }];
const REASON: [Size, Size] = [{ w: 132, h: 17 }, { w: 132, h: 17 }];

const hit = (a: Box, b: Box) => a.x < b.x + b.w - 0.5 && a.x + a.w > b.x + 0.5 && a.y < b.y + b.h - 0.5 && a.y + a.h > b.y + 0.5;
const rect = (s: LabelSpot, ask: LabelAsk): Box => ({ x: s.x, y: s.y, ...ask.sizes[s.form] });
const inside = (b: Box, v: Box) => b.x >= v.x + LABEL_EDGE - 0.5 && b.y >= v.y + LABEL_EDGE - 0.5 && b.x + b.w <= v.x + v.w - LABEL_EDGE + 0.5 && b.y + b.h <= v.y + v.h - LABEL_EDGE + 0.5;

/** Every placed label inside the view, off every set (tiles, grip, flag) and off every other label. */
function sound(asks: LabelAsk[], sets: Box[], spots: (LabelSpot | null)[], view = VIEW, blocked: Box[] = []) {
  const placed = spots.flatMap((s, k) => (s ? [{ b: rect(s, asks[k]), own: asks[k].set }] : []));
  for (const [k, { b, own }] of placed.entries()) {
    expect(inside(b, view)).toBe(true);
    for (const s of [...sets, ...blocked]) expect(hit(b, s)).toBe(false);
    for (const o of placed.slice(k + 1)) expect(hit(b, o.b)).toBe(false);
    // Next to its own set: under or over some of its tiles, or beside it at most a gap away.
    expect(Math.max(0, own.x - (b.x + b.w), b.x - (own.x + own.w))).toBeLessThanOrEqual(LABEL_GAP + 0.5);
    expect(Math.max(0, own.y - (b.y + b.h), b.y - (own.y + own.h))).toBeLessThanOrEqual(0.5);
    // Under or over its set, never also under or over a neighbour in that row (it would read as the neighbour's).
    if (b.y >= own.y + own.h - 0.5 || b.y + b.h <= own.y + 0.5)
      for (const o of sets) if (o.y === own.y && o.x !== own.x) expect(b.x < o.x + o.w - 0.5 && b.x + b.w > o.x + 0.5).toBe(false);
  }
}

describe('setGeometry', () => {
  it('drives the tray, the grip and the flag in styles.css (no copied numbers)', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    const rule = (sel: string) => css.match(new RegExp(`\\n${sel.replace(/[.*]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
    expect(rule('.set::before')).toMatch(/inset: var\(--tray-top\)/);
    expect(rule('.set-handle')).toMatch(/top: var\(--grip-top\);[\s\S]*height: var\(--grip-h\)/);
    const flag = rule('.set.invalid::after');
    expect(flag).toMatch(/right: calc\(-1 \* var\(--flag-out\)\);/);
    expect(flag).toMatch(/top: var\(--flag-top\);/);
    expect(flag).toMatch(/width: var\(--flag-size\);\s*height: var\(--flag-size\);/);
    // No vertical position or height of the set's parts is written into the rules as a number (the flag's right and
    // width are checked above; the grip's 4px side insets stay inside the set box).
    for (const sel of ['.set::before', '.set-handle', '.set.invalid::after']) expect(rule(sel)).not.toMatch(/\n\s*(top|height):[^;]*\d+px/);
    // The tile height the tray is built around is the tiles' own.
    expect(css).toContain(`--h: calc(var(--tw) * ${TILE_H});`);
  });

  it('keeps the grip and the flag above the tiles, inside the set box', () => {
    for (const tw of [16, 24, 40, 50]) {
      const { ch } = cellSize(tw);
      const g = setGeometry(tw, ch);
      expect(g.trayTop + tw * TILE_H).toBeLessThanOrEqual(ch);
      expect(g.gripTop + g.gripH).toBeLessThanOrEqual(g.trayTop);
      const b = setBox(0, 0, 3, cellSize(tw).cw, ch, tw);
      expect(b.y).toBeLessThanOrEqual(Math.min(g.gripTop, g.flagTop));
      expect(b.y + b.h).toBeGreaterThanOrEqual(Math.max(ch, g.flagTop + g.flagSize));
      expect(b.x + b.w).toBe(3 * cellSize(tw).cw + g.flagOut);
    }
  });
});

describe('placeLabels', () => {
  it('puts a label under its set when the cells below are free', () => {
    const s = box(1, 1);
    const [spot] = placeLabels([{ set: s, sizes: REASON }], [s], [], VIEW);
    expect(spot).toEqual({ x: s.x, y: s.y + s.h, side: 'below', form: 0 });
  });

  it('slides a long label left to stay inside, at the right edge', () => {
    const s = box(1, 5);
    const ask = { set: s, sizes: JOKER };
    const [spot] = placeLabels([ask], [s], [], VIEW);
    expect(spot!.form).toBe(0);
    expect(spot!.x + JOKER[0].w).toBeCloseTo(VIEW.w - LABEL_EDGE);
    sound([ask], [s], [spot]);
  });

  it('two sets in one row: the slid joker label does not land on the other label (review 1)', () => {
    const bad = box(2, 0);
    const joker = box(2, 5);
    const asks = [
      { set: bad, sizes: REASON },
      { set: joker, sizes: JOKER },
    ];
    const spots = placeLabels(asks, [bad, joker], [], VIEW);
    expect(spots.every(Boolean)).toBe(true);
    sound(asks, [bad, joker], spots);
    // The full joker text would reach under the other set: the short one, under its own tiles.
    expect(spots[1]!.form).toBe(1);
  });

  it('never covers the tiles of the set below, or above; falls back to the short text, then to none (review 2)', () => {
    // A full table: sets in every row, so the only room is beside the sets.
    const sets = [0, 1, 2, 3, 4, 5].flatMap((r) => [box(r, 0), box(r, 4)]);
    const asks = sets.map((set, k) => ({ set, sizes: k % 2 ? JOKER : REASON }));
    const spots = placeLabels(asks, sets, [], VIEW);
    sound(asks, sets, spots);
    // Too tight for the full joker text anywhere: some get the short one, the rest none, none covers a tile.
    expect(spots.some((s) => s?.form === 1 || s === null)).toBe(true);
  });

  it('above a set means above its grip and flag, and off the row above (review 3)', () => {
    const view = { ...VIEW, h: 3 * CH };
    const top = box(0, 0);
    const s = box(2, 4);
    const asks = [{ set: s, sizes: JOKER }];
    const [spot] = placeLabels(asks, [top, s], [], view);
    expect(spot!.side).toBe('above');
    const g = setGeometry(TW, CH);
    expect(spot!.y + JOKER[0].h).toBeLessThanOrEqual(2 * CH + Math.min(g.gripTop, g.flagTop) + 0.5);
    sound(asks, [top, s], [spot], view);
  });

  it('stays inside the visible part of a scrolled, zoomed table, and skips sets out of view (review 4)', () => {
    // A 20 x 6 table, scrolled so columns 3 to 11 show.
    const view = { x: 3 * CW + 10, y: 0, w: 378, h: 6 * CH };
    const right = box(1, 9); // tiles end past the visible right edge
    const last = box(5, 4); // its label must not go to the hidden spare row below
    const gone = box(1, 15);
    const sliver = box(3, 11); // only its first tile shows: its note would float away from it
    const asks = [right, last, gone, sliver].map((set) => ({ set, sizes: JOKER }));
    const spots = placeLabels(asks, [right, last, gone, sliver], [], { ...view, h: 6 * CH });
    sound(asks.slice(0, 2), [right, last, gone, sliver], spots.slice(0, 2), view);
    expect(spots[0]).not.toBeNull();
    expect(spots[1]!.side).not.toBe('below');
    expect(spots[2]).toBeNull();
    expect(spots[3]).toBeNull();
  });

  it('keeps off whatever floats over the table (the "is rearranging" tag)', () => {
    const tag = { x: 40, y: 0, w: 300, h: 22 };
    const s = box(0, 2);
    const asks = [{ set: s, sizes: JOKER }];
    const spots = placeLabels(asks, [s], [tag], VIEW);
    sound(asks, [s], spots, VIEW, [tag]);
  });

  it('every cell of a 390px table: whatever it picks is sound', () => {
    for (let r = 0; r < 6; r++)
      for (let c = 0; c + 3 <= 8; c++)
        for (const other of [null, box((r + 1) % 6, c), box(r, (c + 4) % 6)]) {
          const s = box(r, c);
          const sets = other && !hit(other, s) ? [s, other] : [s];
          const asks = sets.map((set, k) => ({ set, sizes: k ? REASON : JOKER }));
          sound(asks, sets, placeLabels(asks, sets, [], VIEW));
        }
  });
});
