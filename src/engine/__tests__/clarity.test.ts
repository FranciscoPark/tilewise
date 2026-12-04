import { describe, expect, it } from 'vitest';
import {
  type GameState,
  type TileId,
  STANDARD_RULES,
  analyzeSet,
  arrangeTable,
  checkTurn,
  createGame,
  jokerReading,
  reducer,
} from '../index.ts';

/* Batch A engine behaviour: reason codes, multi-tile moves, step undo. */

const t = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;
const rules = STANDARD_RULES;

function setup(opts: { racks: TileId[][]; table?: TileId[][]; melded?: boolean[] }): GameState {
  const g = createGame({ seed: 1, firstSeat: 0, players: opts.racks.map((_, i) => ({ name: `P${i + 1}`, isBot: i > 0 })) });
  const players = g.players.map((p, i) => ({ ...p, rack: opts.racks[i], hasMelded: opts.melded?.[i] ?? false }));
  const { table, pos } = arrangeTable(opts.table ?? [], { table: [], pos: [] });
  return { ...g, players, table, tablePos: pos, pool: [t('plum', 13, 3)], working: { table: table.map((s) => [...s]), rack: [...players[0].rack], pos: pos.map((p) => ({ ...p })) } };
}
const run = (s: GameState, ...actions: Parameters<typeof reducer>[1][]) => actions.reduce(reducer, s);

describe('set reason codes', () => {
  const cases: [string, TileId[], string][] = [
    ['fewer than 3 tiles', [t('teal', 4), t('teal', 5)], 'too-few'],
    ['only jokers', ['J.1', 'J.2', 'J.3'], 'only-jokers'],
    ['colour repeated in a group', [t('teal', 7), t('teal', 7, 2), t('coral', 7)], 'group-color'],
    ['more than 4 in a group', [t('teal', 7), t('coral', 7), t('amber', 7), t('plum', 7), 'J.1'], 'group-too-big'],
    ['numbers not consecutive', [t('teal', 4), t('teal', 6), t('teal', 9)], 'run-gap'],
    ['mixed colours in a run', [t('teal', 4), t('coral', 5), t('teal', 6)], 'run-color'],
    ['number repeated in a run', [t('teal', 4), t('teal', 4, 2), t('teal', 5)], 'run-repeat'],
    ['run past 13', [t('teal', 12), t('teal', 13), 'J.1', 'J.2'].slice(0, 3).concat([t('teal', 1)]), 'run-gap'],
  ];
  for (const [label, set, code] of cases) {
    it(label, () => {
      const a = analyzeSet(set, rules);
      expect(a.valid).toBe(false);
      expect(a.code).toBe(code);
    });
  }
  it('carries numbers for the message', () => {
    expect(analyzeSet([t('teal', 1)], rules).params).toEqual({ min: 3 });
    expect(analyzeSet([t('teal', 7), t('coral', 7), t('amber', 7), t('plum', 7), 'J.1'], rules).params).toEqual({ max: 4 });
  });
  it('run that cannot fit between 1 and 13', () => {
    // 1-2 plus two jokers would need 0 or 3-4: the engine extends up first, so this is valid...
    expect(analyzeSet([t('teal', 1), t('teal', 2), 'J.1', 'J.2'], rules).valid).toBe(true);
    // ...but 13 tiles of a colour plus a joker is too long.
    const all = Array.from({ length: 13 }, (_, i) => t('teal', i + 1));
    expect(analyzeSet([...all, 'J.1'], rules).code).toBe('run-too-long');
  });
});

describe('joker readings', () => {
  it('reports what a joker stands for and flags two-way runs', () => {
    const r = jokerReading([t('teal', 5), t('teal', 6), 'J.1'], rules)!;
    expect(r.kind).toBe('run');
    expect(r.jokers[0]).toMatchObject({ number: 7, color: 'teal' });
    expect(r.ambiguous).toBe(true); // could be 4 as well
    const fixed = jokerReading([t('teal', 5), 'J.1', t('teal', 7)], rules)!;
    expect(fixed.jokers[0].number).toBe(6);
    expect(fixed.ambiguous).toBe(false);
    expect(jokerReading([t('teal', 5), t('teal', 6), t('teal', 7)], rules)).toBeNull();
  });
});

