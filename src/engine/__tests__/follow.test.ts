import { describe, expect, it } from 'vitest';
import { type GameState, type TileId, arrangeTable, botActions, createGame, reducer } from '../index.ts';
import { publicView } from '../../net/protocol.ts';

/* Batch B engine behaviour: the last committed play and the full game log. */

const t = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;

function setup(opts: { racks: TileId[][]; table?: TileId[][]; melded?: boolean[] }): GameState {
  const g = createGame({ seed: 1, firstSeat: 0, players: opts.racks.map((_, i) => ({ name: `P${i + 1}`, isBot: i > 0 })) });
  const players = g.players.map((p, i) => ({ ...p, rack: opts.racks[i], hasMelded: opts.melded?.[i] ?? false }));
  const { table, pos } = arrangeTable(opts.table ?? [], { table: [], pos: [] });
  return { ...g, players, table, tablePos: pos, pool: [t('plum', 13, 3)], working: { table: table.map((s) => [...s]), rack: [...players[0].rack], pos: pos.map((p) => ({ ...p })) } };
}

describe('last move', () => {
  it('records rack tiles played and table tiles whose set changed, not untouched sets', () => {
    const s = setup({
      racks: [[t('teal', 4), t('coral', 9)], [t('amber', 2)]],
      table: [
        [t('teal', 1), t('teal', 2), t('teal', 3)],
        [t('plum', 7), t('amber', 7), t('coral', 7)],
      ],
      melded: [true, true],
    });
    const working = { table: [[t('teal', 1), t('teal', 2), t('teal', 3), t('teal', 4)], [t('plum', 7), t('amber', 7), t('coral', 7)]], rack: [t('coral', 9)] };
    const after = [reducer(s, { type: 'setWorking', working })].map((x) => reducer(x, { type: 'endTurn' }))[0];
    expect(after.error).toBeNull();
    expect(after.lastMove).toEqual({ seat: 0, turn: s.turn, tiles: expect.arrayContaining([t('teal', 1), t('teal', 2), t('teal', 3), t('teal', 4)]) });
    expect(after.lastMove!.tiles).toHaveLength(4);
    // Everyone sees it (table tiles only, nothing private).
    expect(publicView(after, 1).lastMove).toEqual(after.lastMove);
  });

  it('a draw does not replace the last play', () => {
    const s = setup({ racks: [[t('teal', 9), t('teal', 10), t('teal', 11), t('coral', 1)], [t('amber', 2)]] });
    const played = reducer(reducer(s, { type: 'setWorking', working: { table: [[t('teal', 9), t('teal', 10), t('teal', 11)]], rack: [t('coral', 1)] } }), { type: 'endTurn' });
    const drew = reducer(played, { type: 'draw' });
    expect(drew.lastMove).toEqual(played.lastMove);
  });
});

describe('game log', () => {
  it('keeps the whole round, not just the last few entries', () => {
    let longest: GameState | null = null;
    for (let g = 0; g < 6; g++) {
      let s = createGame({ seed: `log-${g}`, firstSeat: 0, players: Array.from({ length: 6 }, (_, i) => ({ name: `B${i}`, isBot: true })) });
      while (s.phase === 'playing') for (const a of botActions(s)) s = reducer(s, a);
      if (!longest || s.log.length > longest.log.length) longest = s;
    }
    // One entry per turn plus the round-end entry: nothing was dropped.
    expect(longest!.log.length).toBeGreaterThan(60);
    expect(longest!.log.length).toBe(longest!.turn + 1);
    expect(longest!.log[0].turn).toBe(1);
  });
});
