import type { TileId } from './tiles.ts';

/*
 * Table layout: where each set sits on the table grid.
 *
 * The table is a grid of tile-sized cells. A set occupies consecutive cells of
 * one row, starting at its anchor cell `pos[i]` (parallel to `table[i]`). Tiles
 * that touch horizontally belong to the same set, so two sets in a row always
 * have at least one empty cell between them; that is the whole layout invariant.
 *
 * Positions are presentation only (rules never look at them), but they are part
 * of the shared game state so everyone sees the same table. Every function here
 * is pure and works on plain data, so the browser, the bots and the server use
 * the same code.
 */

export interface Cell {
  r: number;
  c: number;
}

export interface TableLayout {
  table: TileId[][];
  pos: Cell[];
}

/** Hard bounds of the table grid (positions outside are rejected). */
export const GRID_COLS = 48;
export const GRID_ROWS = 96;
/** Width automatic placement (bots, overflow) packs sets into, so tables stay compact. */
export const PACK_COLS = 20;

type Row = Map<number, TileId>;
type Grid = Map<number, Row>;

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

export function cloneLayout(l: TableLayout): TableLayout {
  return { table: l.table.map((s) => [...s]), pos: l.pos.map((p) => ({ r: p.r, c: p.c })) };
}

/** Why a layout is not acceptable (overlap, touching sets, out of bounds), or null when it is fine. */
export function layoutIssue(table: readonly (readonly TileId[])[], pos: unknown): string | null {
  if (!Array.isArray(pos) || pos.length !== table.length) return 'Every set needs a position on the table';
  const rows = new Map<number, { c: number; end: number }[]>();
  for (let i = 0; i < table.length; i++) {
    const p = pos[i] as Cell;
    const len = table[i].length;
    if (!p || !isInt(p.r) || !isInt(p.c)) return 'Bad set position';
    if (len === 0) return 'Empty set on the table';
    if (p.r < 0 || p.r >= GRID_ROWS || p.c < 0 || p.c + len > GRID_COLS) return 'A set is off the edge of the table';
    const list = rows.get(p.r) ?? [];
    list.push({ c: p.c, end: p.c + len - 1 });
    rows.set(p.r, list);
  }
  for (const list of rows.values()) {
    list.sort((a, b) => a.c - b.c);
    for (let k = 1; k < list.length; k++) {
      if (list[k].c <= list[k - 1].end) return 'Sets overlap on the table';
      if (list[k].c === list[k - 1].end + 1) return 'Sets touch on the table (leave an empty cell between sets)';
    }
  }
  return null;
}

export const isValidLayout = (table: readonly (readonly TileId[])[], pos: unknown) => layoutIssue(table, pos) === null;

function toGrid(l: TableLayout): Grid {
  const g: Grid = new Map();
  l.table.forEach((set, i) => {
    const { r, c } = l.pos[i];
    const row = g.get(r) ?? new Map<number, TileId>();
    set.forEach((t, k) => row.set(c + k, t));
    g.set(r, row);
  });
  return g;
}

/** Sets are the horizontal runs of occupied cells, returned in reading order (row, then column). */
function fromGrid(g: Grid): TableLayout {
  const table: TileId[][] = [];
  const pos: Cell[] = [];
  for (const r of [...g.keys()].sort((a, b) => a - b)) {
    const row = g.get(r)!;
    const cols = [...row.keys()].sort((a, b) => a - b);
    let cur: TileId[] | null = null;
    let prev = Number.NaN;
    for (const c of cols) {
      if (cur && c === prev + 1) cur.push(row.get(c)!);
      else {
        cur = [row.get(c)!];
        table.push(cur);
        pos.push({ r, c });
      }
      prev = c;
    }
  }
  return { table, pos };
}

const rowOf = (g: Grid, r: number) => {
  let row = g.get(r);
  if (!row) g.set(r, (row = new Map()));
  return row;
};

/** True when a set of `len` tiles fits at (r, c) with an empty cell on both sides. */
function fits(g: Grid, r: number, c: number, len: number): boolean {
  if (r < 0 || r >= GRID_ROWS || c < 0 || c + len > GRID_COLS) return false;
  const row = g.get(r);
  if (!row) return true;
  for (let x = c - 1; x <= c + len; x++) if (row.has(x)) return false;
  return true;
}

/** First free spot for a set of `len` tiles, scanning rows top to bottom inside the packing width. */
function findFree(g: Grid, len: number): Cell {
  for (const width of [PACK_COLS, GRID_COLS]) {
    const maxC = Math.max(0, Math.min(width, GRID_COLS) - len);
    for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c <= maxC; c++) if (fits(g, r, c, len)) return { r, c };
  }
  throw new Error('The table is full');
}

/**
 * Shift the tiles at column `x` onwards one cell right, together with any set
 * that would otherwise come to touch them, so every gap between sets survives.
 */
