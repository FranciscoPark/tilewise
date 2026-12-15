import { type Action, type DropTarget, type GameState, type Working, checkTurn, reducer } from './game.ts';
import type { Hint, HintMove } from './hint.ts';
import { analyzeSet } from './sets.ts';
import { type TileId, isJoker, tileKey } from './tiles.ts';

/*
 * A hint broken into steps a person can follow: each step is one real move
 * (one tile, or one block of tiles, from one place to another) that the game's
 * own reducer accepts, so the player can do it by hand or watch it done. The
 * steps go from the table as it is now to the hinted table; the last one leaves
 * exactly that table, which End turn accepts.
 *
 * This file only produces data (tiles, places, the table after each step).
 * Words are the UI's job (i18n), so every language phrases the same steps.
 */

/** The idea behind a step, so players learn the pattern. */
export type StepTechnique =
  /** Rack tiles laid down as a new set. */
  | 'new-set'
  /** Rack tiles added at the end of a table set. */
  | 'extend'
  /** Rack tiles put into the middle of a set (or into the gap a moved tile left). */
  | 'fill-gap'
  /** Rack tile added to a set with a joker, so the joker is no longer needed there (it moves in a later step). */
  | 'replace-joker'
  /** A joker taken from a set to use somewhere else. */
  | 'free-joker'
  /** A block of tiles taken off a run, leaving two runs (or a run and the moved block). */
  | 'split'
  /** One tile taken from a set that stays complete without it (a group of four, the end of a long run). */
  | 'borrow'
  /** Table tiles moved onto another set or into a new one. */
  | 'move'
  /** A tile played this turn that the hint keeps on the rack goes back. */
  | 'back-to-rack';

/** Where a step's tiles come from: the rack, or a table set (its tiles just before the step). */
export type StepFrom = { kind: 'rack' } | { kind: 'set'; set: TileId[] };
/** Where they go: an empty spot (a new set), a table set (its tiles just before the step), or the rack. */
export type StepTo = { kind: 'new' } | { kind: 'set'; set: TileId[] } | { kind: 'rack' };

export interface HintStep {
  technique: StepTechnique;
  /** The tiles moved, in the order they are laid down. */
  tiles: TileId[];
  from: StepFrom;
  to: StepTo;
  /** The set the tiles belong to after the step, in display order (empty when they go back to the rack). */
  result: TileId[];
  /** What is left of the source set after the step (0, 1 or 2 pieces; empty when the tiles came from the rack). */
  rest: TileId[][];
  /** The reducer action that performs the step on `before`. */
  action: Action;
  before: Working;
  after: Working;
}

export interface StepPlanPlay {
  kind: 'play';
  steps: HintStep[];
  /** The table once every step is done (the hinted table), each set in display order. */
  target: TileId[][];
  /** The sets of `target` that the move makes or changes. */
  changed: TileId[][];
  /** Rack tiles the move plays. */
  played: TileId[];
  /** Points the new sets make toward the opening meld, or null when the player has already melded. */
  meld: { points: number; need: number } | null;
}

/** No move: a single step, draw (or pass when the pool is empty). */
export type StepPlan = StepPlanPlay | { kind: 'draw' } | { kind: 'pass' };

const setKey = (s: readonly TileId[]) => [...s].sort().join(',');
const ordered = (s: readonly TileId[], state: GameState) => analyzeSet(s, state.rules).ordered ?? [...s];

/** The hinted table: the turn-start sets the move leaves alone, then the sets it makes. */
export function hintTarget(state: GameState, move: HintMove): TileId[][] {
  const from = new Set(move.from);
  return [...state.table.filter((_, i) => !from.has(i)), ...move.sets].map((s) => ordered(s, state));
}

/*
 * Two copies of a tile (both teal 7s, both jokers) look the same and play the
 * same, so arrangements are compared by what the tiles are, not by which copy.
 */
const faceKey = (s: readonly TileId[]) => s.map(tileKey).sort().join(',');
const tableFaces = (t: readonly (readonly TileId[])[]) => t.filter((s) => s.length).map(faceKey).sort().join('|');

/** Same tiles in the same sets and on the rack (positions, order within a set and which copy do not matter). */
export function sameArrangement(a: Pick<Working, 'table' | 'rack'>, b: Pick<Working, 'table' | 'rack'>): boolean {
  return tableFaces(a.table) === tableFaces(b.table) && faceKey(a.rack) === faceKey(b.rack);
}

