import { type Cell, type DropTarget, type RuleSet, type TableLayout, type TileId, type TileInfo, GRID_COLS, GRID_ROWS, analyzeSet, tileInfo } from '../engine/index.ts';

/*
 * Keyboard play without a mouse: pure helpers, so focus order, selection and move targets are unit-testable without a
 * DOM. Board.tsx wires them to keys.
 *   rack     one tab stop; arrows move through the tiles in slot order (Up / Down to the other shelf), Home / End;
 *   table    one tab stop; Left / Right through every tile in reading order (crossing from set to set), Up / Down to
 *            the nearest tile in the row of sets above or below, Home / End to the ends of the focused set;
 *   select   Space toggles the focused tile; Shift+arrow adds the tile left and the one arrived at;
 *   move     Enter puts the selection before the focused table tile (Shift+Enter: after it), or at the focused rack
 *            tile's slot; N makes it a new set; Backspace / Delete sends it back to the rack;
 *   pick up  M lifts the focused tile's whole set; arrows move it a cell at a time, Enter puts it down, Escape cancels.
 */

export type NavKey = 'left' | 'right' | 'up' | 'down' | 'home' | 'end';

const KEYS: Record<string, NavKey> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end' };
/** The navigation key a KeyboardEvent.key stands for, or null. */
export const navKey = (key: string): NavKey | null => KEYS[key] ?? null;

/** A tile where it sits: a rack slot (r, c), or a table cell plus the set holding it. */
export interface Spot {
  id: TileId;
  r: number;
  c: number;
  set?: number;
}

const reading = (a: Spot, b: Spot) => a.r - b.r || a.c - b.c;

/** Rack tiles at their slots (rows of slot cells, null = empty slot). */
export function rackSpots(cells: readonly (readonly (TileId | null)[])[]): Spot[] {
  return cells.flatMap((row, r) => row.flatMap((id, c) => (id ? [{ id, r, c }] : [])));
}

/** Table tiles at their cells, with the set each belongs to. */
export function tableSpots(l: TableLayout): Spot[] {
  return l.table.flatMap((set, i) => (l.pos[i] ? set.map((id, k) => ({ id, r: l.pos[i].r, c: l.pos[i].c + k, set: i })) : [])).sort(reading);
}

/** Where focus goes from `from` on `key` (null `from`: the first tile). Stays put at an edge. */
export function step(spots: readonly Spot[], from: TileId | null, key: NavKey): TileId | null {
  if (spots.length === 0) return null;
  const order = [...spots].sort(reading);
  const i = order.findIndex((s) => s.id === from);
  if (i < 0) return order[0].id;
  const at = order[i];
  switch (key) {
    case 'left':
      return order[Math.max(0, i - 1)].id;
    case 'right':
      return order[Math.min(order.length - 1, i + 1)].id;
    case 'home':
    case 'end': {
      // Within the set on the table; the whole rack otherwise.
      const same = at.set === undefined ? order : order.filter((s) => s.set === at.set);
      return (key === 'home' ? same[0] : same[same.length - 1]).id;
    }
    case 'up':
    case 'down': {
      const rows = [...new Set(order.map((s) => s.r))];
      const k = rows.indexOf(at.r) + (key === 'up' ? -1 : 1);
      if (k < 0 || k >= rows.length) return at.id;
      const row = order.filter((s) => s.r === rows[k]);
      // The nearest column; on a tie the one to the left.
      return row.reduce((best, s) => (Math.abs(s.c - at.c) < Math.abs(best.c - at.c) ? s : best)).id;
    }
  }
}

/** Space: the focused tile in or out of the selection. */
export function toggle(selection: readonly TileId[], id: TileId): TileId[] {
  return selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id];
}

/** Shift+arrow: the tile focus leaves and the tile it lands on both join the selection (in that order). */
export function extend(selection: readonly TileId[], from: TileId, to: TileId): TileId[] {
  const out = [...selection];
  for (const id of [from, to]) if (!out.includes(id)) out.push(id);
  return out;
}

/** Enter on a table tile: the selection goes in front of it. Shift+Enter: after it (at the set's end after the last). */
export function tableTarget(l: TableLayout, focus: TileId, after: boolean): DropTarget | null {
  const set = l.table.findIndex((s) => s.includes(focus));
  if (set < 0 || !l.pos[set]) return null;
  const k = l.table[set].indexOf(focus) + (after ? 1 : 0);
  if (k >= l.table[set].length) return { zone: 'set', set };
  return { zone: 'cell', r: l.pos[set].r, c: l.pos[set].c + k };
}

/** A set picked up with M moves a cell at a time and stays on the grid. */
export function nudge(at: Cell, key: NavKey, len: number): Cell {
  const d = { left: [0, -1], right: [0, 1], up: [-1, 0], down: [1, 0], home: [0, -GRID_COLS], end: [0, GRID_COLS] }[key];
  return { r: Math.max(0, Math.min(GRID_ROWS - 1, at.r + d[0])), c: Math.max(0, Math.min(GRID_COLS - len, at.c + d[1])) };
}

/** What a set is, for its accessible name: a run, a group, or (invalid and unclear) just a set. */
export function setKind(tiles: readonly TileId[], rules: RuleSet): { kind: 'run' | 'group' | 'set'; valid: boolean; code?: string; params?: Record<string, number> } {
  const a = analyzeSet(tiles, rules);
  if (a.valid && a.kind) return { kind: a.kind, valid: true };
  const nums = tiles.map(tileInfo).filter((t): t is Extract<TileInfo, { joker: false }> => !t.joker);
  // Same numbers read as a (broken) group, same colours as a (broken) run.
  const kind = nums.length > 1 && nums.every((t) => t.number === nums[0].number) ? 'group' : nums.length > 1 && nums.every((t) => t.color === nums[0].color) ? 'run' : 'set';
  return { kind, valid: false, code: a.code, params: a.params };
}
