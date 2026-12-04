import { type RuleSet, type TileId, sortRack, tileInfo } from '../engine/index.ts';

/*
 * The player's rack as a tray of slots: a fixed number of rows, each the same
 * number of columns, every cell either empty or holding one tile.
 *
 * This is purely a client-side arrangement. The engine (or, online, the
 * server) owns *which* tiles the player holds; this module only decides
 * *where* they sit, and keeps those positions stable as tiles come and go.
 * All functions are pure and return new layouts.
 */

export type Cell = TileId | null;

export interface RackLayout {
  /** cells[row][col]; every row has the same length. */
  cells: Cell[][];
}

export interface SlotPos {
  r: number;
  c: number;
}

export const RACK_ROWS = 2;
/** Columns the tray always offers (more appear when the hand outgrows them). */
export const MIN_COLS = 14;
/** A fresh hand fills this many columns of the top row before starting the second row. */
export const DEAL_COLS = 10;

export function emptyLayout(cols = MIN_COLS, rows = RACK_ROWS): RackLayout {
  return { cells: Array.from({ length: rows }, () => Array<Cell>(cols).fill(null)) };
}

export const colsOf = (l: RackLayout) => l.cells[0]?.length ?? 0;
const clone = (l: RackLayout): RackLayout => ({ cells: l.cells.map((row) => [...row]) });

export function tilesOf(l: RackLayout): TileId[] {
  return l.cells.flat().filter((t): t is TileId => t !== null);
}

export function findTile(l: RackLayout, id: TileId): SlotPos | null {
  for (let r = 0; r < l.cells.length; r++) {
    const c = l.cells[r].indexOf(id);
    if (c >= 0) return { r, c };
  }
  return null;
}

/** Map of every tile to its slot (used to remember positions while a tile is away on the table). */
export function positions(l: RackLayout): Map<TileId, SlotPos> {
  const m = new Map<TileId, SlotPos>();
  l.cells.forEach((row, r) => row.forEach((t, c) => t && m.set(t, { r, c })));
  return m;
}

function addColumn(l: RackLayout) {
  for (const row of l.cells) row.push(null);
}

/** First empty slot in reading order (top row left to right, then the next row); grows the tray if full. */
function firstFree(l: RackLayout, maxCol = Infinity): SlotPos | null {
  for (let r = 0; r < l.cells.length; r++) {
    for (let c = 0; c < Math.min(maxCol, l.cells[r].length); c++) if (l.cells[r][c] === null) return { r, c };
  }
  return null;
}

/** Drop empty columns on the right, never going below `minCols`. */
function trim(l: RackLayout, minCols: number) {
  while (colsOf(l) > minCols && l.cells.every((row) => row[row.length - 1] === null)) for (const row of l.cells) row.pop();
}

/**
 * Bring a layout in line with the tiles the player actually holds.
 *  - tiles no longer held are removed (their slots become gaps; nothing else moves);
 *  - new tiles go back to their remembered slot if it is free (Undo), else to
 *    the first free slot; a hand dealt into an empty tray fills DEAL_COLS of the
 *    top row, then the next row;
 *  - the tray gains columns when every slot is taken.
 */
export function reconcile(
  layout: RackLayout,
  held: readonly TileId[],
  opts: { remembered?: ReadonlyMap<TileId, SlotPos>; minCols?: number } = {},
): RackLayout {
  const minCols = opts.minCols ?? MIN_COLS;
  const want = new Set(held);
  const l = clone(layout);
  while (colsOf(l) < minCols) addColumn(l);
  for (const row of l.cells) for (let c = 0; c < row.length; c++) if (row[c] !== null && !want.has(row[c]!)) row[c] = null;

  const present = new Set(tilesOf(l));
  const incoming = held.filter((t) => !present.has(t));
  if (incoming.length === 0) {
    trim(l, minCols);
    return l;
  }
  // A fresh deal into an empty tray: fill a block DEAL_COLS (or wider, for big hands) across.
  const fresh = present.size === 0;
  const dealWidth = fresh ? Math.max(DEAL_COLS, Math.ceil(incoming.length / l.cells.length)) : Infinity;

  for (const t of incoming) {
    const mem = opts.remembered?.get(t);
    if (mem && mem.r < l.cells.length && mem.c < colsOf(l) && l.cells[mem.r][mem.c] === null) {
      l.cells[mem.r][mem.c] = t;
      continue;
    }
    let pos = firstFree(l, dealWidth) ?? firstFree(l);
    while (!pos) {
      addColumn(l);
      pos = firstFree(l);
    }
    l.cells[pos.r][pos.c] = t;
  }
  trim(l, minCols);
  return l;
}

