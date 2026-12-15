import { describe, expect, it } from 'vitest';
import {
  type GameState,
  type HintStep,
  type TileId,
  arrangeTable,
  botActions,
  checkTurn,
  createGame,
  hintPlan,
  hintState,
  hintTarget,
  planHint,
  planSteps,
  reachesTarget,
  reducer,
  sketchIssue,
  stepIndexFor,
} from '../index.ts';

const t = (color: string, n: number, copy = 1) => `${color}.${n}.${copy}`;

function setup(opts: { rack: TileId[]; table?: TileId[][]; melded?: boolean }): GameState {
  const g = createGame({ seed: 1, firstSeat: 0, players: [{ name: 'P1', isBot: false }, { name: 'P2', isBot: true }] });
  const players = g.players.map((p, i) => ({ ...p, rack: i === 0 ? opts.rack : [t('amber', 2, 2)], hasMelded: i === 0 ? (opts.melded ?? true) : true }));
  const { table, pos } = arrangeTable(opts.table ?? [], { table: [], pos: [] });
  return { ...g, players, table, tablePos: pos, pool: [t('plum', 13, 2)], working: { table: table.map((s) => [...s]), rack: [...opts.rack], pos: pos.map((p) => ({ ...p })) } };
}

/**
 * Replays steps through the real reducer from `state`: every step must be
 * accepted, land exactly on its recorded `after`, and the last one must be the
 * target, which End turn accepts. Returns the number of times a tile went back
 * to a set it had already left (should be none).
 */
function replay(state: GameState, steps: HintStep[], target: TileId[][]) {
  let s = state;
  const been = new Map<TileId, Set<string>>();
  let backtracks = 0;
  const home = (w: GameState['working'], tile: TileId) => {
    const set = w.table.find((x) => x.includes(tile));
    return set ? [...set].filter((x) => x !== tile).sort().join(',') : 'rack';
  };
  for (const tile of [...state.working.rack, ...state.working.table.flat()]) been.set(tile, new Set([home(state.working, tile)]));
  for (const step of steps) {
    expect(s.working).toEqual(step.before);
    const next = reducer(s, step.action);
    expect(next.error).toBeNull();
    expect(next.working).toEqual(step.after);
    // A legal mid-turn position: the same tiles, a valid layout, nothing back from the table, start sets untouched before the meld.
    expect(sketchIssue(state, step.after)).toBeNull();
    for (const tile of step.tiles) {
      const h = home(next.working, tile);
      // Going back to the rack, or to the exact neighbours it had before, is a step undone.
      if (been.get(tile)!.has(h) && h !== '') backtracks++;
      been.get(tile)!.add(h);
    }
    s = next;
  }
  expect(reachesTarget(s.working, target)).toBe(true);
  expect(checkTurn(s).ok).toBe(true);
  const end = reducer(s, { type: 'endTurn' });
  expect(end.error).toBeNull();
  return backtracks;
}

describe('hint steps: the classic ideas', () => {
  it('extend: one step, rack tile to the end of a run', () => {
    const s = setup({ rack: [t('coral', 7), t('teal', 1)], table: [[t('coral', 4), t('coral', 5), t('coral', 6)]] });
    const target = [[t('coral', 4), t('coral', 5), t('coral', 6), t('coral', 7)]];
    const steps = planSteps(s, target);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ technique: 'extend', tiles: [t('coral', 7)], from: { kind: 'rack' }, to: { kind: 'set', set: target[0].slice(0, 3) } });
    expect(steps[0].result).toEqual(target[0]);
    replay(s, steps, target);
  });

  it('split and rebuild: take 6-7 off 3..7, then add the 8', () => {
    const run = [3, 4, 5, 6, 7].map((n) => t('teal', n));
    const s = setup({ rack: [t('teal', 8), t('coral', 1)], table: [run] });
    const target = [run.slice(0, 3), [t('teal', 6), t('teal', 7), t('teal', 8)]];
    const steps = planSteps(s, target);
    expect(steps.map((x) => x.technique)).toEqual(['split', 'extend']);
    expect(steps[0]).toMatchObject({ tiles: [t('teal', 6), t('teal', 7)], from: { kind: 'set', set: run }, to: { kind: 'new' }, rest: [run.slice(0, 3)] });
    expect(steps[1]).toMatchObject({ tiles: [t('teal', 8)], to: { kind: 'set', set: [t('teal', 6), t('teal', 7)] } });
    expect(replay(s, steps, target)).toBe(0);
  });

  it('joker swap: the 5 replaces the joker, which then completes another set', () => {
    const s = setup({ rack: [t('coral', 5), t('teal', 9), t('teal', 10)], table: [[t('coral', 4), 'J.1', t('coral', 6)]] });
    const target = [[t('coral', 4), t('coral', 5), t('coral', 6)], [t('teal', 9), t('teal', 10), 'J.1']];
    const steps = planSteps(s, target);
    expect(steps.map((x) => x.technique)).toEqual(['replace-joker', 'new-set', 'free-joker']);
    expect(steps[2]).toMatchObject({ tiles: ['J.1'], to: { kind: 'set', set: [t('teal', 9), t('teal', 10)] } });
    expect(replay(s, steps, target)).toBe(0);
  });

  it('borrow from a group of four', () => {
    const group = ['coral', 'teal', 'amber', 'plum'].map((c) => t(c, 9));
    const s = setup({ rack: [t('coral', 10), t('coral', 11)], table: [group] });
    const target = [group.slice(1), [t('coral', 9), t('coral', 10), t('coral', 11)]];
    const steps = planSteps(s, target);
    expect(steps.map((x) => x.technique)).toEqual(['new-set', 'borrow']);
    expect(steps[1]).toMatchObject({ tiles: [t('coral', 9)], from: { kind: 'set', set: group } });
    expect(replay(s, steps, target)).toBe(0);
  });

  it('opening meld: one step per new set, from the rack only', () => {
    const rack = [t('teal', 10), t('teal', 11), t('teal', 12), t('coral', 8), t('amber', 8), t('plum', 8), t('coral', 1)];
    const s = setup({ rack, melded: false, table: [[t('amber', 1), t('amber', 2), t('amber', 3)]] });
    const hint = planHint(s);
    const plan = hintPlan(hintState(s, 0), hint);
    expect(plan.kind).toBe('play');
    if (plan.kind !== 'play') return;
    expect(plan.steps.every((x) => x.from.kind === 'rack' && x.to.kind === 'new' && x.technique === 'new-set')).toBe(true);
    expect(plan.meld).toEqual({ points: 57, need: 30 });
    replay(s, plan.steps, plan.target);
  });

  it('starts from the table as it is now and can send a stray tile back to the rack', () => {
    const s = setup({ rack: [t('coral', 7), t('teal', 1)], table: [[t('coral', 4), t('coral', 5), t('coral', 6)]] });
    const strayed = reducer(s, { type: 'move', tile: t('teal', 1), to: { zone: 'new' } });
    const target = [[t('coral', 4), t('coral', 5), t('coral', 6), t('coral', 7)]];
    const steps = planSteps(s, target, strayed.working);
    expect(steps.map((x) => x.technique).sort()).toEqual(['back-to-rack', 'extend']);
    replay(strayed, steps, target);
  });

  it('knows which step the table is at, and when it is somewhere else', () => {
    const run = [3, 4, 5, 6, 7].map((n) => t('teal', n));
    const s = setup({ rack: [t('teal', 8), t('coral', 1)], table: [run] });
    const target = [run.slice(0, 3), [t('teal', 6), t('teal', 7), t('teal', 8)]];
    const steps = planSteps(s, target);
    expect(stepIndexFor(steps, s.working, target)).toBe(0);
    expect(stepIndexFor(steps, steps[0].after, target)).toBe(1);
    expect(stepIndexFor(steps, steps[1].after, target)).toBe(2);
    const other = reducer(s, { type: 'move', tile: t('coral', 1), to: { zone: 'new' } });
    expect(stepIndexFor(steps, other.working, target)).toBe(-1);
  });

  it('draw and pass are a single step with no tiles', () => {
    const s = setup({ rack: [t('teal', 1), t('coral', 5)], melded: false });
    expect(hintPlan(s, { kind: 'draw' })).toEqual({ kind: 'draw' });
    expect(hintPlan(s, { kind: 'pass' })).toEqual({ kind: 'pass' });
  });
});

