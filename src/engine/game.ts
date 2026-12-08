import { type RuleSet, STANDARD_RULES, handSizeFor } from './rules.ts';
import { type RandomSource, randomBelow, randomHex, seededSource, shuffle } from './rng.ts';
import { type Cell, type TableLayout, appendToSet, arrangeTable, compactLayout, findTile, inGrid, isGapCell, layoutIssue, moveSet, placeBlock, placeNewBlock, placeNewSet, placeTile, removeTile } from './layout.ts';
import { type SetIssueCode, analyzeSet } from './sets.ts';
import { type TileId, createTileSet, rackTotal, sortRack, tileInfo } from './tiles.ts';

/*
 * Pure, serialisable game state plus a reducer. Nothing here touches the DOM,
 * timers or platform randomness: createGame takes either an explicit seed
 * (deterministic) or a RandomSource the caller injects (see rng.ts). After the
 * deal the only randomness is the computer players', keyed by `botKey`.
 */

/**
 * Computer player strength, weakest to strongest (see levels.ts). 'normal' is
 * the original simple bot; data saved before 'beginner'/'normal' existed used
 * 'easy' for it (migrateLegacyLevel).
 */
export type BotLevel = 'beginner' | 'easy' | 'normal' | 'hard';

export interface PlayerSetup {
  name: string;
  isBot: boolean;
  /** Strength when the computer plays this seat (absent = 'normal', the original bot). */
  level?: BotLevel;
}

export interface PlayerState extends PlayerSetup {
  seat: number;
  /** Rack as of the start of the current turn (the live rack while it is not this player's turn). */
  rack: TileId[];
  hasMelded: boolean;
  /** Number of turns this player has started. */
  turnsTaken: number;
  /** Value of turnsTaken on the turn the initial meld was made, or null. */
  meldTurn: number | null;
  /** Cumulative score over rounds played with these players. */
  score: number;
}

export interface Working {
  table: TileId[][];
  rack: TileId[];
  /** Where each set of `table` sits on the table grid (parallel to `table`). */
  pos: Cell[];
}

/** A working table without positions (computer players): positions are filled in by `setWorking`. */
export type WorkingInput = Omit<Working, 'pos'> & { pos?: Cell[] };

export type LogKind = 'play' | 'meld' | 'draw' | 'pass' | 'timeout' | 'out' | 'blocked';

export interface LogEntry {
  turn: number;
  seat: number;
  kind: LogKind;
  tiles: number;
}

/**
 * One finished turn, kept for the post-game review: what the mover held and
 * the table it left. Only ever sent to the mover themselves (see reviewFor).
 */
export interface TurnRecord {
  turn: number;
  seat: number;
  kind: LogKind;
  /** Rack tiles the turn put on the table. */
  tiles: number;
  /** The mover's rack at the start of the turn. */
  rack: TileId[];
  /** Whether the mover had made the opening meld before this turn. */
  melded: boolean;
  /** Every player's tile count at the start of the turn (public: the player cards show it). */
  counts: number[];
  /** Committed table after the turn; absent when the turn left it unchanged (a draw, pass or timeout). */
  table?: TileId[][];
  pos?: Cell[];
  /** The table at the start of the turn, only when it is not the one the records before left (a staged position). */
  start?: { table: TileId[][]; pos: Cell[] };
}

export interface Standing {
  seat: number;
  name: string;
  rank: number;
  rackTotal: number;
  tilesLeft: number;
  rack: TileId[];
  roundScore: number;
  totalScore: number;
  hasMelded: boolean;
}

export interface GameResult {
  reason: 'out' | 'blocked';
  winner: number;
  standings: Standing[];
}

/** Current GameState format; migrateGameState() brings older saved states up to it. */
export const GAME_STATE_VERSION = 2;

