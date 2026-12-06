import { describe, expect, it } from 'vitest';
import { STANDARD_RULES, type TableLayout, reducer, createGame } from '../../engine/index.ts';
import { extend, navKey, nudge, rackSpots, setKind, step, tableSpots, tableTarget, toggle } from '../keyNav.ts';

/* The keyboard model: focus order on the rack and the table, selection, and where Enter / Shift+Enter / M put things. */

const rack = rackSpots([
  ['teal.1.1', null, 'teal.3.1', 'coral.4.1', null],
  [null, 'amber.5.1', null, null, 'J.1'],
]);
/** Two sets on row 0 (cells 0-2 and 4-6) and one on row 2 (cells 1-3). */
const table: TableLayout = {
  table: [
    ['teal.7.1', 'teal.8.1', 'teal.9.1'],
    ['coral.5.1', 'amber.5.1', 'plum.5.1'],
    ['amber.1.1', 'amber.2.1', 'amber.3.1'],
  ],
  pos: [
    { r: 0, c: 0 },
    { r: 0, c: 4 },
    { r: 2, c: 1 },
  ],
};
const spots = tableSpots(table);

describe('keyboard focus order', () => {
  it('maps arrow keys, Home and End, and nothing else', () => {
    expect(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'a', 'Enter'].map(navKey)).toEqual(['left', 'right', 'up', 'down', 'home', 'end', null, null]);
  });

  it('rack: left and right go through the tiles in slot order, skipping empty slots and crossing shelves', () => {
    const seq = ['teal.1.1'];
    for (let i = 0; i < 5; i++) seq.push(step(rack, seq[seq.length - 1], 'right')!);
    expect(seq).toEqual(['teal.1.1', 'teal.3.1', 'coral.4.1', 'amber.5.1', 'J.1', 'J.1']);
    expect(step(rack, 'teal.1.1', 'left')).toBe('teal.1.1');
    expect(step(rack, 'amber.5.1', 'left')).toBe('coral.4.1');
  });

  it('rack: up and down move to the nearest tile on the other shelf; Home and End to the ends', () => {
    expect(step(rack, 'amber.5.1', 'up')).toBe('teal.1.1'); // columns 0 and 2 are equally near: the left one
    expect(step(rack, 'coral.4.1', 'down')).toBe('J.1');
    expect(step(rack, 'J.1', 'down')).toBe('J.1');
    expect(step(rack, 'coral.4.1', 'home')).toBe('teal.1.1');
    expect(step(rack, 'teal.3.1', 'end')).toBe('J.1');
    expect(step(rack, null, 'right')).toBe('teal.1.1');
    expect(step([], null, 'right')).toBeNull();
  });

  it('table: reading order across sets, rows of sets with up and down, Home and End within a set', () => {
    expect(spots.map((s) => s.id)).toEqual(['teal.7.1', 'teal.8.1', 'teal.9.1', 'coral.5.1', 'amber.5.1', 'plum.5.1', 'amber.1.1', 'amber.2.1', 'amber.3.1']);
    expect(step(spots, 'teal.9.1', 'right')).toBe('coral.5.1');
    expect(step(spots, 'plum.5.1', 'right')).toBe('amber.1.1');
    expect(step(spots, 'amber.5.1', 'down')).toBe('amber.3.1');
    expect(step(spots, 'amber.2.1', 'up')).toBe('teal.9.1');
    expect(step(spots, 'amber.1.1', 'up')).toBe('teal.8.1');
    expect(step(spots, 'amber.5.1', 'home')).toBe('coral.5.1');
    expect(step(spots, 'teal.7.1', 'end')).toBe('teal.9.1');
    expect(spots.find((s) => s.id === 'amber.2.1')).toEqual({ id: 'amber.2.1', r: 2, c: 2, set: 2 });
  });
});

describe('keyboard selection', () => {
  it('Space toggles; Shift+arrow adds both ends without duplicates', () => {
    expect(toggle([], 'a')).toEqual(['a']);
    expect(toggle(['a', 'b'], 'a')).toEqual(['b']);
    expect(extend([], 'a', 'b')).toEqual(['a', 'b']);
    expect(extend(['a', 'b'], 'b', 'c')).toEqual(['a', 'b', 'c']);
  });
});

