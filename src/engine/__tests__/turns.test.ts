import { describe, expect, it } from 'vitest';
import { type GameState, type TileId, arrangeTable, botActions, checkTurn, computeResult, createGame, reducer, STANDARD_RULES } from '../index.ts';

const t = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;

/** Build a game with hand-picked racks/table for seat 0 to act on. */
function setup(opts: { racks: TileId[][]; table?: TileId[][]; melded?: boolean[]; pool?: TileId[] }): GameState {
  const g = createGame({
    seed: 1,
    firstSeat: 0,
    players: opts.racks.map((_, i) => ({ name: `P${i + 1}`, isBot: i > 0 })),
  });
  const players = g.players.map((p, i) => ({ ...p, rack: opts.racks[i], hasMelded: opts.melded?.[i] ?? false }));
  const { table, pos } = arrangeTable(opts.table ?? [], { table: [], pos: [] });
  return { ...g, players, table, tablePos: pos, pool: opts.pool ?? [t('plum', 13, 3)], working: { table: table.map((s) => [...s]), rack: [...players[0].rack], pos: pos.map((p) => ({ ...p })) } };
}

const run = (s: GameState, ...actions: Parameters<typeof reducer>[1][]) => actions.reduce(reducer, s);

describe('initial meld (30 points from own rack)', () => {
  it('accepts a meld of exactly 30', () => {
    // 9+10+11 = 30
    const s = setup({ racks: [[t('teal', 9), t('teal', 10), t('teal', 11), t('coral', 1)], [t('amber', 2)]] });
    const after = run(s, { type: 'setWorking', working: { table: [[t('teal', 9), t('teal', 10), t('teal', 11)]], rack: [t('coral', 1)] } }, { type: 'endTurn' });
    expect(after.error).toBeNull();
    expect(after.players[0].hasMelded).toBe(true);
    expect(after.current).toBe(1);
    expect(after.table).toEqual([[t('teal', 9), t('teal', 10), t('teal', 11)]]);
  });

  it('rejects a meld under 30 points and keeps the turn', () => {
    // 8+9+10 = 27
    const s = setup({ racks: [[t('teal', 8), t('teal', 9), t('teal', 10)], [t('amber', 2)]] });
    const after = run(s, { type: 'setWorking', working: { table: [[t('teal', 8), t('teal', 9), t('teal', 10)]], rack: [] } }, { type: 'endTurn' });
    expect(after.error).toMatch(/30 points/);
    expect(after.current).toBe(0);
    expect(after.table).toEqual([]);
  });

  it('counts several sets together, and a joker as the tile it stands for', () => {
    // 1-2-3 (6) + 4-J-6 (15) + 3,3,3 (9) = 30
    const rack = [t('teal', 1), t('teal', 2), t('teal', 3), t('coral', 4), 'J.1', t('coral', 6), t('amber', 3), t('plum', 3), t('coral', 3)];
    const s = setup({ racks: [rack, [t('amber', 2)]] });
    const working = { table: [[t('teal', 1), t('teal', 2), t('teal', 3)], [t('coral', 4), 'J.1', t('coral', 6)], [t('amber', 3), t('plum', 3), t('coral', 3)]], rack: [] };
    expect(checkTurn(s, working)).toMatchObject({ ok: true, meldPoints: 30 });
  });

  it('forbids using or touching table tiles before the meld', () => {
    const table = [[t('plum', 10), t('plum', 11), t('plum', 12)]];
    const s = setup({ racks: [[t('plum', 13), t('teal', 10), t('coral', 10), t('amber', 10)], [t('amber', 2)]], table });
    // Extending a table run is not allowed, even though 10+10+10 would reach 30.
    const extend = { table: [[t('plum', 10), t('plum', 11), t('plum', 12), t('plum', 13)], [t('teal', 10), t('coral', 10), t('amber', 10)]], rack: [] };
    expect(checkTurn(s, extend).ok).toBe(false);
    // Through the move API the reducer refuses straight away.
    const moved = reducer(s, { type: 'move', tile: t('plum', 13), to: { zone: 'set', set: 0 } });
    expect(moved.error).toMatch(/initial meld/);
    expect(moved.working.rack).toContain(t('plum', 13));
    // A fresh meld beside the untouched table set is fine.
    const ok = { table: [...table, [t('teal', 10), t('coral', 10), t('amber', 10)]], rack: [t('plum', 13)] };
    expect(checkTurn(s, ok).ok).toBe(true);
  });
});

