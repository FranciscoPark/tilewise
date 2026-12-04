import { type GameState, type WorkingInput, checkTurn } from './game.ts';
import { type RuleSet, maxGroupSize } from './rules.ts';
import { analyzeSet } from './sets.ts';
import { type TileId, tileInfo, tileKey } from './tiles.ts';

/*
 * A simple, legal, bounded computer player.
 *  - Before melding: find disjoint rack-only sets worth >= the meld threshold.
 *  - After melding: play as many rack tiles as possible in new sets, then lay
 *    single tiles onto table sets (extend, split a long run, or borrow a spare
 *    tile from a table set to complete a pair from the rack).
 * Every candidate turn is checked with the same checkTurn() a human turn uses,
 * so the bot can never leave the table invalid.
 */

interface Candidate {
  keys: string[];
  jokers: number;
  points: number;
}

const MAX_JOKERS_PER_SET = 2;
const SEARCH_BUDGET = 20000;
const IMPROVE_ROUNDS = 40;

function countRack(rack: readonly TileId[]) {
  const byKey = new Map<string, TileId[]>();
  const jokers: TileId[] = [];
  for (const id of rack) {
    if (tileInfo(id).joker) jokers.push(id);
    else {
      const k = tileKey(id);
      const list = byKey.get(k);
      if (list) list.push(id);
      else byKey.set(k, [id]);
    }
  }
  return { byKey, jokers };
}

/** Every group/run formable from the rack (by colour/number key), with up to 2 jokers. */
export function enumerateCandidates(rack: readonly TileId[], rules: RuleSet): Candidate[] {
  const { byKey, jokers } = countRack(rack);
  const maxJ = Math.min(jokers.length, MAX_JOKERS_PER_SET);
  const out: Candidate[] = [];
  const has = (c: string, n: number) => byKey.has(`${c}.${n}`);

  // Groups: subsets of present colours for each number.
  for (let n = rules.minNumber; n <= rules.maxNumber; n++) {
    const colors = rules.colors.filter((c) => has(c, n));
    const m = colors.length;
    for (let mask = 1; mask < 1 << m; mask++) {
      const chosen = colors.filter((_, i) => mask & (1 << i));
      for (let j = 0; j <= maxJ; j++) {
        const size = chosen.length + j;
        if (size < rules.minSetSize || size > maxGroupSize(rules)) continue;
        out.push({ keys: chosen.map((c) => `${c}.${n}`), jokers: j, points: n * size });
      }
    }
  }
  // Runs: every window per colour whose holes can be filled with jokers.
  for (const c of rules.colors) {
    for (let start = rules.minNumber; start <= rules.maxNumber; start++) {
      const keys: string[] = [];
      let holes = 0;
      let points = 0;
      for (let end = start; end <= rules.maxNumber; end++) {
        if (has(c, end)) keys.push(`${c}.${end}`);
        else holes++;
        points += end;
        if (holes > maxJ) break;
        const len = end - start + 1;
        if (len >= rules.minSetSize && keys.length > 0) out.push({ keys: [...keys], jokers: holes, points });
      }
    }
  }
  return out;
}

/** Bounded DFS for a disjoint selection of candidates maximising `score`. */
export function bestPacking(
  rack: readonly TileId[],
  rules: RuleSet,
  score: (tiles: number, points: number) => number,
  budget = SEARCH_BUDGET,
  deadline = Infinity,
): Candidate[] {
  const cands = enumerateCandidates(rack, rules).sort(
    (a, b) => b.keys.length + b.jokers - (a.keys.length + a.jokers) || b.points - a.points,
  );
  const { byKey, jokers } = countRack(rack);
  const counts = new Map<string, number>();
  for (const [k, v] of byKey) counts.set(k, v.length);
  let jokersLeft = jokers.length;
  let best: Candidate[] = [];
  let bestScore = 0;
  let nodes = 0;
  const chosen: Candidate[] = [];

  const fits = (c: Candidate) => c.jokers <= jokersLeft && c.keys.every((k) => (counts.get(k) ?? 0) > 0);
  const take = (c: Candidate, d: number) => {
    jokersLeft -= c.jokers * d;
    for (const k of c.keys) counts.set(k, (counts.get(k) ?? 0) - d);
  };

  const dfs = (i: number, tiles: number, points: number) => {
    if (++nodes > budget) return;
    if ((nodes & 255) === 0 && Date.now() > deadline) nodes = budget + 1;
    const s = score(tiles, points);
    if (s > bestScore) {
      bestScore = s;
      best = [...chosen];
    }
    for (let k = i; k < cands.length; k++) {
      const c = cands[k];
      if (!fits(c)) continue;
      take(c, 1);
      chosen.push(c);
      dfs(k, tiles + c.keys.length + c.jokers, points + c.points); // k (not k+1): duplicates allowed
      chosen.pop();
      take(c, -1);
      if (nodes > budget) return;
    }
  };
  dfs(0, 0, 0);
  return best;
}

/** Turn a packing into concrete tile-ID sets, removing those tiles from the rack. */
export function materialise(packing: Candidate[], rack: TileId[]): { sets: TileId[][]; rack: TileId[] } {
  const { byKey, jokers } = countRack(rack);
  const used = new Set<TileId>();
  const sets = packing.map((c) => {
    const set: TileId[] = c.keys.map((k) => {
      const id = byKey.get(k)!.shift()!;
      used.add(id);
      return id;
    });
    for (let j = 0; j < c.jokers; j++) {
      const id = jokers.shift()!;
      used.add(id);
      set.push(id);
    }
    return set;
  });
  return { sets, rack: rack.filter((t) => !used.has(t)) };
}

