import { type Action, type DropTarget, type GameState, type Working, checkTurn, reducer } from './game.ts';
import type { Hint, HintMove } from './hint.ts';
import type { RuleSet } from './rules.ts';
import { analyzeSet } from './sets.ts';
import { type TileId, isJoker, setKey, tileKey } from './tiles.ts';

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

/** The idea behind a step, so players learn the pattern. Each one is only given when it is true for that exact step. */
export type StepTechnique =
  /** Rack tiles laid down as a new set. */
  | 'new-set'
  /** Rack tiles added to a complete set, which stays complete (a longer run, a fourth tile in a group). */
  | 'extend'
  /** Rack tiles added to a set still being built (no technique to name: the plain sentence says it). */
  | 'add'
  /** Rack tiles put into the middle of a set (or into the gap a moved tile left). */
  | 'fill-gap'
  /** A rack tile takes a joker's place: the set is complete without the joker, which moves out in a later step. */
  | 'replace-joker'
  /** The joker alone taken from a set to use somewhere else. */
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
  /** The table once every step is done (the hinted table, with the copies the steps use), each set in display order. */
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
const faceMemo = new Map<string, string>();
const faceKey = (s: readonly TileId[]) => {
  const id = s.join();
  let k = faceMemo.get(id);
  if (k === undefined) {
    if (faceMemo.size > 50_000) faceMemo.clear();
    faceMemo.set(id, (k = s.map(tileKey).sort().join(',')));
  }
  return k;
};
const tableFaces = (t: readonly (readonly TileId[])[]) => t.filter((s) => s.length).map(faceKey).sort().join('|');
const arrangementKey = (w: Pick<Working, 'table' | 'rack'>) => `${tableFaces(w.table)}#${faceKey(w.rack)}`;

/** Same tiles in the same sets and on the rack (positions, order within a set and which copy do not matter). */
export function sameArrangement(a: Pick<Working, 'table' | 'rack'>, b: Pick<Working, 'table' | 'rack'>): boolean {
  return arrangementKey(a) === arrangementKey(b);
}

/** Same tiles, by copy, in the same sets and on the rack, at the same places on the table. */
export function sameLayout(a: Working, b: Working): boolean {
  const k = (w: Working) => `${w.table.map((s, i) => `${w.pos[i]?.r},${w.pos[i]?.c}:${s.join()}`).sort().join('|')}#${[...w.rack].sort().join()}`;
  return k(a) === k(b);
}

/** Does `working` lay out exactly `target` (all its sets, nothing else) on the table? */
export function reachesTarget(working: Pick<Working, 'table'>, target: readonly TileId[][]): boolean {
  return tableFaces(working.table) === tableFaces(target);
}

/** How many tiles of the same faces two sets share. */
function faceOverlap(a: readonly TileId[], b: readonly TileId[]): number {
  const left = b.map(tileKey);
  let c = 0;
  for (const t of a) {
    const k = left.indexOf(tileKey(t));
    if (k >= 0) {
      left.splice(k, 1);
      c++;
    }
  }
  return c;
}

/**
 * The target with copies swapped so as many tiles as possible stay where they
 * are: if the hint used the other teal 7, the one already in the right set is
 * used instead. Each target set gets its own home (the working set it shares
 * most tiles with; no two target sets share one), and every copy of a face is
 * placed with the others in view. Tiles from the turn-start table never end up
 * on the rack.
 */