/** Does `working` lay out exactly `target` (all its sets, nothing else) on the table? */
export function reachesTarget(working: Pick<Working, 'table'>, target: readonly TileId[][]): boolean {
  return tableFaces(working.table) === tableFaces(target);
}

/**
 * The target with copies swapped so as many tiles as possible stay where they
 * are: if the hint used the other teal 7, the one already in the right set is
 * used instead. Tiles from the turn-start table never end up on the rack.
 */
export function alignCopies(state: GameState, target: TileId[][], working: Working): TileId[][] {
  const startTable = new Set(state.table.flat());
  const where = new Map<TileId, number>();
  working.table.forEach((s, i) => s.forEach((t) => where.set(t, i)));
  // Each target set's home: the working set sharing most of its faces.
  const home = target.map((n) => {
    const faces = n.map(tileKey);
    let best = -2;
    let bestN = 0;
    working.table.forEach((s, i) => {
      const left = [...faces];
      let c = 0;
      for (const t of s) {
        const k = left.indexOf(tileKey(t));
        if (k >= 0) {
          left.splice(k, 1);
          c++;
        }
      }
      if (c > bestN) [best, bestN] = [i, c];
    });
    return best;
  });
  // Slots for each face: places in the target (set index, or -1 for the rack).
  const all = [...working.table.flat(), ...working.rack];
  const byFace = new Map<string, TileId[]>();
  for (const t of all) byFace.set(tileKey(t), [...(byFace.get(tileKey(t)) ?? []), t]);
  const out = target.map((n) => [...n]);
  for (const copies of byFace.values()) {
    if (copies.length < 2) continue;
    const slots: { set: number; at: number }[] = [];
    out.forEach((n, i) => n.forEach((t, k) => tileKey(t) === tileKey(copies[0]) && slots.push({ set: i, at: k })));
    while (slots.length < copies.length) slots.push({ set: -1, at: -1 });
    let best: TileId[] | null = null;
    let bestScore = -1;
    for (const perm of permutations(copies)) {
      if (perm.some((t, k) => slots[k].set < 0 && startTable.has(t))) continue;
      const score = perm.reduce((sum, t, k) => {
        const now = where.get(t) ?? -1;
        const slot = slots[k].set;
        return sum + ((slot < 0 && now < 0) || (slot >= 0 && now >= 0 && home[slot] === now) ? 1 : 0);
      }, 0);
      if (score > bestScore) [best, bestScore] = [perm, score];
    }
    if (best) best.forEach((t, k) => slots[k].set >= 0 && (out[slots[k].set][slots[k].at] = t));
  }
  return out;
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

interface Unit {
  tiles: TileId[];
  /** Index of the working set the tiles sit in, or -1 for the rack. */
  src: number;
  /** Index into the target table, or -1: the tile belongs on the rack. */
  tgt: number;
}

/** How far a working table is from the target: tiles missing from each target set's best set, plus tiles in a set they do not belong to. */
function distance(w: Working, tgtOf: Map<TileId, number>, target: TileId[][]): number {
  const best = target.map(() => 0);
  let foreign = 0;
  for (const s of w.table) {
    const count = new Map<number, number>();
    for (const t of s) {
      const n = tgtOf.get(t) ?? -1;
      count.set(n, (count.get(n) ?? 0) + 1);
    }
    let major = 0;
    for (const [n, c] of count) {
      if (n < 0) continue;
      best[n] = Math.max(best[n], c);
      major = Math.max(major, c);
    }
    foreign += s.length - major;
  }
  return target.reduce((sum, n, i) => sum + n.length - best[i], 0) + foreign;
}

/** Tiles that still have to move: runs of same-target tiles inside sets that are not finished, and rack tiles that go to the table. */
function unitsOf(w: Working, tgtOf: Map<TileId, number>, target: TileId[][], state: GameState): Unit[] {
  const out: Unit[] = [];
  w.table.forEach((s, i) => {
    const t0 = tgtOf.get(s[0]) ?? -1;
    if (t0 >= 0 && s.length === target[t0].length && s.every((t) => tgtOf.get(t) === t0)) return;
    let cur: Unit | null = null;
    for (const t of s) {
      const n = tgtOf.get(t) ?? -1;
      if (cur && cur.tgt === n) cur.tiles.push(t);
      else out.push((cur = { tiles: [t], src: i, tgt: n }));
    }
  });
  // Rack tiles by target set; a run's tiles split where they are not next to each other in the finished run.
  const byTarget = new Map<number, TileId[]>();
  for (const t of w.rack) {
    const n = tgtOf.get(t) ?? -1;
    if (n >= 0) byTarget.set(n, [...(byTarget.get(n) ?? []), t]);
  }
  for (const [n, tiles] of byTarget) {
    const order = ordered(target[n], state);
    const isRun = analyzeSet(target[n], state.rules).kind === 'run';
    const have = new Set(tiles);
    if (!isRun) {
      out.push({ tiles: order.filter((t) => have.has(t)), src: -1, tgt: n });
      continue;
    }
    let chunk: TileId[] = [];
    for (const t of order) {
      if (have.has(t)) chunk.push(t);
      else if (chunk.length) {
        out.push({ tiles: chunk, src: -1, tgt: n });
        chunk = [];
      }
    }
    if (chunk.length) out.push({ tiles: chunk, src: -1, tgt: n });
  }
  return out;
}

/** Places a unit could go: the sets holding tiles of its target (end, front, inside) and an empty spot. */
function destinations(w: Working, u: Unit, tgtOf: Map<TileId, number>): DropTarget[] {
  if (u.tgt < 0) return [{ zone: 'rack' }];
  const out: DropTarget[] = [];
  w.table.forEach((s, i) => {
    if (i === u.src || !s.some((t) => tgtOf.get(t) === u.tgt)) return;
    const p = w.pos[i];
    out.push({ zone: 'set', set: i });
    out.push({ zone: 'cell', r: p.r, c: p.c + s.length, side: 'left' });
    if (p.c - u.tiles.length >= 0) out.push({ zone: 'cell', r: p.r, c: p.c - u.tiles.length, side: 'right' });
    if (p.c - 1 >= 0) out.push({ zone: 'cell', r: p.r, c: p.c - 1, side: 'right' });
    for (let k = 1; k < s.length; k++) out.push({ zone: 'cell', r: p.r, c: p.c + k });
  });
  out.push({ zone: 'new' });
  return out;
}

/** Is `u` the part of its set that stays: the most tiles of its target anywhere, and the biggest share of the set? */
function isHome(w: Working, u: Unit, tgtOf: Map<TileId, number>): boolean {
  const count = (s: TileId[], n: number) => s.filter((t) => tgtOf.get(t) === n).length;
  const mine = count(w.table[u.src], u.tgt);
  if (w.table.some((s, i) => i !== u.src && count(s, u.tgt) > mine)) return false;
  const others = new Map<number, number>();
  for (const t of w.table[u.src]) {
    const n = tgtOf.get(t) ?? -1;
    if (n !== u.tgt) others.set(n, (others.get(n) ?? 0) + 1);
  }
  return [...others.values()].every((c) => c <= mine);
}

const lexLess = (a: number[], b: number[]) => {
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k] < b[k];
  return false;
};

