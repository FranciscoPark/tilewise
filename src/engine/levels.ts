import { bestPacking, materialise, planBotTurn } from './bot.ts';
import { type Action, type BotLevel, type GameState, type WorkingInput, checkTurn } from './game.ts';
import { HARD_BUDGET_MS, type HardSearch, planHardTurn } from './hardBot.ts';
import { randomBelow, randomFloat, seededSource } from './rng.ts';
import { analyzeSet } from './sets.ts';
import { type TileId, tileInfo } from './tiles.ts';

/*
 * Computer player levels, weakest to strongest:
 *   beginner  plays complete sets from its own rack only, a few at a time, often misses a play, opens late
 *   easy      like beginner but also adds a tile to a table set when one fits; misses less, opens sooner
 *   normal    the original simple bot (plays everything it can, lays off, small table tricks)
 *   hard      rearranges up to three table sets at a time (hardBot.ts), and on some turns does not look
 *
 * The two weak levels are built from human-like "levers" (WeakProfile), and
 * Hard from a smaller search and an occasional miss (HardProfile). Their
 * randomness is derived from the game's secret botKey, the turn and the seat,
 * so a seeded game replays exactly (tests, simulation) without adding RNG
 * state to GameState, and nobody without the key can predict it.
 * Every plan still goes through checkTurn(), so a weak bot never leaves an
 * invalid table; and when the pool is (nearly) empty it stops holding back, so a weak
 * bot cannot stall a game that could still be won.
 */

export const BOT_LEVELS: readonly BotLevel[] = ['beginner', 'easy', 'normal', 'hard'];

/** Default level for new solo games and for lobby bot seats. */
export const DEFAULT_BOT_LEVEL: BotLevel = 'easy';

/**
 * Level used whenever the computer temporarily stands in for a human: the host
 * handing an absent player's seat to the computer, and the per-player Auto
 * (autoplay) switch. Fixed by design; the lobby setting does not apply.
 */
export const SUBSTITUTE_LEVEL: BotLevel = 'easy';

/** Level of a seat with no level recorded (games created before levels existed played the original bot). */
export const UNSET_LEVEL: BotLevel = 'normal';

export function isBotLevel(x: unknown): x is BotLevel {
  return typeof x === 'string' && (BOT_LEVELS as readonly string[]).includes(x);
}

/**
 * Read a level saved before there were four levels (stored data version 1):
 * the old 'easy' bot is today's 'normal', 'hard' is unchanged.
 */
export function migrateLegacyLevel(x: unknown): BotLevel {
  if (x === 'easy') return 'normal';
  if (x === 'hard') return 'hard';
  return isBotLevel(x) ? x : UNSET_LEVEL;
}

export interface WeakProfile {
  /** Chance per turn (after the initial meld) to overlook a playable move and draw instead. */
  miss: number;
  /** Chance per turn to hold back an initial meld it could make. */
  openSkip: number;
  /** Extra points (0..openExtra, random per turn) the initial meld must reach on top of the rule's threshold. */
  openExtra: number;
  /** Most new sets laid from the rack in one turn. */
  maxSets: number;
  /** Most single rack tiles added to existing table sets in one turn (0 = never touches table sets). */
  maxAddOns: number;
  /** Add-ons only while it holds at most this many tiles (after laying its sets): finishing touches. */
  addOnRackMax: number;
  /** Lay a spare joker onto a table set as soon as it fits instead of saving it. */
  jokerDump: boolean;
  /**
   * Once the pool holds `endgamePool` tiles or fewer it stops missing, holding
   * back and capping (so it cannot stall the game). Each such turn it plays
   * like the original bot with chance `endgameNormal`, otherwise in its own
   * style with up to `endgameAddOns` add-ons.
   */
  endgamePool: number;
  endgameNormal: number;
  endgameAddOns: number;
}

/** Tuned with `npm run simulate` (see README, "Computer player levels"). */
export const WEAK_PROFILES: Record<'beginner' | 'easy', WeakProfile> = {
  beginner: { miss: 0.3, openSkip: 0.5, openExtra: 12, maxSets: 1, maxAddOns: 0, addOnRackMax: 0, jokerDump: true, endgamePool: 0, endgameNormal: 0.25, endgameAddOns: 9 },
  // Easy adds a tile to a table set whenever one fits (not only near the end), so it draws far less often,
  // and it plays at full speed once the pool runs low, so fewer games end blocked.
  easy: { miss: 0.05, openSkip: 0.2, openExtra: 4, maxSets: 3, maxAddOns: 1, addOnRackMax: Infinity, jokerDump: true, endgamePool: 12, endgameNormal: 1, endgameAddOns: 9 },
};

