import { describe, expect, it } from 'vitest';
import { type Sample, flickBack, isFlick, longPressAction, selectHeld, toggleTapped } from '../touchGestures.ts';

/** A straight drag from (x0, y0) to (x1, y1) over `ms`, sampled every 16 ms. */
const path = (x0: number, y0: number, x1: number, y1: number, ms: number): Sample[] => {
  const n = Math.max(1, Math.round(ms / 16));
  return Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n, t: 1000 + (ms * i) / n }));
};

describe('multi-select on touch', () => {
  it('a long-press adds the held tile once', () => {
    expect(selectHeld([], 'teal.1.1')).toEqual(['teal.1.1']);
    expect(selectHeld(['teal.1.1'], 'teal.1.1')).toEqual(['teal.1.1']);
    expect(selectHeld(['teal.1.1'], 'coral.2.1')).toEqual(['teal.1.1', 'coral.2.1']);
  });

  it('then taps toggle tiles in and out, keeping the picking order', () => {
    let sel = selectHeld([], 'a');
    sel = toggleTapped(sel, 'b');
    sel = toggleTapped(sel, 'c');
    expect(sel).toEqual(['a', 'b', 'c']);
    sel = toggleTapped(sel, 'b');
    expect(sel).toEqual(['a', 'c']);
  });

  it('does not mutate the selection it was given', () => {
    const sel = ['a'];
    selectHeld(sel, 'b');
    toggleTapped(sel, 'a');
    expect(sel).toEqual(['a']);
  });
});

describe('long-press: whole set or selection', () => {
  it('on a table tile whose set may move, it picks up the set', () => {
    expect(longPressAction({ tile: 't', set: 2, canMoveSet: true, canDrag: true })).toBe('set');
  });

  it('before the opening meld a turn-start set stays put: no set pickup, and its locked tiles do nothing', () => {
    expect(longPressAction({ tile: 't', set: 0, canMoveSet: false, canDrag: false })).toBe(null);
  });

  it('on the rack it starts a multi-selection', () => {
    expect(longPressAction({ tile: 't', set: -1, canMoveSet: false, canDrag: true })).toBe('select');
  });

  it('a movable tile in a set that may not move whole is selected instead', () => {
    expect(longPressAction({ tile: 't', set: 1, canMoveSet: false, canDrag: true })).toBe('select');
  });
});

describe('flick back to the rack', () => {
  it('a quick downward fling is a flick', () => {
    expect(isFlick(path(100, 100, 104, 220, 90))).toBe(true);
  });

  it('a slow drag, a sideways or upward fling, or a short twitch is not', () => {
    expect(isFlick(path(100, 100, 104, 220, 600))).toBe(false);
    expect(isFlick(path(100, 100, 260, 130, 90))).toBe(false);
    expect(isFlick(path(100, 220, 100, 100, 90))).toBe(false);
    expect(isFlick(path(100, 100, 100, 112, 10))).toBe(false);
    expect(isFlick([{ x: 0, y: 0, t: 0 }])).toBe(false);
  });

  it('only the end of the drag counts: a long careful drag that ends in a fling is a flick', () => {
    const slow = path(300, 100, 100, 100, 800);
    const end = slow[slow.length - 1];
    const fling = path(end.x, end.y, end.x + 3, end.y + 110, 80).map((s) => ({ ...s, t: s.t + 800 }));
    expect(isFlick([...slow, ...fling.slice(1)])).toBe(true);
  });

  it('sends back only tiles placed this turn, all or nothing', () => {
    const startTable = new Set(['amber.1.1']);
    const inRack = (t: string) => t === 'coral.9.1';
    expect(flickBack(['teal.5.1'], { inRack, startTable })).toEqual(['teal.5.1']);
    expect(flickBack(['teal.5.1', 'amber.1.1'], { inRack, startTable })).toEqual([]);
    expect(flickBack(['coral.9.1'], { inRack, startTable })).toEqual([]);
    expect(flickBack([], { inRack, startTable })).toEqual([]);
  });
});