describe('end-of-turn validation and rollback', () => {
  const table = [
    [t('teal', 3), t('teal', 4), t('teal', 5), t('teal', 6)],
    [t('coral', 8), t('amber', 8), t('plum', 8)],
  ];

  it('allows rearranging table sets after the meld when all sets end valid', () => {
    const s = setup({ racks: [[t('teal', 8), t('coral', 1)], [t('amber', 2)]], table, melded: [true, false] });
    // Move teal 6 off the run? No: add teal 8 to the group of 8s.
    const after = run(s, { type: 'move', tile: t('teal', 8), to: { zone: 'set', set: 1 } }, { type: 'endTurn' });
    expect(after.error).toBeNull();
    expect(after.table[1]).toHaveLength(4);
    expect(after.players[0].rack).toEqual([t('coral', 1)]);
  });

  it('rejects a turn that leaves an invalid set and keeps the working copy', () => {
    const s = setup({ racks: [[t('teal', 8), t('coral', 1)], [t('amber', 2)]], table, melded: [true, false] });
    const broken = run(
      s,
      { type: 'move', tile: t('teal', 6), to: { zone: 'new' } },
      { type: 'move', tile: t('teal', 8), to: { zone: 'set', set: 2 } },
      { type: 'endTurn' },
    );
    expect(broken.error).toMatch(/Invalid set/);
    expect(broken.current).toBe(0);
    expect(broken.table).toEqual(table); // committed table untouched
  });

  it('undo restores the turn-start table and rack', () => {
    const s = setup({ racks: [[t('teal', 7), t('coral', 1)], [t('amber', 2)]], table, melded: [true, false] });
    const moved = run(s, { type: 'move', tile: t('teal', 7), to: { zone: 'set', set: 0 } }, { type: 'move', tile: t('coral', 8), to: { zone: 'new' } });
    expect(moved.working.table).not.toEqual(table);
    const undone = reducer(moved, { type: 'undoTurn' });
    expect(undone.working.table).toEqual(table);
    expect(undone.working.rack).toEqual([t('teal', 7), t('coral', 1)]);
  });

  it('timeout restores the table and draws one tile', () => {
    const s = setup({ racks: [[t('teal', 7), t('coral', 1)], [t('amber', 2)]], table, melded: [true, false], pool: [t('plum', 2), t('plum', 9)] });
    const moved = run(s, { type: 'move', tile: t('teal', 6), to: { zone: 'new' } });
    const after = reducer(moved, { type: 'timeout' });
    expect(after.table).toEqual(table);
    expect(after.players[0].rack).toEqual([t('teal', 7), t('coral', 1), t('plum', 9)]);
    expect(after.pool).toEqual([t('plum', 2)]);
    expect(after.current).toBe(1);
  });

  it('table tiles may not return to a rack', () => {
    const s = setup({ racks: [[t('teal', 7)], [t('amber', 2)]], table, melded: [true, false] });
    const after = reducer(s, { type: 'move', tile: t('teal', 6), to: { zone: 'rack' } });
    expect(after.error).toMatch(/cannot go to your rack/);
    // Forcing it through setWorking is caught at end of turn.
    const forced = run(s, { type: 'setWorking', working: { table: [[t('teal', 3), t('teal', 4), t('teal', 5)], table[1]], rack: [t('teal', 7), t('teal', 6)] } }, { type: 'endTurn' });
    expect(forced.error).toMatch(/cannot return/);
  });

  it('requires at least one rack tile to be played', () => {
    const s = setup({ racks: [[t('teal', 1)], [t('amber', 2)]], table, melded: [true, false] });
    expect(reducer(s, { type: 'endTurn' }).error).toMatch(/at least one tile/);
  });

  it('a table joker can be swapped for its tile but must be reused this turn', () => {
    const jTable = [[t('coral', 4), 'J.1', t('coral', 6)]];
    const s = setup({ racks: [[t('coral', 5), t('amber', 9), t('plum', 9)], [t('amber', 2)]], table: jTable, melded: [true, false] });
    // Swap: coral 5 replaces the joker, joker goes into a new group of 9s.
    const swapped = run(
      s,
      { type: 'move', tile: t('coral', 5), to: { zone: 'set', set: 0 } },
      { type: 'move', tile: 'J.1', to: { zone: 'new' } },
      { type: 'move', tile: t('amber', 9), to: { zone: 'set', set: 1 } },
      { type: 'move', tile: t('plum', 9), to: { zone: 'set', set: 1 } },
      { type: 'endTurn' },
    );
    expect(swapped.error).toBeNull();
    expect(swapped.table.flat()).toContain('J.1');
    // Leaving the freed joker alone on the table is invalid.
    const stranded = run(s, { type: 'move', tile: t('coral', 5), to: { zone: 'set', set: 0 } }, { type: 'move', tile: 'J.1', to: { zone: 'new' } }, { type: 'endTurn' });
    expect(stranded.error).toMatch(/Invalid set/);
    // And it can never be taken to the rack.
    expect(reducer(s, { type: 'move', tile: 'J.1', to: { zone: 'rack' } }).error).toBeTruthy();
  });
});