export interface HardProfile {
  /** Chance per turn (after the initial meld) to overlook rearrangements: it plays only its own sets and tiles added to table sets, as Normal does. */
  miss: number;
  /** How far it may rework the table when it does look. */
  search: HardSearch;
}

/**
 * The full search (what the hint uses) beat Normal about 9 games in 10. Hard
 * reworks at most three table sets at a time, never re-solves the whole
 * table at once, and on 4 turns in 10 does not look for a rework at all.
 */
export const HARD_PROFILE: HardProfile = { miss: 0.4, search: { reworkSets: 3, globalTiles: 0 } };

/** A Hard turn: the table search, sometimes without rearranging (see HardProfile). */
export function planHardLevelTurn(state: GameState, profile: HardProfile = HARD_PROFILE): WorkingInput | null {
  const looks = !state.players[state.current].hasMelded || botRandom(state, 'hard')() >= profile.miss;
  return planHardTurn(state, HARD_BUDGET_MS, looks ? profile.search : { ...profile.search, reworkSets: 0 });
}

/** A per-turn random stream: floats in [0, 1) when called, unbiased integers in [0, n) from `below`. */
export interface BotRandom {
  (): number;
  below(n: number): number;
}

/**
 * Deterministic per-turn random stream for the current player: ChaCha20 keyed
 * by SHA-256 of (botKey, turn, seat, purpose). The key is secret on the
 * server, so a player cannot work out when a computer player will hold back.
 */
export function botRandom(state: Pick<GameState, 'botKey' | 'turn' | 'current'>, purpose: string): BotRandom {
  const src = seededSource(`${state.botKey}|${state.turn}|${state.current}`, `bot:${purpose}`);
  return Object.assign(() => randomFloat(src), { below: (n: number) => randomBelow(src, n) });
}

const isJoker = (t: TileId) => tileInfo(t).joker;

export interface PlanOptions {
  /** Tiles left in the pool, when the state does not carry the pool (online clients see only the count). */
  poolCount?: number;
}

/** A weak (beginner/easy) turn: sets from the rack, capped; optional single add-ons; never reworks the table. */
export function planWeakTurn(state: GameState, profile: WeakProfile, opts: PlanOptions = {}): WorkingInput | null {
  const rules = state.rules;
  const player = state.players[state.current];
  const rack = [...player.rack];
  const table = state.table.map((s) => [...s]);
  const rand = botRandom(state, 'plan');
  // With the pool empty (or, per profile, nearly so), drawing is no longer an option: play whatever it sees so the game cannot stall.
  const urgent = (opts.poolCount ?? state.pool.length) <= profile.endgamePool;
  const legal = (w: WorkingInput) => checkTurn(state, w).ok;
  if (urgent) {
    if (rand() < profile.endgameNormal) return planBotTurn(state);
    profile = { ...profile, miss: 0, openSkip: 0, openExtra: 0, maxSets: Infinity, maxAddOns: profile.endgameAddOns, addOnRackMax: Infinity };
  }

  if (!player.hasMelded) {
    const packing = bestPacking(rack, rules, (_tiles, points) => points);
    const total = packing.reduce((s, c) => s + c.points, 0);
    const need = rules.initialMeldPoints + rand.below(profile.openExtra + 1);
    if (total < need) return null;
    if (rand() < profile.openSkip) return null;
    // Open with the biggest sets until the threshold is met, then up to maxSets in all.
    const sorted = [...packing].sort((a, b) => b.points - a.points);
    const chosen: typeof packing = [];
    let pts = 0;
    for (const c of sorted) {
      if (pts >= rules.initialMeldPoints && chosen.length >= profile.maxSets) break;
      chosen.push(c);
      pts += c.points;
    }
    const m = materialise(chosen, rack);
    const w = { table: [...table, ...m.sets], rack: m.rack };
    return legal(w) ? w : null;
  }

  if (rand() < profile.miss) return null;

  const packing = bestPacking(rack, rules, (tiles, points) => tiles * 1000 + points);
  // Which sets it notices first is a matter of luck.
  const order = packing.map((c) => ({ c, k: rand() })).sort((a, b) => a.k - b.k).map((x) => x.c);
  const chosen = order.slice(0, profile.maxSets);
  const m = materialise(chosen, rack);
  const sets: WorkingInput = { table: [...table, ...m.sets], rack: [...m.rack] };

  const full: WorkingInput = { table: sets.table.map((s) => [...s]), rack: [...sets.rack] };
  let added = 0;
  while (added < profile.maxAddOns && full.rack.length <= profile.addOnRackMax && addOne(full.table, full.rack, rules, false, rand)) added++;
  if (profile.jokerDump && profile.maxAddOns > 0) addOne(full.table, full.rack, rules, true, rand);

  if (full.rack.length < rack.length && legal(full)) return full;
  if (m.sets.length > 0 && legal(sets)) return sets;
  return null;
}