export interface GameState {
  /**
   * 2: shuffled from a CSPRNG (or SHA-256/ChaCha20 for an explicit seed), with
   * a separate secret `botKey`. 1: dealt from a 32-bit seed kept in the state.
   */
  version: 2;
  rules: RuleSet;
  /**
   * Secret key for the computer players' choices and think times (botRandom).
   * Server-side only: never part of any view sent to a client. It says
   * nothing about the pool order, which is fixed at the deal.
   */
  botKey: string;
  players: PlayerState[];
  pool: TileId[];
  /** Table as committed at the start of the current turn. */
  table: TileId[][];
  /** Grid position of each committed set (parallel to `table`). */
  tablePos: Cell[];
  /** The current player's in-progress edit of table + rack. */
  working: Working;
  current: number;
  /** Global turn counter (increments every time play passes to the next seat). */
  turn: number;
  /** Consecutive turns where a player passed with the pool empty. */
  passesWithEmptyPool: number;
  turnTimeLimit: number;
  phase: 'playing' | 'finished';
  /** English text of the last rejected action (tests, server logs). */
  error: string | null;
  /** The same rejection as a stable code + numbers, for localized UIs. */
  errorCode?: ErrorCode | null;
  errorParams?: Record<string, number> | null;
  log: LogEntry[];
  /** Every finished turn with the mover's rack (post-game review; absent in states saved before it existed). */
  turns?: TurnRecord[];
  result: GameResult | null;
  /**
   * The last committed play: who, which global turn, and every tile it put
   * down or moved (rack tiles played plus table tiles whose set changed).
   * Everyone's UI highlights these for a moment after the table settles.
   */
  lastMove?: LastMove | null;
  /**
   * Step-by-step undo of the current player's edits this turn (client-side
   * only: interactive moves record steps, setWorking and turn changes clear it).
   */
  undo?: UndoHistory;
  /**
   * Chess clock: each player's remaining time bank (ms) and the increment
   * added after each of their turns; null when the game uses no bank.
   * Time is passed in by the caller (elapsedMs on endTurn/draw/timeout), so
   * the engine stays free of real clocks; the server is the authority online.
   */
  clock?: { bankMs: number[]; incrementMs: number } | null;
}

export interface LastMove {
  seat: number;
  turn: number;
  tiles: TileId[];
}

export interface UndoHistory {
  past: Working[];
  future: Working[];
}

/** Why a turn cannot be committed yet. */
export type TurnIssueCode =
  | 'layout'
  | 'tiles-mismatch'
  | 'table-to-rack'
  | 'invalid-set'
  | 'no-rack-tile'
  | 'touch-before-meld'
  | 'meld-under';

/** Why a single move was refused. */
export type MoveErrorCode = 'tile-unavailable' | 'meld-first-move' | 'meld-first-add' | 'off-table' | 'no-set' | 'no-room' | 'not-your-tiles';

export type ErrorCode = TurnIssueCode | MoveErrorCode;

export type DropTarget =
  | { zone: 'rack'; index?: number }
  /**
   * A table cell: empty = new set / join the set it touches, occupied = insert there.
   * `side` is the half of the cell the pointer was over; it decides which set a
   * drop into a one-cell gap between two sets joins (see dropOnCell).
   */
  | { zone: 'cell'; r: number; c: number; side?: 'left' | 'right' }
  /** Append to the right end of a set (tap-to-move). */
  | { zone: 'set'; set: number }
  /** A new set in the first free spot. */
  | { zone: 'new' };

/** Most steps kept for step undo. */
export const UNDO_LIMIT = 200;

export type Action =
  | { type: 'move'; tile: TileId; to: DropTarget }
  /** Several tiles as one block, placed left to right in the given order. */
  | { type: 'moveMany'; tiles: TileId[]; to: DropTarget }
  | { type: 'moveSet'; set: number; to: Cell }
  | { type: 'setWorking'; working: WorkingInput }
  /** Take over a sketched arrangement (practice mode) as the turn so far: checked by sketchIssue, one undoable step. */
  | { type: 'applyWorking'; working: Working }
  | { type: 'undoTurn' }
  /** Step undo / redo of the current player's last edit this turn. */
  | { type: 'undoStep' }
  | { type: 'redoStep' }
  /**
   * Commit the turn. Unless `compact` is false, the committed table is then
   * compacted to the logical visible area (see compactLayout).
   */
  | { type: 'endTurn'; compact?: boolean; elapsedMs?: number }
  | { type: 'draw'; elapsedMs?: number }
  /** The turn ran out of time (turn timer, away player, or an empty chess-clock bank): draw and pass. */
  | { type: 'timeout'; elapsedMs?: number }
  | { type: 'sortRack'; seat: number; by: 'color' | 'number' }
  | { type: 'clearError' };

export interface NewGameOptions {
  players: PlayerSetup[];
  /**
   * Deal deterministically from this seed (tests, simulation, ?seed=,
   * TILEWISE_SEED). Without a seed, `random` is required.
   */
  seed?: number | string;
  /** Cryptographically strong source for an unseeded game (node:crypto / crypto.getRandomValues). */
  random?: RandomSource;
  rules?: RuleSet;
  turnTimeLimit?: number;
  /** Seat that takes the first turn; random (seeded) when omitted. */
  firstSeat?: number;
  /** Carry cumulative scores from a previous round. */
  scores?: number[];
  /** Chess clock: a time bank per player plus an increment per turn (replaces the per-turn limit). */
  clock?: { bankSec: number; incrementSec: number } | null;
}

/** A state saved before GAME_STATE_VERSION 2: dealt from a 32-bit seed, which it kept along with the RNG state. */
export type GameStateV1 = Omit<GameState, 'version' | 'botKey'> & { version: 1; seed: number; rng: number };