const moveAction = (tiles: TileId[], to: DropTarget): Action => (tiles.length === 1 ? { type: 'move', tile: tiles[0], to } : { type: 'moveMany', tiles, to });

const workingKey = (w: Working) => `${w.table.map((s) => s.join()).join('|')}#${w.rack.join()}#${w.pos.map((p) => `${p.r},${p.c}`).join(';')}`;

function setOf(w: Working, tile: TileId): TileId[] | null {
  return w.table.find((s) => s.includes(tile)) ?? null;
}

/** Build one step's data from the action that was applied. */
function describe(before: Working, after: Working, u: Unit, action: Action): HintStep {
  const from: StepFrom = u.src < 0 ? { kind: 'rack' } : { kind: 'set', set: [...before.table[u.src]] };
  const to: StepTo =
    action.type !== 'move' && action.type !== 'moveMany'
      ? { kind: 'new' }
      : action.to.zone === 'rack'
        ? { kind: 'rack' }
        : (() => {
            // The set the tiles joined, as it was before: the before-set holding most of the result's other tiles.
            const result = setOf(after, u.tiles[0]) ?? [];
            const others = new Set(result.filter((t) => !u.tiles.includes(t)));
            let bestSet: TileId[] | null = null;
            let bestN = 0;
            for (const s of before.table) {
              const n = s.filter((t) => others.has(t)).length;
              if (n > bestN) [bestSet, bestN] = [s, n];
            }
            return bestSet ? ({ kind: 'set', set: [...bestSet] } as StepTo) : ({ kind: 'new' } as StepTo);
          })();
  const result = to.kind === 'rack' ? [] : [...(setOf(after, u.tiles[0]) ?? [])];
  const moved = new Set(u.tiles);
  const rest = from.kind === 'set' ? after.table.filter((s) => s.every((t) => !moved.has(t)) && s.some((t) => from.set.includes(t))).map((s) => [...s]) : [];
  return { technique: 'move', tiles: [...u.tiles], from, to, result, rest, action, before, after };
}