describe('turn reason codes', () => {
  it('meld under 30, with the points so far', () => {
    const s = setup({ racks: [[t('teal', 8), t('teal', 9), t('teal', 10)], [t('amber', 2)]] });
    const c = checkTurn(s, { table: [[t('teal', 8), t('teal', 9), t('teal', 10)]], rack: [] });
    expect(c.code).toBe('meld-under');
    expect(c.params).toEqual({ need: 30, have: 27 });
    expect(c.meldPoints).toBe(27);
  });
  it('invalid sets: every one is listed with its reason, and meld progress still counts valid sets', () => {
    const s = setup({ racks: [[t('teal', 10), t('teal', 11), t('teal', 12), t('coral', 1), t('coral', 3)], [t('amber', 2)]] });
    const c = checkTurn(s, { table: [[t('teal', 10), t('teal', 11), t('teal', 12)], [t('coral', 1), t('coral', 3)]], rack: [] });
    expect(c.code).toBe('invalid-set');
    expect(c.sets).toEqual([{ index: 1, code: 'too-few', params: { min: 3 } }]);
    expect(c.meldPoints).toBe(33);
  });
  it('must play at least one rack tile', () => {
    const s = setup({ racks: [[t('coral', 1)], [t('amber', 2)]], table: [[t('teal', 1), t('teal', 2), t('teal', 3)]], melded: [true, true] });
    expect(checkTurn(s).code).toBe('no-rack-tile');
  });
  it('table tile taken back to the rack', () => {
    const s = setup({ racks: [[t('coral', 1)], [t('amber', 2)]], table: [[t('teal', 1), t('teal', 2), t('teal', 3), t('teal', 4)]], melded: [true, true] });
    const c = checkTurn(s, { table: [[t('teal', 1), t('teal', 2), t('teal', 3)]], rack: [t('coral', 1), t('teal', 4)] });
    expect(c.code).toBe('table-to-rack');
  });
  it('touching the table before the opening meld', () => {
    const s = setup({ racks: [[t('teal', 10), t('teal', 11), t('teal', 12), t('teal', 4)], [t('amber', 2)]], table: [[t('teal', 1), t('teal', 2), t('teal', 3)]] });
    const c = checkTurn(s, { table: [[t('teal', 1), t('teal', 2), t('teal', 3), t('teal', 4)], [t('teal', 10), t('teal', 11), t('teal', 12)]], rack: [] });
    expect(c.code).toBe('touch-before-meld');
  });
  it('overlapping positions', () => {
    const s = setup({ racks: [[t('teal', 10), t('teal', 11), t('teal', 12)], [t('amber', 2)]], melded: [true, true] });
    const c = checkTurn(s, { table: [[t('teal', 10), t('teal', 11), t('teal', 12)], []].slice(0, 1), rack: [], pos: [{ r: 0, c: 47 }] });
    expect(c.code).toBe('layout');
  });
  it('a refused move carries a code', () => {
    const s = setup({ racks: [[t('coral', 1)], [t('amber', 2)]], table: [[t('teal', 1), t('teal', 2), t('teal', 3)]] });
    const after = reducer(s, { type: 'move', tile: t('teal', 1), to: { zone: 'cell', r: 3, c: 3 } });
    expect(after.errorCode).toBe('meld-first-move');
    const end = reducer(s, { type: 'endTurn' });
    expect(end.errorCode).toBe('no-rack-tile');
  });
});

