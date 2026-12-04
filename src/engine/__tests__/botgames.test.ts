import { describe, expect, it } from 'vitest';
import { playBotGame, simulate, smallSetRules, type SimSummary } from '../index.ts';

describe('seeded bot-vs-bot games run to completion with a valid table after every turn', () => {
  for (const n of [2, 3, 4, 5, 6]) {
    it(`${n} players`, () => {
      for (const seed of [`auto-${n}-a`, `auto-${n}-b`, `auto-${n}-c`]) {
        // checkEveryTurn throws if the table is invalid or a tile disappears after any turn.
        const { stats, final } = playBotGame({ players: n, seed, checkEveryTurn: true });
        expect(final.phase).toBe('finished');
        expect(['out', 'blocked']).toContain(stats.reason);
        expect(final.result!.standings).toHaveLength(n);
        expect(final.result!.standings.reduce((s, x) => s + x.roundScore, 0)).toBe(0);
      }
    });
  }

  it('is reproducible for the same seed', () => {
    // Planning time varies from run to run; everything else must match exactly.
    const strip = ({ maxBotMs: _m, botMs: _b, ...rest }: ReturnType<typeof playBotGame>['stats']) => rest;
    const a = strip(playBotGame({ players: 6, seed: 'repeat' }).stats);
    const b = strip(playBotGame({ players: 6, seed: 'repeat' }).stats);
    expect(a).toEqual(b);
    const h1 = strip(playBotGame({ players: 4, seed: 'repeat-hard', level: 'hard' }).stats);
    const h2 = strip(playBotGame({ players: 4, seed: 'repeat-hard', level: 'hard' }).stats);
    expect(h1).toEqual(h2);
  });
});

/*
 * Balance check for the 5-6 player expansion. The 160-tile set must make 5-6
 * players behave like 3-4 players on 106 tiles. Tolerances (300 games each):
 *  - stalemate share at 5/6p <= worst of 3p/4p + 5 points (fewer stalemates is fine)
 *  - never-melded share at 5/6p <= worst of 3p/4p + 5 points
 *  - average turns per player at 5/6p within 0.5x..1.5x of the 3p..4p range
 *  - every seat's win rate within 1/n +- 7 points (about 3 standard errors at n=300)
 */
describe('5-6 player balance (160 tiles) vs 3-4 players (106 tiles)', () => {
  const GAMES = 300;
  const rows: Record<string, SimSummary> = {};
  const get = (p: number) => (rows[p] ??= simulate({ players: p, games: GAMES, seedBase: 'balance-test' }));

  for (const p of [5, 6]) {
    it(`${p} players on 160 tiles stays within tolerance`, () => {
      const ref = [get(3), get(4)];
      const r = get(p);
      expect(r.tiles).toBe(160);
      expect(r.abortedShare).toBe(0);
      expect(r.stalemateShare).toBeLessThanOrEqual(Math.max(...ref.map((x) => x.stalemateShare)) + 0.05);
      expect(r.neverMeldedShare).toBeLessThanOrEqual(Math.max(...ref.map((x) => x.neverMeldedShare)) + 0.05);
      const lo = Math.min(...ref.map((x) => x.avgTurnsPerPlayer)) * 0.5;
      const hi = Math.max(...ref.map((x) => x.avgTurnsPerPlayer)) * 1.5;
      expect(r.avgTurnsPerPlayer).toBeGreaterThanOrEqual(lo);
      expect(r.avgTurnsPerPlayer).toBeLessThanOrEqual(hi);
      for (const rate of r.winRateBySeat) expect(Math.abs(rate - 1 / p)).toBeLessThanOrEqual(0.07);
    });
  }

  it('control: 6 players on 106 tiles is clearly worse (why the 160-tile set exists)', () => {
    const control = simulate({ players: 6, games: GAMES, seedBase: 'balance-test', rules: smallSetRules() });
    expect(control.tiles).toBe(106);
    expect(control.stalemateShare).toBeGreaterThan(get(6).stalemateShare + 0.2);
    expect(control.neverMeldedShare).toBeGreaterThan(get(6).neverMeldedShare);
  });
});