/** Name the idea of each step, now that the whole sequence is known. */
function nameTechniques(steps: HintStep[], state: GameState): void {
  steps.forEach((s, i) => {
    if (s.to.kind === 'rack') return void (s.technique = 'back-to-rack');
    if (s.from.kind === 'rack') {
      if (s.to.kind === 'new') return void (s.technique = 'new-set');
      const dest = s.to.set;
      const jokerLeavesLater = dest.some((t) => isJoker(t) && steps.slice(i + 1).some((n) => n.from.kind === 'set' && n.tiles.includes(t)));
      if (jokerLeavesLater) return void (s.technique = 'replace-joker');
      // Inside: the result has tiles of the old set on both sides of the new ones.
      const idx = s.tiles.map((t) => s.result.indexOf(t));
      const lo = Math.min(...idx);
      const hi = Math.max(...idx);
      const inside = lo > 0 && hi < s.result.length - 1;
      return void (s.technique = inside ? 'fill-gap' : 'extend');
    }
    if (s.tiles.some(isJoker)) return void (s.technique = 'free-joker');
    const src = analyzeSet(s.from.set, state.rules);
    const restValid = s.rest.length > 0 && s.rest.every((r) => analyzeSet(r, state.rules).valid);
    if (src.valid && src.kind === 'run' && (s.rest.length === 2 || (s.tiles.length >= 2 && restValid))) return void (s.technique = 'split');
    if (src.valid && s.tiles.length === 1 && restValid) return void (s.technique = 'borrow');
    s.technique = 'move';
  });
}

/**
 * Steps from `working` (the table and rack as they are now) to `target`, for
 * the current player of `state` (its turn-start table and rack). Greedy: every
 * step is the real move that brings the table closest to the target, preferring
 * moves that leave valid sets behind; a plain one-set-per-step plan is the
 * fallback when that ever gets stuck. Throws if `target` is not reachable.
 */
export function planSteps(state: GameState, wanted: TileId[][], working: Working = state.working, stats?: { fallback?: boolean }): HintStep[] {
  const target = alignCopies(state, wanted, working);
  const tgtOf = new Map<TileId, number>();
  target.forEach((s, i) => s.forEach((t) => tgtOf.set(t, i)));
  const at = (w: Working): GameState => ({ ...state, working: w, error: null, errorCode: null, errorParams: null, undo: undefined });
  const steps: HintStep[] = [];
  let w = working;
  const seen = new Set([workingKey(w)]);
  const limit = 4 * (target.flat().length + w.rack.length) + 8;
  while (distance(w, tgtOf, target) > 0 || w.table.flat().some((t) => !tgtOf.has(t))) {
    if (steps.length >= limit) return (stats && (stats.fallback = true), fallbackSteps(state, target, working));
    const d0 = distance(w, tgtOf, target);
    let best: { w: Working; u: Unit; action: Action; rank: number[] } | null = null;
    for (const u of unitsOf(w, tgtOf, target, state)) {
      const rackStillHas = u.tgt >= 0 && w.rack.some((t) => tgtOf.get(t) === u.tgt);
      // Moving the part of a set that stays (its target's largest share, and the set's largest part) is the long way round.
      const home = u.src >= 0 && u.tgt >= 0 && isHome(w, u, tgtOf) ? 1 : 0;
      for (const to of destinations(w, u, tgtOf)) {
        const action = moveAction(u.tiles, to);
        const next = reducer(at(w), action);
        if (next.error) continue;
        if (seen.has(workingKey(next.working))) continue;
        const d = distance(next.working, tgtOf, target);
        const invalid = next.working.table.filter((s) => !analyzeSet(s, state.rules).valid).length;
        // A lone table tile parked in an empty spot reads like busywork when rack tiles could start that set instead.
        const parked = to.zone === 'new' && u.src >= 0 && rackStillHas ? 1 : 0;
        const zone = to.zone === 'set' || to.zone === 'rack' ? 0 : to.zone === 'cell' ? 1 : 2;
        // Tiles dropped into a set that still holds tiles bound elsewhere (an invalid mix, or as many strays as tiles that stay): a muddle to undo later.
        const landed = next.working.table.find((x) => x.includes(u.tiles[0])) ?? [];
        const own = landed.filter((x) => tgtOf.get(x) === u.tgt).length;
        const stray = landed.length - own;
        const muddle = u.tgt >= 0 && stray > 0 && (stray >= own || !analyzeSet(landed, state.rules).valid) ? 1 : 0;
        const rank = [d < d0 ? 0 : 1, muddle, d, home, invalid, parked, zone, u.tiles.length];
        if (!best || lexLess(rank, best.rank)) best = { w: next.working, u, action, rank };
      }
    }
    // Stuck, or wandering away from the target: use the plain plan.
    if (!best || best.rank[2] > d0 + 1) return (stats && (stats.fallback = true), fallbackSteps(state, target, working));
    steps.push(describe(w, best.w, best.u, best.action));
    seen.add(workingKey(best.w));
    w = best.w;
  }
  nameTechniques(steps, state);
  return steps;
}

