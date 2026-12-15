/**
 * Wire protocol for online play, plus the "public view" projection.
 *
 * The server is authoritative: it keeps the full GameState and only ever sends
 * each client a PublicGame built by publicView(state, seat). That projection is
 * the privacy boundary: it contains the viewer's own rack, but only tile
 * *counts* for everyone else, and never the pool or the computer players'
 * secret key (botKey). The deal itself leaves nothing behind to re-derive:
 * unseeded games are shuffled straight from a CSPRNG (see engine/rng.ts).
 *
 * DOM-free: imported by the Node server and by the browser client.
 */
import type { BotLevel, GameResult, GameState, LastMove, LogEntry, UndoHistory, Working } from '../engine/game.ts';
import type { Hint } from '../engine/hint.ts';
import type { GameReview } from '../engine/review.ts';
import { type Cell, layoutIssue } from '../engine/layout.ts';
import type { RuleSet } from '../engine/rules.ts';
import type { RoundRecord } from '../engine/scores.ts';
import type { TileId } from '../engine/tiles.ts';

export interface PublicPlayer {
  seat: number;
  name: string;
  isBot: boolean;
  rackCount: number;
  hasMelded: boolean;
  score: number;
}

export interface PublicGame {
  rules: RuleSet;
  players: PublicPlayer[];
  poolCount: number;
  /** Table as committed at the start of the current turn. */
  table: TileId[][];
  /** Grid position of each committed set (parallel to `table`). */
  tablePos: Cell[];
  /** The active player's in-progress table (equals `table` until they move something). */
  liveTable: TileId[][];
  /** Positions of `liveTable`'s sets. */
  livePos: Cell[];
  current: number;
  turn: number;
  turnTimeLimit: number;
  phase: GameState['phase'];
  log: LogEntry[];
  /** Only present once the round is over (then every rack is revealed). */
  result: GameResult | null;
  /** The last committed play (tiles to highlight for everyone). */
  lastMove: LastMove | null;
  /** Chess clock banks (ms), or null. */
  clock: { bankMs: number[]; incrementMs: number } | null;
  /** The viewer's own committed rack (empty for spectators). */
  myRack: TileId[];
  /** The viewer's seat, or -1. */
  mySeat: number;
}

const clonePos = (pos: readonly Cell[]) => pos.map((p) => ({ r: p.r, c: p.c }));

/**
 * What a spectator sees: the public part of the state only. Built without any
 * seat, so no rack can end up in it (myRack is empty, mySeat is -1).
 */
export function spectatorView(state: GameState): PublicGame {
  return publicView(state, -1);
}

export function publicView(state: GameState, seat: number): PublicGame {
  const mine = state.players[seat];
  return {
    rules: state.rules,
    players: state.players.map((p) => ({
      seat: p.seat,
      name: p.name,
      isBot: p.isBot,
      rackCount: p.rack.length,
      hasMelded: p.hasMelded,
      score: p.score,
    })),
    poolCount: state.pool.length,
    table: state.table.map((s) => [...s]),
    tablePos: clonePos(state.tablePos),
    liveTable: state.phase === 'playing' ? state.working.table.map((s) => [...s]) : state.table.map((s) => [...s]),
    livePos: clonePos(state.phase === 'playing' ? state.working.pos : state.tablePos),
    current: state.current,
    turn: state.turn,
    turnTimeLimit: state.turnTimeLimit,
    phase: state.phase,
    log: state.log.map((e) => ({ ...e })),
    result: state.result,
    lastMove: state.lastMove ? { ...state.lastMove, tiles: [...state.lastMove.tiles] } : null,
    clock: state.clock ? { bankMs: [...state.clock.bankMs], incrementMs: state.clock.incrementMs } : null,
    myRack: mine ? [...mine.rack] : [],
    mySeat: mine ? seat : -1,
  };
}

/**
 * Rebuild a GameState-shaped object from a public view, good enough for the
 * engine's reducer('move' | 'undoTurn' | 'sortRack') and checkTurn() on the
 * viewer's own turn. Hidden information is simply absent: opponents' racks are
 * empty and the pool is empty, so this state must never be used to draw or to
 * advance the game. That always happens on the server.
 */