/** Add one rack tile (a real tile, or with `joker` a joker) to the end of a table set where it stays valid. */
function addOne(table: TileId[][], rack: TileId[], rules: GameState['rules'], joker: boolean, rand: BotRandom): boolean {
  const tiles = rack.filter((t) => isJoker(t) === joker);
  const start = rand.below(Math.max(1, table.length));
  for (const t of tiles) {
    for (let k = 0; k < table.length; k++) {
      const i = (start + k) % table.length;
      const a = analyzeSet([...table[i], t], rules);
      if (a.valid) {
        table[i] = a.ordered!;
        rack.splice(rack.indexOf(t), 1);
        return true;
      }
    }
  }
  return false;
}

/** The level the computer plays the current seat at (seats without a level play the original bot). */
export function levelOf(state: GameState): BotLevel {
  return state.players[state.current].level ?? UNSET_LEVEL;
}

/** Plan the current player's turn at a level. Returns the working state to submit, or null to draw. */
export function planTurn(state: GameState, level: BotLevel = levelOf(state), opts: PlanOptions = {}): WorkingInput | null {
  switch (level) {
    case 'hard':
      return planHardLevelTurn(state);
    case 'normal':
      return planBotTurn(state);
    case 'easy':
    case 'beginner':
      return planWeakTurn(state, WEAK_PROFILES[level], opts);
  }
}

/** Actions a bot dispatches for its turn, at the seat's level unless `level` overrides it (substitutes). */
export function botActions(state: GameState, level?: BotLevel): Action[] {
  const plan = planTurn(state, level ?? levelOf(state));
  return plan ? [{ type: 'setWorking', working: plan }, { type: 'endTurn' }] : [{ type: 'draw' }];
}

/* ------------------------------------------------------------------ */
/* Think time                                                          */
/* ------------------------------------------------------------------ */

export const THINK_MIN_MS = 1000;
export const THINK_MAX_MS = 3000;
/** A bot always acts at least this long before its turn timer would run out. */
export const THINK_TIMER_MARGIN_MS = 1500;

/**
 * How long a computer player pauses before acting: about 1-3 s, varying from
 * turn to turn (seeded), a little longer the more tiles it puts down. Never
 * longer than the turn allows (`limitMs`: time left on the turn timer or the
 * chess-clock bank; 0 or absent = no limit). Strength does not depend on it.
 */
export function thinkTimeMs(state: GameState, actions: readonly Action[], limitMs = 0): number {
  const rand = botRandom(state, 'think');
  const set = actions.find((a): a is Extract<Action, { type: 'setWorking' }> => a.type === 'setWorking');
  const played = set ? Math.max(0, state.players[state.current].rack.length - set.working.rack.length) : 0;
  let ms = THINK_MIN_MS + rand() * 1200 + Math.min(800, played * 160);
  ms = Math.min(THINK_MAX_MS, ms);
  if (limitMs > 0) ms = Math.min(ms, Math.max(0, limitMs - THINK_TIMER_MARGIN_MS), limitMs / 2);
  return Math.round(Math.max(0, ms));
}

/**
 * The clock bot pauses run on. Production uses real time (scale 1); tests and
 * the simulation inject one with scale 0 (no pause) or a fixed delay.
 */
export interface ThinkClock {
  /** Real milliseconds to wait for a think time of `ms`. */
  delay(ms: number): number;
}

export const REAL_THINK_CLOCK: ThinkClock = { delay: (ms) => ms };
/** No pause at all (unit tests, simulation). */
export const INSTANT_THINK_CLOCK: ThinkClock = { delay: () => 0 };
/** Always the same pause, whatever the move (browser checks that need predictable timing). */
export const fixedThinkClock = (ms: number): ThinkClock => ({ delay: () => ms });
