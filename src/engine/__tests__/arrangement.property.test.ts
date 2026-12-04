/*
 * Property test for every path that rearranges the shared table: arrangeTable
 * (placeWorking for computer players and Auto), setWorking with explicit
 * positions, and End turn with and without compaction.
 *
 * Sets are horizontal runs on a shared grid, so any path that leaves two sets
 * touching silently merges them, and a path that re-flows sets into other rows
 * changes what the players see next to what. At every such transition we check:
 *   - the multiset of sets (as tile-id sequences) is unchanged;
 *   - the layout is valid (no overlap, no two sets touching, inside the grid);
 *   - End turn with compaction changes spacing only: every set keeps its row
 *     (rows may close up, never reorder), its left-to-right order in the row,
 *     its tiles and their order; a table that already fits is left untouched.
 */
import { describe, expect, it } from 'vitest';
import {
  type BotLevel,
  type GameState,
  type RuleSet,
  type TableLayout,
  type WorkingInput,
  GRID_COLS,
  STANDARD_RULES,
  analyzeSet,
  createGame,
  layoutFits,
  layoutIssue,
  planHardTurn,
  planTurn,
  reducer,
  smallSetRules,
} from '../index.ts';
import { expectSpacingOnly, expectValid, humanLayout, rng, seqKeys } from './arrangeProps.ts';

const layoutOf = (s: GameState): TableLayout => ({ table: s.table, pos: s.tablePos });
const workingLayout = (s: GameState): TableLayout => ({ table: s.working.table, pos: s.working.pos });

/** Commit the current working table and check the transition. */
function commit(s: GameState, compact: boolean, what: string): GameState {
  const ordered = s.working.table.map((x) => analyzeSet(x, s.rules).ordered ?? x);
  const before: TableLayout = { table: ordered, pos: s.working.pos.map((p) => ({ ...p })) };
  const next = reducer(s, { type: 'endTurn', compact });
  if (next.error) throw new Error(`${what}: legal plan rejected: ${next.error}`);
  const after = layoutOf(next);
  if (compact) expectSpacingOnly(before, after, what);
  else {
    expectValid(after, what);
    expect(after).toEqual(before);
  }
  return next;
}

/** setWorking (arrangeTable around the previous layout when no positions are given) keeps every set intact. */
function stage(s: GameState, working: WorkingInput, what: string): GameState {
  const next = reducer(s, { type: 'setWorking', working });
  expect(next.error, what).toBeNull();
  expectValid(workingLayout(next), `${what} (setWorking)`);
  expect(seqKeys(next.working.table), `${what}: setWorking changed sets`).toEqual(seqKeys(working.table.filter((x) => x.length > 0)));
  if (working.pos && !layoutIssue(working.table, working.pos)) expect(next.working.pos).toEqual(working.pos);
  return next;
}

interface GameSpec {
  players: number;
  rules: RuleSet;
  level: BotLevel;
  seed: number;
}

function playGame(spec: GameSpec): { turns: number; commits: number; overflowing: number } {
  const rnd = rng(spec.seed * 7919 + spec.players);
  let s = createGame({
    seed: `prop-${spec.seed}-${spec.players}-${spec.level}`,
    rules: spec.rules,
    players: Array.from({ length: spec.players }, (_, i) => ({ name: `P${i}`, isBot: true, level: spec.level })),
  });
  let commits = 0;
  let overflowing = 0;
  let turns = 0;
  for (; turns < 400 && s.phase === 'playing'; turns++) {
    const what = `seed ${spec.seed} ${spec.players}p ${spec.level} turn ${s.turn}`;
    const plan = spec.level === 'hard' ? planHardTurn(s, 15) : planTurn(s, spec.level);
    if (!plan) {
      s = reducer(s, { type: 'draw' });
      continue;
    }
    // Every turn goes through arrangeTable first (that is what bots and Auto submit).
    s = stage(s, plan, what);
    const human = rnd(3) !== 0;
    if (human) {
      // A human-like player then drags the sets all over the grid...
      const pos = humanLayout(s.working.table, s.working.pos, rnd);
      s = stage(s, { table: s.working.table, rack: s.working.rack, pos }, `${what} human layout`);
      // ...and moves a few whole sets to random free spots.
      for (let k = rnd(4); k > 0; k--) {
        const i = rnd(s.working.table.length);
        const to = { r: rnd(30), c: rnd(GRID_COLS - s.working.table[i].length + 1) };
        const next = reducer(s, { type: 'moveSet', set: i, to });
        if (!next.error) {
          expectValid(workingLayout(next), `${what} moveSet`);
          expect(seqKeys(next.working.table)).toEqual(seqKeys(s.working.table));
          s = next;
        }
      }
    }
    if (!layoutFits(workingLayout(s))) overflowing++;
    s = commit(s, rnd(8) !== 0, what);
    commits++;
  }
  return { turns, commits, overflowing };
}

/* ------------------------------------------------------------------ tests */

describe('table arrangement never merges or reshapes sets (seeded full games)', () => {
  const ruleSets: [string, RuleSet][] = [
    ['standard', STANDARD_RULES],
    ['106-tile', smallSetRules()],
  ];
  for (const [name, rules] of ruleSets) {
    for (const players of [2, 3, 4, 5, 6]) {
      it(`${players} players, ${name} tiles, normal bots + human-like layouts`, () => {
        let overflowing = 0;
        let commits = 0;
        for (let seed = 1; seed <= 6; seed++) {
          const r = playGame({ players, rules, level: 'normal', seed });
          overflowing += r.overflowing;
          commits += r.commits;
        }
        expect(commits).toBeGreaterThan(20);
        // The random layouts must actually exercise compaction.
        expect(overflowing).toBeGreaterThan(5);
      });
    }
  }
  // The weak levels choose and split sets differently from Normal; their plans
  // go through the same arrangement and End-turn compaction and must stay legal.
  for (const level of ['beginner', 'easy'] as const) {
    for (const players of [2, 4, 6]) {
      it(`${players} players, ${level} bots + human-like layouts`, () => {
        let commits = 0;
        for (let seed = 1; seed <= 4; seed++) commits += playGame({ players, rules: STANDARD_RULES, level, seed }).commits;
        expect(commits).toBeGreaterThan(10);
      });
    }
  }
  for (const players of [2, 4, 6]) {
    it(`${players} players, hard bots + human-like layouts`, () => {
      for (let seed = 1; seed <= 2; seed++) playGame({ players, rules: STANDARD_RULES, level: 'hard', seed });
    });
  }
});
