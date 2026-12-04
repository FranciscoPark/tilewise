import { describe, expect, it } from 'vitest';
import {
  type GameState,
  type TableLayout,
  type TileId,
  GRID_COLS,
  appendToSet,
  arrangeTable,
  botActions,
  checkTurn,
  createGame,
  isValidLayout,
  layoutBounds,
  layoutIssue,
  moveSet,
  placeNewSet,
  placeTile,
  reducer,
  removeTile,
  tileAt,
} from '../index.ts';

const t = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;
const empty: TableLayout = { table: [], pos: [] };
const L = (...sets: [number, number, TileId[]][]): TableLayout => ({ table: sets.map((s) => s[2]), pos: sets.map(([r, c]) => ({ r, c })) });
const where = (l: TableLayout) => l.table.map((s, i) => `${l.pos[i].r},${l.pos[i].c}:${s.join(' ')}`);

describe('placing tiles on the table grid', () => {
  it('a tile dropped on an empty cell with no neighbours starts a new set there', () => {
    const l = placeTile(empty, 'a', { r: 4, c: 7 });
    expect(where(l)).toEqual(['4,7:a']);
    const l2 = placeTile(l, 'b', { r: 4, c: 9 });
    expect(where(l2)).toEqual(['4,7:a', '4,9:b']); // one empty cell apart: two sets
  });

  it('dropping right beside a set joins it at that end', () => {
    const l = L([2, 5, ['b', 'c']]);
    expect(where(placeTile(l, 'd', { r: 2, c: 7 }))).toEqual(['2,5:b c d']);
    expect(where(placeTile(l, 'a', { r: 2, c: 4 }))).toEqual(['2,4:a b c']);
    // A cell directly above or below does not touch horizontally: new set.
    expect(where(placeTile(l, 'x', { r: 3, c: 5 }))).toEqual(['2,5:b c', '3,5:x']);
  });

  it('a tile filling the single gap between two sets merges them (touching tiles form one set)', () => {
    const l = L([0, 0, ['a', 'b']], [0, 3, ['d', 'e']]);
    expect(where(placeTile(l, 'c', { r: 0, c: 2 }))).toEqual(['0,0:a b c d e']);
  });

  it('dropping onto a tile inserts at that position and shifts the rest of the set right', () => {
    const l = L([1, 2, ['a', 'b', 'c']]);
    expect(where(placeTile(l, 'x', { r: 1, c: 3 }))).toEqual(['1,2:a x b c']);
    expect(where(placeTile(l, 'x', { r: 1, c: 2 }))).toEqual(['1,2:x a b c']);
  });

  it('an insert pushes following sets right so the gaps between sets survive', () => {
    const l = L([0, 0, ['a', 'b']], [0, 3, ['c', 'd']], [0, 6, ['e']], [0, 10, ['f']]);
    const after = placeTile(l, 'x', { r: 0, c: 1 });
    expect(where(after)).toEqual(['0,0:a x b', '0,4:c d', '0,7:e', '0,10:f']);
    expect(isValidLayout(after.table, after.pos)).toBe(true);
  });

  it('sets pushed past the right edge wrap to free space', () => {
    // a-b, then single tiles one gap apart all the way to a long set at the right edge.
    const long = Array.from({ length: 9 }, (_, i) => `r${i}`);
    const singles = Array.from({ length: 18 }, (_, k) => [0, 3 + k * 2, [`s${k}`]] as [number, number, TileId[]]);
    const crowded = L([0, 0, ['a', 'b']], ...singles, [0, GRID_COLS - 9, long]);
    expect(isValidLayout(crowded.table, crowded.pos)).toBe(true);
    const after = placeTile(crowded, 'x', { r: 0, c: 0 });
    expect(isValidLayout(after.table, after.pos)).toBe(true);
    expect(after.table.flat().sort()).toEqual([...crowded.table.flat(), 'x'].sort());
    const moved = after.table.findIndex((s) => s.includes('r0'));
    expect(after.pos[moved].r).toBeGreaterThan(0); // it wrapped to another row
  });

  it('removing a tile from the middle of a set splits it; from an end shortens it', () => {
    const l = L([0, 0, ['a', 'b', 'c', 'd', 'e']]);
    expect(where(removeTile(l, 'c'))).toEqual(['0,0:a b', '0,3:d e']);
    expect(where(removeTile(l, 'a'))).toEqual(['0,1:b c d e']);
    expect(where(removeTile(L([3, 3, ['z']]), 'z'))).toEqual([]);
  });

  it('append (tap-to-move) joins only the target set, pushing a close neighbour along', () => {
    const l = L([0, 0, ['a', 'b']], [0, 3, ['c']]);
    expect(where(appendToSet(l, 'x', 0))).toEqual(['0,0:a b x', '0,4:c']);
  });

  it('a new set from the "new" action goes to the first free spot without touching anything', () => {
    const l = L([0, 0, ['a', 'b', 'c']]);
    const after = placeNewSet(l, 'x');
    expect(where(after)).toEqual(['0,0:a b c', '0,4:x']);
  });

  it('the grid grows: tiles can be dropped far right and far down, and bounds follow', () => {
    let l = placeTile(empty, 'a', { r: 30, c: 40 });
    l = placeTile(l, 'b', { r: 0, c: 0 });
    expect(layoutBounds(l)).toEqual({ r0: 0, c0: 0, r1: 31, c1: 41 });
    expect(() => placeTile(l, 'c', { r: 0, c: GRID_COLS })).toThrow();
  });

  it('tileAt reads the tile in a cell', () => {
    const l = L([2, 4, ['a', 'b']]);
    expect(tileAt(l, { r: 2, c: 5 })).toBe('b');
    expect(tileAt(l, { r: 2, c: 6 })).toBeNull();
  });
});

