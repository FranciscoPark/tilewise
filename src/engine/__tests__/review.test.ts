import { describe, expect, it } from 'vitest';
import { type GameState, type TileId, STANDARD_RULES, arrangeTable, botActions, checkTurn, createGame, findMiss, reducer, reviewFor, reviewState } from '../index.ts';

const t = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;

/** A game with hand-picked racks/table for seat 0 to act on. */
function setup(opts: { racks: TileId[][]; table?: TileId[][]; melded?: boolean[]; pool?: TileId[] }): GameState {
  const g = createGame({ seed: 1, firstSeat: 0, players: opts.racks.map((_, i) => ({ name: `P${i + 1}`, isBot: i > 0 })) });
  const players = g.players.map((p, i) => ({ ...p, rack: opts.racks[i], hasMelded: opts.melded?.[i] ?? false }));
  const { table, pos } = arrangeTable(opts.table ?? [], { table: [], pos: [] });
  return { ...g, players, table, tablePos: pos, pool: opts.pool ?? [t('plum', 13, 2)], working: { table: table.map((s) => [...s]), rack: [...players[0].rack], pos: pos.map((p) => ({ ...p })) } };
}

describe('post-game review', () => {
  it('records every turn and gives each player only their own racks', () => {
    let s = createGame({ seed: 'rev', players: [0, 1, 2].map((i) => ({ name: `P${i}`, isBot: true, level: 'normal' as const })) });
    while (s.phase === 'playing') s = botActions(s).reduce(reducer, s);
    expect(s.turns!.length).toBe(s.log.filter((e) => e.kind !== 'out' && e.kind !== 'blocked').length);
    const review = reviewFor(s, 1)!;
    expect(review.steps.length).toBe(s.turns!.length);
    for (const step of review.steps) expect(!!step.rack).toBe(step.seat === 1);
    // Each table follows on from the one before.
    review.steps.forEach((step, i) => i > 0 && expect(step.before).toEqual(review.steps[i - 1].after));
    expect(JSON.stringify(review)).not.toContain('"pool"');
  });

  it('is not available while the round is still being played', () => {
    const s = createGame({ seed: 'rev2', players: [0, 1].map((i) => ({ name: `P${i}`, isBot: true })) });
    expect(reviewFor(s, 0)).toBeNull();
  });

  it('flags a draw when a move was available, with that concrete legal move', () => {
    const rack = [t('teal', 10), t('teal', 11), t('teal', 12), t('coral', 2), t('amber', 5)];
    let s = setup({ racks: [rack, [t('amber', 2), t('amber', 3)]], pool: [t('plum', 1), t('plum', 2), t('plum', 3)] });
    s = reducer(s, { type: 'draw' }); // P1 draws though 10-11-12 opens
    s = reducer(s, { type: 'draw' });
    s = reducer(s, { type: 'setWorking', working: { table: [[t('teal', 10), t('teal', 11), t('teal', 12)]], rack: [t('coral', 2), t('amber', 5), t('plum', 3)] } });
    s = reducer(s, { type: 'endTurn' });
    const done = { ...s, phase: 'finished' as const };
    const review = reviewFor(done, 0)!;
    const [drew, , played] = review.steps;
    const miss = findMiss(review, drew)!;
    expect(miss).toMatchObject({ played: 0, move: { tiles: expect.arrayContaining([t('teal', 10), t('teal', 11), t('teal', 12)]) } });
    // The suggested move is checked against that turn's position.
    const pos = { ...s, players: s.players.map((p, i) => (i === 0 ? { ...p, rack, hasMelded: false } : p)), table: [], tablePos: [], current: 0 };
    expect(checkTurn(pos, miss.working).ok).toBe(true);
    // The turn that played the whole run missed nothing: no better move existed.
    expect(findMiss(review, played)).toBeNull();
  });

  it('flags playing fewer tiles than possible, and nothing when the player could not play', () => {
    const table = [[t('plum', 4), t('plum', 5), t('plum', 6)]];
    const rack = [t('plum', 7), t('plum', 8), t('coral', 1)];
    let s = setup({ racks: [rack, [t('amber', 2), t('amber', 3)]], table, melded: [true, true], pool: [t('teal', 1), t('teal', 13)] });
    // Plays only plum 7, though 7 and 8 both fit.
    s = reducer(s, { type: 'setWorking', working: { table: [[t('plum', 4), t('plum', 5), t('plum', 6), t('plum', 7)]], rack: [t('plum', 8), t('coral', 1)] } });
    s = reducer(s, { type: 'endTurn' });
    s = reducer(s, { type: 'draw' });
    // Now holds plum 8 + coral 1 + drawn teal 1... plum 8 still fits: a draw here is a miss too.
    s = reducer(s, { type: 'draw' });
    const review = reviewFor({ ...s, phase: 'finished' }, 0)!;
    const [first, , second] = review.steps;
    expect(findMiss(review, first)).toMatchObject({ played: 1, move: { tiles: expect.arrayContaining([t('plum', 7), t('plum', 8)]) } });
    expect(findMiss(review, second)).toMatchObject({ played: 0, move: { tiles: [t('plum', 8)] } });
    // Another player's turn is never judged (their rack is not in the review).
    expect(findMiss(review, review.steps[1])).toBeNull();

    const stuck = setup({ racks: [[t('teal', 1), t('coral', 5)], [t('amber', 2)]], pool: [t('plum', 1), t('plum', 2)] });
    const after = reducer(stuck, { type: 'draw' });
    const r2 = reviewFor({ ...after, phase: 'finished' }, 0)!;
    expect(findMiss(r2, r2.steps[0])).toBeNull();
  });

  it('keeps the rules of the round', () => {
    const s = createGame({ seed: 'rules', players: [0, 1].map((i) => ({ name: `P${i}`, isBot: true })) });
    expect(reviewFor({ ...s, phase: 'finished' }, 0)!.rules).toEqual(STANDARD_RULES);
  });
});

describe('review positions', () => {
  it('rebuild exactly the real turn-start position, so a claimed miss was really playable then', () => {
    let s = createGame({ seed: 'honest', players: [0, 1, 2].map((i) => ({ name: `P${i}`, isBot: true, level: (i === 0 ? 'easy' : 'normal') as 'easy' | 'normal' })) });
    const starts: GameState[] = [];
    while (s.phase === 'playing') {
      if (s.current === 0) starts.push(s);
      s = botActions(s).reduce(reducer, s);
    }
    const review = reviewFor(s, 0)!;
    const mine = review.steps.filter((x) => x.seat === 0);
    expect(mine.length).toBe(starts.length);
    const key = (table: TileId[][]) => table.map((x) => [...x].sort().join()).sort().join('|');
    let claimed = 0;
    mine.forEach((step, i) => {
      const real = starts[i];
      const rebuilt = reviewState(review, step)!;
      expect(key(rebuilt.table)).toBe(key(real.table));
      expect([...rebuilt.players[0].rack].sort()).toEqual([...real.players[0].rack].sort());
      expect(rebuilt.players[0].hasMelded).toBe(real.players[0].hasMelded);
      const miss = findMiss(review, step, 60);
      if (miss) {
        claimed++;
        // The suggested move is legal on the real position and plays more rack tiles than the player did.
        expect(checkTurn(real, miss.working).ok).toBe(true);
        expect(miss.move.tiles.length).toBeGreaterThan(step.kind === 'play' || step.kind === 'meld' ? step.tiles : 0);
      }
    });
    expect(claimed).toBeGreaterThan(0);
  });
});