/**
 * Bring a saved state up to GAME_STATE_VERSION. Version 1 kept its 32-bit deal
 * seed and RNG state; both are dropped (the pool is already shuffled and stays
 * as it is, so the game finishes exactly as dealt) and the computer players
 * get a fresh secret key from `freshKey` instead of one derived from the seed.
 */
export function migrateGameState(raw: GameState | GameStateV1, freshKey: () => string): GameState {
  if (raw.version === GAME_STATE_VERSION) return raw;
  if (raw.version !== 1) throw new Error(`Unknown game state version ${(raw as { version: unknown }).version}`);
  const { seed: _seed, rng: _rng, ...rest } = raw;
  return { ...rest, version: GAME_STATE_VERSION, botKey: freshKey() };
}

/** Entries kept in the game log (a long 6-player round is a few hundred turns). */
const LOG_LIMIT = 2000;

export function createGame(opts: NewGameOptions): GameState {
  const rules = opts.rules ?? STANDARD_RULES;
  const n = opts.players.length;
  if (n < rules.minPlayers || n > rules.maxPlayers) {
    throw new Error(`Player count must be ${rules.minPlayers}-${rules.maxPlayers}`);
  }
  const seeded = opts.seed !== undefined && opts.seed !== '';
  if (!seeded && !opts.random) throw new Error('createGame needs a seed or a random source');
  if (seeded && opts.random) throw new Error('createGame takes a seed or a random source, not both');
  // One stream deals the tiles and picks the first seat; the computer players get their own key.
  const src = seeded ? seededSource(opts.seed!, 'deal') : opts.random!;
  const botKey = randomHex(seeded ? seededSource(opts.seed!, 'bot') : opts.random!);
  const deck = shuffle(createTileSet(rules, n), src);
  const racks: TileId[][] = opts.players.map(() => []);
  let cursor = 0;
  const hand = handSizeFor(rules, n);
  for (let round = 0; round < hand; round++) {
    for (let p = 0; p < n; p++) racks[p].push(deck[cursor++]);
  }
  const pool = deck.slice(cursor);
  const first = opts.firstSeat ?? randomBelow(src, n);
  const players: PlayerState[] = opts.players.map((p, seat) => ({
    name: p.name,
    isBot: p.isBot,
    ...(p.level ? { level: p.level } : {}),
    seat,
    rack: sortRack(racks[seat], 'color', rules),
    hasMelded: false,
    turnsTaken: seat === first ? 1 : 0,
    meldTurn: null,
    score: opts.scores?.[seat] ?? 0,
  }));
  return {
    version: GAME_STATE_VERSION,
    rules,
    botKey,
    players,
    pool,
    table: [],
    tablePos: [],
    working: { table: [], rack: [...players[first].rack], pos: [] },
    current: first,
    turn: 1,
    passesWithEmptyPool: 0,
    turnTimeLimit: opts.clock ? 0 : (opts.turnTimeLimit ?? 0),
    clock: opts.clock ? { bankMs: opts.players.map(() => opts.clock!.bankSec * 1000), incrementMs: opts.clock.incrementSec * 1000 } : null,
    phase: 'playing',
    error: null,
    log: [],
    turns: [],
    result: null,
  };
}

/* ------------------------------------------------------------------ */
/* Turn validation                                                     */
/* ------------------------------------------------------------------ */

const setKey = (set: readonly TileId[]) => [...set].sort().join(',');

export interface SetIssue {
  /** Index into the working table. */
  index: number;
  code: SetIssueCode;
  params?: Record<string, number>;
}

export interface TurnCheck {
  ok: boolean;
  /** English explanation (tests, server messages). */
  error?: string;
  /** The first reason the turn cannot end, as a code the UI translates. */
  code?: TurnIssueCode;
  params?: Record<string, number>;
  /** Every invalid set on the working table, with its reason. */
  sets: SetIssue[];
  /** Rack tiles that moved to the table this turn. */
  played: TileId[];
  meldPoints: number;
}

