/*
 * Set geometry shared by styles.css and the label placement, and where each set's floating label (the joker
 * reading, or why the set is invalid) goes on the table.
 *
 * Geometry: Board.tsx writes setGeometry() onto the table grid as CSS variables (--tray-top, --grip-top, --grip-h,
 * --flag-top, --flag-size, --flag-out) that styles.css uses for the tray, the drag grip and the invalid "!" flag, so the placement below
 * and the drawing cannot drift apart.
 *
 * Placement: every label must stay inside the visible part of the table, and must not cover any set's tiles, grip
 * or flag, nor another label; under or over its set it must not reach under or over a neighbour in the same row. Each label tries its full text, then its short form, at a few spots around its set
 * (under, above the grip, right, left; slid sideways to stay in view). When nothing is free it is not drawn (the
 * text stays available to screen readers and as the set's tooltip). All values are px in table-grid coordinates.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Size {
  w: number;
  h: number;
}
export type LabelSide = 'below' | 'above' | 'right' | 'left';
/** form 0 = full text, 1 = short text. */
export interface LabelSpot {
  x: number;
  y: number;
  side: LabelSide;
  form: 0 | 1;
}

/** Tile height as a share of the tile width (styles.css .tile). */
export const TILE_H = 1.36;

/** Where the parts of a set sit inside its cell (cell top = 0), for tiles tw px wide in cells ch px tall. */
export function setGeometry(tw: number, ch: number) {
  // The tray holds the tiles with a little room above them; the tiles stand on its bottom edge.
  const trayTop = ch - tw * (TILE_H + 0.16);
  const gripH = Math.max(10, tw * 0.26);
  const gripTop = trayTop - gripH - 2;
  // The invalid flag: a 16px dot on the tray's top-right corner, sticking out 4px past the set's right edge.
  const flagTop = ch - tw * (TILE_H + 0.36);
  return { trayTop, gripTop, gripH, flagTop, flagSize: 16, flagOut: 4 };
}

/** The box a set occupies on the table, grip and flag included: labels keep off all of it. */
export function setBox(r: number, c: number, len: number, cw: number, ch: number, tw: number): Box {
  const g = setGeometry(tw, ch);
  const top = Math.min(g.gripTop, g.flagTop);
  return { x: c * cw, y: r * ch + top, w: len * cw + g.flagOut, h: Math.max(ch, g.flagTop + g.flagSize) - top };
}

/** Space kept between a label and the visible table's edge. */
export const LABEL_EDGE = 2;
/** Space kept between a label and the set it describes when beside it. */
export const LABEL_GAP = 3;

const hit = (a: Box, b: Box) => a.x < b.x + b.w - 0.5 && a.x + a.w > b.x + 0.5 && a.y < b.y + b.h - 0.5 && a.y + a.h > b.y + 0.5;
/** At least half of the set shows, both ways: a note for a set scrolled mostly out of view would float away from it. */
const mostlyInView = (a: Box, v: Box) =>
  Math.min(a.x + a.w, v.x + v.w) - Math.max(a.x, v.x) >= a.w / 2 && Math.min(a.y + a.h, v.y + v.h) - Math.max(a.y, v.y) >= a.h / 2;
const inView = (a: Box, v: Box) => a.x >= v.x + LABEL_EDGE - 0.5 && a.y >= v.y + LABEL_EDGE - 0.5 && a.x + a.w <= v.x + v.w - LABEL_EDGE + 0.5 && a.y + a.h <= v.y + v.h - LABEL_EDGE + 0.5;

export interface LabelAsk {
  /** The set's box (setBox). */
  set: Box;
  /** Sizes of the full and the short text. */
  sizes: [Size, Size];
}

/**
 * Places labels in order (earlier ones get the better spots). sets: every set on the table; blocked: anything
 * else drawn over the table (the "is rearranging" tag, the practice button); view: the visible part of the table.
 * Returns a spot per label, or null when it has no free spot (or less than half of its set is in view).
 */
export function placeLabels(asks: LabelAsk[], sets: Box[], blocked: Box[], view: Box): (LabelSpot | null)[] {
  const taken: Box[] = [...sets, ...blocked];
  return asks.map(({ set, sizes }) => {
    if (!mostlyInView(set, view)) return null;
    for (const form of [0, 1] as const) {
      const { w, h } = sizes[form];
      const lo = view.x + LABEL_EDGE;
      const hi = view.x + view.w - LABEL_EDGE - w;
      if (hi < lo) continue;
      const slide = (x: number) => Math.max(lo, Math.min(x, hi));
      // Slid to stay in view, but always still under or over some of its set's tiles.
      const xs = [...new Set([set.x, set.x + set.w - w, lo, hi].map(slide))].filter((x) => x < set.x + set.w - 1 && x + w > set.x + 1);
      const mid = set.y + (set.h - h) / 2;
      const spots: { x: number; y: number; side: LabelSide }[] = [
        ...xs.map((x) => ({ x, y: set.y + set.h, side: 'below' as const })),
        ...xs.map((x) => ({ x, y: set.y - h, side: 'above' as const })),
        { x: set.x + set.w + LABEL_GAP, y: mid, side: 'right' },
        { x: set.x - LABEL_GAP - w, y: mid, side: 'left' },
      ];
      // Under or over a neighbour in the same row, a note would read as that set's.
      const neighbours = sets.filter((o) => o.y === set.y && o.x !== set.x);
      const misleading = (box: Box) => neighbours.some((o) => box.x < o.x + o.w - 0.5 && box.x + box.w > o.x + 0.5);
      for (const s of spots) {
        const box = { x: s.x, y: s.y, w, h };
        if (inView(box, view) && !taken.some((t) => hit(box, t)) && !((s.side === 'below' || s.side === 'above') && misleading(box))) {
          taken.push(box);
          return { ...s, form };
        }
      }
    }
    return null;
  });
}
