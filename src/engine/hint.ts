import { planBotTurn } from './bot.ts';
import { type GameState, type WorkingInput, checkTurn } from './game.ts';
import { planHardTurn } from './hardBot.ts';
import type { TileId } from './tiles.ts';

/*
 * Hints.
 *
 * A hint is a move the player can make right now, found with the computer
 * players' search (Hard first, the Normal bot as a fallback) and checked with
 * the same checkTurn() a human turn goes through, so it is always legal.
 *
 * The search only ever sees what the player can see: hintState() blanks the
 * pool and every other rack (only their sizes stay, which the table shows
 * anyway), so a hint never depends on hidden tiles. The server computes online
 * hints from that projection too.
 */

/** Hints each player gets per round in an online room. Solo hints are unlimited. */
export const ONLINE_HINTS = 3;

/** Time budget for one hint search (ms): the Hard search, with a little more room than a computer turn. */
export const HINT_BUDGET_MS = 250;

export interface HintMove {
  /** Rack tiles the move puts on the table. */
  tiles: TileId[];
  /** Sets on the table after the move that were not there before (new sets and changed ones), each in display order. */
  sets: TileId[][];
  /** Turn-start table sets the move takes apart or adds to (indexes into the turn-start table). */
  from: number[];
}

/** A move to make now, or none: then the only choice is to draw (or pass when the pool is empty). */
export type Hint = { kind: 'play'; move: HintMove } | { kind: 'draw' } | { kind: 'pass' };

const setKey = (set: readonly TileId[]) => [...set].sort().join(',');

/**
 * The game as `seat` can see it at the start of their turn: their own rack,
 * the committed table and everyone's tile counts. The pool and the other racks
 * are replaced by placeholders of the same size, the seed and RNG are dropped.
 */
export function hintState(state: GameState, seat: number): GameState {
  // Placeholder IDs: only the count of hidden tiles is ever read.
  const hidden = (n: number) => Array.from({ length: n }, (_, i) => `J.${900 + i}`);
  const players = state.players.map((p) => (p.seat === seat ? { ...p, rack: [...p.rack] } : { ...p, rack: hidden(p.rack.length) }));
  return {
    ...state,
    seed: 0,
    rng: 0,
    players,
    pool: hidden(state.pool.length),
    working: { table: state.table.map((s) => [...s]), rack: [...players[seat].rack], pos: state.tablePos.map((p) => ({ ...p })) },
    current: seat,
    undo: undefined,
    turns: undefined,
    log: [],
    error: null,
  };
}

/** What a planned turn changes, relative to the turn-start table. */
export function describeMove(state: GameState, working: WorkingInput): HintMove {
  const rack = new Set(state.players[state.current].rack);
  const before = new Map<string, number>();
  for (const s of state.table) before.set(setKey(s), (before.get(setKey(s)) ?? 0) + 1);
  const sets: TileId[][] = [];
  for (const s of working.table) {
    const k = setKey(s);
    const c = before.get(k);
    if (c) before.set(k, c - 1);
    else if (s.length) sets.push([...s]);
  }
  const moved = new Set(sets.flat());
  const from = state.table.flatMap((s, i) => (s.some((t) => moved.has(t)) ? [i] : []));
  return { tiles: working.table.flat().filter((t) => rack.has(t)), sets, from };
}

/**
 * The best legal move for the current player of `state` (which should be a
 * hintState projection), or null when there is none. Plays the most rack
 * tiles; the Hard plan wins a tie.
 */
export function bestMove(state: GameState, budgetMs = HINT_BUDGET_MS): WorkingInput | null {
  const plans = [planHardTurn(state, budgetMs), planBotTurn(state)].filter((w): w is WorkingInput => !!w && checkTurn(state, w).ok);
  let best: WorkingInput | null = null;
  for (const p of plans) if (!best || p.rack.length < best.rack.length) best = p;
  return best;
}

/** A hint for `seat` on their own turn (turn-start position; what they moved since does not matter). */
export function planHint(state: GameState, seat: number = state.current, budgetMs = HINT_BUDGET_MS): Hint {
  const view = hintState(state, seat);
  const plan = bestMove(view, budgetMs);
  if (plan) return { kind: 'play', move: describeMove(view, plan) };
  return state.pool.length > 0 ? { kind: 'draw' } : { kind: 'pass' };
}