/** Validate the current player's working table/rack against the turn-start state. */
export function checkTurn(state: GameState, working: WorkingInput = state.working): TurnCheck {
  const rules = state.rules;
  const player = state.players[state.current];
  const sets: SetIssue[] = [];
  working.table.forEach((set, index) => {
    if (set.length === 0) return;
    const a = analyzeSet(set, rules);
    if (!a.valid) sets.push({ index, code: a.code!, params: a.params });
  });
  const fail = (code: TurnIssueCode, error: string, played: TileId[] = [], params?: Record<string, number>, meldPoints = 0): TurnCheck => ({
    ok: false,
    error,
    code,
    params,
    sets,
    played,
    meldPoints,
  });

  const table = working.table.filter((s) => s.length > 0);
  if (working.pos) {
    const issue = layoutIssue(working.table, working.pos);
    if (issue) return fail('layout', issue);
  }
  const startTableTiles = new Set(state.table.flat());
  const startRack = new Set(player.rack);

  // Tile conservation: exactly the turn-start tiles, each once.
  const before = [...startTableTiles, ...player.rack].sort();
  const after = [...table.flat(), ...working.rack].sort();
  if (before.length !== after.length || before.some((t, i) => t !== after[i])) {
    return fail('tiles-mismatch', 'Tiles do not match the start of the turn');
  }
  for (const t of working.rack) {
    if (startTableTiles.has(t)) return fail('table-to-rack', 'Tiles from the table cannot return to your rack');
  }
  const played = table.flat().filter((t) => startRack.has(t));
  // Opening meld progress counts valid new sets even while something else is still wrong.
  let meldPoints = 0;
  if (!player.hasMelded) {
    for (const s of table) {
      if (s.some((t) => startTableTiles.has(t))) continue;
      const a = analyzeSet(s, rules);
      if (a.valid) meldPoints += a.points;
    }
  }
  for (const set of table) {
    const a = analyzeSet(set, rules);
    if (!a.valid) return fail('invalid-set', `Invalid set: ${a.reason}`, played, { count: sets.length }, meldPoints);
  }
  if (played.length === 0) return fail('no-rack-tile', 'Play at least one tile from your rack, or draw', played);

  meldPoints = 0;
  if (!player.hasMelded) {
    const startKeys = new Map<string, number>();
    for (const s of state.table) startKeys.set(setKey(s), (startKeys.get(setKey(s)) ?? 0) + 1);
    for (const s of table) {
      const k = setKey(s);
      const c = startKeys.get(k);
      if (c) {
        startKeys.set(k, c - 1);
        continue;
      }
      if (s.some((t) => startTableTiles.has(t))) {
        return fail('touch-before-meld', 'Before your initial meld you may not touch tiles on the table', played);
      }
      meldPoints += analyzeSet(s, rules).points;
    }
    if (meldPoints < rules.initialMeldPoints) {
      return fail('meld-under', `Initial meld needs ${rules.initialMeldPoints} points (you have ${meldPoints})`, played, { need: rules.initialMeldPoints, have: meldPoints }, meldPoints);
    }
  }
  return { ok: true, played, meldPoints, sets };
}

/**
 * Can a sketched working copy (practice mode) become the real turn so far? It
 * must hold the same tiles as checkTurn demands (layout, tiles-mismatch,
 * table-to-rack), and before the opening meld leave the turn-start sets as they
 * were (touch-before-meld). Invalid sets and an unfinished meld are allowed: the
 * turn is not over, and End turn still runs the full checkTurn.
 */
export function sketchIssue(state: GameState, working: Working): { code: TurnIssueCode; error: string } | null {
  const c = checkTurn(state, working);
  if (c.code === 'layout' || c.code === 'tiles-mismatch' || c.code === 'table-to-rack') return { code: c.code, error: c.error! };
  if (!state.players[state.current].hasMelded) {
    const startTable = new Set(state.table.flat());
    const startKeys = new Map<string, number>();
    for (const s of state.table) startKeys.set(setKey(s), (startKeys.get(setKey(s)) ?? 0) + 1);
    for (const s of working.table) {
      if (!s.some((t) => startTable.has(t))) continue;
      const left = startKeys.get(setKey(s)) ?? 0;
      if (!left) return { code: 'touch-before-meld', error: 'Before your initial meld you may not touch tiles on the table' };
      startKeys.set(setKey(s), left - 1);
    }
  }
  return null;
}

export function isTableValid(table: readonly TileId[][], rules: RuleSet): boolean {
  return table.every((s) => analyzeSet(s, rules).valid);
}

/* ------------------------------------------------------------------ */
/* Reducer                                                             */
/* ------------------------------------------------------------------ */

function cloneWorking(table: TileId[][], rack: TileId[], pos: Cell[]): Working {
  return { table: table.map((s) => [...s]), rack: [...rack], pos: pos.map((p) => ({ r: p.r, c: p.c })) };
}

/** Turn-start working copy for the current player. */
function freshWorking(state: GameState, rack: TileId[]): Working {
  return cloneWorking(state.table, rack, state.tablePos);
}

/**
 * Fill in (or repair) the positions of a working table: valid positions are
 * kept, otherwise sets are arranged around the previous layout `prev`.
 */
export function placeWorking(w: WorkingInput, prev: TableLayout): Working {
  const table = w.table.filter((s) => s.length > 0).map((s) => [...s]);
  if (w.pos && w.pos.length === w.table.length) {
    const pos = w.pos.filter((_, i) => w.table[i].length > 0);
    if (!layoutIssue(table, pos)) return { table, rack: [...w.rack], pos: pos.map((p) => ({ r: p.r, c: p.c })) };
  }
  const l = arrangeTable(table, prev);
  return { table: l.table, rack: [...w.rack], pos: l.pos };
}