function shiftRight(row: Row, x: number): void {
  let z = x;
  while (row.has(z) || row.has(z + 1)) z++;
  for (let k = z - 1; k >= x; k--) {
    const t = row.get(k);
    if (t !== undefined) {
      row.set(k + 1, t);
      row.delete(k);
    }
  }
}

/** Sets pushed past the right edge move to the first free spot (a sensible wrap). */
function settle(g: Grid): TableLayout {
  const l = fromGrid(g);
  const over = l.table.map((s, i) => (l.pos[i].c + s.length > GRID_COLS ? i : -1)).filter((i) => i >= 0);
  if (over.length === 0) return l;
  for (const i of over) l.table[i].forEach((_, k) => g.get(l.pos[i].r)!.delete(l.pos[i].c + k));
  for (const i of over) {
    const p = findFree(g, l.table[i].length);
    const row = rowOf(g, p.r);
    l.table[i].forEach((t, k) => row.set(p.c + k, t));
  }
  return fromGrid(g);
}

/** Canonical form: sets in reading order. */
export function normalizeLayout(l: TableLayout): TableLayout {
  return fromGrid(toGrid(l));
}

/** A string that changes whenever any tile or set position changes. */
export function layoutKey(l: TableLayout): string {
  return l.table.map((s, i) => `${l.pos[i]?.r},${l.pos[i]?.c}:${s.join()}`).join('|');
}

export function findTile(l: TableLayout, tile: TileId): { set: number; index: number; cell: Cell } | null {
  for (let i = 0; i < l.table.length; i++) {
    const k = l.table[i].indexOf(tile);
    if (k >= 0) return { set: i, index: k, cell: { r: l.pos[i].r, c: l.pos[i].c + k } };
  }
  return null;
}

/** Tile in a cell, or null. */
export function tileAt(l: TableLayout, cell: Cell): TileId | null {
  for (let i = 0; i < l.table.length; i++) {
    const p = l.pos[i];
    if (p.r === cell.r && cell.c >= p.c && cell.c < p.c + l.table[i].length) return l.table[i][cell.c - p.c];
  }
  return null;
}

/** Take a tile off the table. Removing a tile from the middle of a set splits it in two. */
export function removeTile(l: TableLayout, tile: TileId): TableLayout {
  const g = toGrid(l);
  for (const row of g.values()) for (const [c, t] of row) if (t === tile) row.delete(c);
  return fromGrid(g);
}

export const inGrid = (cell: Cell) => isInt(cell.r) && isInt(cell.c) && cell.r >= 0 && cell.r < GRID_ROWS && cell.c >= 0 && cell.c < GRID_COLS;

/**
 * How a tile dropped into a one-cell gap between two sets lands:
 *  - 'both':  it bridges the gap and the two sets become one;
 *  - 'left':  it joins the set on its left, and the set on its right moves one cell right to keep a gap;
 *  - 'right': it joins the set on its right (in front of it), keeping the gap on its left.
 */
export type GapJoin = 'both' | 'left' | 'right';

/** True when `cell` is an empty cell with a set ending just left of it and another starting just right of it. */
export function isGapCell(l: TableLayout, cell: Cell): boolean {
  if (!inGrid(cell) || tileAt(l, cell) !== null) return false;
  return tileAt(l, { r: cell.r, c: cell.c - 1 }) !== null && tileAt(l, { r: cell.r, c: cell.c + 1 }) !== null;
}

/**
 * Drop a tile (not currently on the table) on a cell.
 *  - empty cell: the tile lands there; it starts a new set, or joins the set it touches
 *    (between two sets, `join` decides: see GapJoin);
 *  - a tile's cell: it is inserted at that position and the rest of the row shifts right.
 */
export function placeTile(l: TableLayout, tile: TileId, cell: Cell, join: GapJoin = 'both'): TableLayout {
  if (!inGrid(cell)) throw new Error('That cell is off the table');
  const g = toGrid(l);
  const row = rowOf(g, cell.r);
  if (row.has(cell.c)) shiftRight(row, cell.c);
  else if (join !== 'both' && row.has(cell.c - 1) && row.has(cell.c + 1)) {
    if (join === 'left') shiftRight(row, cell.c + 1);
    else {
      // In front of the right-hand set: insert at its first cell, the gap stays where it was.
      shiftRight(row, cell.c + 1);
      row.set(cell.c + 1, tile);
      return settle(g);
    }
  }
  row.set(cell.c, tile);
  return settle(g);
}

/** Add a tile at the right end of a set, pushing a close neighbour along so the sets stay apart. */
export function appendToSet(l: TableLayout, tile: TileId, set: number): TableLayout {
  const g = toGrid(l);
  const { r, c } = l.pos[set];
  const end = c + l.table[set].length;
  const row = rowOf(g, r);
  if (row.has(end + 1)) shiftRight(row, end + 1);
  row.set(end, tile);
  return settle(g);
}

