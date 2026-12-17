import { bestPacking, layOff, materialise, planBotTurn } from './bot.ts';
import type { GameState, WorkingInput } from './game.ts';
import { checkTurn } from './game.ts';
import type { RuleSet } from './rules.ts';
import { analyzeSet } from './sets.ts';
import { type TileId, tileInfo, tileKey } from './tiles.ts';

/*
 * The Hard computer player's table search.
 *
 * Tiles are counted by colour/number key (copies are interchangeable), so a
 * table re-arrangement is an exact-cover problem: every table tile must end up
 * in a valid set, and as many rack tiles as possible should join them.
 *
 * The whole table is usually too big to re-solve from scratch inside the time
 * budget, so the search works on neighbourhoods: for a rack tile it takes the
 * handful of table sets that could interact with it (same number, or same
 * colour and nearby numbers), dissolves them, and re-partitions those tiles
 * plus any rack tiles with a bounded depth-first search. Any improvement is
 * kept and the loop goes on until nothing improves or time is up.
 */

export interface SolveOptions {
  /** Value of putting a rack joker on the table (negative = prefer to keep it). */
  jokerValue: number;
  /** DFS node budget for one neighbourhood. */
  nodes: number;
  deadline: number;
}

interface Counts {
  /** Per key index: copies that must be placed (table tiles). */
  req: Int8Array;
  /** Per key index: copies that may be placed (rack tiles). */
  opt: Int8Array;
  reqJ: number;
  optJ: number;
}

interface PlannedSet {
  /** Key index per position, -1 = joker. */
  keys: number[];
  /** Per position: true when taken from the rack (optional). */
  fromRack: boolean[];
}

const MAX_JOKERS_IN_SET = 2;

function keyIndex(rules: RuleSet, color: string, n: number) {
  return rules.colors.indexOf(color) * (rules.maxNumber - rules.minNumber + 1) + (n - rules.minNumber);
}

/**
 * Best re-partition of `required` tiles (all must be used) plus some of
 * `optional` tiles (maximising their value). Returns the sets as tile IDs and
 * the optional tiles used, or null when no full cover was found in budget.
 */