/** Mid-game positions from seeded computer games: every hint found there, replayed step by step. */
describe('hint steps: seeded games', () => {
  it('every step replays through the reducer and ends on a table End turn accepts', { timeout: 120_000 }, () => {
    let plans = 0;
    let rework = 0;
    let jokers = 0;
    let steps = 0;
    let fallbacks = 0;
    let backtracks = 0;
    let longest = 0;
    let totalMoved = 0;
    let twice = 0;
    for (let seed = 1; seed <= 40; seed++) {
      let s = createGame({ seed: `steps-${seed}`, players: [2, 3, 4].slice(0, 1 + (seed % 3)).concat([1]).map((_, i) => ({ name: `P${i}`, isBot: true, level: (['normal', 'hard'] as const)[seed % 2] })) });
      for (let turn = 0; turn < 60 && s.phase === 'playing'; turn++) {
        // Ask for a hint every few turns, as the player whose turn it is.
        if (turn % 3 === seed % 3) {
          const view = hintState(s, s.current);
          const hint = planHint(s, s.current, 40);
          const plan = hintPlan(view, hint);
          if (plan.kind === 'play') {
            plans++;
            const target = hintTarget(view, hint.kind === 'play' ? hint.move : { tiles: [], sets: [], from: [] });
            expect(reachesTarget({ table: plan.target }, target)).toBe(true);
            backtracks += replay(view, plan.steps, plan.target);
            steps += plan.steps.length;
            longest = Math.max(longest, plan.steps.length);
            if (plan.steps.some((x) => x.from.kind === 'set')) rework++;
            if (plan.steps.some((x) => x.tiles.some((id) => id.startsWith('J.')) && x.from.kind === 'set')) jokers++;
            const stats: { fallback?: boolean } = {};
            planSteps(view, plan.target, view.working, stats);
            if (stats.fallback) fallbacks++;
            // Never more steps than tiles that end up somewhere new (each step moves at least one).
            const moved = new Set(plan.steps.flatMap((x) => x.tiles));
            // Near-minimal: each step moves at least one tile somewhere new, and a tile moves twice only rarely.
            expect(plan.steps.length).toBeLessThanOrEqual(moved.size + 2);
            totalMoved += moved.size;
            twice += plan.steps.length - moved.size > 0 ? plan.steps.length - moved.size : 0;
          }
        }
        s = botActions(s).reduce(reducer, s);
      }
    }
    // Enough coverage to mean something: rework and joker moves both happen.
    expect(plans).toBeGreaterThan(80);
    expect(rework).toBeGreaterThan(10);
    expect(backtracks).toBe(0);
    expect(fallbacks).toBeLessThanOrEqual(plans / 50);
    expect(steps).toBeLessThanOrEqual(Math.ceil(totalMoved * 1.05));
    process.stdout.write(`hint steps: ${plans} hints, ${rework} with table rework, ${jokers} moving a table joker, ${steps} steps for ${totalMoved} tiles moved (extra ${twice}, longest ${longest}), ${fallbacks} used the plain fallback\n`);
  });
});
