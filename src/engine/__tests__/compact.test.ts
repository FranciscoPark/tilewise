import { describe, expect, it } from 'vitest';
import {
  type GameState,
  type TableLayout,
  type TileId,
  TABLE_COLS,
  TABLE_ROWS,
  botActions,
  compactLayout,
  createGame,
  createTileSet,
  layoutBounds,
  layoutFits,
  layoutIssue,
  reducer,
  STANDARD_RULES,
} from '../index.ts';

const L = (...sets: [number, number, TileId[]][]): TableLayout => ({ table: sets.map((s) => s[2]), pos: sets.map(([r, c]) => ({ r, c })) });
const where = (l: TableLayout) => l.table.map((s, i) => `${l.pos[i].r},${l.pos[i].c}:${s.join(' ')}`);
/** n distinct fake tile ids in sets of `len`. */
const sets = (count: number, len: number, prefix = 's') => Array.from({ length: count }, (_, i) => Array.from({ length: len }, (_, k) => `${prefix}${i}.${k}`));
/** Set contents in reading order (row, then column). */
const reading = (l: TableLayout) =>
  l.table
    .map((s, i) => ({ s: s.join(), r: l.pos[i].r, c: l.pos[i].c }))
    .sort((a, b) => a.r - b.r || a.c - b.c)
    .map((x) => x.s);

function expectSound(l: TableLayout) {
  expect(layoutIssue(l.table, l.pos)).toBeNull();
}

