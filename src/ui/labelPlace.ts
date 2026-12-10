/*
 * Where a set's floating label (the joker reading, or why the set is invalid) goes on the table.
 * The label must stay inside the table (never widen the board or the page) and must not cover the
 * tiles it talks about. It sits under the set when there is room, else above it, else beside it;
 * sideways it slides left to stay inside the table. All values are px in table-grid coordinates.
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
export type LabelSide = 'below' | 'above' | 'right' | 'left' | 'over';
export interface LabelSpot {
  x: number;
  y: number;
  side: LabelSide;
}

/** Space kept between a label and the table's edge. */
export const LABEL_EDGE = 2;
/** Space kept between a label and the tiles it describes when beside them. */
export const LABEL_GAP = 3;

/** The widest a label may be on a table of this width (it wraps to more lines past that). */
export const labelMaxWidth = (areaW: number) => Math.max(0, areaW - 2 * LABEL_EDGE);

/**
 * tiles: the box of the set's tiles (its tray); label: the label's rendered size; area: the table's size.
 * Returns the label's top-left corner in table coordinates and the side it went to.
 */
export function placeSetLabel(tiles: Box, label: Size, area: Size): LabelSpot {
  const m = LABEL_EDGE;
  const clampX = (x: number) => Math.max(m, Math.min(x, area.w - m - label.w));
  const clampY = (y: number) => Math.max(m, Math.min(y, area.h - m - label.h));
  const below = tiles.y + tiles.h;
  if (below + label.h <= area.h - m) return { x: clampX(tiles.x), y: below, side: 'below' };
  const above = tiles.y - label.h;
  if (above >= m) return { x: clampX(tiles.x), y: above, side: 'above' };
  // A table only one row tall: beside the tiles, centred on them.
  const mid = clampY(tiles.y + (tiles.h - label.h) / 2);
  const right = tiles.x + tiles.w + LABEL_GAP;
  if (right + label.w <= area.w - m) return { x: right, y: mid, side: 'right' };
  const left = tiles.x - LABEL_GAP - label.w;
  if (left >= m) return { x: left, y: mid, side: 'left' };
  // Nowhere free: stay inside the table, at its bottom edge (it may cover some tiles).
  return { x: clampX(tiles.x), y: clampY(below), side: 'over' };
}