function pushLog(state: GameState, entry: Omit<LogEntry, 'turn' | 'seat'>): LogEntry[] {
  const log = [...state.log, { turn: state.turn, seat: state.current, ...entry }];
  return log.length > LOG_LIMIT ? log.slice(log.length - LOG_LIMIT) : log;
}

function pushTurn(state: GameState, kind: LogKind, tiles: number, after?: { table: TileId[][]; pos: Cell[] }): TurnRecord[] {
  const p = state.players[state.current];
  const prev = state.turns ?? [];
  let left: TileId[][] = [];
  for (let i = prev.length - 1; i >= 0; i--) {
    if (prev[i].table) {
      left = prev[i].table!;
      break;
    }
  }
  const staged = left.map(setKey).join('|') !== state.table.map(setKey).join('|');
  const rec: TurnRecord = {
    turn: state.turn,
    seat: state.current,
    kind,
    tiles,
    rack: [...p.rack],
    melded: p.hasMelded,
    counts: state.players.map((x) => x.rack.length),
    ...(after ? { table: after.table, pos: after.pos } : {}),
    ...(staged ? { start: { table: state.table, pos: state.tablePos } } : {}),
  };
  const turns = [...prev, rec];
  return turns.length > LOG_LIMIT ? turns.slice(turns.length - LOG_LIMIT) : turns;
}

function advance(state: GameState): GameState {
  const next = (state.current + 1) % state.players.length;
  const players = state.players.map((p, i) => (i === next ? { ...p, turnsTaken: p.turnsTaken + 1 } : p));
  return {
    ...state,
    players,
    current: next,
    turn: state.turn + 1,
    working: cloneWorking(state.table, players[next].rack, state.tablePos),
    error: null,
    errorCode: null,
    errorParams: null,
    undo: undefined,
  };
}

export function computeResult(players: PlayerState[], rules: RuleSet, reason: 'out' | 'blocked'): GameResult {
  const totals = players.map((p) => rackTotal(p.rack, rules));
  const order = players
    .map((p, seat) => ({ p, seat, total: totals[seat] }))
    .sort((a, b) => a.total - b.total || a.p.rack.length - b.p.rack.length || a.seat - b.seat);
  const winner = order[0].seat;
  const loserSum = totals.reduce((s, t, seat) => (seat === winner ? s : s + t), 0);
  const standings: Standing[] = order.map(({ p, seat, total }, i) => {
    const roundScore = seat === winner ? loserSum : -total;
    return {
      seat,
      name: p.name,
      rank: i + 1,
      rackTotal: total,
      tilesLeft: p.rack.length,
      rack: [...p.rack],
      roundScore,
      totalScore: p.score + roundScore,
      hasMelded: p.hasMelded,
    };
  });
  return { reason, winner, standings };
}

function finish(state: GameState, reason: 'out' | 'blocked'): GameState {
  const result = computeResult(state.players, state.rules, reason);
  const players = state.players.map((p) => ({
    ...p,
    score: result.standings.find((s) => s.seat === p.seat)!.totalScore,
  }));
  return {
    ...state,
    players,
    phase: 'finished',
    result,
    working: freshWorking(state, []),
    undo: undefined,
    log: pushLog(state, { kind: reason, tiles: 0 }),
  };
}

/** Charge the current player's time bank for a finished turn and add the increment (no-op without a clock). */
export function chargeClock(state: GameState, elapsedMs: number | undefined): GameState['clock'] {
  const c = state.clock;
  if (!c || elapsedMs === undefined || !Number.isFinite(elapsedMs)) return c ?? null;
  const bankMs = c.bankMs.map((b, i) => (i === state.current ? Math.max(0, b - Math.max(0, elapsedMs)) + c.incrementMs : b));
  return { ...c, bankMs };
}

function drawAndPass(state: GameState, kind: 'draw' | 'timeout', elapsedMs?: number): GameState {
  const rules = state.rules;
  const player = state.players[state.current];
  const take = Math.min(rules.drawPerPass, state.pool.length);
  const drawn = state.pool.slice(state.pool.length - take);
  const pool = state.pool.slice(0, state.pool.length - take);
  const players = state.players.map((p, i) => (i === state.current ? { ...p, rack: [...player.rack, ...drawn] } : p));
  const passes = take === 0 ? state.passesWithEmptyPool + 1 : 0;
  const logKind = take === 0 ? (kind === 'timeout' ? 'timeout' : 'pass') : kind;
  let next: GameState = {
    ...state,
    clock: chargeClock(state, elapsedMs),
    players,
    pool,
    working: freshWorking(state, players[state.current].rack),
    passesWithEmptyPool: passes,
    log: pushLog(state, { kind: logKind, tiles: take }),
    turns: pushTurn(state, logKind, 0),
  };
  if (passes >= state.players.length) return finish(next, 'blocked');
  return advance(next);
}