describe('compactLayout', () => {
  it('is a no-op when the table already fits the logical area', () => {
    const l = L([0, 3, ['a', 'b', 'c']], [2, 10, ['d', 'e', 'f']], [5, 16, ['g', 'h', 'i', 'j']]);
    expect(layoutFits(l)).toBe(true);
    expect(compactLayout(l)).toEqual(l);
    expect(compactLayout({ table: [], pos: [] })).toEqual({ table: [], pos: [] });
  });

  it('a row past the right edge only pulls in from its right end, as far as needed', () => {
    // Row 0: sets at 0, 8 and 18 (ends at 21 > 20). Only the last set (and nothing else) needs to move.
    const l = L([0, 0, ['a', 'b', 'c']], [0, 8, ['d', 'e', 'f']], [0, 18, ['g', 'h', 'i']], [1, 2, ['x', 'y', 'z']]);
    const out = compactLayout(l);
    expectSound(out);
    expect(where(out)).toEqual(['0,0:a b c', '0,8:d e f', '0,17:g h i', '1,2:x y z']);
  });

  it('gap reduction keeps set contents and reading order and leaves a one-cell gap', () => {
    // 4 sets of 4 with wide gaps: the row is 4*4 + 3*1 = 19 wide at minimum.
    const l = L([0, 0, ['a1', 'a2', 'a3', 'a4']], [0, 9, ['b1', 'b2', 'b3', 'b4']], [0, 16, ['c1', 'c2', 'c3', 'c4']], [0, 26, ['d1', 'd2', 'd3', 'd4']]);
    const out = compactLayout(l);
    expectSound(out);
    expect(reading(out)).toEqual(reading(l));
    expect(out.pos.every((p) => p.r === 0)).toBe(true);
    expect(where(out)).toEqual(['0,0:a1 a2 a3 a4', '0,6:b1 b2 b3 b4', '0,11:c1 c2 c3 c4', '0,16:d1 d2 d3 d4']);
    // The two right-hand gaps are at the one-cell minimum; the first gap shrank only as much as needed.
    expect(out.pos[2].c - (out.pos[1].c + 4)).toBe(1);
    expect(out.pos[3].c - (out.pos[2].c + 4)).toBe(1);
  });

  it('too many rows: removes empty rows, lowest first, only as many as needed', () => {
    const l = L([0, 0, ['a', 'b', 'c']], [1, 0, ['d', 'e', 'f']], [3, 0, ['g', 'h', 'i']], [5, 4, ['j', 'k', 'l']], [7, 2, ['m', 'n', 'o']]);
    const out = compactLayout(l);
    expectSound(out);
    // Rows 0..7 with empty rows 2, 4, 6: removing 6 and 4 is enough; row 2 stays.
    expect(where(out)).toEqual(['0,0:a b c', '1,0:d e f', '3,0:g h i', '4,4:j k l', '5,2:m n o']);
    expect(layoutBounds(out)!.r1).toBe(TABLE_ROWS);
  });

  it('a row too wide even with one-cell gaps keeps its sets and order: packed from the left, never rewrapped', () => {
    const l = L(...sets(5, 5).map((s, i) => [0, i * 7, s] as [number, number, TileId[]]), [2, 30, ['x', 'y', 'z']]);
    const out = compactLayout(l);
    expectSound(out);
    expect(reading(out)).toEqual(reading(l));
    // All five sets stay in row 0, one empty cell apart (29 columns: wider than the logical 20, the client shrinks tiles).
    expect(where(out).map((x) => x.split(':')[0])).toEqual(['0,0', '0,6', '0,12', '0,18', '0,24', '2,17']);
    expect(layoutBounds(out)!.c1).toBe(29);
  });

  it('never moves a set to another row or reorders a row, even when that would save rows', () => {
    const l = L(...sets(8, 3).map((s, i) => [i, 0, s] as [number, number, TileId[]]));
    const out = compactLayout(l);
    expectSound(out);
    // Eight non-empty rows: nothing to remove, nothing to rewrap. Unchanged (the client shrinks to fit).
    expect(out).toEqual(l);
    expect(layoutFits(out)).toBe(false);
  });

  it('removes empty rows (only as many as needed) but keeps every non-empty row, in order', () => {
    const l = L([0, 30, ['a', 'b', 'c']], [0, 40, ['d', 'e', 'f']], [3, 0, ['g', 'h', 'i']], [4, 2, ['j', 'k', 'l']], [9, 1, ['m', 'n', 'o']], [11, 5, ['p', 'q', 'r']]);
    const out = compactLayout(l);
    expectSound(out);
    expect(where(out)).toEqual(['0,13:a b c', '0,17:d e f', '2,0:g h i', '3,2:j k l', '4,1:m n o', '5,5:p q r']);
    expect(layoutFits(out)).toBe(true);
  });

  it('keeps one empty cell between sets (never zero) when it shrinks gaps', () => {
    const l = L([0, 0, ['a', 'b', 'c', 'd', 'e']], [0, 10, ['f', 'g', 'h', 'i']], [0, 20, ['j', 'k', 'l', 'm']], [0, 30, ['n', 'o', 'p']]);
    const out = compactLayout(l);
    expectSound(out);
    const xs = out.pos.map((p, i) => [p.c, p.c + out.table[i].length]);
    for (let k = 1; k < xs.length; k++) expect(xs[k][0] - xs[k - 1][1]).toBeGreaterThanOrEqual(1);
    expect(where(out)).toEqual(['0,0:a b c d e', '0,7:f g h i', '0,12:j k l m', '0,17:n o p']);
  });

  it('never overlaps or touches, and keeps every tile', () => {
    for (let seed = 1; seed <= 60; seed++) {
      let x = seed * 9301;
      const rnd = (n: number) => {
        x = (x * 1103515245 + 12345) % 2147483648;
        return x % n;
      };
      // Random sparse layout on the 48 x 96 grid: one set per row at a random column.
      const n = 3 + rnd(25);
      const l: TableLayout = { table: [], pos: [] };
      let r = 0;
      for (let i = 0; i < n; i++) {
        const len = 3 + rnd(8);
        l.table.push(Array.from({ length: len }, (_, k) => `t${i}.${k}`));
        l.pos.push({ r, c: rnd(48 - len) });
        r += 1 + rnd(3);
      }
      const out = compactLayout(l);
      expectSound(out);
      expect(out.table.flat().sort()).toEqual(l.table.flat().sort());
      expect(out.table.map((s) => s.join()).sort()).toEqual(l.table.map((s) => s.join()).sort());
      // One set per row here, so every row can be pulled inside the logical width.
      expect(layoutBounds(out)!.c1).toBeLessThanOrEqual(TABLE_COLS);
      // Every set keeps its row (relative order) and only moves left.
      expect(reading(out)).toEqual(reading(l));
      out.table.forEach((set, i) => {
        const j = l.table.findIndex((x) => x.join() === set.join());
        expect(out.pos[i].c).toBeLessThanOrEqual(l.pos[j].c);
      });
    }
  });

  it('is deterministic', () => {
    const l = L(...sets(12, 4).map((s, i) => [i * 2, (i * 7) % 30, s] as [number, number, TileId[]]));
    const a = compactLayout(l);
    const b = compactLayout(JSON.parse(JSON.stringify(l)));
    expect(a).toEqual(b);
    expect(compactLayout(a)).toEqual(a); // idempotent once compact
  });

  it('handles the 160-tile worst case: every tile of a 6-player game in 3-tile sets', () => {
    const ids = createTileSet(STANDARD_RULES, 6);
    expect(ids.length).toBe(160);
    const table: TileId[][] = [];
    for (let i = 0; i < ids.length; i += 3) table.push(ids.slice(i, i + 3));
    // Packed 5 sets per row with wide gaps and an empty row after every row: 11 rows of sets over 21 rows.
    const pos = table.map((_, i) => ({ r: Math.floor(i / 5) * 2, c: (i % 5) * 9 }));
    const l: TableLayout = { table, pos };
    const out = compactLayout(l);
    expectSound(out);
    expect(out.table.flat().length).toBe(160);
    expect(reading(out)).toEqual(reading(l));
    const b = layoutBounds(out)!;
    expect(b.c1).toBeLessThanOrEqual(TABLE_COLS);
    // Empty rows go, rows of sets stay: 11 rows, each set in its own row's original order.
    expect(b.r1).toBe(11);
    // Deterministic and idempotent.
    expect(compactLayout(JSON.parse(JSON.stringify(l)))).toEqual(out);
    expect(compactLayout(out)).toEqual(out);
  });

});

