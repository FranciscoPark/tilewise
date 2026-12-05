import { type GameState, type LogKind, type WorkingInput, checkTurn } from './game.ts';
import { type HintMove, HINT_BUDGET_MS, bestMove, describeMove } from './hint.ts';
import type { Cell } from './layout.ts';
import type { RuleSet } from './rules.ts';
import type { TileId } from './tiles.ts';

/*
 * The post-game review: the finished round turn by turn, and the viewer's
 * missed plays. The engine records every turn (GameState.turns) with the
 * mover's rack; reviewFor() hands a player the tables plus only their own
 * racks, and only once the round is over, so nothing about other racks is
 * revealed during play (online, the server sends it on request).
 *
 * A miss is only claimed with a concrete move: the same search a hint uses,
 * run on that turn's position, checked with checkTurn, and playing more rack
 * tiles than the player did.
 */

export interface ReviewStep {
  turn: number;
  seat: number;
  kind: LogKind;
  /** Rack tiles the turn put on the table. */
  tiles: number;
  /** Every player's tile count at the start of the turn. */
  counts: number[];
  /** Table before and after the turn. */
  before: { table: TileId[][]; pos: Cell[] };
  after: { table: TileId[][]; pos: Cell[] };
  /** The viewer's own turns only: their rack at the start of the turn and whether they had opened. */
  rack?: TileId[];
  melded?: boolean;
}

/** The finished round as one player may see it: every table, but only their own racks. */
export interface GameReview {
  seat: number;
  rules: RuleSet;
  players: { seat: number; name: string }[];
  steps: ReviewStep[];
}

/**
 * The review for `seat`. Only for a finished round: during play it would
 * reveal nothing new, but it is simply never offered then.
 */
export function reviewFor(state: GameState, seat: number): GameReview | null {
  if (state.phase !== 'finished') return null;
  let table: TileId[][] = [];
  let pos: Cell[] = [];
  const steps: ReviewStep[] = [];
  for (const r of state.turns ?? []) {
    if (r.start) ({ table, pos } = r.start);
    const before = { table, pos };
    if (r.table && r.pos) {
      table = r.table;
      pos = r.pos;
    }
    steps.push({
      turn: r.turn,
      seat: r.seat,
      kind: r.kind,
      tiles: r.tiles,
      counts: [...(r.counts ?? [])],
      before,
      after: { table, pos },
      ...(r.seat === seat ? { rack: [...r.rack], melded: r.melded } : {}),
    });
  }
  return { seat, rules: state.rules, players: state.players.map((p) => ({ seat: p.seat, name: p.name })), steps };
}

export interface Miss {
  /** Rack tiles the player put down that turn (0 for a draw, pass or timeout). */
  played: number;
  /** A legal move that was available instead, playing more tiles. */
  move: HintMove;
  /** That move as a working table (positions are placed by the caller). */
  working: WorkingInput;
}

/** The position at the start of one of the viewer's own turns, as a game state the search can use. */
export function reviewState(review: GameReview, step: ReviewStep): GameState | null {
  if (!step.rack) return null;
  const players = review.players.map((p) => ({
    name: p.name,
    isBot: false,
    seat: p.seat,
    rack: p.seat === step.seat ? [...step.rack!] : [],
    hasMelded: p.seat === step.seat ? !!step.melded : true,
    turnsTaken: 0,
    meldTurn: null,
    score: 0,
  }));
  return {
    version: 1,
    rules: review.rules,
    seed: 0,
    rng: 0,
    players,
    // The search never looks at the pool.
    pool: [],
    table: step.before.table.map((s) => [...s]),
    tablePos: step.before.pos.map((p) => ({ ...p })),
    working: { table: step.before.table.map((s) => [...s]), rack: [...step.rack], pos: step.before.pos.map((p) => ({ ...p })) },
    current: step.seat,
    turn: step.turn,
    passesWithEmptyPool: 0,
    turnTimeLimit: 0,
    phase: 'playing',
    error: null,
    log: [],
    result: null,
  };
}

/**
 * A missed play on one of the viewer's turns: they drew (or played some
 * tiles) while a legal move with more rack tiles was available. Only claimed
 * with a concrete move that passes checkTurn on that turn's position.
 */
export function findMiss(review: GameReview, step: ReviewStep, budgetMs = HINT_BUDGET_MS): Miss | null {
  const state = reviewState(review, step);
  if (!state) return null;
  const played = step.kind === 'play' || step.kind === 'meld' ? step.tiles : 0;
  const plan = bestMove(state, budgetMs);
  if (!plan || !checkTurn(state, plan).ok) return null;
  const move = describeMove(state, plan);
  if (move.tiles.length <= played) return null;
  return { played, move, working: plan };
}