/**
 * Put `tile` into slot (r, c).
 * An empty slot just takes it. On an occupied slot the tile is *inserted*:
 * the occupant and its touching neighbours shift one step right into the next
 * gap of that row (or left, if there is no gap to the right). A completely full
 * row makes the tray one column wider first.
 * `tile` may already be on the rack (a rearrangement) or be new (back from the table).
 */
export function placeTile(layout: RackLayout, tile: TileId, to: SlotPos): RackLayout {
  const l = clone(layout);
  if (to.r < 0 || to.r >= l.cells.length || to.c < 0) return l;
  while (to.c >= colsOf(l)) addColumn(l);
  const from = findTile(l, tile);
  if (from && from.r === to.r && from.c === to.c) return l;
  if (from) l.cells[from.r][from.c] = null;

  const row = l.cells[to.r];
  if (row[to.c] !== null) {
    let gap = row.indexOf(null, to.c);
    if (gap >= 0) {
      for (let c = gap; c > to.c; c--) row[c] = row[c - 1];
    } else {
      gap = row.lastIndexOf(null, to.c);
      if (gap >= 0) {
        // Shift the block left of the target one step left; the tile takes the target slot.
        for (let c = gap; c < to.c; c++) row[c] = row[c + 1];
      } else {
        addColumn(l);
        for (let c = row.length - 1; c > to.c; c--) row[c] = row[c - 1];
      }
    }
  }
  row[to.c] = tile;
  return l;
}

/** Split a sorted hand into blocks: runs (same colour, consecutive numbers) or groups (same number, distinct colours). */
export function sortBlocks(tiles: readonly TileId[], by: 'color' | 'number', rules: RuleSet): TileId[][] {
  const sorted = sortRack(tiles, by, rules);
  const blocks: TileId[][] = [];
  const jokers: TileId[] = [];
  let cur: TileId[] = [];
  for (const id of sorted) {
    const t = tileInfo(id);
    if (t.joker) {
      jokers.push(id);
      continue;
    }
    const prev = cur.length ? tileInfo(cur[cur.length - 1]) : null;
    const continues =
      prev &&
      !prev.joker &&
      (by === 'color'
        ? prev.color === t.color && t.number === prev.number + 1
        : prev.number === t.number && !cur.some((x) => (tileInfo(x) as { color: string }).color === t.color));
    if (!continues && cur.length) {
      blocks.push(cur);
      cur = [];
    }
    cur.push(id);
  }
  if (cur.length) blocks.push(cur);
  if (jokers.length) blocks.push(jokers);
  return blocks;
}

/**
 * Lay a hand out in sorted order across the rows, leaving one empty slot
 * between blocks where there is room. Falls back to packing tightly, and widens
 * the tray if even that does not fit.
 */
export function sortLayout(tiles: readonly TileId[], by: 'color' | 'number', rules: RuleSet, opts: { rows?: number; minCols?: number } = {}): RackLayout {
  const rows = opts.rows ?? RACK_ROWS;
  const cols = Math.max(opts.minCols ?? MIN_COLS, Math.ceil(tiles.length / rows));
  const blocks = sortBlocks(tiles, by, rules);

  const spaced = (): RackLayout | null => {
    const l = emptyLayout(cols, rows);
    let r = 0;
    let c = 0;
    for (const block of blocks) {
      if (c > 0) c += 1; // gap after the previous block
      // Move a block that would be cut to the next row, if it fits on a row at all.
      if (c + block.length > cols && block.length <= cols && c > 0) {
        r += 1;
        c = 0;
      }
      for (const t of block) {
        if (c >= cols) {
          r += 1;
          c = 0;
        }
        if (r >= rows) return null;
        l.cells[r][c++] = t;
      }
    }
    return l;
  };
  const l = spaced();
  if (l) return l;
  // No room for gaps: pack tightly in the same order.
  const flat = blocks.flat();
  const tight = emptyLayout(cols, rows);
  flat.forEach((t, i) => (tight.cells[Math.floor(i / cols)][i % cols] = t));
  return tight;
}

/* ---------------- persistence ---------------- */

export function serialize(l: RackLayout): string {
  return JSON.stringify(l.cells);
}

export function deserialize(text: string | null): RackLayout | null {
  if (!text) return null;
  try {
    const cells = JSON.parse(text);
    if (!Array.isArray(cells) || cells.length === 0 || !cells.every((r) => Array.isArray(r) && r.length === cells[0].length)) return null;
    if (!cells.every((r: unknown[]) => r.every((x) => x === null || typeof x === 'string'))) return null;
    return { cells: cells as Cell[][] };
  } catch {
    return null;
  }
}