describe('round end and scoring', () => {
  it('going out ends the round', () => {
    const s = setup({ racks: [[t('teal', 7)], [t('amber', 2), 'J.1']], table: [[t('teal', 4), t('teal', 5), t('teal', 6)]], melded: [true, true] });
    const after = run(s, { type: 'move', tile: t('teal', 7), to: { zone: 'set', set: 0 } }, { type: 'endTurn' });
    expect(after.phase).toBe('finished');
    expect(after.result?.reason).toBe('out');
    expect(after.result?.winner).toBe(0);
    expect(after.result?.standings[0]).toMatchObject({ seat: 0, roundScore: 32 });
    expect(after.result?.standings[1]).toMatchObject({ seat: 1, roundScore: -32 });
  });

  it('6-player finish: losers lose their rack sum (joker 30), winner gains the total, all 6 ranked', () => {
    const players = [
      [t('teal', 5), t('coral', 5)], // 10
      [], // winner
      ['J.1', t('plum', 13)], // 43
      [t('amber', 1)], // 1
      [t('teal', 9), t('teal', 9, 2), t('teal', 2)], // 20
      [t('coral', 3), t('coral', 4)], // 7
    ].map((rack, seat) => ({ name: `P${seat + 1}`, isBot: true, seat, rack, hasMelded: true, turnsTaken: 5, meldTurn: 1, score: 0 }));
    const r = computeResult(players, STANDARD_RULES, 'out');
    expect(r.winner).toBe(1);
    expect(r.standings.map((s) => s.seat)).toEqual([1, 3, 5, 0, 4, 2]);
    expect(r.standings.map((s) => s.rank)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(r.standings.map((s) => s.roundScore)).toEqual([81, -1, -7, -10, -20, -43]);
    expect(r.standings.reduce((a, s) => a + s.roundScore, 0)).toBe(0);
  });

  it('empty pool + everyone passing ends the round; lowest rack wins', () => {
    let s = setup({ racks: [[t('teal', 1), t('teal', 12)], [t('amber', 2)], [t('plum', 10), 'J.1']], pool: [] });
    for (let i = 0; i < 3; i++) s = reducer(s, { type: 'draw' });
    expect(s.phase).toBe('finished');
    expect(s.result?.reason).toBe('blocked');
    expect(s.result?.winner).toBe(1);
    expect(s.result?.standings.map((x) => x.roundScore)).toEqual([53, -13, -40]);
  });

  it('a play resets the empty-pool pass counter', () => {
    let s = setup({ racks: [[t('teal', 1)], [t('amber', 7)], [t('plum', 10)]], table: [[t('amber', 4), t('amber', 5), t('amber', 6)]], melded: [true, true, true], pool: [] });
    s = reducer(s, { type: 'draw' });
    expect(s.passesWithEmptyPool).toBe(1);
    s = run(s, { type: 'move', tile: t('amber', 7), to: { zone: 'set', set: 0 } }, { type: 'endTurn' });
    expect(s.phase).toBe('finished'); // seat 1 went out
    expect(s.result?.reason).toBe('out');
  });
});

describe('bot', () => {
  it('melds when it holds 30+ and draws otherwise', () => {
    const rich = setup({ racks: [[t('teal', 10), t('coral', 10), t('amber', 10), t('plum', 2)], [t('amber', 2)]] });
    expect(botActions(rich)[0].type).toBe('setWorking');
    const poor = setup({ racks: [[t('teal', 1), t('coral', 1), t('amber', 1), t('plum', 2)], [t('amber', 2)]] });
    expect(botActions(poor)).toEqual([{ type: 'draw' }]);
  });

  it('lays single tiles onto table sets after melding', () => {
    const s = setup({ racks: [[t('teal', 7), t('plum', 1)], [t('amber', 2)]], table: [[t('teal', 4), t('teal', 5), t('teal', 6)]], melded: [true, false] });
    const after = botActions(s).reduce(reducer, s);
    expect(after.error).toBeNull();
    expect(after.table[0]).toHaveLength(4);
  });

  it('plans a turn quickly even with a large rack', () => {
    const g = createGame({ seed: 'big', firstSeat: 0, players: Array.from({ length: 6 }, (_, i) => ({ name: `B${i}`, isBot: true })) });
    const bigRack = [...g.players[0].rack, ...g.pool.slice(0, 20)];
    const s = { ...g, players: g.players.map((p, i) => (i === 0 ? { ...p, rack: bigRack, hasMelded: true } : p)), working: { table: [], rack: bigRack, pos: [] } };
    const t0 = performance.now();
    botActions(s);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