describe('keyboard move targets', () => {
  it('Enter puts the selection in front of the focused table tile; Shift+Enter after it, at the end after the last', () => {
    expect(tableTarget(table, 'teal.8.1', false)).toEqual({ zone: 'cell', r: 0, c: 1 });
    expect(tableTarget(table, 'teal.8.1', true)).toEqual({ zone: 'cell', r: 0, c: 2 });
    expect(tableTarget(table, 'teal.9.1', true)).toEqual({ zone: 'set', set: 0 });
    expect(tableTarget(table, 'amber.1.1', false)).toEqual({ zone: 'cell', r: 2, c: 1 });
    expect(tableTarget(table, 'not.on.table', false)).toBeNull();
  });

  it('the targets do what they say in the engine: before, after, at the end', () => {
    // Melded player with teal 7-8-9 on the table and teal 6, 10 and plum 7 in hand.
    const base = createGame({ seed: 'keys', players: [{ name: 'A', isBot: false }, { name: 'B', isBot: true }] });
    const working = { table: [['teal.7.1', 'teal.8.1', 'teal.9.1']], pos: [{ r: 0, c: 0 }], rack: ['teal.6.1', 'teal.10.1', 'plum.7.1'] };
    const s = { ...base, current: 0, table: working.table, tablePos: working.pos, working, players: base.players.map((p, i) => ({ ...p, hasMelded: true, rack: i === 0 ? working.rack : p.rack })) };
    const l = { table: working.table, pos: working.pos };
    const before = reducer(s, { type: 'move', tile: 'teal.6.1', to: tableTarget(l, 'teal.7.1', false)! });
    expect(before.working.table[0]).toEqual(['teal.6.1', 'teal.7.1', 'teal.8.1', 'teal.9.1']);
    const end = reducer(s, { type: 'move', tile: 'teal.10.1', to: tableTarget(l, 'teal.9.1', true)! });
    expect(end.working.table[0]).toEqual(['teal.7.1', 'teal.8.1', 'teal.9.1', 'teal.10.1']);
    const after = reducer(s, { type: 'move', tile: 'plum.7.1', to: tableTarget(l, 'teal.7.1', true)! });
    expect(after.working.table.flat()).toEqual(['teal.7.1', 'plum.7.1', 'teal.8.1', 'teal.9.1']);
    const fresh = reducer(s, { type: 'moveMany', tiles: ['teal.6.1', 'plum.7.1'], to: { zone: 'new' } });
    expect(fresh.working.table).toHaveLength(2);
  });

  it('a picked-up set moves a cell at a time and stays on the grid', () => {
    expect(nudge({ r: 0, c: 0 }, 'left', 3)).toEqual({ r: 0, c: 0 });
    expect(nudge({ r: 0, c: 0 }, 'up', 3)).toEqual({ r: 0, c: 0 });
    expect(nudge({ r: 1, c: 2 }, 'right', 3)).toEqual({ r: 1, c: 3 });
    expect(nudge({ r: 1, c: 2 }, 'down', 3)).toEqual({ r: 2, c: 2 });
    expect(nudge({ r: 1, c: 2 }, 'end', 3).c).toBe(48 - 3);
  });
});

describe('set names', () => {
  it('says run or group and whether it is valid, with the reason code when not', () => {
    expect(setKind(['teal.7.1', 'teal.8.1', 'teal.9.1'], STANDARD_RULES)).toEqual({ kind: 'run', valid: true });
    expect(setKind(['coral.5.1', 'amber.5.1', 'plum.5.1'], STANDARD_RULES)).toEqual({ kind: 'group', valid: true });
    expect(setKind(['coral.5.1', 'amber.5.1'], STANDARD_RULES)).toMatchObject({ kind: 'group', valid: false, code: 'too-few' });
    expect(setKind(['teal.7.1', 'teal.9.1', 'teal.10.1'], STANDARD_RULES)).toMatchObject({ kind: 'run', valid: false, code: 'run-gap' });
    expect(setKind(['teal.7.1', 'coral.9.1', 'J.1'], STANDARD_RULES)).toMatchObject({ kind: 'set', valid: false });
  });
});