/**
 * Drop several tiles (none currently on the table) as one block starting at
 * `cell`: they land in consecutive cells, left to right in the given order.
 * Occupied cells get the block inserted (the rest of the row shifts right).
 * Dropped into a one-cell gap between two sets, `join` decides which set the
 * block joins (see GapJoin).
 */
export function placeBlock(l: TableLayout, tiles: readonly TileId[], cell: Cell, join: GapJoin = 'both'): TableLayout {
  let start = cell;
  let each: GapJoin = join;
  if (join === 'right' && isGapCell(l, cell)) {
    // Insert the whole block in front of the right-hand set; the gap on its left stays.
    start = { r: cell.r, c: cell.c + 1 };
    each = 'both';
  }
  let out = l;
  tiles.forEach((t, k) => {
    out = placeTile(out, t, { r: start.r, c: start.c + k }, each);
  });
  return out;
}

/** Start a new set from several tiles in the first free spot that fits them all. */
export function placeNewBlock(l: TableLayout, tiles: readonly TileId[]): TableLayout {
  const g = toGrid(l);
  const p = findFree(g, tiles.length);
  const row = rowOf(g, p.r);
  tiles.forEach((t, k) => row.set(p.c + k, t));
  return fromGrid(g);
}

/** Start a new one-tile set in the first free spot. */
export function placeNewSet(l: TableLayout, tile: TileId): TableLayout {
  const g = toGrid(l);
  const p = findFree(g, 1);
  rowOf(g, p.r).set(p.c, tile);
  return fromGrid(g);
}

/** Can set `set` be moved so it starts at `to`? (It may overlap its own current cells.) */
export function canMoveSet(l: TableLayout, set: number, to: Cell): boolean {
  if (!l.table[set] || !inGrid(to)) return false;
  const g = toGrid({ table: l.table.filter((_, i) => i !== set), pos: l.pos.filter((_, i) => i !== set) });
  return fits(g, to.r, to.c, l.table[set].length);
}

/** Move a whole set to a free spot. Returns null when it does not fit there. */
export function moveSet(l: TableLayout, set: number, to: Cell): TableLayout | null {
  if (!canMoveSet(l, set, to)) return null;
  const pos = l.pos.map((p, i) => (i === set ? { r: to.r, c: to.c } : { ...p }));
  return normalizeLayout({ table: l.table.map((s) => [...s]), pos });
}

const setKey = (s: readonly TileId[]) => [...s].sort().join(',');

/**
 * Give every set of `table` a position, keeping things where they were in `prev`
 * as far as possible: unchanged sets keep their spot, a changed set tries the
 * spot of the old set it shares most tiles with (also shifted left when it grew
 * at the front), and everything else goes to the first free spot. Used for
 * computer players, who think in sets rather than positions.
 */
export function arrangeTable(table: readonly (readonly TileId[])[], prev: TableLayout): TableLayout {
  const sets = table.filter((s) => s.length > 0).map((s) => [...s]);
  const pos: (Cell | null)[] = sets.map(() => null);
  const g: Grid = new Map();
  const usedPrev = new Set<number>();
  const put = (i: number, p: Cell) => {
    pos[i] = p;
    const row = rowOf(g, p.r);
    sets[i].forEach((t, k) => row.set(p.c + k, t));
  };
  // 1. Unchanged sets stay put.
  const prevKeys = prev.table.map(setKey);
  sets.forEach((s, i) => {
    const k = setKey(s);
    const j = prevKeys.findIndex((pk, jj) => pk === k && !usedPrev.has(jj));
    if (j >= 0 && fits(g, prev.pos[j].r, prev.pos[j].c, s.length)) {
      usedPrev.add(j);
      put(i, prev.pos[j]);
    }
  });
  // 2. Changed sets near the set they came from.
  const where = new Map<TileId, number>();
  prev.table.forEach((s, j) => s.forEach((t) => where.set(t, j)));
  sets.forEach((s, i) => {
    if (pos[i]) return;
    const shared = new Map<number, number>();
    for (const t of s) {
      const j = where.get(t);
      if (j !== undefined && !usedPrev.has(j)) shared.set(j, (shared.get(j) ?? 0) + 1);
    }
    const order = [...shared.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([j]) => j);
    for (const j of order) {
      const p = prev.pos[j];
      // Keep the old set's first surviving tile in its cell when possible, else keep the start.
      const old = prev.table[j];
      const k = old.findIndex((t) => s.includes(t));
      // A grown set stays inside the packing width (or the old set's own extent, if a player put it further right).
      const limit = Math.max(PACK_COLS, p.c + old.length);
      const tries = [p.c + k - s.indexOf(old[k]), p.c, limit - s.length].filter((cc) => cc >= 0 && cc + s.length <= limit);
      const c = tries.find((cc) => fits(g, p.r, cc, s.length));
      if (c !== undefined) {
        usedPrev.add(j);
        put(i, { r: p.r, c });
        return;
      }
    }
  });
  // 3. New sets in free space.
  sets.forEach((s, i) => {
    if (!pos[i]) put(i, findFree(g, s.length));
  });
  return normalizeLayout({ table: sets, pos: pos as Cell[] });
}