describe('moving whole sets', () => {
  const l = L([0, 0, ['a', 'b', 'c']], [0, 6, ['d', 'e', 'f']]);

  it('moves a set to a free spot and keeps its tiles in order', () => {
    const m = moveSet(l, 1, { r: 5, c: 10 })!;
    expect(where(m)).toEqual(['0,0:a b c', '5,10:d e f']);
  });

  it('may overlap its own old cells (nudge by one)', () => {
    expect(where(moveSet(l, 1, { r: 0, c: 5 })!)).toEqual(['0,0:a b c', '0,5:d e f']);
  });

  it('refuses spots that overlap or touch another set, or leave the grid', () => {
    expect(moveSet(l, 1, { r: 0, c: 2 })).toBeNull(); // overlap
    expect(moveSet(l, 1, { r: 0, c: 3 })).toBeNull(); // touching a-b-c
    expect(moveSet(l, 1, { r: 0, c: 4 })).not.toBeNull(); // one empty cell between: fine
    expect(moveSet(l, 1, { r: 0, c: GRID_COLS - 2 })).toBeNull(); // off the edge
    expect(moveSet(l, 1, { r: -1, c: 0 })).toBeNull();
  });
});

describe('layout validation', () => {
  it('accepts separated sets and rejects overlap, touching, bad shapes and out-of-range cells', () => {
    const table = [['a', 'b'], ['c']];
    expect(layoutIssue(table, [{ r: 0, c: 0 }, { r: 0, c: 3 }])).toBeNull();
    expect(layoutIssue(table, [{ r: 0, c: 0 }, { r: 0, c: 1 }])).toMatch(/overlap/);
    expect(layoutIssue(table, [{ r: 0, c: 0 }, { r: 0, c: 2 }])).toMatch(/touch/);
    expect(layoutIssue(table, [{ r: 0, c: 0 }])).toMatch(/position/);
    expect(layoutIssue(table, [{ r: 0, c: 0 }, { r: 0.5, c: 3 }])).toMatch(/Bad/);
    expect(layoutIssue(table, [{ r: 0, c: 0 }, { r: 0, c: GRID_COLS }])).toMatch(/edge/);
    expect(layoutIssue(table, 'nope')).toMatch(/position/);
  });
});

describe('arranging sets for computer players', () => {
  it('keeps unchanged sets in place, grows changed ones in place, and packs new ones into free space', () => {
    const prev = L([0, 0, ['a', 'b', 'c']], [2, 5, ['d', 'e', 'f']]);
    const next = arrangeTable([['d', 'e', 'f', 'g'], ['a', 'b', 'c'], ['x', 'y', 'z']], prev);
    expect(isValidLayout(next.table, next.pos)).toBe(true);
    expect(where(next)).toEqual(['0,0:a b c', '0,4:x y z', '2,5:d e f g']);
  });

  it('a set that grew at the front shifts left to keep its tail in place', () => {
    const prev = L([0, 4, ['b', 'c', 'd']]);
    expect(where(arrangeTable([['a', 'b', 'c', 'd']], prev))).toEqual(['0,3:a b c d']);
  });

  it('never overlaps across a whole bot-only game', () => {
    let s: GameState = createGame({ seed: 'layout', players: Array.from({ length: 6 }, (_, i) => ({ name: `B${i}`, isBot: true })) });
    let turns = 0;
    while (s.phase === 'playing' && turns++ < 2000) {
      for (const a of botActions(s)) s = reducer(s, a);
      expect(layoutIssue(s.table, s.tablePos)).toBeNull();
    }
    expect(s.phase).toBe('finished');
  });
});

