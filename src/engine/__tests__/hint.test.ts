import { describe, expect, it } from 'vitest';
import { type GameState, type TileId, arrangeTable, botActions, checkTurn, createGame, hintState, planHint, reducer } from '../index.ts';

const t = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;

/** A game with hand-picked racks/table for seat 0 to act on. */
function setup(opts: { racks: TileId[][]; table?: TileId[][]; melded?: boolean[]; pool?: TileId[] }): GameState {
  const g = createGame({ seed: 1, firstSeat: 0, players: opts.racks.map((_, i) => ({ name: `P${i + 1}`, isBot: i > 0 })) });
  const players = g.players.map((p, i) => ({ ...p, rack: opts.racks[i], hasMelded: opts.melded?.[i] ?? false }));
  const { table, pos } = arrangeTable(opts.table ?? [], { table: [], pos: [] });
  return { ...g, players, table, tablePos: pos, pool: opts.pool ?? [t('plum', 13, 2)], working: { table: table.map((s) => [...s]), rack: [...players[0].rack], pos: pos.map((p) => ({ ...p })) } };
}

/** The hint's resulting table: the untouched turn-start sets plus the hint's sets. */
function applyHint(s: GameState, hint: ReturnType<typeof planHint>) {
  if (hint.kind !== 'play') throw new Error('no move');
  const kept = s.table.filter((_, i) => !hint.move.from.includes(i));
  const played = new Set(hint.move.tiles);
  return { table: [...kept, ...hint.move.sets], rack: s.players[s.current].rack.filter((x) => !played.has(x)) };
}

describe('hints', () => {
  it('finds an opening meld and it is a legal turn', () => {
    const s = setup({ racks: [[t('teal', 10), t('teal', 11), t('teal', 12), t('coral', 2), t('amber', 5)], [t('amber', 2)]] });
    const hint = planHint(s);
    expect(hint.kind).toBe('play');
    if (hint.kind !== 'play') return;
    expect(hint.move.tiles.sort()).toEqual([t('teal', 10), t('teal', 11), t('teal', 12)].sort());
    expect(checkTurn(s, applyHint(s, hint)).ok).toBe(true);
  });

  it('shows where a tile goes on a table set (after the meld)', () => {
    const table = [[t('plum', 4), t('plum', 5), t('plum', 6)]];
    const s = setup({ racks: [[t('plum', 7), t('coral', 1)], [t('amber', 2)]], table, melded: [true, false] });
    const hint = planHint(s);
    expect(hint).toMatchObject({ kind: 'play', move: { tiles: [t('plum', 7)], from: [0] } });
    if (hint.kind === 'play') expect(hint.move.sets).toEqual([[t('plum', 4), t('plum', 5), t('plum', 6), t('plum', 7)]]);
    expect(checkTurn(s, applyHint(s, hint)).ok).toBe(true);
  });

  it('says draw when nothing can be played, and pass when the pool is empty', () => {
    const rack = [t('teal', 1), t('coral', 5), t('amber', 9)];
    expect(planHint(setup({ racks: [rack, [t('amber', 2)]] })).kind).toBe('draw');
    expect(planHint(setup({ racks: [rack, [t('amber', 2)]], pool: [] })).kind).toBe('pass');
    // Under 30 points is not an opening, even though it is a valid set.
    expect(planHint(setup({ racks: [[t('teal', 1), t('teal', 2), t('teal', 3)], [t('amber', 2)]] })).kind).toBe('draw');
  });

  it('never uses hidden information: the pool and other racks do not change the hint', () => {
    const mine = [t('teal', 3), t('teal', 4), t('coral', 4), t('amber', 4), t('plum', 9)];
    const table = [[t('teal', 5), t('teal', 6), t('teal', 7)]];
    const a = setup({ racks: [mine, [t('teal', 8), t('teal', 9)]], table, melded: [true, true], pool: [t('plum', 1), t('plum', 2)] });
    const b = setup({ racks: [mine, [t('coral', 12), 'J.1']], table, melded: [true, true], pool: [t('amber', 13), t('coral', 13)] });
    expect(planHint(a)).toEqual(planHint(b));
    const v = hintState(a, 0);
    expect(v.players[1].rack).toHaveLength(2);
    expect(v.players[1].rack).not.toContain(t('teal', 8));
    expect(v.pool).not.toContain(t('plum', 1));
    expect(v.botKey).toBe('');
    expect(a.botKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is always a legal move or none, over many real positions', () => {
    for (const seed of ['h1', 'h2', 'h3']) {
      let s = createGame({ seed, players: [0, 1, 2, 3].map((i) => ({ name: `P${i}`, isBot: true, level: 'normal' as const })) });
      for (let i = 0; i < 60 && s.phase === 'playing'; i++) {
        const hint = planHint(s, s.current, 120);
        if (hint.kind === 'play') expect(checkTurn(s, applyHint(s, hint)).ok).toBe(true);
        else expect(hint.kind).toBe(s.pool.length ? 'draw' : 'pass');
        s = botActions(s).reduce(reducer, s);
      }
    }
  });
});