/** A refused action: the state is unchanged apart from the error. */
function reject(state: GameState, code: ErrorCode, error: string, params?: Record<string, number>): GameState {
  return { ...state, error, errorCode: code, errorParams: params ?? null };
}

const MOVE_ERRORS: Record<MoveErrorCode, string> = {
  'tile-unavailable': 'That tile is not available',
  'meld-first-move': 'Make your initial meld before moving table tiles',
  'meld-first-add': 'Make your initial meld before adding to table sets',
  'off-table': 'That spot is off the table',
  'no-set': 'No such set',
  'no-room': 'No room there: sets need an empty cell between them',
  'not-your-tiles': 'Tiles from the table cannot go to your rack',
};

function moveTile(state: GameState, tile: TileId, to: DropTarget): GameState {
  const player = state.players[state.current];
  const startTable = new Set(state.table.flat());
  const err = (code: MoveErrorCode): GameState => reject(state, code, MOVE_ERRORS[code]);
  let layout: TableLayout = { table: state.working.table.map((s) => [...s]), pos: state.working.pos.map((p) => ({ ...p })) };
  let rack = [...state.working.rack];

  const fromRack = rack.indexOf(tile);
  const from = fromRack >= 0 ? null : findTile(layout, tile);
  if (fromRack < 0 && !from) return err('tile-unavailable');

  if (!player.hasMelded) {
    if (startTable.has(tile)) return err('meld-first-move');
    if (to.zone === 'set' && layout.table[to.set]?.some((t) => startTable.has(t))) return err('meld-first-add');
  }
  if (to.zone === 'rack' && startTable.has(tile)) return err('not-your-tiles');
  if (to.zone === 'cell' && !inGrid(to)) return err('off-table');
  if (to.zone === 'set' && !layout.table[to.set]) return err('no-set');

  // Moving a tile within its own set (onto another tile of that set) just reorders the set in place.
  if (to.zone === 'cell' && from) {
    const p = layout.pos[from.set];
    const len = layout.table[from.set].length;
    if (to.r === p.r && to.c >= p.c && to.c < p.c + len) {
      const set = layout.table[from.set].filter((t) => t !== tile);
      set.splice(to.c - p.c, 0, tile);
      layout.table[from.set] = set;
      return accept(state, { table: layout.table, rack, pos: layout.pos });
    }
  }

  // The set a tap-to-move targets, remembered by a tile that stays in it.
  const anchor = to.zone === 'set' ? layout.table[to.set].find((t) => t !== tile) : undefined;

  // Remove from source (taking a tile out of the middle of a set splits it).
  if (fromRack >= 0) rack.splice(fromRack, 1);
  else layout = removeTile(layout, tile);

  if (to.zone === 'rack') {
    const idx = to.index === undefined ? rack.length : Math.max(0, Math.min(rack.length, to.index - (fromRack >= 0 && fromRack < to.index ? 1 : 0)));
    rack.splice(idx, 0, tile);
  } else if (to.zone === 'cell') {
    layout = dropOnCell(layout, [tile], to, state.rules);
  } else if (to.zone === 'set' && !anchor && from) {
    // The tile was the whole target set: dropping it on itself leaves it where it was.
    layout = placeTile(layout, tile, from.cell);
  } else if (to.zone === 'set' && anchor) {
    const target = findTile(layout, anchor)!.set;
    layout = appendToSet(layout, tile, target);
    const at = findTile(layout, tile)!.set;
    const a = analyzeSet(layout.table[at], state.rules);
    if (a.valid && a.ordered) layout.table[at] = a.ordered;
  } else {
    layout = placeNewSet(layout, tile);
  }

  if (!player.hasMelded && to.zone !== 'rack') {
    const at = findTile(layout, tile);
    if (at && layout.table[at.set].some((t) => startTable.has(t))) return err('meld-first-add');
  }
  return accept(state, { table: layout.table, rack, pos: layout.pos });
}

/**
 * Tiles dropped on a table cell. Compaction leaves sets exactly one empty cell
 * apart, so a drop into that cell would otherwise always fuse both neighbours
 * into one long set. Instead:
 *  - if bridging the gap makes one valid set (a 5 between 3-4 and 6-7, or a
 *    tile put back into the hole it was taken from), the sets join;
 *  - otherwise the tiles join only one neighbour: the one on the side of the
 *    cell the pointer was over (left half = the set on the left), unless only
 *    the other side gives a valid set. The other neighbour moves one cell right
 *    so a gap remains.
 */
