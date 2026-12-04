/** Shared checks for the table-arrangement property tests (engine and server). */
import { expect } from 'vitest';
import { type Cell, type TableLayout, type TileId, GRID_COLS, GRID_ROWS, layoutFits, layoutIssue } from '../index.ts';

/* ------------------------------------------------------------------ helpers */

export function rng(seed: number) {
  let a = seed >>> 0;
  return (n: number) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * n | 0;
  };
}
export type Rnd = ReturnType<typeof rng>;

export const seqKeys = (table: readonly (readonly TileId[])[]) => table.map((s) => s.join(',')).sort();

/** Rows top to bottom, each the left-to-right list of its sets (tile sequences). */
export function rowsOf(l: TableLayout): string[][] {
  const rows = new Map<number, { c: number; s: string }[]>();
  l.table.forEach((s, i) => {
    const p = l.pos[i];
    rows.set(p.r, [...(rows.get(p.r) ?? []), { c: p.c, s: s.join(',') }]);
  });
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, xs]) => xs.sort((a, b) => a.c - b.c).map((x) => x.s));
}

export function expectValid(l: TableLayout, what: string) {
  const issue = layoutIssue(l.table, l.pos);
  if (issue) throw new Error(`${what}: ${issue}\n${JSON.stringify(l)}`);
}

/** End turn may only change spacing (tile order inside a set is normalised by the engine before compaction). */
export function expectSpacingOnly(before: TableLayout, after: TableLayout, what: string) {
  expectValid(after, what);
  expect(seqKeys(after.table), `${what}: sets changed`).toEqual(seqKeys(before.table));
  expect(rowsOf(after), `${what}: rows / order within rows changed`).toEqual(rowsOf(before));
  if (layoutFits(before)) expect(after, `${what}: a table that fits must not move`).toEqual(before);
  // Within a row sets only move left (gaps shrink), never past the left edge or into each other.
  const rowsB = new Map<string, Cell>();
  before.table.forEach((s, i) => rowsB.set(s.join(','), before.pos[i]));
  after.table.forEach((s, i) => {
    const b = rowsB.get(s.join(','))!;
    expect(after.pos[i].c, `${what}: a set moved right`).toBeLessThanOrEqual(b.c);
    expect(after.pos[i].r, `${what}: a set moved down`).toBeLessThanOrEqual(b.r);
  });
}

/** Occupancy-checked placement: true when `len` tiles fit at (r, c) with an empty cell on both sides. */
function freeAt(occ: Map<number, Set<number>>, r: number, c: number, len: number) {
  if (r < 0 || r >= GRID_ROWS || c < 0 || c + len > GRID_COLS) return false;
  const row = occ.get(r);
  if (!row) return true;
  for (let x = c - 1; x <= c + len; x++) if (row.has(x)) return false;
  return true;
}
function occupy(occ: Map<number, Set<number>>, r: number, c: number, len: number) {
  const row = occ.get(r) ?? new Set<number>();
  for (let x = c; x < c + len; x++) row.add(x);
  occ.set(r, row);
}

/**
 * Human-like random positions for a table: what people do by dragging sets
 * around a 48 x 96 grid. Always a valid layout.
 */
export function humanLayout(table: TileId[][], current: Cell[], rnd: Rnd): Cell[] {
  const mode = rnd(5);
  const n = table.length;
  if (mode === 0) {
    // Keep rows and order, spread sets out with random gaps and empty rows in between.
    const rows = new Map<number, number[]>();
    current.forEach((p, i) => rows.set(p.r, [...(rows.get(p.r) ?? []), i]));
    const out: Cell[] = current.map((p) => ({ ...p }));
    let r = 0;
    for (const rr of [...rows.keys()].sort((a, b) => a - b)) {
      const idx = rows.get(rr)!.sort((a, b) => current[a].c - current[b].c);
      const min = idx.reduce((s, i) => s + table[i].length, 0) + idx.length - 1;
      let c = rnd(Math.max(1, GRID_COLS - min - 6));
      for (const i of idx) {
        out[i] = { r, c };
        c += table[i].length + 1 + rnd(4);
      }
      if (c - 1 > GRID_COLS) {
        // Too wide with the extra gaps: pack this row tightly from the left.
        let cc = 0;
        for (const i of idx) {
          out[i] = { r, c: cc };
          cc += table[i].length + 1;
        }
      }
      r += 1 + rnd(3);
    }
    return out;
  }
  if (mode === 1 || mode === 2) {
    // Reading order, packed into rows of a random width (up to the whole grid), one-cell (or random) gaps.
    const width = 20 + rnd(GRID_COLS - 19);
    const order = mode === 2 ? table.map((_, i) => i).sort(() => rnd(3) - 1) : table.map((_, i) => i);
    const out: Cell[] = new Array(n);
    let r = rnd(3);
    let c = 0;
    for (const i of order) {
      const len = table[i].length;
      if (c > 0 && c + len > width) {
        r += 1 + (rnd(4) === 0 ? 1 : 0);
        c = 0;
      }
      out[i] = { r, c };
      c += len + 1 + (mode === 2 ? rnd(3) : 0);
    }
    return out;
  }
  // Scatter: every set somewhere free, rows 0..40 (mode 3) or the whole grid (mode 4).
  const maxR = mode === 3 ? 40 : GRID_ROWS;
  const occ = new Map<number, Set<number>>();
  const out: Cell[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const len = table[i].length;
    let p: Cell | null = null;
    for (let tries = 0; tries < 200 && !p; tries++) {
      const r = rnd(maxR);
      const c = rnd(GRID_COLS - len + 1);
      if (freeAt(occ, r, c, len)) p = { r, c };
    }
    if (!p) {
      for (let r = 0; r < GRID_ROWS && !p; r++) for (let c = 0; c + len <= GRID_COLS && !p; c++) if (freeAt(occ, r, c, len)) p = { r, c };
    }
    occupy(occ, p!.r, p!.c, len);
    out[i] = p!;
  }
  return out;
}

