import { describe, expect, it } from 'vitest';
import {
  BOT_LEVELS,
  type BotLevel,
  type GameState,
  INSTANT_THINK_CLOCK,
  STANDARD_RULES,
  SUBSTITUTE_LEVEL,
  THINK_MAX_MS,
  THINK_MIN_MS,
  THINK_TIMER_MARGIN_MS,
  FULL_SEARCH,
  HARD_PROFILE,
  WEAK_PROFILES,
  bestPacking,
  botActions,
  createGame,
  headToHead,
  isBotLevel,
  isTableValid,
  levelVsField,
  migrateLegacyLevel,
  planTurn,
  planWeakTurn,
  playBotGame,
  reducer,
  simulate,
  thinkTimeMs,
  tileSetSize,
  tilesInPlay,
} from '../index.ts';

const rules = STANDARD_RULES;

/** Drive a seeded game turn by turn, calling `inspect` with the state before each computer turn and the plan it made. */
function walk(players: number, seed: string, levels: BotLevel[], inspect: (before: GameState, plan: ReturnType<typeof planTurn>) => void) {
  let s = createGame({ seed, firstSeat: 0, players: levels.slice(0, players).map((level, i) => ({ name: `B${i}`, isBot: true, level })) });
  let guard = 0;
  while (s.phase === 'playing' && guard++ < 3000) {
    const plan = planTurn(s);
    inspect(s, plan);
    s = plan ? reducer(reducer(s, { type: 'setWorking', working: plan }), { type: 'endTurn' }) : reducer(s, { type: 'draw' });
  }
  return s;
}