describe('multi-tile moves', () => {
  it('drops a block of rack tiles left to right from a cell', () => {
    const s = setup({ racks: [[t('teal', 9), t('teal', 10), t('teal', 11), t('coral', 1)], [t('amber', 2)]] });
    const after = reducer(s, { type: 'moveMany', tiles: [t('teal', 9), t('teal', 10), t('teal', 11)], to: { zone: 'cell', r: 2, c: 4 } });
    expect(after.error).toBeNull();
    expect(after.working.table).toEqual([[t('teal', 9), t('teal', 10), t('teal', 11)]]);
    expect(after.working.pos).toEqual([{ r: 2, c: 4 }]);
    expect(after.working.rack).toEqual([t('coral', 1)]);
    expect(checkTurn(after).ok).toBe(true);
  });
  it('inserts a block into an occupied cell and returns this turn’s tiles to the rack', () => {
    const s = setup({ racks: [[t('teal', 4), t('teal', 5), t('coral', 9)], [t('amber', 2)]], table: [[t('teal', 1), t('teal', 2), t('teal', 3)]], melded: [true, true] });
    const p = s.working.pos[0];
    const placed = reducer(s, { type: 'moveMany', tiles: [t('teal', 4), t('teal', 5)], to: { zone: 'cell', r: p.r, c: p.c + 3 } });
    expect(placed.working.table).toEqual([[t('teal', 1), t('teal', 2), t('teal', 3), t('teal', 4), t('teal', 5)]]);
    const back = reducer(placed, { type: 'moveMany', tiles: [t('teal', 4), t('teal', 5)], to: { zone: 'rack' } });
    expect(back.working.rack.sort()).toEqual([t('coral', 9), t('teal', 4), t('teal', 5)].sort());
  });
  it('is all or nothing: a turn-start table tile cannot ride along to the rack', () => {
    const s = setup({ racks: [[t('teal', 4)], [t('amber', 2)]], table: [[t('teal', 1), t('teal', 2), t('teal', 3)]], melded: [true, true] });
    const after = reducer(s, { type: 'moveMany', tiles: [t('teal', 4), t('teal', 3)], to: { zone: 'rack' } });
    expect(after.errorCode).toBe('not-your-tiles');
    expect(after.working).toBe(s.working);
  });
  it('a new block lands in one free spot', () => {
    const s = setup({ racks: [[t('teal', 9), t('teal', 10), t('teal', 11)], [t('amber', 2)]] });
    const after = reducer(s, { type: 'moveMany', tiles: [t('teal', 9), t('teal', 10), t('teal', 11)], to: { zone: 'new' } });
    expect(after.working.table).toEqual([[t('teal', 9), t('teal', 10), t('teal', 11)]]);
  });
});

describe('step undo', () => {
  const start = () => setup({ racks: [[t('teal', 9), t('teal', 10), t('teal', 11), t('coral', 1)], [t('amber', 2)]] });
  it('undoes one move at a time and redoes', () => {
    const s0 = start();
    const s1 = reducer(s0, { type: 'move', tile: t('teal', 9), to: { zone: 'cell', r: 0, c: 0 } });
    const s2 = reducer(s1, { type: 'move', tile: t('teal', 10), to: { zone: 'cell', r: 0, c: 1 } });
    const s3 = reducer(s2, { type: 'move', tile: t('teal', 11), to: { zone: 'cell', r: 0, c: 2 } });
    expect(s3.undo?.past).toHaveLength(3);
    const u1 = reducer(s3, { type: 'undoStep' });
    expect(u1.working).toEqual(s2.working);
    const u2 = reducer(u1, { type: 'undoStep' });
    expect(u2.working).toEqual(s1.working);
    const r1 = reducer(u2, { type: 'redoStep' });
    expect(r1.working).toEqual(s2.working);
    // A new move after undo drops the redo branch.
    const n = reducer(r1, { type: 'move', tile: t('coral', 1), to: { zone: 'cell', r: 3, c: 0 } });
    expect(n.undo?.future).toEqual([]);
    expect(reducer(n, { type: 'redoStep' })).toBe(n);
  });
  it('ignores refused moves and no-ops, and Undo turn is one step', () => {
    const s0 = start();
    const bad = reducer(s0, { type: 'move', tile: 'teal.13.2', to: { zone: 'cell', r: 0, c: 0 } });
    expect(bad.undo).toBeUndefined();
    const s1 = reducer(s0, { type: 'moveMany', tiles: [t('teal', 9), t('teal', 10)], to: { zone: 'cell', r: 0, c: 0 } });
    const reset = reducer(s1, { type: 'undoTurn' });
    expect(reset.working.table).toEqual([]);
    expect(reducer(reset, { type: 'undoStep' }).working).toEqual(s1.working);
  });
  it('history ends with the turn', () => {
    const s0 = start();
    const s1 = run(s0, { type: 'move', tile: t('teal', 9), to: { zone: 'cell', r: 0, c: 0 } }, { type: 'move', tile: t('teal', 10), to: { zone: 'cell', r: 0, c: 1 } }, { type: 'move', tile: t('teal', 11), to: { zone: 'cell', r: 0, c: 2 } });
    const next = reducer(s1, { type: 'endTurn' });
    expect(next.current).toBe(1);
    expect(next.undo).toBeUndefined();
    expect(reducer(next, { type: 'undoStep' })).toBe(next);
  });
});