/** Bounding box of all placed tiles (exclusive end), or null for an empty table. */
export function layoutBounds(l: TableLayout): { r0: number; c0: number; r1: number; c1: number } | null {
  if (l.table.length === 0) return null;
  let r0 = Infinity;
  let c0 = Infinity;
  let r1 = 0;
  let c1 = 0;
  l.table.forEach((s, i) => {
    const p = l.pos[i];
    r0 = Math.min(r0, p.r);
    c0 = Math.min(c0, p.c);
    r1 = Math.max(r1, p.r + 1);
    c1 = Math.max(c1, p.c + s.length);
  });
  return { r0, c0, r1, c1 };
}

/* ------------------------------------------------------------------ compaction */

/**
 * The shared, logical "visible table": TABLE_COLS x TABLE_ROWS cells. Positions
 * are shared state, so compaction is decided against this fixed logical area,
 * never against one client's screen. Each client then picks its own tile size
 * so that the (compacted) layout fits its viewport. 20 columns is the width
 * automatic placement already packs into (PACK_COLS); 6 rows is what a
 * 1280x720 window shows at the default tile size.
 */
export const TABLE_COLS = PACK_COLS;
export const TABLE_ROWS = 6;

/** True when every set lies inside the top-left `cols` x `rows` cells. */
export function layoutFits(l: TableLayout, cols = TABLE_COLS, rows = TABLE_ROWS): boolean {
  const b = layoutBounds(l);
  return !b || (b.c1 <= cols && b.r1 <= rows);
}

/**
 * Make a committed table fit the logical visible area by changing spacing only.
 * A pure, deterministic function of the sets and the logical size, so the
 * server and every client compute the same arrangement.
 *
 * Every set keeps its tiles (and their order), its row and its left-to-right
 * place in that row: compaction never re-flows sets into other rows and never
 * reorders them, so nobody sees sets suddenly sitting next to different
 * neighbours. The only moves are:
 *
 *  0. Already fits: returned unchanged.
 *  1. A row that runs past the right edge is pulled left set by set from its
 *     right end, each set moving only as far as needed (gaps shrink toward the
 *     one-cell minimum; left-hand sets that already fit stay put). If even
 *     one-cell gaps cannot make it fit, the row is packed from column 0 with
 *     one-cell gaps: as narrow as it can be without touching another row.
 *  2. Too many rows: empty rows are removed, the lowest first, until it fits
 *     (or none are left). Non-empty rows are never merged or split.
 *  3. Whatever still does not fit is the client's job: it shrinks the tiles
 *     (Auto, down to its minimum size) and scrolls only beyond that.
 */
export function compactLayout(l: TableLayout, cols = TABLE_COLS, rows = TABLE_ROWS): TableLayout {
  if (layoutFits(l, cols, rows)) return cloneLayout(l);
  const base = normalizeLayout(l);
  const pos = base.pos.map((p) => ({ ...p }));
  const len = (i: number) => base.table[i].length;

  // Reading order: indices of each row are already sorted left to right.
  const byRow = new Map<number, number[]>();
  pos.forEach((p, i) => byRow.set(p.r, [...(byRow.get(p.r) ?? []), i]));
  for (const idx of byRow.values()) {
    const last = idx[idx.length - 1];
    if (pos[last].c + len(last) <= cols) continue;
    const next: number[] = [];
    let limit = cols;
    for (let k = idx.length - 1; k >= 0; k--) {
      const c = Math.min(pos[idx[k]].c, limit - len(idx[k]));
      next[k] = c;
      limit = c - 1;
    }
    if (next[0] < 0) {
      // Too wide even with one-cell gaps: as narrow as possible, from the left edge.
      let c = 0;
      idx.forEach((i, k) => {
        next[k] = c;
        c += len(i) + 1;
      });
    }
    idx.forEach((i, k) => (pos[i].c = next[k]));
  }

  const used = new Set(pos.map((p) => p.r));
  const height = Math.max(0, ...pos.map((p) => p.r + 1));
  const empty: number[] = [];
  for (let r = height - 1; r >= 0; r--) if (!used.has(r)) empty.push(r);
  const drop = empty.slice(0, Math.max(0, height - rows));
  if (drop.length > 0) for (const p of pos) p.r -= drop.filter((r) => r < p.r).length;

  return normalizeLayout({ table: base.table, pos });
}