export function alignCopies(state: GameState, target: TileId[][], working: Working): TileId[][] {
  const startTable = new Set(state.table.flat());
  const where = new Map<TileId, number>();
  working.table.forEach((s, i) => s.forEach((t) => where.set(t, i)));
  // One home per target set, one target set per home: the biggest overlaps first.
  const pairs: { n: number; w: number; c: number }[] = [];
  target.forEach((n, i) => working.table.forEach((s, j) => pairs.push({ n: i, w: j, c: faceOverlap(n, s) })));
  pairs.sort((a, b) => b.c - a.c || a.n - b.n || a.w - b.w);
  const home = target.map(() => -2);
  const taken = new Set<number>();
  for (const p of pairs) {
    if (p.c === 0 || home[p.n] !== -2 || taken.has(p.w)) continue;
    home[p.n] = p.w;
    taken.add(p.w);
  }
  const all = [...working.table.flat(), ...working.rack];
  const byFace = new Map<string, TileId[]>();
  for (const t of all) byFace.set(tileKey(t), [...(byFace.get(tileKey(t)) ?? []), t]);
  const out = target.map((n) => [...n]);
  for (const copies of byFace.values()) {
    if (copies.length < 2) continue;
    copies.sort();
    const slots: { set: number; at: number }[] = [];
    out.forEach((n, i) => n.forEach((t, k) => tileKey(t) === tileKey(copies[0]) && slots.push({ set: i, at: k })));
    while (slots.length < copies.length) slots.push({ set: -1, at: -1 });
    let best: TileId[] | null = null;
    let bestScore = -1;
    for (const perm of permutations(copies)) {
      if (perm.some((t, k) => slots[k].set < 0 && startTable.has(t))) continue;
      // A copy already at its slot's home counts most; a table copy for a table slot (it need not leave the table) next.
      const score = perm.reduce((sum, t, k) => {
        const now = where.get(t) ?? -1;
        const slot = slots[k].set;
        if (slot < 0) return sum + (now < 0 ? 4 : 0);
        return sum + (now >= 0 && home[slot] === now ? 4 : now >= 0 ? 1 : 0);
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
function destinations(w: Working, u: Unit, tgtOf: Map<TileId, number>, isValid: (s: readonly TileId[]) => boolean): DropTarget[] {
  if (u.tgt < 0) return [{ zone: 'rack' }];
  const out: DropTarget[] = [];
  w.table.forEach((s, i) => {
    if (i === u.src || !s.some((t) => tgtOf.get(t) === u.tgt)) return;
    const p = w.pos[i];
    out.push({ zone: 'set', set: i });
    out.push({ zone: 'cell', r: p.r, c: p.c + s.length, side: 'left' });
    if (p.c - u.tiles.length >= 0) out.push({ zone: 'cell', r: p.r, c: p.c - u.tiles.length, side: 'right' });
    if (p.c - 1 >= 0) out.push({ zone: 'cell', r: p.r, c: p.c - 1, side: 'right' });
    // Into the middle only of a set still being built (a complete set takes new tiles at its ends).
    if (!isValid(s)) for (let k = 1; k < s.length; k++) out.push({ zone: 'cell', r: p.r, c: p.c + k });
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

/** Name the idea of each step, now that the whole sequence is known: only names that are true for that exact step. */
function nameTechniques(steps: HintStep[], state: GameState): void {
  const valid = (s: readonly TileId[]) => s.length > 0 && analyzeSet(s, state.rules).valid;
  steps.forEach((s, i) => {
    if (s.to.kind === 'rack') return void (s.technique = 'back-to-rack');
    if (s.from.kind === 'rack') {
      if (s.to.kind === 'new') return void (s.technique = 'new-set');
      const dest = s.to.set;
      // The rack tile takes a joker's place: without that joker the set is complete, and the joker alone moves out later.
      const freed = dest.find((t) => isJoker(t) && valid(s.result.filter((x) => x !== t)) && steps.slice(i + 1).some((n) => n.tiles.length === 1 && n.tiles[0] === t));
      if (freed) return void (s.technique = 'replace-joker');
      const idx = s.tiles.map((t) => s.result.indexOf(t));
      // Only a run has a gap to fill (a group's colours have no order to be "inside").
      const inside = Math.min(...idx) > 0 && Math.max(...idx) < s.result.length - 1 && analyzeSet(s.result, state.rules).kind !== 'group';
      if (inside) return void (s.technique = 'fill-gap');
      return void (s.technique = valid(dest) && valid(s.result) ? 'extend' : 'add');
    }
    if (s.tiles.length === 1 && isJoker(s.tiles[0])) return void (s.technique = 'free-joker');
    const src = analyzeSet(s.from.set, state.rules);
    const restValid = s.rest.length > 0 && s.rest.every(valid);
    if (src.valid && src.kind === 'run' && restValid && (s.rest.length === 2 || s.tiles.length >= 2)) return void (s.technique = 'split');
    // Borrowed: one tile off a group of four, or off the end of a run, and what stays is still a set.
    const order = src.ordered ?? [];
    const atEnd = order[0] === s.tiles[0] || order[order.length - 1] === s.tiles[0];
    if (src.valid && s.tiles.length === 1 && restValid && s.rest.length === 1 && ((src.kind === 'group' && s.from.set.length === 4) || (src.kind === 'run' && atEnd)))
      return void (s.technique = 'borrow');
    s.technique = 'move';
  });
}

interface Built {
  steps: HintStep[];
  /** The target with the copies the steps actually use. */
  target: TileId[][];
  fallback: boolean;
}

/**
 * Steps from `working` (the table and rack as they are now) to `wanted`, for
 * the current player of `state` (its turn-start table and rack). Greedy: every
 * step is the real move that brings the table closest to the target, preferring
 * moves that leave valid sets behind. No step leaves the table looking as it
 * did (progress is judged by what the tiles are, not which copy), and the plan
 * stops as soon as the table looks like the target. A plain plan (each set
 * built from its sources, one source per step) is the fallback.
 */
function buildSteps(state: GameState, wanted: TileId[][], working: Working, force = false): Built {
  const target = alignCopies(state, wanted, working);
  const tgtOf = new Map<TileId, number>();
  target.forEach((s, i) => s.forEach((t) => tgtOf.set(t, i)));
  const at = (w: Working): GameState => ({ ...state, working: w, error: null, errorCode: null, errorParams: null, undo: undefined });
  const validity = new Map<string, boolean>();
  const isValid = (s: readonly TileId[]) => {
    const k = s.join();
    let v = validity.get(k);
    if (v === undefined) validity.set(k, (v = analyzeSet(s, state.rules).valid));
    return v;
  };
  const steps: HintStep[] = [];
  let w = working;
  const seen = new Set([arrangementKey(w)]);
  const goal = tableFaces(target);
  const limit = 4 * (target.flat().length + w.rack.length) + 8;
  const done = (): Built => {
    nameTechniques(steps, state);
    const final = steps.length ? steps[steps.length - 1].after.table : working.table;
    return { steps, target: final.map((s) => ordered(s, state)), fallback: false };
  };
  const fallback = (): Built => ({ ...fallbackSteps(state, target, working), fallback: true });
  if (force) return fallback();
  while (!reachesTarget(w, target)) {
    if (steps.length >= limit) return fallback();
    const d0 = distance(w, tgtOf, target);
    let best: { w: Working; u: Unit; action: Action; rank: number[]; key: string } | null = null;
    for (const u of unitsOf(w, tgtOf, target, state)) {
      const rackStillHas = u.tgt >= 0 && w.rack.some((t) => tgtOf.get(t) === u.tgt);
      // Moving the part of a set that stays (its target's largest share, and the set's largest part) is the long way round.
      const home = u.src >= 0 && u.tgt >= 0 && isHome(w, u, tgtOf) ? 1 : 0;
      for (const to of destinations(w, u, tgtOf, isValid)) {
        const action = moveAction(u.tiles, to);
        const next = reducer(at(w), action);
        if (next.error) continue;
        // Never back to a table that looks like one already seen: no step that seems to do nothing, no going round in circles.
        const faces = tableFaces(next.working.table);
        const key = `${faces}#${faceKey(next.working.rack)}`;
        if (seen.has(key)) continue;
        const d = distance(next.working, tgtOf, target);
        const invalid = next.working.table.reduce((n, x) => n + (isValid(x) ? 0 : 1), 0);
        // A lone table tile parked in an empty spot reads like busywork when rack tiles could start that set instead.
        const parked = to.zone === 'new' && u.src >= 0 && rackStillHas ? 1 : 0;
        const zone = to.zone === 'set' || to.zone === 'rack' ? 0 : to.zone === 'cell' ? 1 : 2;
        // Tiles dropped into a set that still holds tiles bound elsewhere (an invalid mix, or as many strays as tiles that stay): a muddle to undo later.
        const landed = next.working.table.find((x) => x.includes(u.tiles[0])) ?? [];
        const own = landed.filter((x) => tgtOf.get(x) === u.tgt).length;
        const stray = landed.length - own;
        const muddle = u.tgt >= 0 && stray > 0 && (stray >= own || !isValid(landed)) ? 1 : 0;
        // Reaching the target's look early (with the other copy of a tile) ends the plan: best of all.
        const arrived = faces === goal ? 0 : 1;
        const rank = [arrived, d < d0 ? 0 : 1, muddle, d, home, invalid, parked, zone, u.tiles.length];
        if (!best || lexLess(rank, best.rank)) best = { w: next.working, u, action, rank, key };
      }
    }
    // Stuck, or wandering away from the target: use the plain plan.
    if (!best || (best.rank[0] === 1 && best.rank[3] > d0 + 1)) return fallback();
    steps.push(describe(w, best.w, best.u, best.action));
    seen.add(best.key);
    w = best.w;
  }
  return done();
}

/** The steps from `working` to `target` (see buildSteps). `stats.fallback` says whether the plain plan was used; `force` uses it (tests). */
export function planSteps(state: GameState, target: TileId[][], working: Working = state.working, stats?: { fallback?: boolean; force?: boolean }): HintStep[] {
  const built = buildSteps(state, target, working, stats?.force);
  if (stats) stats.fallback = built.fallback;
  return built.steps;
}

/**
 * The plain plan: each target set not yet on the table is built from its
 * sources, one source (the rack, or one table set) per step. Copies are chosen
 * as it goes (a set that already looks right is kept, a tile from the table is
 * used before its twin on the rack), so no step merely swaps two copies. A
 * whole table set that belongs to it stays where it is and the rest join it;
 * otherwise the first source starts it in an empty spot. Then tiles go back to
 * the rack.
 */
function fallbackSteps(state: GameState, target: TileId[][], working: Working): { steps: HintStep[]; target: TileId[][] } {
  const at = (w: Working): GameState => ({ ...state, working: w, error: null, errorCode: null, errorParams: null, undo: undefined });
  const startTable = new Set(state.table.flat());
  const opened = state.players[state.current].hasMelded;
  const steps: HintStep[] = [];
  let w = working;
  const locked = new Set<TileId>();
  const apply = (u: Unit, to: DropTarget) => {
    const action = moveAction(u.tiles, to);
    const next = reducer(at(w), action);
    if (next.error) throw new Error(`Hint step refused: ${next.error}`);
    steps.push(describe(w, next.working, u, action));
    w = next.working;
  };
  const srcOf = (t: TileId) => (w.rack.includes(t) ? -1 : w.table.findIndex((s) => s.includes(t)));
  target.forEach((n, i) => {
    const kept = w.table.find((s) => !s.some((t) => locked.has(t)) && faceKey(s) === faceKey(n));
    if (kept) return void kept.forEach((t) => locked.add(t));
    // Pick a copy of each face: start-table tiles first (they cannot go back to the rack), then other table tiles, then the rack.
    // Before the initial meld the start table may not be touched, so only an untouched set (kept above) uses its tiles.
    const free = [...w.table.flat(), ...w.rack].filter((t) => !locked.has(t) && (opened || !startTable.has(t)));
    const rank = (t: TileId) => (startTable.has(t) ? 0 : w.rack.includes(t) ? 2 : 1);
    const tiles = ordered(n, state).map((face) => {
      const pick = free.filter((t) => tileKey(t) === tileKey(face)).sort((a, b) => rank(a) - rank(b) || (a === face ? -1 : b === face ? 1 : 0))[0];
      free.splice(free.indexOf(pick), 1);
      return pick;
    });
    tiles.forEach((t) => locked.add(t));
    const groups = new Map<number, TileId[]>();
    for (const t of tiles) groups.set(srcOf(t), [...(groups.get(srcOf(t)) ?? []), t]);
    const anchorSrc = [...groups.keys()].find((k) => k >= 0 && w.table[k].length === groups.get(k)!.length);
    let anchor: TileId | null = anchorSrc === undefined ? null : groups.get(anchorSrc)![0];
    for (const [src, part] of groups) {
      if (src === anchorSrc) continue;
      const u = { tiles: part, src: srcOf(part[0]), tgt: i };
      if (anchor === null) {
        apply(u, { zone: 'new' });
        anchor = part[0];
      } else apply(u, { zone: 'set', set: w.table.findIndex((s) => s.includes(anchor!)) });
    }
  });
  for (const t of w.table.flat().filter((x) => !locked.has(x))) apply({ tiles: [t], src: srcOf(t), tgt: -1 }, { zone: 'rack' });
  nameTechniques(steps, state);
  return { steps, target: w.table.map((s) => ordered(s, state)) };
}

/**
 * A hint as steps. `state` is the hinted player's game at their turn start
 * (`state.current` is that player); `working` is their table and rack now
 * (default: the turn start), so a hint asked mid-turn starts from what is on
 * the table.
 */
export function hintPlan(state: GameState, hint: Hint, working: Working = state.working): StepPlan {
  if (hint.kind !== 'play') return { kind: hint.kind };
  const { steps, target } = buildSteps(state, hintTarget(state, hint.move), working);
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

/** Is the turn after every step one End turn accepts? The UI shows no steps for a plan that fails this. */
export function stepsEndOk(state: GameState, steps: readonly HintStep[]): boolean {
  const last = steps.length ? steps[steps.length - 1].after : state.working;
  return checkTurn(state, last).ok;
}

/** Longest stretch of steps one part of a hint shows. */
export const PART_STEPS = 6;

/**
 * A long hint in parts a person can hold in their head, at most PART_STEPS
 * steps each. A part ends, by preference, where every set on the table is
 * valid (the latest such point in reach: End turn could accept the table
 * there, rules permitting); failing that, where a set of the target is
 * finished (a visible sub-goal); failing that, after PART_STEPS steps. A hint
 * of PART_STEPS steps or fewer is one part. Returns [start, end) step ranges.
 */
export function stepParts(steps: readonly HintStep[], target: readonly TileId[][], rules?: RuleSet): [number, number][] {
  if (steps.length <= PART_STEPS) return [[0, steps.length]];
  const goal = new Map<string, number>();
  for (const s of target) goal.set(faceKey(s), (goal.get(faceKey(s)) ?? 0) + 1);
  const finished = (table: readonly TileId[][]) => {
    const left = new Map(goal);
    let n = 0;
    for (const s of table) {
      const k = faceKey(s);
      const c = left.get(k) ?? 0;
      if (c > 0) {
        left.set(k, c - 1);
        n++;
      }
    }
    return n;
  };
  const allValid = (table: readonly TileId[][]) => !!rules && table.every((s) => analyzeSet(s, rules).valid);
  const parts: [number, number][] = [];
  let start = 0;
  while (start < steps.length) {
    if (steps.length - start <= PART_STEPS) {
      parts.push([start, steps.length]);
      break;
    }
    // Candidate ends (exclusive) within reach: at least 2 steps, at most PART_STEPS.
    let end = -1;
    for (let e = Math.min(start + PART_STEPS, steps.length - 1); e >= start + 2 && end < 0; e--) if (allValid(steps[e - 1].after.table)) end = e;
    for (let e = start + 2; e <= start + PART_STEPS && end < 0; e++) if (finished(steps[e - 1].after.table) > finished(steps[e - 1].before.table)) end = e;
    if (end < 0) end = start + PART_STEPS;
    parts.push([start, end]);
    start = end;
  }
  // A last part of one step joins the one before when that stays within the limit.
  if (parts.length > 1) {
    const [a, b] = [parts[parts.length - 2], parts[parts.length - 1]];
    if (b[1] - b[0] === 1 && b[1] - a[0] <= PART_STEPS) parts.splice(-2, 2, [a[0], b[1]]);
  }
  return parts;
}