export function localState(view: PublicGame, working?: Working, undo?: UndoHistory): GameState {
  const players = view.players.map((p) => ({
    name: p.name,
    isBot: p.isBot,
    seat: p.seat,
    rack: p.seat === view.mySeat ? [...view.myRack] : [],
    hasMelded: p.hasMelded,
    turnsTaken: 0,
    meldTurn: null,
    score: p.score,
  }));
  return {
    version: 2,
    rules: view.rules,
    botKey: '',
    players,
    pool: [],
    table: view.table.map((s) => [...s]),
    tablePos: clonePos(view.tablePos),
    working: working ?? { table: view.table.map((s) => [...s]), rack: view.current === view.mySeat ? [...view.myRack] : [], pos: clonePos(view.tablePos) },
    current: view.current,
    turn: view.turn,
    passesWithEmptyPool: 0,
    turnTimeLimit: view.turnTimeLimit,
    phase: view.phase,
    error: null,
    log: view.log,
    result: view.result,
    lastMove: view.lastMove,
    clock: view.clock,
    undo,
  };
}

/** Why a submitted table layout is unacceptable (missing, overlapping, touching, off the grid), or null. */
export function submittedLayoutIssue(working: Working): string | null {
  if (!working || !Array.isArray(working.table) || !working.table.every((s) => Array.isArray(s))) return 'Bad table';
  return layoutIssue(working.table, working.pos);
}

/** True when `working` holds exactly the turn-start table + current rack, with no table tile back on the rack. */
export function conservesTiles(state: GameState, working: Working): boolean {
  if (!Array.isArray(working?.table) || !Array.isArray(working?.rack)) return false;
  if (!working.table.every((s) => Array.isArray(s) && s.every((t) => typeof t === 'string'))) return false;
  if (!working.rack.every((t) => typeof t === 'string')) return false;
  const startTable = state.table.flat();
  const before = [...startTable, ...state.players[state.current].rack].sort();
  const after = [...working.table.flat(), ...working.rack].sort();
  if (before.length !== after.length || before.some((t, i) => t !== after[i])) return false;
  const onTable = new Set(startTable);
  return !working.rack.some((t) => onTable.has(t));
}

/* ------------------------------------------------------------------ */
/* Rooms and messages                                                  */
/* ------------------------------------------------------------------ */

export interface RoomConfig {
  /** Seats at the table (2-6). */
  players: number;
  /** Turn timer in seconds, 0 = off (one of rules.turnTimeOptions). */
  timer: number;
  /** Fill seats no human took with computer players. */
  fillBots: boolean;
  /** Computer player level per seat index (seats the computer fills). */
  botLevels: BotLevel[];
  /** Rule-set option: 16 tiles each at 5-6 players. */
  deal16: boolean;
  /** Chess clock instead of the per-turn timer, or null. */
  clock: { bankSec: number; incrementSec: number } | null;
  /** People without a seat may watch (default on). The host can change it at any time. */
  spectators: boolean;
  /** Emotes in this room (default on). */
  emotes: boolean;
  /** Spectators may send emotes too (default on). */
  spectatorEmotes: boolean;
}

export type SeatKind = 'human' | 'bot' | 'open';

export interface SeatView {
  seat: number;
  kind: SeatKind;
  name: string;
  connected: boolean;
  /** A human seat currently played by the computer (handed over by the host). */
  botControl: boolean;
  /** The player is back and takes the seat over at the start of its next turn. */
  reclaim: boolean;
  /** Ready for the next round (results screen). */
  ready: boolean;
  /** Level the computer plays this seat at during a game (computer seats, and human seats it stands in for: always Easy). */
  level?: BotLevel;
  /** Connected but idle on their turn for a minute with no turn timer: the host may hand the seat to the computer. */
  stalled?: boolean;
}

export interface RoomView {
  code: string;
  /** The viewer's seat index. */
  you: number;
  /** The viewer's rejoin PIN (name + PIN reclaims the seat from any device). */
  myPin: string;
  phase: 'lobby' | 'playing';
  hostSeat: number;
  config: RoomConfig;
  seats: SeatView[];
  /** Seats that will play if the host starts now. */
  startingPlayers: number;
  game: PublicGame | null;
  /** Milliseconds left on the current turn's clock (server time), or null. */
  turnMsLeft: number | null;
  round: number;
  /** Finished rounds in this room: the running scoreboard. */
  history: RoundRecord[];
  /**
   * The viewer's hints this round: how many are left, and the one they asked
   * for on their current turn (so it shows again after a reload). Counted by the server.
   */
  hints: { left: number; hint: Hint | null };
  /** Spectators connected now (`me`: the viewer). Absent from rooms of older servers. */
  watchers?: WatcherView[];
  /** Seats a spectator can take now: open lobby seats, or computer seats between rounds. */
  freeSeats?: number;
}

