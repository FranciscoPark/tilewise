import { describe, expect, it } from 'vitest';
import {
  type GameState,
  type TileId,
  HARD_PROFILE,
  STANDARD_RULES,
  arrangeTable,
  botActions,
  checkTurn,
  createGame,
  deal16Rules,
  isTableValid,
  planBotTurn,
  planHardLevelTurn,
  planHardTurn,
  planHint,
  playBotGame,
  reducer,
  solveCover,
  tileSetSize,
  tilesInPlay,
} from '../index.ts';

/* Batch D: Hard bot, the 16-tile deal for 5-6 players, chess clock. */

const t = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;
const rules = STANDARD_RULES;

function setup(opts: { racks: TileId[][]; table?: TileId[][]; melded?: boolean[]; level?: 'normal' | 'hard' }): GameState {
  const g = createGame({ seed: 1, firstSeat: 0, players: opts.racks.map((_, i) => ({ name: `P${i + 1}`, isBot: true, level: opts.level ?? 'hard' })) });
  const players = g.players.map((p, i) => ({ ...p, rack: opts.racks[i], hasMelded: opts.melded?.[i] ?? false }));
  const { table, pos } = arrangeTable(opts.table ?? [], { table: [], pos: [] });
  return { ...g, players, table, tablePos: pos, pool: [t('plum', 13, 3)], working: { table: table.map((s) => [...s]), rack: [...players[0].rack], pos: pos.map((p) => ({ ...p })) } };
}
const played = (s: GameState, plan: { rack: TileId[] } | null) => (plan ? s.players[s.current].rack.length - plan.rack.length : 0);

describe('Hard bot: table rearrangement', () => {
  it('splits a run and recombines with a group (Easy cannot)', () => {
    // Table: teal 3-4-5-6-7 and a group of 9s. Rack: coral 5, amber 5 -> teal 3-4 + ... needs a split: 5-5-5 group.
    const s = setup({
      racks: [[t('coral', 5), t('amber', 5), t('plum', 12)], [t('amber', 2)]],
      table: [
        [t('teal', 2), t('teal', 3), t('teal', 4), t('teal', 5), t('teal', 6), t('teal', 7), t('teal', 8)],
        [t('teal', 9), t('coral', 9), t('amber', 9)],
      ],
      melded: [true, true],
    });
    const easy = planBotTurn(s);
    const hard = planHardTurn(s);
    expect(hard).not.toBeNull();
    expect(checkTurn(s, hard!).ok).toBe(true);
    expect(played(s, hard)).toBeGreaterThanOrEqual(2);
    expect(played(s, hard)).toBeGreaterThan(played(s, easy));
  });

  it('at its level it overlooks a rework on some turns; the hint never does', () => {
    const s = setup({
      racks: [[t('coral', 5), t('amber', 5), t('plum', 12)], [t('amber', 2)]],
      table: [
        [t('teal', 2), t('teal', 3), t('teal', 4), t('teal', 5), t('teal', 6), t('teal', 7), t('teal', 8)],
        [t('teal', 9), t('coral', 9), t('amber', 9)],
      ],
      melded: [true, true],
    });
    expect(played(s, planHardLevelTurn(s, { ...HARD_PROFILE, miss: 0 }))).toBeGreaterThanOrEqual(2);
    // Not looking for a rework, it sees no play here (nor does Normal) and draws.
    expect(planHardLevelTurn(s, { ...HARD_PROFILE, miss: 1 })).toBeNull();
    const hint = planHint(s, 0);
    expect(hint.kind).toBe('play');
  });

    it('frees a joker from the table and reuses it', () => {
    // Table run teal 4-J-6; rack teal 5 + coral 11 + amber 11 -> teal 4-5-6 and J with the 11s.
    const s = setup({
      racks: [[t('teal', 5), t('coral', 11), t('amber', 11)], [t('amber', 2)]],
      table: [[t('teal', 4), 'J.1', t('teal', 6)]],
      melded: [true, true],
    });
    const hard = planHardTurn(s)!;
    expect(checkTurn(s, hard).ok).toBe(true);
    expect(hard.rack).toEqual([]);
  });

  it('keeps its own joker when it only buys one tile, but spends it to go out', () => {
    // The joker could bring out only coral 1 (with amber 1 borrowed from the run): Hard keeps it.
    const keep = setup({ racks: [[t('coral', 1), 'J.1', t('plum', 6), t('teal', 13)], [t('amber', 2), t('amber', 5), t('amber', 9), t('amber', 11), t('amber', 12), t('coral', 12)]], table: [[t('amber', 1), t('amber', 2), t('amber', 3), t('amber', 4)]], melded: [true, true] });
    const k = planHardTurn(keep);
    expect(k === null || k.rack.includes('J.1')).toBe(true);
    const out = setup({ racks: [[t('teal', 9), t('teal', 10), 'J.1'], [t('amber', 2)]], melded: [true, true] });
    const o = planHardTurn(out)!;
    expect(o.rack).toEqual([]);
  });

  it('opens with as many tiles as it can while reaching 30', () => {
    const s = setup({ racks: [[t('teal', 10), t('teal', 11), t('teal', 12), t('coral', 1), t('coral', 2), t('coral', 3), t('plum', 7)], [t('amber', 2)]] });
    const hard = planHardTurn(s)!;
    expect(checkTurn(s, hard).ok).toBe(true);
    expect(played(s, hard)).toBe(6);
  });

  it('exact cover solver: uses every table tile, maximises rack tiles', () => {
    const r = solveCover([t('teal', 1), t('teal', 2), t('teal', 3), t('teal', 4)], [t('teal', 5), t('coral', 4), t('amber', 4)], rules, { jokerValue: -0.8, nodes: 10000, deadline: Date.now() + 1000 })!;
    // Best: 1-2-3 + a group of 4s (two rack tiles); 1-2-3-4-5 would place only one.
    expect(r.used.sort()).toEqual([t('amber', 4), t('coral', 4)].sort());
    expect(r.sets.every((x) => x.length >= 3)).toBe(true);
    expect(r.sets.flat()).toHaveLength(6);
  });

  it('is always legal and bounded in time over many seeded games (mixed Normal/Hard tables)', () => {
    let maxMs = 0;
    let turns = 0;
    for (let g = 0; g < 24; g++) {
      const players = 2 + (g % 5);
      const levels = Array.from({ length: players }, (_, i) => (i % 2 === g % 2 ? 'hard' : 'normal') as 'hard' | 'normal');
      const r = playBotGame({ players, seed: `hard-legal-${g}`, levels, checkEveryTurn: true });
      expect(['out', 'blocked']).toContain(r.stats.reason);
      expect(isTableValid(r.final.table, rules)).toBe(true);
      expect(tilesInPlay(r.final)).toBe(tileSetSize(rules, players));
      maxMs = Math.max(maxMs, r.stats.maxBotMs);
      turns += r.final.turn;
    }
    expect(turns).toBeGreaterThan(500);
    // Well under a second per turn (CI machines vary; the budget is ~250 ms).
    expect(maxMs).toBeLessThan(800);
  });

  it('beats Normal (the original bot) head to head, but not nearly every game', () => {
    let hardWins = 0;
    const games = 100;
    for (let g = 0; g < games; g++) {
      // Two players, alternate who moves first.
      const levels = (g % 2 === 0 ? ['hard', 'normal'] : ['normal', 'hard']) as ('hard' | 'normal')[];
      const r = playBotGame({ players: 2, seed: `h2h-test-${g}`, levels });
      if (levels[r.stats.winner] === 'hard') hardWins++;
    }
    expect(hardWins / games).toBeGreaterThan(0.6);
    expect(hardWins / games).toBeLessThanOrEqual(0.85);
  }, 120000);
});