/* ---------------------------------------------------------------- reducer integration */

function game(racks: TileId[][], table: TableLayout, melded = true): GameState {
  const g = createGame({ seed: 1, firstSeat: 0, players: racks.map((_, i) => ({ name: `P${i}`, isBot: i > 0 })) });
  const players = g.players.map((p, i) => ({ ...p, rack: racks[i], hasMelded: i === 0 ? melded : p.hasMelded }));
  return { ...g, players, table: table.table, tablePos: table.pos, working: { table: table.table.map((s) => [...s]), rack: [...racks[0]], pos: table.pos.map((p) => ({ ...p })) } };
}

describe('reducer with positions', () => {
  const run = (s: GameState, ...actions: Parameters<typeof reducer>[1][]) => actions.reduce(reducer, s);

  it('builds a set in the middle of an empty table and commits its position', () => {
    const s = game([[t('teal', 9), t('teal', 10), t('teal', 11), t('coral', 1)], [t('amber', 2)]], empty, false);
    const after = run(
      s,
      { type: 'move', tile: t('teal', 10), to: { zone: 'cell', r: 5, c: 8 } },
      { type: 'move', tile: t('teal', 11), to: { zone: 'cell', r: 5, c: 9 } },
      { type: 'move', tile: t('teal', 9), to: { zone: 'cell', r: 5, c: 7 } },
    );
    expect(where({ table: after.working.table, pos: after.working.pos })).toEqual([`5,7:${t('teal', 9)} ${t('teal', 10)} ${t('teal', 11)}`]);
    const done = reducer(after, { type: 'endTurn' });
    expect(done.error).toBeNull();
    expect(done.tablePos).toEqual([{ r: 5, c: 7 }]);
  });

  it('before the meld, a tile may not join a table set by adjacency', () => {
    const s = game([[t('plum', 13)], [t('amber', 2)]], L([0, 0, [t('plum', 10), t('plum', 11), t('plum', 12)]]), false);
    expect(reducer(s, { type: 'move', tile: t('plum', 13), to: { zone: 'cell', r: 0, c: 3 } }).error).toMatch(/initial meld/);
    expect(reducer(s, { type: 'move', tile: t('plum', 13), to: { zone: 'cell', r: 0, c: 4 } }).error).toBeNull();
  });

  it('splits and joins sets by position; undo restores turn-start positions', () => {
    const run5 = [t('teal', 3), t('teal', 4), t('teal', 5), t('teal', 6), t('teal', 7)];
    const s = game([[t('teal', 5, 2), t('coral', 1)], [t('amber', 2)]], L([1, 1, run5]));
    // Insert the second teal 5 after teal 5, then pull teal 6 out to the end... simpler: split 3-4-5 | 5-6-7.
    let w = reducer(s, { type: 'move', tile: t('teal', 5, 2), to: { zone: 'cell', r: 1, c: 4 } });
    expect(w.working.table).toEqual([[t('teal', 3), t('teal', 4), t('teal', 5), t('teal', 5, 2), t('teal', 6), t('teal', 7)]]);
    w = reducer(w, { type: 'moveSet', set: 0, to: { r: 3, c: 0 } });
    expect(w.working.pos).toEqual([{ r: 3, c: 0 }]);
    // Splitting: drag teal 5 (2nd copy) one cell right is a reorder in place; instead put teal 3..5 apart by moving teal 5,2 out to a gap.
    w = reducer(w, { type: 'move', tile: t('teal', 5, 2), to: { zone: 'cell', r: 3, c: 8 } });
    // Removing it from the middle split the run in two: 3-4-5 and 6-7, and the copy sits on its own.
    expect(where({ table: w.working.table, pos: w.working.pos })).toEqual([
      `3,0:${t('teal', 3)} ${t('teal', 4)} ${t('teal', 5)}`,
      `3,4:${t('teal', 6)} ${t('teal', 7)}`,
      `3,8:${t('teal', 5, 2)}`,
    ]);
    // Join: put the copy in front of 6-7 (cell 3,3 touches 5 on the left too, so use the moved position instead).
    w = reducer(w, { type: 'moveSet', set: 1, to: { r: 6, c: 1 } });
    w = reducer(w, { type: 'move', tile: t('teal', 5, 2), to: { zone: 'cell', r: 6, c: 0 } });
    const done = reducer(w, { type: 'endTurn', compact: false });
    expect(done.error).toBeNull();
    expect(where({ table: done.table, pos: done.tablePos })).toEqual([`3,0:${t('teal', 3)} ${t('teal', 4)} ${t('teal', 5)}`, `6,0:${t('teal', 5, 2)} ${t('teal', 6)} ${t('teal', 7)}`]);

    const undone = reducer(w, { type: 'undoTurn' });
    expect(undone.working.pos).toEqual([{ r: 1, c: 1 }]);
    expect(undone.working.table).toEqual([run5]);
  });

  it('moving a set onto another is refused with a message', () => {
    const s = game([[t('coral', 1)], [t('amber', 2)]], L([0, 0, ['teal.1.1', 'teal.2.1', 'teal.3.1']], [2, 0, ['coral.5.1', 'amber.5.1', 'plum.5.1']]));
    expect(reducer(s, { type: 'moveSet', set: 1, to: { r: 0, c: 2 } }).error).toMatch(/No room/);
  });

  it('timeout rolls back positions as well as tiles', () => {
    const s = game([[t('coral', 1), t('coral', 2)], [t('amber', 2)]], L([0, 0, ['teal.1.1', 'teal.2.1', 'teal.3.1']]));
    const moved = run(s, { type: 'moveSet', set: 0, to: { r: 4, c: 4 } }, { type: 'move', tile: t('coral', 1), to: { zone: 'cell', r: 0, c: 0 } });
    const after = reducer(moved, { type: 'timeout' });
    expect(after.tablePos).toEqual([{ r: 0, c: 0 }]);
    expect(after.working.pos).toEqual([{ r: 0, c: 0 }]);
  });

  it('a submitted working table with overlapping positions fails the turn check', () => {
    const group = [t('coral', 7), t('amber', 7), t('plum', 7)];
    const s = game([group, [t('amber', 2)]], L([0, 0, ['teal.1.1', 'teal.2.1', 'teal.3.1']]));
    const bad = { table: [['teal.1.1', 'teal.2.1', 'teal.3.1'], group], rack: [], pos: [{ r: 0, c: 0 }, { r: 0, c: 3 }] };
    expect(checkTurn(s, bad).error).toMatch(/touch|overlap/);
    // setWorking (local callers, bots) repairs presentation-only positions instead.
    const repaired = reducer(s, { type: 'setWorking', working: bad });
    expect(layoutIssue(repaired.working.table, repaired.working.pos)).toBeNull();
    expect(reducer(repaired, { type: 'endTurn' }).error).toBeNull();
  });
});

describe('review fixes', () => {
  it('before the meld, committed table sets cannot be moved, but your own new sets can', () => {
    const s = game([[t('coral', 1)], [t('amber', 2)]], L([0, 0, ['teal.1.1', 'teal.2.1', 'teal.3.1']]), false);
    expect(reducer(s, { type: 'moveSet', set: 0, to: { r: 4, c: 0 } }).error).toMatch(/initial meld/);
    const placed = reducer(s, { type: 'move', tile: t('coral', 1), to: { zone: 'cell', r: 2, c: 2 } });
    const i = placed.working.table.findIndex((x) => x.includes(t('coral', 1)));
    expect(reducer(placed, { type: 'moveSet', set: i, to: { r: 6, c: 6 } }).error).toBeNull();
  });

  it('a one-tile set "appended" to itself stays where it is', () => {
    const s = game([[t('coral', 1)], [t('amber', 2)]], empty);
    const placed = reducer(s, { type: 'move', tile: t('coral', 1), to: { zone: 'cell', r: 3, c: 5 } });
    const again = reducer(placed, { type: 'move', tile: t('coral', 1), to: { zone: 'set', set: 0 } });
    expect(again.working.pos).toEqual([{ r: 3, c: 5 }]);
  });
});