describe('computer levels', () => {
  it('has four levels, weakest first, and maps the old stored levels', () => {
    expect(BOT_LEVELS).toEqual(['beginner', 'easy', 'normal', 'hard']);
    expect(BOT_LEVELS.every(isBotLevel)).toBe(true);
    expect(isBotLevel('expert')).toBe(false);
    // Before the four levels 'easy' was the original bot, which is 'normal' now.
    expect(migrateLegacyLevel('easy')).toBe('normal');
    expect(migrateLegacyLevel('hard')).toBe('hard');
    expect(migrateLegacyLevel(undefined)).toBe('normal');
    expect(migrateLegacyLevel('nonsense')).toBe('normal');
    expect(SUBSTITUTE_LEVEL).toBe('easy');
  });

  for (const level of ['beginner', 'easy'] as const) {
    it(`${level}: always legal over many seeded games at 2-6 players, and every game finishes`, () => {
      for (let g = 0; g < 15; g++) {
        const players = 2 + (g % 5);
        // The weak level plays every other seat against Normal bots, so both kinds of table occur.
        const levels = Array.from({ length: players }, (_, i) => (i % 2 === 0 ? level : 'normal') as BotLevel);
        const r = playBotGame({ players, seed: `weak-legal-${level}-${g}`, levels, checkEveryTurn: true });
        expect(['out', 'blocked']).toContain(r.stats.reason);
        expect(isTableValid(r.final.table, rules)).toBe(true);
        expect(tilesInPlay(r.final)).toBe(tileSetSize(rules, players));
      }
    });
  }

  it('all four levels together: legal every turn and finished', () => {
    for (let g = 0; g < 6; g++) {
      const r = playBotGame({ players: 4, seed: `mixed-${g}`, levels: [...BOT_LEVELS], checkEveryTurn: true });
      expect(['out', 'blocked']).toContain(r.stats.reason);
    }
  });

  it('weak levels replay exactly from the seed', () => {
    const strip = ({ maxBotMs: _m, botMs: _b, ...rest }: ReturnType<typeof playBotGame>['stats']) => rest;
    for (const level of ['beginner', 'easy'] as const) {
      const a = playBotGame({ players: 4, seed: `repeat-${level}`, level });
      const b = playBotGame({ players: 4, seed: `repeat-${level}`, level });
      expect(strip(a.stats)).toEqual(strip(b.stats));
      expect(a.final.table).toEqual(b.final.table);
    }
  });

  it('beginner only lays complete sets from its rack: table sets are never touched, at most one new set a turn while the pool lasts', () => {
    let turns = 0;
    walk(4, 'beginner-shape', ['beginner', 'normal', 'beginner', 'normal'], (s, plan) => {
      if (s.players[s.current].level !== 'beginner' || !plan || s.pool.length === 0) return;
      turns++;
      // Every committed set is still there, unchanged, at the front.
      expect(plan.table.slice(0, s.table.length)).toEqual(s.table);
      const added = plan.table.length - s.table.length;
      if (s.players[s.current].hasMelded) expect(added).toBeLessThanOrEqual(WEAK_PROFILES.beginner.maxSets);
    });
    expect(turns).toBeGreaterThan(3);
  });

  it('easy never splits or recombines: each table set stays and grows by at most its add-on allowance', () => {
    let turns = 0;
    walk(4, 'easy-shape', ['easy', 'normal', 'easy', 'normal'], (s, plan) => {
      // In its endgame (pool nearly empty) it plays like Normal, which may split runs.
      if (s.players[s.current].level !== 'easy' || !plan || s.pool.length <= WEAK_PROFILES.easy.endgamePool) return;
      turns++;
      const before = s.table;
      // Old sets keep their place and order; any change is tiles added to them.
      let grown = 0;
      for (let i = 0; i < before.length; i++) {
        for (const t of before[i]) expect(plan.table[i]).toContain(t);
        grown += plan.table[i].length - before[i].length;
      }
      const maxAdd = WEAK_PROFILES.easy.maxAddOns + (WEAK_PROFILES.easy.jokerDump ? 1 : 0);
      expect(grown).toBeLessThanOrEqual(maxAdd);
      if (s.players[s.current].hasMelded) expect(plan.table.length - before.length).toBeLessThanOrEqual(WEAK_PROFILES.easy.maxSets);
    });
    expect(turns).toBeGreaterThan(3);
  });

  it('with the pool empty a weak bot stops missing and holding back (no stalling)', () => {
    let checked = 0;
    for (let g = 0; g < 12; g++) {
      walk(4, `urgent-${g}`, ['beginner', 'easy', 'normal', 'normal'], (s, plan) => {
        const level = s.players[s.current].level;
        if (s.pool.length > 0 || (level !== 'beginner' && level !== 'easy')) return;
        // No more misses or holding back: whenever it holds a set it can lay down, it plays.
        const p = s.players[s.current];
        const sets = bestPacking(p.rack, rules, (tiles, points) => tiles * 1000 + points);
        const pts = sets.reduce((x, c) => x + c.points, 0);
        if (sets.length > 0 && (p.hasMelded || pts >= rules.initialMeldPoints)) {
          checked++;
          expect(plan).not.toBeNull();
        }
      });
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('an online client (no pool in its state) passes the pool count in', () => {
    const s = createGame({ seed: 'client-pool', firstSeat: 0, players: [{ name: 'A', isBot: true, level: 'easy' }, { name: 'B', isBot: true }] });
    const blind = { ...s, pool: [] };
    // Same decision as with the real pool once the count is given.
    expect(planWeakTurn(blind, WEAK_PROFILES.easy, { poolCount: s.pool.length })).toEqual(planWeakTurn(s, WEAK_PROFILES.easy));
  });

  it('botActions plays the seat level unless a substitute level overrides it', () => {
    let s = createGame({ seed: 'override', firstSeat: 0, players: [{ name: 'A', isBot: false, level: 'hard' }, { name: 'B', isBot: true }] });
    // Find a turn where the levels disagree, so the override is visible.
    for (let i = 0; i < 200 && s.phase === 'playing'; i++) {
      const asSeat = botActions(s);
      const asEasy = botActions(s, 'easy');
      expect(asSeat).toEqual(botActions(s, 'hard'));
      if (s.current === 0 && JSON.stringify(asSeat) !== JSON.stringify(asEasy)) return;
      s = asSeat.reduce(reducer, s);
    }
    throw new Error('hard and easy never disagreed');
  });

  it('seeded mini-tournament ranks the levels: beginner < easy < normal < hard (one seat vs three Normal bots)', () => {
    const rate = (level: BotLevel, games: number) => levelVsField({ players: 4, level, field: 'normal', games, seedBase: 'order-test' }).winRate;
    const beginner = rate('beginner', 150);
    const easy = rate('easy', 150);
    const normal = rate('normal', 150);
    const hard = rate('hard', 100);
    expect(beginner).toBeLessThan(easy);
    expect(easy).toBeLessThan(normal);
    expect(normal).toBeLessThan(hard);
    // Roughly on target (fair share is 25%).
    expect(beginner).toBeLessThanOrEqual(0.12);
    expect(easy).toBeGreaterThanOrEqual(0.08);
    expect(easy).toBeLessThanOrEqual(0.22);
    // Hard is clearly the strongest, but no longer wins nearly every game (it took 9 in 10 with the full search).
    expect(hard).toBeGreaterThanOrEqual(0.45);
    expect(hard).toBeLessThanOrEqual(0.75);
  }, 300000);

  it('the ladder at 2 players: each level beats the one below it, Hard beats Normal at most about 4 games in 5', () => {
    const beats = (strong: BotLevel, weak: BotLevel, games: number) => headToHead({ players: 2, hardSeats: 1, games, seedBase: 'ladder-test', strong, weak }).hardWinRate;
    // Seeded, so the numbers are fixed; the ranges leave room for small changes elsewhere in the engine.
    const easyOverBeginner = beats('easy', 'beginner', 200);
    const normalOverEasy = beats('normal', 'easy', 400);
    const hardOverNormal = beats('hard', 'normal', 150);
    expect(easyOverBeginner).toBeGreaterThanOrEqual(0.58);
    expect(easyOverBeginner).toBeLessThanOrEqual(0.8);
    expect(normalOverEasy).toBeGreaterThanOrEqual(0.52);
    expect(normalOverEasy).toBeLessThanOrEqual(0.75);
    expect(hardOverNormal).toBeGreaterThanOrEqual(0.6);
    expect(hardOverNormal).toBeLessThanOrEqual(0.85);
  }, 300000);

  it('Easy keeps the game moving: most turns are plays, few games end blocked, and moving first is no big edge', () => {
    // Every seat Easy. Before the pace tuning: 76% draws and 48% blocked at 2 players, 72% and 30% at 4, first seat 60%.
    const two = simulate({ players: 2, games: 300, seedBase: 'pace-test', level: 'easy' });
    const four = simulate({ players: 4, games: 200, seedBase: 'pace-test', level: 'easy' });
    expect(two.drawShare).toBeLessThanOrEqual(0.63);
    expect(four.drawShare).toBeLessThanOrEqual(0.58);
    expect(two.stalemateShare).toBeLessThanOrEqual(0.22);
    expect(four.stalemateShare).toBeLessThanOrEqual(0.22);
    expect(two.winRateBySeat[0]).toBeGreaterThanOrEqual(0.42);
    expect(two.winRateBySeat[0]).toBeLessThanOrEqual(0.58);
    // The longest stretch with nobody playing, on average, is well under three full rounds at 4 players.
    expect(four.avgLongestDrawStreak).toBeLessThan(12);
  }, 300000);

  it('Hard searches less than the full search and sometimes skips the rework, and replays exactly from the seed', () => {
    expect(HARD_PROFILE.search.reworkSets).toBeLessThan(FULL_SEARCH.reworkSets);
    expect(HARD_PROFILE.miss).toBeGreaterThan(0);
    expect(HARD_PROFILE.miss).toBeLessThan(0.5);
    // Seeded: whether a turn skips the rework depends only on the game's key, the turn and the seat.
    const a = playBotGame({ players: 3, seed: 'hard-repeat', level: 'hard' });
    const b = playBotGame({ players: 3, seed: 'hard-repeat', level: 'hard' });
    expect(a.final.table).toEqual(b.final.table);
    expect(a.stats.winner).toBe(b.stats.winner);
  });
});

describe('think time', () => {
  const game = (limitSec = 0) => createGame({ seed: 'think', firstSeat: 0, turnTimeLimit: limitSec, players: [{ name: 'A', isBot: true, level: 'easy' }, { name: 'B', isBot: true }] });

  it('is about 1-3 s, varies from turn to turn, and is seeded', () => {
    let s = game();
    const seen = new Set<number>();
    for (let i = 0; i < 60 && s.phase === 'playing'; i++) {
      const actions = botActions(s);
      const ms = thinkTimeMs(s, actions);
      expect(ms).toBeGreaterThanOrEqual(THINK_MIN_MS);
      expect(ms).toBeLessThanOrEqual(THINK_MAX_MS);
      expect(thinkTimeMs(s, actions)).toBe(ms);
      seen.add(ms);
      s = actions.reduce(reducer, s);
    }
    expect(seen.size).toBeGreaterThan(20);
  });

  it('takes a little longer for bigger moves', () => {
    const s = game();
    const draw = [{ type: 'draw' as const }];
    const big = [{ type: 'setWorking' as const, working: { table: [], rack: s.players[0].rack.slice(0, 4) } }, { type: 'endTurn' as const }];
    expect(thinkTimeMs(s, big)).toBeGreaterThan(thinkTimeMs(s, draw));
  });

  it('never runs past the turn timer', () => {
    const s = game();
    for (const limit of [3000, 5000, 10000, 30000]) {
      const ms = thinkTimeMs(s, botActions(s), limit);
      expect(ms).toBeLessThanOrEqual(Math.max(0, limit - THINK_TIMER_MARGIN_MS));
      expect(ms).toBeLessThanOrEqual(limit / 2);
    }
    expect(thinkTimeMs(s, botActions(s), 1)).toBe(0);
  });

  it('the test clock skips it', () => {
    const s = game();
    expect(INSTANT_THINK_CLOCK.delay(thinkTimeMs(s, botActions(s)))).toBe(0);
  });
});