describe('deal-16 rule set', () => {
  it('deals 16 tiles at 5 and 6 players and keeps 14 below that', () => {
    const r16 = deal16Rules(rules);
    expect(r16.id).not.toBe(rules.id);
    for (const n of [2, 3, 4, 5, 6]) {
      const g = createGame({ seed: `d16-${n}`, rules: r16, players: Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isBot: true })) });
      const hand = n >= 5 ? 16 : 14;
      expect(g.players.every((p) => p.rack.length === hand)).toBe(true);
      expect(g.pool.length).toBe(tileSetSize(rules, n) - hand * n);
    }
    // The default stays 14.
    const std = createGame({ seed: 'd14', players: Array.from({ length: 6 }, (_, i) => ({ name: `P${i}`, isBot: true })) });
    expect(std.players[0].rack).toHaveLength(14);
  });
  it('plays legal games with it', () => {
    for (let g = 0; g < 4; g++) {
      const r = playBotGame({ players: 5 + (g % 2), seed: `d16-play-${g}`, rules: deal16Rules(rules), checkEveryTurn: true });
      expect(['out', 'blocked']).toContain(r.stats.reason);
    }
  });
});

describe('chess clock', () => {
  const clocked = () =>
    createGame({ seed: 'clock', firstSeat: 0, clock: { bankSec: 60, incrementSec: 5 }, players: [{ name: 'A', isBot: false }, { name: 'B', isBot: false }] });
  it('each player starts with the full bank', () => {
    const g = clocked();
    expect(g.clock).toEqual({ bankMs: [60000, 60000], incrementMs: 5000 });
  });
  it('time used comes off the mover’s bank and the increment is added', () => {
    const g = clocked();
    const a = reducer(g, { type: 'draw', elapsedMs: 12000 });
    expect(a.clock!.bankMs).toEqual([60000 - 12000 + 5000, 60000]);
    const b = reducer(a, { type: 'draw', elapsedMs: 70000 });
    expect(b.clock!.bankMs[1]).toBe(5000); // emptied, then the increment
  });
  it('a turn on an empty bank is a timeout: draw and pass', () => {
    let g = clocked();
    g = { ...g, clock: { ...g.clock!, bankMs: [3000, 60000] } };
    const rack = g.players[0].rack.length;
    const after = reducer(g, { type: 'timeout', elapsedMs: 3000 });
    expect(after.current).toBe(1);
    expect(after.players[0].rack).toHaveLength(rack + 1);
    expect(after.log[after.log.length - 1].kind).toBe('timeout');
    expect(after.clock!.bankMs[0]).toBe(5000);
  });
  it('no clock: banks stay null and elapsed time is ignored', () => {
    const g = createGame({ seed: 'noclock', players: [{ name: 'A', isBot: false }, { name: 'B', isBot: false }] });
    expect(g.clock ?? null).toBeNull();
    expect(reducer(g, { type: 'draw', elapsedMs: 5000 }).clock ?? null).toBeNull();
  });
  it('bots use their level from the player setup', () => {
    const s = setup({ racks: [[t('coral', 5), t('amber', 5), t('plum', 12)], [t('amber', 2)]], table: [[t('teal', 2), t('teal', 3), t('teal', 4), t('teal', 5), t('teal', 6), t('teal', 7), t('teal', 8)]], melded: [true, true], level: 'normal' });
    expect(s.players[0].level).toBe('normal');
    const acts = botActions(s);
    expect(acts.length).toBeGreaterThan(0);
  });
});