export interface WatcherView {
  id: number;
  name: string;
  me: boolean;
}

/** Most spectators one room takes. */
export const WATCHERS_MAX = 8;

/** Emotes: a fixed set, each an icon plus a short label translated on each client. No free text. */
export const REACTIONS = ['nice', 'wow', 'oops', 'thinking', 'hurry', 'thanks', 'gg'] as const;
export type ReactionId = (typeof REACTIONS)[number];
export const isReaction = (id: unknown): id is ReactionId => typeof id === 'string' && (REACTIONS as readonly string[]).includes(id);

/** Error codes the server sends; each client turns them into its own language. */
export type ErrorCode =
  | 'no-room'
  | 'full'
  | 'started'
  | 'replaced'
  | 'removed'
  | 'turn'
  | 'illegal'
  | 'host'
  | 'bad'
  | 'need-players'
  | 'not-over'
  | 'connected'
  | 'bot-seat'
  | 'no-game'
  | 'pin'
  | 'rate-pin'
  | 'rate-create'
  | 'rate-react'
  | 'no-hints'
  | 'watching'
  | 'watch-full'
  | 'watch-off'
  | 'emotes-off'
  | 'no-seat';

export type ClientMsg =
  | { t: 'create'; name: string }
  /** Rejoin with the seat token (same browser) or name + PIN (any browser). */
  | { t: 'join'; room: string; name: string; token?: string; pin?: string }
  | { t: 'config'; config: Partial<RoomConfig> }
  | { t: 'start' }
  | { t: 'working'; turn: number; working: Working }
  /** `compact: false` (the player's Auto is off) commits the positions exactly as placed. */
  | { t: 'endTurn'; turn: number; working: Working; compact?: boolean }
  | { t: 'draw'; turn: number }
  | { t: 'botSeat'; seat: number; on: boolean }
  | { t: 'removeSeat'; seat: number }
  | { t: 'nextRound' }
  /** Results screen: ready for the next round. */
  | { t: 'ready'; on: boolean }
  /** Take back a seat the computer is playing (effective at the seat's next turn). */
  | { t: 'reclaim' }
  | { t: 'react'; id: string }
  /** Watch the room without a seat (a returning spectator sends `join` with its token instead). */
  | { t: 'watch'; room: string; name: string }
  /** Spectator: take a free seat (lobby, or a computer seat between rounds). */
  | { t: 'sit' }
  /** Host: send a spectator away. */
  | { t: 'removeWatcher'; id: number }
  /** A hint for the viewer's current turn (counts against their hints unless they already got one this turn). */
  | { t: 'hint'; turn: number }
  /** The finished round's review (the viewer's own racks only). */
  | { t: 'review' }
  | { t: 'leave' };

export type ServerMsg =
  /** `seat` is -1 (and `pin` empty) for a spectator. */
  | { t: 'joined'; room: string; seat: number; token: string; pin: string }
  | { t: 'room'; room: RoomView }
  /** Live preview of the active player's table while they rearrange it. */
  | { t: 'live'; turn: number; seat: number; table: TileId[][]; pos: Cell[] }
  /** A preset reaction from a seat (`n` increases, so a repeat still shows). */
  | { t: 'react'; seat: number; id: string; n: number }
  /** An emote from a spectator (`watcher` is its id in RoomView.watchers). */
  | { t: 'watchReact'; watcher: number; name: string; id: string; n: number }
  /** Answer to `review`: only after the round is over, and only to the asking player. */
  | { t: 'review'; review: GameReview }
  /** `message` is English (logs, old clients); clients translate `code` (+ `params`). */
  | { t: 'error'; message: string; code?: ErrorCode; params?: Record<string, string | number> };

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const NAME_MAX = 16;

/*
 * Keep-alive, kept apart from ClientMsg/ServerMsg: browsers cannot see
 * WebSocket ping frames, so the client sends { t: 'ping' } now and then (and
 * whenever the page wakes up or the network comes back) and treats a missing
 * pong as a dead connection. The server answers it without touching any room.
 */
export type PingMsg = { t: 'ping'; n: number };
export type PongMsg = { t: 'pong'; n: number };