/** One step per unfinished target set (all its tiles to an empty spot), then tiles back to the rack. Always works. */
function fallbackSteps(state: GameState, target: TileId[][], working: Working): HintStep[] {
  const at = (w: Working): GameState => ({ ...state, working: w, error: null, errorCode: null, errorParams: null, undo: undefined });
  const steps: HintStep[] = [];
  let w = working;
  const tgtOf = new Map<TileId, number>();
  target.forEach((s, i) => s.forEach((t) => tgtOf.set(t, i)));
  target.forEach((n, i) => {
    if (w.table.some((s) => setKey(s) === setKey(n))) return;
    const tiles = ordered(n, state);
    const action = moveAction(tiles, { zone: 'new' });
    const next = reducer(at(w), action);
    if (next.error) throw new Error(`Hint step refused: ${next.error}`);
    const src = w.table.findIndex((s) => s.includes(tiles[0]));
    steps.push(describe(w, next.working, { tiles, src, tgt: i }, action));
    w = next.working;
  });
  for (const t of w.table.flat().filter((x) => !tgtOf.has(x))) {
    const action = moveAction([t], { zone: 'rack' });
    const next = reducer(at(w), action);
    if (next.error) throw new Error(`Hint step refused: ${next.error}`);
    steps.push(describe(w, next.working, { tiles: [t], src: w.table.findIndex((s) => s.includes(t)), tgt: -1 }, action));
    w = next.working;
  }
  nameTechniques(steps, state);
  return steps;
}

/**
 * A hint as steps. `state` is the hinted player's game at their turn start
 * (`state.current` is that player); `working` is their table and rack now
 * (default: the turn start), so a hint asked mid-turn starts from what is on
 * the table.
 */
export function hintPlan(state: GameState, hint: Hint, working: Working = state.working): StepPlan {
  if (hint.kind !== 'play') return { kind: hint.kind };
  const target = alignCopies(state, hintTarget(state, hint.move), working).map((s) => ordered(s, state));
  const steps = planSteps(state, target, working);
  const melded = state.players[state.current].hasMelded;
  const start = new Set(state.table.map(setKey));
  const changed = target.filter((s) => !start.has(setKey(s)));
  const rack = new Set(state.players[state.current].rack);
  const points = changed.reduce((sum, s) => sum + analyzeSet(s, state.rules).points, 0);
  return { kind: 'play', steps, target, changed, played: target.flat().filter((t) => rack.has(t)), meld: melded ? null : { points, need: state.rules.initialMeldPoints } };
}

/**
 * Which step a player is on, judged from their working table: the index of the
 * step whose `before` matches (0..steps.length-1), steps.length when the hinted
 * table is laid out, or -1 when the table matches no step (they did something else).
 */
export function stepIndexFor(steps: readonly HintStep[], working: Pick<Working, 'table' | 'rack'>, target: readonly TileId[][]): number {
  if (reachesTarget(working, target)) return steps.length;
  for (let i = steps.length - 1; i >= 0; i--) if (sameArrangement(steps[i].before, working)) return i;
  return -1;
}

/** Is the turn after every step one End turn accepts? (Tests and a guard in the UI.) */
export function stepsEndOk(state: GameState, steps: readonly HintStep[]): boolean {
  const last = steps.length ? steps[steps.length - 1].after : state.working;
  return checkTurn(state, last).ok;
}