function game(racks: TileId[][], table: TableLayout): GameState {
  const g = createGame({ seed: 1, firstSeat: 0, players: racks.map((_, i) => ({ name: `P${i}`, isBot: i > 0 })) });
  const players = g.players.map((p, i) => ({ ...p, rack: racks[i], hasMelded: true }));
  return { ...g, players, table: table.table, tablePos: table.pos, working: { table: table.table.map((s) => [...s]), rack: [...racks[0]], pos: table.pos.map((p) => ({ ...p })) } };
}

describe('compaction in the reducer', () => {
  const run3 = ['teal.1.1', 'teal.2.1', 'teal.3.1'];
  const sprawl = L([0, 0, run3], [9, 30, ['coral.5.1', 'amber.5.1', 'plum.5.1']]);
  const play = (compact?: boolean) => {
    const s = game([['teal.4.1', 'amber.9.1'], ['amber.2.1']], sprawl);
    const w = reducer(s, { type: 'move', tile: 'teal.4.1', to: { zone: 'set', set: 0 } });
    return reducer(w, compact === undefined ? { type: 'endTurn' } : { type: 'endTurn', compact });
  };

  it('End turn compacts the committed table by default, and the next turn starts from it', () => {
    const done = play();
    expect(done.error).toBeNull();
    expect(layoutFits({ table: done.table, pos: done.tablePos })).toBe(true);
    expect(done.working.pos).toEqual(done.tablePos);
    // Undo / timeout of the next player restore these (compacted) positions.
    expect(reducer(done, { type: 'undoTurn' }).working.pos).toEqual(done.tablePos);
    expect(reducer(done, { type: 'timeout' }).tablePos).toEqual(done.tablePos);
  });

  it('compact: false (Auto off) commits positions untouched', () => {
    const done = play(false);
    expect(done.error).toBeNull();
    expect(where({ table: done.table, pos: done.tablePos })).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1 teal.4.1', '9,30:coral.5.1 amber.5.1 plum.5.1']);
  });

  it("computer players' tables are already compact: a bot game never needs a reshuffle", () => {
    for (const seed of [3, 7, 11]) {
      let s = createGame({ seed, firstSeat: 0, players: Array.from({ length: 4 }, (_, i) => ({ name: `B${i}`, isBot: true })) });
      for (let turn = 0; turn < 120 && s.phase === 'playing'; turn++) {
        const actions = botActions(s);
        const staged = actions.filter((a) => a.type !== 'endTurn').reduce(reducer, s);
        const end = actions.find((a) => a.type === 'endTurn');
        const next = actions.reduce(reducer, s);
        if (end && !staged.error) {
          const placed = { table: staged.working.table, pos: staged.working.pos };
          // Bots only ever need compaction for height (the table grew past the visible rows), never for width.
          expect(layoutBounds(placed)?.c1 ?? 0).toBeLessThanOrEqual(TABLE_COLS);
          // When it fits, committing moves nothing.
          if (layoutFits(placed)) expect(next.tablePos).toEqual(placed.pos);
        }
        expect(layoutIssue(next.table, next.tablePos)).toBeNull();
        s = next;
      }
    }
  });
});