function dropOnCell(layout: TableLayout, tiles: readonly TileId[], to: Cell & { side?: 'left' | 'right' }, rules: RuleSet): TableLayout {
  const cell = { r: to.r, c: to.c };
  if (!isGapCell(layout, cell)) return placeBlock(layout, tiles, cell);
  const validWith = (l: TableLayout) => analyzeSet(l.table[findTile(l, tiles[0])!.set], rules).valid;
  const bridged = placeBlock(layout, tiles, cell, 'both');
  if (validWith(bridged)) return bridged;
  const first = to.side ?? 'left';
  const preferred = placeBlock(layout, tiles, cell, first);
  if (validWith(preferred)) return preferred;
  const other = placeBlock(layout, tiles, cell, first === 'left' ? 'right' : 'left');
  return validWith(other) ? other : preferred;
}

/** A successful edit of the working table: clear the error. */
function accept(state: GameState, working: Working): GameState {
  return { ...state, working, error: null, errorCode: null, errorParams: null };
}

/**
 * Move several tiles as one block (multi-select drag). Every tile is checked
 * first; then all of them leave their places and land left to right from the
 * target (a cell: consecutive cells from there, inserting if occupied; the rack:
 * in order; a set: appended; new: a new set in the first free spot). All or nothing.
 */
function moveTiles(state: GameState, tiles: TileId[], to: DropTarget): GameState {
  const uniq = [...new Set(tiles)];
  if (uniq.length === 0) return state;
  if (uniq.length === 1) return moveTile(state, uniq[0], to);
  const player = state.players[state.current];
  const startTable = new Set(state.table.flat());
  const err = (code: MoveErrorCode): GameState => reject(state, code, MOVE_ERRORS[code]);
  let layout: TableLayout = { table: state.working.table.map((s) => [...s]), pos: state.working.pos.map((p) => ({ ...p })) };
  let rack = [...state.working.rack];
  for (const tile of uniq) {
    if (!rack.includes(tile) && !findTile(layout, tile)) return err('tile-unavailable');
    if (!player.hasMelded && startTable.has(tile)) return err('meld-first-move');
    if (to.zone === 'rack' && startTable.has(tile)) return err('not-your-tiles');
  }
  if (to.zone === 'cell' && (!inGrid(to) || !inGrid({ r: to.r, c: to.c + uniq.length - 1 }))) return err('off-table');
  if (to.zone === 'set' && !layout.table[to.set]) return err('no-set');
  if (!player.hasMelded && to.zone === 'set' && layout.table[to.set].some((t) => startTable.has(t))) return err('meld-first-add');
  const anchor = to.zone === 'set' ? layout.table[to.set].find((t) => !uniq.includes(t)) : undefined;
  if (to.zone === 'set' && !anchor) return err('no-set');

  // Lift every tile, then put them down.
  rack = rack.filter((t) => !uniq.includes(t));
  for (const tile of uniq) if (findTile(layout, tile)) layout = removeTile(layout, tile);
  if (to.zone === 'rack') {
    const idx = to.index === undefined ? rack.length : Math.max(0, Math.min(rack.length, to.index));
    rack.splice(idx, 0, ...uniq);
  } else if (to.zone === 'cell') {
    layout = dropOnCell(layout, uniq, to, state.rules);
  } else if (to.zone === 'set') {
    for (const tile of uniq) {
      const target = findTile(layout, anchor!)!.set;
      layout = appendToSet(layout, tile, target);
    }
    const at = findTile(layout, anchor!)!.set;
    const a = analyzeSet(layout.table[at], state.rules);
    if (a.valid && a.ordered) layout.table[at] = a.ordered;
  } else {
    layout = placeNewBlock(layout, uniq);
  }
  if (!player.hasMelded && to.zone !== 'rack') {
    for (const tile of uniq) {
      const at = findTile(layout, tile);
      if (at && layout.table[at.set].some((t) => startTable.has(t))) return err('meld-first-add');
    }
  }
  return accept(state, { table: layout.table, rack, pos: layout.pos });
}

const workingKey = (w: Working) => `${w.rack.join()}#${w.table.map((s, i) => `${w.pos[i]?.r},${w.pos[i]?.c}:${s.join()}`).join('|')}`;

/** Record `prev.working` as an undo step when an edit changed the working copy. */
function recordStep(prev: GameState, next: GameState): GameState {
  if (next.error || next === prev || workingKey(next.working) === workingKey(prev.working)) return next;
  const past = [...(prev.undo?.past ?? []), prev.working];
  return { ...next, undo: { past: past.length > UNDO_LIMIT ? past.slice(past.length - UNDO_LIMIT) : past, future: [] } };
}

function stepBack(state: GameState): GameState {
  const past = state.undo?.past ?? [];
  if (past.length === 0) return state;
  const working = past[past.length - 1];
  return { ...accept(state, working), undo: { past: past.slice(0, -1), future: [...(state.undo?.future ?? []), state.working] } };
}