/** Try to place rack tiles onto the table one at a time. Mutates table/rack. */
export function layOff(table: TileId[][], rack: TileId[], rules: RuleSet): boolean {
  let changed = false;
  for (let round = 0; round < IMPROVE_ROUNDS; round++) {
    const step = addSingle(table, rack, rules) || splitRun(table, rack, rules) || borrowSpare(table, rack, rules);
    if (!step) break;
    changed = true;
  }
  return changed;
}

function removeFrom(rack: TileId[], id: TileId) {
  rack.splice(rack.indexOf(id), 1);
}

/** Append one rack tile to a table set where it stays valid (numbered tiles first, jokers last). */
function addSingle(table: TileId[][], rack: TileId[], rules: RuleSet): boolean {
  const order = [...rack].sort((a, b) => Number(tileInfo(a).joker) - Number(tileInfo(b).joker));
  for (const t of order) {
    // A joker is only laid off when it is the last tile, to go out.
    if (tileInfo(t).joker && rack.length > 1) continue;
    for (let i = 0; i < table.length; i++) {
      const a = analyzeSet([...table[i], t], rules);
      if (a.valid) {
        table[i] = a.ordered!;
        removeFrom(rack, t);
        return true;
      }
    }
  }
  return false;
}

/** Insert a tile into the middle of a long run by splitting it: 3-4-5-6-7 + 5 => 3-4-5 / 5-6-7. */
function splitRun(table: TileId[][], rack: TileId[], rules: RuleSet): boolean {
  for (const t of rack) {
    const ti = tileInfo(t);
    if (ti.joker) continue;
    for (let i = 0; i < table.length; i++) {
      const a = analyzeSet(table[i], rules);
      if (a.kind !== 'run' || a.ordered!.length < 2 * rules.minSetSize - 1) continue;
      const first = a.ordered!.find((id) => !tileInfo(id).joker)!;
      const fi = tileInfo(first);
      if (fi.joker || fi.color !== ti.color) continue;
      const pos = a.values!.indexOf(ti.number);
      if (pos < 0) continue;
      const left = [...a.ordered!.slice(0, pos), t];
      const right = a.ordered!.slice(pos);
      if (left.length < rules.minSetSize || right.length < rules.minSetSize) continue;
      const la = analyzeSet(left, rules);
      const ra = analyzeSet(right, rules);
      if (!la.valid || !ra.valid) continue;
      table.splice(i, 1, la.ordered!, ra.ordered!);
      removeFrom(rack, t);
      return true;
    }
  }
  return false;
}

/** Complete a rack pair with a tile a table set can spare (end of a 4+ run, or one of a 4-group). */
function borrowSpare(table: TileId[][], rack: TileId[], rules: RuleSet): boolean {
  const spares: { set: number; tile: TileId }[] = [];
  for (let i = 0; i < table.length; i++) {
    const s = table[i];
    if (s.length <= rules.minSetSize) continue;
    const a = analyzeSet(s, rules);
    const options = a.kind === 'run' ? [a.ordered![0], a.ordered![a.ordered!.length - 1]] : a.ordered!;
    for (const tile of options) {
      if (tileInfo(tile).joker) continue;
      if (analyzeSet(s.filter((x) => x !== tile), rules).valid) spares.push({ set: i, tile });
    }
  }
  if (spares.length === 0) return false;
  const real = rack.filter((t) => !tileInfo(t).joker);
  for (let x = 0; x < real.length; x++) {
    for (let y = x + 1; y < real.length; y++) {
      const a = tileInfo(real[x]);
      const b = tileInfo(real[y]);
      if (a.joker || b.joker) continue;
      const plausible =
        (a.number === b.number && a.color !== b.color) ||
        (a.color === b.color && Math.abs(a.number - b.number) <= 2 && a.number !== b.number);
      if (!plausible) continue;
      for (const sp of spares) {
        const trio = [real[x], real[y], sp.tile];
        const ta = analyzeSet(trio, rules);
        if (!ta.valid) continue;
        table[sp.set] = analyzeSet(table[sp.set].filter((t) => t !== sp.tile), rules).ordered!;
        table.push(ta.ordered!);
        removeFrom(rack, real[x]);
        removeFrom(rack, real[y]);
        return true;
      }
    }
  }
  return false;
}

/** Plan a full turn for the current player. Returns the working state to submit, or null to draw. */
export function planBotTurn(state: GameState): WorkingInput | null {
  const rules = state.rules;
  const player = state.players[state.current];
  const rack = [...player.rack];
  const table = state.table.map((s) => [...s]);

  if (!player.hasMelded) {
    const packing = bestPacking(rack, rules, (_tiles, points) => points);
    const pts = packing.reduce((s, c) => s + c.points, 0);
    if (pts < rules.initialMeldPoints) return null;
    const m = materialise(packing, rack);
    const working = { table: [...table, ...m.sets], rack: m.rack };
    return checkTurn(state, working).ok ? working : null;
  }

  const packing = bestPacking(rack, rules, (tiles, points) => tiles * 1000 + points);
  const m = materialise(packing, rack);
  const full: WorkingInput = { table: [...table, ...m.sets].map((s) => [...s]), rack: [...m.rack] };
  layOff(full.table, full.rack, rules);
  if (checkTurn(state, full).ok) return full;
  // Fallback: new sets only (no table manipulation).
  const simple: WorkingInput = { table: [...table, ...m.sets], rack: m.rack };
  if (m.sets.length > 0 && checkTurn(state, simple).ok) return simple;
  return null;
}