describe('dropping into the one-cell gap between two sets', () => {
  const run = (a: number, b: number, color = 'teal') => Array.from({ length: b - a + 1 }, (_, k) => `${color}.${a + k}.1`);
  const fives = ['coral.5.1', 'amber.5.1', 'plum.5.1'];
  const at = (s: GameState) => where({ table: s.working.table, pos: s.working.pos });
  const drop = (left: TileId[], right: TileId[], rack: TileId[], side?: 'left' | 'right') => {
    const s = game([rack, ['amber.2.1']], L([0, 0, left], [0, left.length + 1, right]));
    const gap = left.length;
    const to = { zone: 'cell' as const, r: 0, c: gap, ...(side ? { side } : {}) };
    const next = rack.length === 1 ? reducer(s, { type: 'move', tile: rack[0], to }) : reducer(s, { type: 'moveMany', tiles: rack, to });
    expect(next.error).toBeNull();
    expect(layoutIssue(next.working.table, next.working.pos)).toBeNull();
    return next;
  };

  it('left half: joins the set on the left, the right-hand set moves one cell right', () => {
    expect(at(drop(run(1, 3), fives, ['teal.4.1'], 'left'))).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1 teal.4.1', '0,5:coral.5.1 amber.5.1 plum.5.1']);
    // No side given (older clients, keyboard): the left set.
    expect(at(drop(run(1, 3), fives, ['teal.4.1']))).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1 teal.4.1', '0,5:coral.5.1 amber.5.1 plum.5.1']);
  });

  it('right half: joins the set on the right, the left-hand set and the gap stay', () => {
    expect(at(drop(run(1, 3), fives, ['teal.5.1'], 'right'))).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1', '0,4:teal.5.1 coral.5.1 amber.5.1 plum.5.1']);
  });

  it('bridges the two sets when that makes one valid set (a 4 between 1-3 and 5-7)', () => {
    for (const side of ['left', 'right'] as const) expect(at(drop(run(1, 3), run(5, 7), ['teal.4.1'], side))).toEqual([`0,0:${run(1, 7).join(' ')}`]);
  });

  it('when only the other side makes a valid set, the tile goes there', () => {
    expect(at(drop(run(1, 3), fives, ['teal.5.1'], 'left'))).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1', '0,4:teal.5.1 coral.5.1 amber.5.1 plum.5.1']);
    expect(at(drop(run(1, 3), fives, ['teal.4.1'], 'right'))).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1 teal.4.1', '0,5:coral.5.1 amber.5.1 plum.5.1']);
  });

  it('when neither side is valid yet, the pointer side wins (sets can be built up step by step)', () => {
    expect(at(drop(run(1, 3), fives, ['plum.9.1'], 'right'))).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1', '0,4:plum.9.1 coral.5.1 amber.5.1 plum.5.1']);
    expect(at(drop(run(1, 3), fives, ['plum.9.1'], 'left'))).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1 plum.9.1', '0,5:coral.5.1 amber.5.1 plum.5.1']);
  });

  it('a block of tiles joins one side as a whole, in order', () => {
    expect(at(drop(run(1, 3), fives, ['teal.4.1', 'teal.5.1'], 'left'))).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1 teal.4.1 teal.5.1', '0,6:coral.5.1 amber.5.1 plum.5.1']);
    expect(at(drop(run(1, 3), fives, ['plum.8.1', 'plum.9.1'], 'right'))).toEqual(['0,0:teal.1.1 teal.2.1 teal.3.1', '0,4:plum.8.1 plum.9.1 coral.5.1 amber.5.1 plum.5.1']);
  });

  it('a tile taken out of the middle of a run and put back re-forms the run', () => {
    const s = game([['amber.9.1'], ['amber.2.1']], L([0, 0, run(1, 5)]));
    const out = reducer(s, { type: 'move', tile: 'teal.3.1', to: { zone: 'cell', r: 3, c: 0 } });
    expect(at(out)).toEqual(['0,0:teal.1.1 teal.2.1', '0,3:teal.4.1 teal.5.1', '3,0:teal.3.1']);
    const back = reducer(out, { type: 'move', tile: 'teal.3.1', to: { zone: 'cell', r: 0, c: 2, side: 'right' } });
    expect(at(back)).toEqual([`0,0:${run(1, 5).join(' ')}`]);
  });
});