export function solveCover(required: TileId[], optional: TileId[], rules: RuleSet, opts: SolveOptions): { sets: TileId[][]; used: TileId[]; value: number } | null {
  const span = rules.maxNumber - rules.minNumber + 1;
  const K = rules.colors.length * span;
  const c: Counts = { req: new Int8Array(K), opt: new Int8Array(K), reqJ: 0, optJ: 0 };
  for (const id of required) {
    const t = tileInfo(id);
    if (t.joker) c.reqJ++;
    else c.req[keyIndex(rules, t.color, t.number)]++;
  }
  for (const id of optional) {
    const t = tileInfo(id);
    if (t.joker) c.optJ++;
    else c.opt[keyIndex(rules, t.color, t.number)]++;
  }
  const realValue = (k: number) => 1 + ((k % span) + rules.minNumber) / 100;
  let optLeftValue = 0;
  for (let k = 0; k < K; k++) optLeftValue += c.opt[k] * realValue(k);
  optLeftValue += Math.max(0, opts.jokerValue) * c.optJ;

  const chosen: PlannedSet[] = [];
  let best: { sets: PlannedSet[]; value: number } | null = null;
  let nodes = 0;
  let value = 0;
  const groupMax = rules.colors.length;

  const take = (k: number): boolean | null => {
    // Take one copy of key k: a table copy first (it must be used anyway), else a rack copy.
    if (c.req[k] > 0) {
      c.req[k]--;
      return false;
    }
    if (c.opt[k] > 0) {
      c.opt[k]--;
      value += realValue(k);
      optLeftValue -= realValue(k);
      return true;
    }
    return null;
  };
  const giveBack = (k: number, fromRack: boolean) => {
    if (fromRack) {
      c.opt[k]++;
      value -= realValue(k);
      optLeftValue += realValue(k);
    } else c.req[k]++;
  };
  const takeJoker = (): boolean | null => {
    if (c.reqJ > 0) {
      c.reqJ--;
      return false;
    }
    if (c.optJ > 0) {
      c.optJ--;
      value += opts.jokerValue;
      optLeftValue -= Math.max(0, opts.jokerValue);
      return true;
    }
    return null;
  };
  const giveBackJoker = (fromRack: boolean) => {
    if (fromRack) {
      c.optJ++;
      value -= opts.jokerValue;
      optLeftValue += Math.max(0, opts.jokerValue);
    } else c.reqJ++;
  };

  /** Lay `keys` (-1 = joker) as a set, recurse, undo. */
  const tryKeys = (keys: number[]) => {
    const fromRack: boolean[] = [];
    let ok = true;
    let jokers = 0;
    for (const k of keys) {
      const r = k < 0 ? takeJoker() : take(k);
      if (r === null) {
        ok = false;
        break;
      }
      if (k < 0) jokers++;
      fromRack.push(r);
    }
    if (ok && jokers <= MAX_JOKERS_IN_SET) {
      chosen.push({ keys, fromRack });
      dfs();
      chosen.pop();
    }
    for (let i = fromRack.length - 1; i >= 0; i--) {
      if (keys[i] < 0) giveBackJoker(fromRack[i]);
      else giveBack(keys[i], fromRack[i]);
    }
  };

  const avail = (k: number) => c.req[k] + c.opt[k];
  const jokersAvail = () => c.reqJ + c.optJ;

  const dfs = (): void => {
    if (++nodes > opts.nodes) return;
    if ((nodes & 127) === 0 && Date.now() > opts.deadline) {
      nodes = opts.nodes + 1;
      return;
    }
    // Bound: even using every remaining rack tile cannot beat the best.
    if (best && value + optLeftValue <= best.value + 1e-9) return;
    let k = -1;
    for (let i = 0; i < K; i++)
      if (c.req[i] > 0) {
        k = i;
        break;
      }
    if (k < 0) {
      if (c.reqJ > 0) {
        // A table joker freed by the rearrangement: build a new set around it with rack tiles...
        for (let o = 0; o < K && nodes <= opts.nodes; o++) {
          if (c.opt[o] === 0) continue;
          for (const cand of optionsFor(o)) {
            if (!cand.includes(-1)) continue;
            tryKeys(cand);
            if (nodes > opts.nodes) return;
          }
        }
        // ...or add it to one of the planned sets.
        placeLeftoverJokers();
        return;
      }
      if (!best || value > best.value) best = { sets: chosen.map((s) => ({ keys: [...s.keys], fromRack: [...s.fromRack] })), value };
      return;
    }
    for (const o of optionsFor(k)) {
      tryKeys(o);
      if (nodes > opts.nodes) return;
    }
  };

  /** Candidate sets containing key k (groups of its number, runs of its colour through it), best first. */
  const optionsFor = (k: number): number[][] => {
    const color = Math.floor(k / span);
    const n = (k % span) + rules.minNumber;
    const options: number[][] = [];
    // Groups with this tile: other colours of the same number, plus jokers.
    const others: number[] = [];
    for (let ci = 0; ci < rules.colors.length; ci++) if (ci !== color && avail(ci * span + (n - rules.minNumber)) > 0) others.push(ci * span + (n - rules.minNumber));
    const m = others.length;
    for (let mask = 0; mask < 1 << m; mask++) {
      const pick = others.filter((_, i) => mask & (1 << i));
      for (let j = 0; j <= Math.min(MAX_JOKERS_IN_SET, jokersAvail()); j++) {
        const size = 1 + pick.length + j;
        if (size < rules.minSetSize || size > groupMax) continue;
        options.push([k, ...pick, ...Array(j).fill(-1)]);
      }
    }
    // Runs of this colour through n (lower numbers can only come from the rack or jokers: their table copies are covered).
    for (let s = Math.max(rules.minNumber, n - (span - 1)); s <= n; s++) {
      const keys: number[] = [];
      let jokers = 0;
      let possible = true;
      for (let x = s; x < n; x++) {
        const kk = color * span + (x - rules.minNumber);
        if (avail(kk) > 0) keys.push(kk);
        else if (jokers < Math.min(MAX_JOKERS_IN_SET, jokersAvail())) {
          keys.push(-1);
          jokers++;
        } else {
          possible = false;
          break;
        }
      }
      if (!possible) continue;
      keys.push(k);
      for (let e = n; e <= rules.maxNumber; e++) {
        if (e > n) {
          const kk = color * span + (e - rules.minNumber);
          if (avail(kk) > 0) keys.push(kk);
          else if (jokers < Math.min(MAX_JOKERS_IN_SET, jokersAvail())) {
            keys.push(-1);
            jokers++;
          } else break;
        }
        if (keys.length >= rules.minSetSize && keys[keys.length - 1] !== -1 && keys[0] !== -1) options.push([...keys]);
        else if (keys.length >= rules.minSetSize && (keys[0] === -1 || keys[keys.length - 1] === -1)) options.push([...keys]);
      }
    }
    // Prefer options that take more rack tiles, then longer ones.
    const rackShare = (o: number[]) => o.reduce((a, kk) => a + (kk >= 0 && c.req[kk] === 0 ? 1 : 0), 0);
    options.sort((a, b) => rackShare(b) - rackShare(a) || b.length - a.length);
    return options;
  };

  /** Leaf with table jokers still to place: add each to a planned set where it fits. */
  const placeLeftoverJokers = () => {
    const sets = chosen.map((s) => ({ keys: [...s.keys], fromRack: [...s.fromRack] }));
    let left = c.reqJ;
    for (const s of sets) {
      while (left > 0 && s.keys.filter((x) => x < 0).length < MAX_JOKERS_IN_SET) {
        const ids = s.keys.map((kk) => (kk < 0 ? 'J.9' : `${rules.colors[Math.floor(kk / span)]}.${(kk % span) + rules.minNumber}.9`));
        if (!analyzeSet([...ids, 'J.8'], rules).valid) break;
        s.keys.push(-1);
        s.fromRack.push(false);
        left--;
      }
      if (left === 0) break;
    }
    if (left > 0) return;
    if (!best || value > best.value) best = { sets, value };
  };

  dfs();
  if (!best) return null;
  // Turn keys back into concrete tile IDs.
  const pools = new Map<string, TileId[]>();
  const add = (id: TileId, rack: boolean) => {
    const k = `${rack ? 'r' : 't'}:${tileKey(id)}`;
    const l = pools.get(k);
    if (l) l.push(id);
    else pools.set(k, [id]);
  };
  for (const id of required) add(id, false);
  for (const id of optional) add(id, true);
  const used: TileId[] = [];
  const sets: TileId[][] = [];
  for (const s of (best as { sets: PlannedSet[] }).sets) {
    const ids = s.keys.map((kk, i) => {
      const key = kk < 0 ? 'J' : `${rules.colors[Math.floor(kk / span)]}.${(kk % span) + rules.minNumber}`;
      const id = pools.get(`${s.fromRack[i] ? 'r' : 't'}:${key}`)!.shift()!;
      if (s.fromRack[i]) used.push(id);
      return id;
    });
    const a = analyzeSet(ids, rules);
    if (!a.valid) return null;
    sets.push(a.ordered!);
  }
  return { sets, used, value: (best as { value: number }).value };
}