function stepForward(state: GameState): GameState {
  const future = state.undo?.future ?? [];
  if (future.length === 0) return state;
  const working = future[future.length - 1];
  return { ...accept(state, working), undo: { past: [...(state.undo?.past ?? []), state.working], future: future.slice(0, -1) } };
}

function moveWholeSet(state: GameState, set: number, to: Cell): GameState {
  const w = state.working;
  if (!w.table[set]) return reject(state, 'no-set', MOVE_ERRORS['no-set']);
  // Like any other table tile, sets that were on the table at the start of the turn wait for the opening meld.
  const startTable = new Set(state.table.flat());
  if (!state.players[state.current].hasMelded && w.table[set].some((t) => startTable.has(t))) {
    return reject(state, 'meld-first-move', 'Make your initial meld before moving table sets');
  }
  const l = moveSet({ table: w.table, pos: w.pos }, set, to);
  if (!l) return reject(state, 'no-room', MOVE_ERRORS['no-room']);
  return accept(state, { table: l.table, rack: [...w.rack], pos: l.pos });
}

export function reducer(state: GameState, action: Action): GameState {
  if (state.phase !== 'playing') return state;
  switch (action.type) {
    case 'move':
      return recordStep(state, moveTile(state, action.tile, action.to));
    case 'moveMany':
      return recordStep(state, moveTiles(state, action.tiles, action.to));
    case 'moveSet':
      return recordStep(state, moveWholeSet(state, action.set, action.to));
    case 'setWorking':
      return { ...accept(state, placeWorking(action.working, state.working)), undo: undefined };
    case 'applyWorking': {
      const issue = sketchIssue(state, action.working);
      if (issue) return reject(state, issue.code, issue.error);
      return recordStep(state, accept(state, placeWorking(action.working, state.working)));
    }
    case 'undoTurn':
      // A full reset; it is itself one undoable step.
      return recordStep(state, accept(state, freshWorking(state, state.players[state.current].rack)));
    case 'undoStep':
      return stepBack(state);
    case 'redoStep':
      return stepForward(state);
    case 'clearError':
      return { ...state, error: null, errorCode: null, errorParams: null };
    case 'sortRack': {
      const players = state.players.map((p, i) =>
        i === action.seat ? { ...p, rack: action.seat === state.current ? p.rack : sortRack(p.rack, action.by, state.rules) } : p,
      );
      const working =
        action.seat === state.current
          ? { ...state.working, rack: sortRack(state.working.rack, action.by, state.rules) }
          : state.working;
      return { ...state, players, working };
    }
    case 'draw':
      return drawAndPass(state, 'draw', action.elapsedMs);
    case 'timeout':
      return drawAndPass(state, 'timeout', action.elapsedMs);
    case 'endTurn': {
      const check = checkTurn(state);
      if (!check.ok) return reject(state, check.code ?? 'invalid-set', check.error ?? 'Invalid turn', check.params);
      // Sets keep their cells; tiles inside each set are put in display order.
      const ordered = state.working.table.map((s) => analyzeSet(s, state.rules).ordered ?? s);
      const placed = { table: ordered, pos: state.working.pos.map((p) => ({ r: p.r, c: p.c })) };
      const { table, pos: tablePos } = action.compact === false ? placed : compactLayout(placed);
      const p = state.players[state.current];
      const firstMeld = !p.hasMelded;
      // Tiles this play touched: rack tiles put down, and table tiles now in a set that did not exist before.
      const before = new Set(state.table.map(setKey));
      const touched = table.filter((s) => !before.has(setKey(s))).flat();
      const lastMove: LastMove = { seat: state.current, turn: state.turn, tiles: [...new Set([...check.played, ...touched])] };
      const players = state.players.map((pl, i) =>
        i === state.current
          ? {
              ...pl,
              rack: [...state.working.rack],
              hasMelded: true,
              meldTurn: pl.meldTurn ?? pl.turnsTaken,
            }
          : pl,
      );
      const next: GameState = {
        ...state,
        players,
        table,
        tablePos,
        lastMove,
        clock: chargeClock(state, action.elapsedMs),
        passesWithEmptyPool: 0,
        log: pushLog(state, { kind: firstMeld ? 'meld' : 'play', tiles: check.played.length }),
        turns: pushTurn(state, firstMeld ? 'meld' : 'play', check.played.length, { table, pos: tablePos }),
      };
      if (state.working.rack.length === 0) return finish(next, 'out');
      return advance(next);
    }
  }
}

/** Convenience helpers for UIs and tests. */
export function currentPlayer(state: GameState): PlayerState {
  return state.players[state.current];
}

export function tilesInPlay(state: GameState): number {
  return state.pool.length + state.table.flat().length + state.players.reduce((s, p) => s + p.rack.length, 0);
}

export function describeTile(id: TileId): string {
  const t = tileInfo(id);
  return t.joker ? 'Joker' : `${t.color} ${t.number}`;
}