/** Table sets that could interact with tile `t` (same number, or same colour within `reach`). */
function neighbourhood(table: TileId[][], t: TileId, reach: number, max: number): number[] {
  const ti = tileInfo(t);
  if (ti.joker) return [];
  const scored: { i: number; d: number }[] = [];
  table.forEach((set, i) => {
    let d = Infinity;
    for (const id of set) {
      const x = tileInfo(id);
      if (x.joker) continue;
      if (x.number === ti.number) d = Math.min(d, 0.5);
      if (x.color === ti.color && Math.abs(x.number - ti.number) <= reach) d = Math.min(d, Math.abs(x.number - ti.number));
    }
    if (d < Infinity) scored.push({ i, d });
  });
  scored.sort((a, b) => a.d - b.d || table[a.i].length - table[b.i].length);
  return scored.slice(0, max).map((s) => s.i);
}

/**
 * Improve a working table by neighbourhood re-solves. Mutates nothing; returns
 * the new table and rack. `deadline` bounds the whole loop.
 */
export function rearrange(table: TileId[][], rack: TileId[], rules: RuleSet, opts: { jokerValue: number; deadline: number; search?: HardSearch }): { table: TileId[][]; rack: TileId[] } {
  const search = opts.search ?? FULL_SEARCH;
  let T = table.map((s) => [...s]);
  let R = [...rack];
  if (search.reworkSets <= 0) return { table: T, rack: R };
  // Small tables: one global solve first.
  if (T.flat().length <= search.globalTiles) {
    const r = solveCover(T.flat(), R, rules, { jokerValue: opts.jokerValue, nodes: 40000, deadline: opts.deadline });
    if (r && r.used.length > 0 && r.value > 0) {
      T = r.sets;
      R = R.filter((x) => !r.used.includes(x));
    }
  }
  let improved = true;
  while (improved && Date.now() < opts.deadline && R.length > 0) {
    improved = false;
    const order = [...R].filter((x) => !tileInfo(x).joker).sort((a, b) => {
      const ta = tileInfo(a);
      const tb = tileInfo(b);
      return (tb.joker ? 0 : tb.number) - (ta.joker ? 0 : ta.number);
    });
    for (const t of order) {
      if (Date.now() > opts.deadline) break;
      for (const [reach, max] of neighbourhoodSizes(search.reworkSets)) {
        const idx = neighbourhood(T, t, reach, max);
        if (idx.length === 0) continue;
        const req = idx.flatMap((i) => T[i]);
        const r = solveCover(req, R, rules, { jokerValue: opts.jokerValue, nodes: 6000, deadline: opts.deadline });
        if (r && r.used.length > 0 && r.value > 0) {
          const keep = T.filter((_, i) => !idx.includes(i));
          T = [...keep, ...r.sets];
          const used = new Set(r.used);
          R = R.filter((x) => !used.has(x));
          improved = true;
          break;
        }
      }
      if (improved) break;
    }
  }
  return { table: T, rack: R };
}

/** How far the Hard search may rework the table (the hint always uses the full search). */
export interface HardSearch {
  /** Most table sets one re-solve dissolves (0 = never rearranges, only lays its own sets and single tiles). */
  reworkSets: number;
  /** Re-solve the whole table at once while it holds at most this many tiles. */
  globalTiles: number;
}

export const FULL_SEARCH: HardSearch = { reworkSets: 7, globalTiles: 24 };

/** The re-solve neighbourhoods tried for each rack tile: [colour reach, most sets], near ones first. */
function neighbourhoodSizes(reworkSets: number): (readonly [number, number])[] {
  if (reworkSets <= 4) return [[2, reworkSets]];
  return [
    [2, 4],
    [3, reworkSets],
  ];
}

/** Time budget for one Hard turn (ms). Typical turns finish far sooner: the search stops when nothing improves. */
export const HARD_BUDGET_MS = 180;

const isJ = (id: TileId) => tileInfo(id).joker;

/**
 * Plan a Hard turn: the WorkingInput to submit, or null to draw.
 *
 *  - Opening: the meld with the most tiles that still reaches the threshold,
 *    using jokers only when the meld needs them.
 *  - Later: rack-only sets, then neighbourhood re-solves of the table (splits,
 *    recombinations, freeing and reusing table jokers), then single lay-offs.
 *    Its own jokers stay on the rack unless they help it go out or an
 *    opponent is close to going out (then their 30-point penalty matters more).
 *  - Several candidate plans (including the Easy plan) are scored and the best
 *    legal one is played. Every plan is checked with checkTurn.
 *  - `search` bounds the table re-solves: the hint uses the full search, the
 *    Hard level a smaller one (HARD_PROFILE in levels.ts).
 */
export function planHardTurn(state: GameState, budgetMs = HARD_BUDGET_MS, search: HardSearch = FULL_SEARCH): WorkingInput | null {
  const rules = state.rules;
  const player = state.players[state.current];
  const rack = [...player.rack];
  const table = state.table.map((s) => [...s]);
  const deadline = Date.now() + budgetMs;
  const legal = (w: WorkingInput) => checkTurn(state, w).ok;
  const opponents = state.players.filter((p) => p.seat !== state.current).map((p) => p.rack.length);
  const danger = opponents.length > 0 && Math.min(...opponents) <= 4;

  if (!player.hasMelded) {
    const thr = rules.initialMeldPoints;
    const score = (tiles: number, points: number) => (points >= thr ? 1e6 + tiles * 1000 + points : points);
    const attempt = (tiles: TileId[]) => {
      const packing = bestPacking(tiles, rules, score, 20000, deadline);
      const pts = packing.reduce((s, c) => s + c.points, 0);
      if (pts < thr) return null;
      const m = materialise(packing, tiles);
      const held = rack.filter((x) => !tiles.includes(x));
      const w = { table: [...table, ...m.sets], rack: [...m.rack, ...held] };
      return legal(w) ? w : null;
    };
    // Keep jokers if the meld works without them.
    return attempt(rack.filter((x) => !isJ(x))) ?? attempt(rack);
  }

  const plans: WorkingInput[] = [];
  const easy = planBotTurn(state);
  if (easy) plans.push(easy);
  const pipeline = (useJokers: boolean, jokerValue: number) => {
    const avail = useJokers ? rack : rack.filter((x) => !isJ(x));
    const held = rack.filter((x) => !avail.includes(x));
    const packing = bestPacking(avail, rules, (tiles, points) => tiles * 1000 + points, 20000, deadline);
    const m = materialise(packing, avail);
    const r = rearrange([...table, ...m.sets], m.rack, rules, { jokerValue, deadline, search });
    const T = r.table.map((s) => [...s]);
    const R = [...r.rack];
    layOff(T, R, rules);
    const w = { table: T, rack: [...R, ...held] };
    if (legal(w)) plans.push(w);
  };
  pipeline(false, -0.8);
  if (rack.some(isJ) && Date.now() < deadline) pipeline(true, danger ? 0.2 : 0.05);

  const value = (w: WorkingInput) => {
    const left = w.rack;
    if (left.length === 0) return 1e9;
    const playedTiles = rack.filter((x) => !left.includes(x));
    const jokersPlayed = playedTiles.filter(isJ).length;
    const pts = playedTiles.reduce((s, x) => {
      const t = tileInfo(x);
      return s + (t.joker ? 0 : t.number);
    }, 0);
    // A joker is worth playing only when it brings out at least two real tiles (or an opponent is close to going out).
    return (playedTiles.length - jokersPlayed) * 100 + pts + jokersPlayed * (danger ? 30 : -120);
  };
  let best: WorkingInput | null = null;
  let bestValue = 0;
  for (const p of plans) {
    const v = value(p);
    if (v > bestValue) {
      best = p;
      bestValue = v;
    }
  }
  return best;
}
