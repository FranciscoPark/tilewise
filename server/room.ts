import { randomInt, randomUUID } from 'node:crypto';
import {
  type Action,
  type BotLevel,
  type GameState,
  type GameStateV1,
  type RoundRecord,
  type ThinkClock,
  type Working,
  type Hint,
  DEFAULT_BOT_LEVEL,
  ONLINE_HINTS,
  REAL_THINK_CLOCK,
  STANDARD_RULES,
  SUBSTITUTE_LEVEL,
  addRound,
  botActions,
  createGame,
  deal16Rules,
  isBotLevel,
  migrateGameState,
  migrateLegacyLevel,
  planHint,
  reducer,
  reviewFor,
  roundRecord,
  thinkTimeMs,
} from '../src/engine/index.ts';
import {
  type ClientMsg,
  type ErrorCode,
  type RoomConfig,
  type RoomView,
  type SeatView,
  type ServerMsg,
  NAME_MAX,
  ROOM_CODE_ALPHABET,
  WATCHERS_MAX,
  conservesTiles,
  isReaction,
  publicView,
  spectatorView,
  submittedLayoutIssue,
} from '../src/net/protocol.ts';
import { BOT_NAMES } from '../src/ui/seats.ts';
import { secretKey, serverRandom } from './random.ts';
import { RoomStore } from './store.ts';

/** One client connection, abstracted from the socket so rooms can be tested without a network. */
export interface Conn {
  send(msg: ServerMsg): void;
  /** Client address (for rate limits); absent in tests. */
  ip?: string;
}

export interface RoomOptions {
  /** Multiplies every turn clock (tests use a small value). Default 1. */
  timeScale: number;
  /**
   * Fixed pause before every computer move, in ms (tests and browser checks).
   * When absent, computer players take a human-like think time (thinkTimeMs)
   * on `thinkClock`.
   */
  botDelayMs?: number;
  /** Clock the think time runs on (default: real time). */
  thinkClock?: ThinkClock;
  /** A disconnected player's turn is skipped (draw) after this many seconds, even with the timer off. */
  awayTimeoutSec: number;
  /** A connected player who does nothing on their turn for this many seconds (timer off) can be handed to the computer by the host. */
  stallSec: number;
  /**
   * Deal every round from this seed (deterministic browser checks). When
   * omitted, every deal and every computer-player key comes from node:crypto.
   */
  seed?: string;
  log?: (line: string) => void;
}

export const DEFAULT_ROOM_OPTIONS: RoomOptions = { timeScale: 1, awayTimeoutSec: 20, stallSec: 60 };

/** After a restart the player on turn gets at least this long (ms, before timeScale) to reconnect and finish. */
export const RESUME_GRACE_MS = 15000;
/** Emotes: one per REACT_GAP_MS on average per person, with a burst of REACT_BURST (at most that many per REACT_WINDOW_MS). */
export const REACT_GAP_MS = 3000;
export const REACT_BURST = 3;
export const REACT_WINDOW_MS = REACT_GAP_MS * REACT_BURST;
/** A spectator who dropped keeps their place this long (only connected spectators count against WATCHERS_MAX). */
export const WATCH_GRACE_MS = 120000;
/** Live-table updates go out at most this often per room (the latest table wins; the last one is always sent). */
export const LIVE_GAP_MS = 100;
/** A host who dropped (or a host restart) keeps the host role this long before a returning player takes it over. */
export const HOST_GRACE_MS = 30000;

interface Seat {
  kind: 'human' | 'bot';
  name: string;
  token: string;
  /** Short rejoin PIN: name + PIN reclaims the seat from any browser. */
  pin: string;
  conn: Conn | null;
  /** Human seat played by the computer (host handed it over while the player is away). */
  botControl: boolean;
  /** The player is back and takes the seat over again at the start of its next turn. */
  reclaim: boolean;
  /** Ready for the next round (results screen). */
  ready: boolean;
  /** When the seat last lost its connection (ms), or null while connected. */
  awaySince: number | null;
  /** Recent reaction times (rate limit); not persisted. */
  reacts?: number[];
}

/** Someone watching without a seat. Kept by token so a dropped spectator comes back as one. */
interface Watcher {
  id: number;
  name: string;
  token: string;
  conn: Conn | null;
  awaySince: number | null;
  /** Recent emote times (rate limit); not persisted. */
  reacts?: number[];
}

/**
 * Snapshot format. v1 (before four computer levels) used 'easy' for the
 * original bot, which is 'normal' now. v2 games were dealt from a 32-bit seed
 * kept in the state (GameState version 1). restore() migrates once and the
 * room is saved as v3.
 */
export const SNAPSHOT_VERSION = 3;

/** What goes to disk for one room (see RoomStore). Never sent to a client: it holds the pool and the computer players' key. */
export interface RoomSnapshot {
  v: 1 | 2 | 3;
  code: string;
  createdAt: number;
  lastActive: number;
  savedAt: number;
  seats: Omit<Seat, 'conn' | 'awaySince' | 'reacts'>[];
  host: number;
  config: RoomConfig;
  /** GameState version 1 in v1/v2 snapshots. */
  state: GameState | GameStateV1 | null;
  round: number;
  history: RoundRecord[];
  turnKey: string;
  /** How long the current turn had been running when saved (ms). */
  turnElapsedMs: number;
  /** Hints used this round (absent in rooms saved before hints existed). */
  hints?: HintLedger;
  /** Spectators, so they can reconnect after a restart (absent in rooms saved before spectating existed). */
  watchers?: { id: number; name: string; token: string }[];
  /** Tokens of spectators the host sent away (absent in older rooms). */
  banned?: string[];
  /** Tokens of players the host removed in the lobby (absent in older rooms). */
  kicked?: string[];
}

/** Hints per seat for the current round: how many each seat used, and the hint each got on its latest hinted turn. */
export interface HintLedger {
  used: number[];
  last: ({ turn: number; hint: Hint } | null)[];
}

const freshHints = (seats: number): HintLedger => ({ used: Array(seats).fill(0), last: Array(seats).fill(null) });

const rules = STANDARD_RULES;

/**
 * Control characters, direction marks and overrides (a name must never turn the
 * text around it backwards), zero-width spaces and the BOM.
 */
const NAME_STRIP = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** A name as stored: cleaned, then cut by code point so an emoji is never split into a lone surrogate. */
export function cleanName(raw: unknown, fallback: string): string {
  const s = typeof raw === 'string' ? [...raw.replace(NAME_STRIP, '').trim()].slice(0, NAME_MAX).join('').trim() : '';
  return s || fallback;
}

export const newPin = () => String(randomInt(0, 10000)).padStart(4, '0');
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Sliding-window emote limit for one person; records the emote when it is allowed. */
function allowReact(who: { reacts?: number[] }, now = Date.now()): boolean {
  const recent = (who.reacts ?? []).filter((t) => now - t < REACT_WINDOW_MS);
  if (recent.length >= REACT_BURST) {
    who.reacts = recent;
    return false;
  }
  who.reacts = [...recent, now];
  return true;
}

export const DEFAULT_CONFIG: RoomConfig = {
  players: 4,
  timer: 0,
  fillBots: true,
  botLevels: Array.from({ length: STANDARD_RULES.maxPlayers }, () => DEFAULT_BOT_LEVEL),
  deal16: false,
  clock: null,
  spectators: true,
  emotes: true,
  spectatorEmotes: true,
};

/** Settings the host may change during a game too (they never touch the game itself). */
const LIVE_CONFIG = ['spectators', 'emotes', 'spectatorEmotes'] as const;

export class Room {
  readonly code: string;
  private opts: RoomOptions;
  private seats: Seat[] = [];
  private conns = new Map<Conn, Seat>();
  private watchers: Watcher[] = [];
  private watcherConns = new Map<Conn, Watcher>();
  private watcherSeq = 0;
  /** Tokens of spectators the host sent away. */
  private banned = new Set<string>();
  /** Tokens of players the host removed in the lobby: they cannot take a new seat while the room is in the lobby. */
  private kicked = new Set<string>();
  private host: Seat | null = null;
  config: RoomConfig = { ...DEFAULT_CONFIG };
  state: GameState | null = null;
  round = 0;
  /** Finished rounds of this room (the running scoreboard). */
  history: RoundRecord[] = [];
  /** Hints used this round; the server is the only place they are counted. */
  hints: HintLedger = freshHints(0);
  createdAt = Date.now();
  lastActive = Date.now();
  private turnStartedAt = 0;
  /** When the player on turn last did something (a live move, a draw, a hint, or the turn start). */
  private movedAt = 0;
  private turnKey = '';
  private deadline: { turn: number; at: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Flips the mover's seat to "stalled" in the view (see stalled()). */
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  /** A live-table update waiting for LIVE_GAP_MS since the last one, and when the last one went out. */
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  private liveAt = 0;
  /** The computer's planned move for the current turn (planned before its think time, played after). */
  private botPlan: { key: string; actions: Action[] } | null = null;
  private reactSeq = 0;
  /**
   * When someone last started watching the table (the first human connected
   * while nobody was). An away player's turn is only skipped while another
   * player is connected and waiting, counted from that moment at the earliest.
   */
  private watchedSince = 0;
  /** Called whenever the last connected human leaves (the manager may expire the room). */
  onEmpty: (() => void) | null = null;
  /** Called after every change worth saving. */
  onChange: (() => void) | null = null;

  constructor(code: string, opts: RoomOptions) {
    this.code = code;
    this.opts = opts;
  }

  get phase(): 'lobby' | 'playing' {
    return this.state ? 'playing' : 'lobby';
  }

  connectedHumans(): number {
    return this.seats.filter((s) => s.kind === 'human' && s.conn).length;
  }

  private fail(conn: Conn, code: ErrorCode, message: string, params?: Record<string, string | number>) {
    conn.send({ t: 'error', code, message, params });
  }

  /* ---------------------------------------------------------------- joining */

  /** A human seat by name + PIN (for rejoining from another device), or null. */
  seatByPin(name: unknown, pin: unknown): number {
    if (typeof name !== 'string' || typeof pin !== 'string') return -1;
    return this.seats.findIndex((s) => s.kind === 'human' && sameName(s.name, name) && s.pin === pin.trim());
  }

  tokenOf(seat: number): string | null {
    return this.seats[seat]?.token ?? null;
  }

  hasToken(token: unknown): boolean {
    return typeof token === 'string' && this.seats.some((s) => s.kind === 'human' && s.token === token);
  }

  /** Seat a new player (lobby only) or re-attach a returning one by token. */
  join(conn: Conn, rawName: unknown, token?: unknown): void {
    this.lastActive = Date.now();
    // A spectator taking a seat back with its PIN on the same connection stops watching.
    const watching = this.watcherConns.get(conn);
    if (watching) {
      this.watcherConns.delete(conn);
      this.watchers = this.watchers.filter((w) => w !== watching);
    }
    if (this.connectedHumans() === 0) this.watchedSince = Date.now();
    const existing = typeof token === 'string' ? this.seats.find((s) => s.kind === 'human' && s.token === token) : undefined;
    if (existing) {
      if (existing.conn && existing.conn !== conn) {
        this.fail(existing.conn, 'replaced', 'This seat was opened in another window or tab.');
        this.conns.delete(existing.conn);
      }
      existing.conn = conn;
      existing.awaySince = null;
      // A seat the computer is playing stays with it until the player takes it back (at the seat's next turn).
      this.conns.set(conn, existing);
      this.ensureHost(existing);
      conn.send({ t: 'joined', room: this.code, seat: this.seats.indexOf(existing), token: existing.token, pin: existing.pin });
      this.log(`${existing.name} rejoined seat ${this.seats.indexOf(existing)}`);
      this.scheduleTurn();
      this.broadcast();
      return;
    }
    if (typeof token === 'string' && (this.banned.has(token) || this.watchers.some((w) => w.token === token))) {
      this.watch(conn, rawName, token);
      return;
    }
    if (this.state) {
      this.fail(conn, 'started', 'That game has already started. Enter your name and seat PIN to take your seat back.');
      return;
    }
    if (typeof token === 'string' && this.kicked.has(token)) return this.fail(conn, 'removed', 'The host removed you from the room.');
    if (this.seats.length >= rules.maxPlayers) {
      this.fail(conn, 'full', `The room is full (${rules.maxPlayers} players).`, { max: rules.maxPlayers });
      return;
    }
    const seat: Seat = {
      kind: 'human',
      name: cleanName(rawName, `Player ${this.seats.length + 1}`),
      token: randomUUID(),
      pin: newPin(),
      conn,
      botControl: false,
      reclaim: false,
      ready: false,
      awaySince: null,
    };
    this.seats.push(seat);
    this.conns.set(conn, seat);
    this.ensureHost(seat);
    // More humans than seats: grow the table rather than turn a friend away.
    if (this.seats.length > this.config.players) this.config = { ...this.config, players: this.seats.length };
    conn.send({ t: 'joined', room: this.code, seat: this.seats.length - 1, token: seat.token, pin: seat.pin });
    this.log(`${seat.name} joined (seat ${this.seats.length - 1})`);
    this.broadcast();
  }

  /** Spectators with a live connection, or who dropped less than WATCH_GRACE_MS ago. */
  private activeWatchers(now = Date.now()): Watcher[] {
    return this.watchers.filter((w) => w.conn || now - (w.awaySince ?? 0) < WATCH_GRACE_MS);
  }

  /**
   * Watch without a seat, or come back as the same spectator by token. Spectators
   * get the public view only (see view()) and can only emote, take a free seat or leave.
   */
  watch(conn: Conn, rawName: unknown, token?: unknown): void {
    this.lastActive = Date.now();
    if (typeof token === 'string' && this.banned.has(token)) return this.fail(conn, 'removed', 'The host removed you from the room.');
    if (!this.config.spectators) return this.fail(conn, 'watch-off', 'The host has turned watching off for this room.');
    // Long-gone spectators make room for new ones.
    const active = this.activeWatchers();
    this.watchers = active;
    let w = typeof token === 'string' ? active.find((x) => x.token === token) : undefined;
    if (w?.conn) {
      if (w.conn !== conn) {
        this.fail(w.conn, 'replaced', 'This seat was opened in another window or tab.');
        this.watcherConns.delete(w.conn);
      }
    } else {
      // Only spectators who are here count; someone who just dropped keeps a place only while there is room.
      if (active.filter((x) => x.conn).length >= WATCHERS_MAX) return this.fail(conn, 'watch-full', `This room already has ${WATCHERS_MAX} spectators.`, { max: WATCHERS_MAX });
      if (!w) {
        w = { id: ++this.watcherSeq, name: cleanName(rawName, `Guest ${this.watcherSeq}`), token: randomUUID(), conn: null, awaySince: null };
        // Keep at most WATCHERS_MAX dropped places (the most recent), so connect-and-leave never piles them up.
        const dropped = this.watchers.filter((x) => !x.conn);
        if (dropped.length >= WATCHERS_MAX) {
          const keep = new Set(dropped.sort((a, b) => (b.awaySince ?? 0) - (a.awaySince ?? 0)).slice(0, WATCHERS_MAX - 1));
          this.watchers = this.watchers.filter((x) => x.conn || keep.has(x));
        }
        this.watchers.push(w);
      }
    }
    w.conn = conn;
    w.awaySince = null;
    this.watcherConns.set(conn, w);
    conn.send({ t: 'joined', room: this.code, seat: -1, token: w.token, pin: '' });
    this.log(`${w.name} is watching`);
    this.broadcast();
  }

  /** Send a spectator away (`why`: the error they see). */
  private dropWatcher(w: Watcher, code: ErrorCode, message: string) {
    if (w.conn) {
      this.fail(w.conn, code, message);
      this.watcherConns.delete(w.conn);
    }
    this.watchers = this.watchers.filter((x) => x !== w);
  }

  /** A free seat for a spectator: a new seat in the lobby, or a computer seat between rounds (index), else -1. */
  private freeSeat(): number {
    if (!this.state) return this.seats.length < rules.maxPlayers ? this.seats.length : -1;
    if (this.state.phase !== 'finished') return -1;
    return this.seats.findIndex((s) => s.kind === 'bot');
  }

  /** A spectator takes a free seat. Between rounds a computer seat becomes theirs, with its score so far. */
  private sit(conn: Conn, w: Watcher): void {
    const index = this.freeSeat();
    if (index < 0) return this.fail(conn, 'no-seat', this.state ? 'No free seat: a computer seat can be taken between rounds.' : 'The room is full.');
    const seat: Seat = { kind: 'human', name: w.name, token: randomUUID(), pin: newPin(), conn, botControl: false, reclaim: false, ready: false, awaySince: null };
    if (index === this.seats.length) this.seats.push(seat);
    else this.seats[index] = seat;
    this.watcherConns.delete(conn);
    this.watchers = this.watchers.filter((x) => x !== w);
    this.conns.set(conn, seat);
    this.ensureHost(seat);
    if (!this.state && this.seats.length > this.config.players) this.config = { ...this.config, players: this.seats.length };
    conn.send({ t: 'joined', room: this.code, seat: index, token: seat.token, pin: seat.pin });
    this.log(`${seat.name} took seat ${index}`);
    this.broadcast();
  }

  /** Everything a spectator may do: emote, take a free seat, leave. Nothing touches the game. */
  private handleWatcher(conn: Conn, w: Watcher, msg: ClientMsg): void {
    this.lastActive = Date.now();
    switch (msg.t) {
      case 'react': {
        if (!isReaction(msg.id)) return this.fail(conn, 'bad', 'Unknown reaction.');
        if (!this.config.emotes || !this.config.spectatorEmotes) return this.fail(conn, 'emotes-off', 'Emotes are off in this room.');
        if (!allowReact(w)) return this.fail(conn, 'rate-react', 'Slow down a little.');
        this.reactSeq += 1;
        return this.sendAll({ t: 'watchReact', watcher: w.id, name: w.name, id: msg.id, n: this.reactSeq });
      }
      case 'sit':
        return this.sit(conn, w);
      case 'leave':
        this.watcherConns.delete(conn);
        this.watchers = this.watchers.filter((x) => x !== w);
        return this.broadcast();
      default:
        return this.fail(conn, 'watching', 'Spectators cannot do that.');
    }
  }

  /**
   * Keep a connected host. A host who is away only briefly (a dropped connection,
   * or everyone reconnecting after a server restart) keeps the role for
   * HOST_GRACE_MS; after that the next connected player takes it.
   */
  private ensureHost(candidate?: Seat) {
    const h = this.host;
    if (h && (h.conn || Date.now() - (h.awaySince ?? 0) < HOST_GRACE_MS)) return;
    const next = candidate?.conn ? candidate : this.seats.find((s) => s.kind === 'human' && s.conn);
    if (next) this.host = next;
  }

  /** Socket closed. The seat (and its token) stays so the player can come back. */
  disconnect(conn: Conn): void {
    const watcher = this.watcherConns.get(conn);
    if (watcher) {
      this.watcherConns.delete(conn);
      if (watcher.conn !== conn) return;
      watcher.conn = null;
      watcher.awaySince = Date.now();
      return this.broadcast();
    }
    const seat = this.conns.get(conn);
    this.conns.delete(conn);
    if (!seat || seat.conn !== conn) return;
    seat.conn = null;
    seat.awaySince = Date.now();
    this.log(`${seat.name} disconnected`);
    if (this.host === seat) this.host = this.seats.find((s) => s.kind === 'human' && s.conn) ?? null;
    this.scheduleTurn();
    this.broadcast();
    if (this.connectedHumans() === 0) this.onEmpty?.();
  }

  /** Explicit "leave": in the lobby the seat is freed; during a game it behaves like a disconnect. */
  leave(conn: Conn): void {
    const watcher = this.watcherConns.get(conn);
    if (watcher) return this.handleWatcher(conn, watcher, { t: 'leave' });
    const seat = this.conns.get(conn);
    if (!seat) return;
    if (!this.state) {
      this.conns.delete(conn);
      this.seats = this.seats.filter((s) => s !== seat);
      if (this.host === seat) this.host = this.seats.find((s) => s.conn) ?? null;
      this.broadcast();
      if (this.connectedHumans() === 0) this.onEmpty?.();
      return;
    }
    this.disconnect(conn);
  }

  /* ---------------------------------------------------------------- messages */

  handle(conn: Conn, msg: ClientMsg): void {
    const watcher = this.watcherConns.get(conn);
    if (watcher) return this.handleWatcher(conn, watcher, msg);
    const seat = this.conns.get(conn);
    if (!seat) return;
    this.lastActive = Date.now();
    this.ensureHost();
    const seatIndex = this.seats.indexOf(seat);
    const isHost = this.host === seat;
    const fail = (message: string, code: ErrorCode, params?: Record<string, string | number>) => this.fail(conn, code, message, params);

    switch (msg.t) {
      case 'config': {
        if (!isHost) return fail('Only the host can change the settings.', 'host');
        const c = msg.config ?? {};
        const next = { ...this.config };
        // During a game only the spectator and emote switches change.
        if (this.state && Object.keys(c).some((k) => !(LIVE_CONFIG as readonly string[]).includes(k))) return fail('The game has already started.', 'started');
        for (const k of LIVE_CONFIG) if (typeof c[k] === 'boolean') next[k] = c[k];
        // Watching turned off: the spectators there now are sent away too.
        if (!next.spectators) for (const w of [...this.watchers]) this.dropWatcher(w, 'watch-off', 'The host has turned watching off for this room.');
        if (this.state) {
          this.config = next;
          return this.broadcast();
        }
        if (typeof c.players === 'number' && Number.isInteger(c.players)) {
          next.players = Math.max(rules.minPlayers, this.seats.length, Math.min(rules.maxPlayers, c.players));
        }
        if (typeof c.timer === 'number' && rules.turnTimeOptions.includes(c.timer)) next.timer = c.timer;
        if (typeof c.fillBots === 'boolean') next.fillBots = c.fillBots;
        if (Array.isArray(c.botLevels)) next.botLevels = next.botLevels.map((l, i) => (isBotLevel(c.botLevels![i]) ? (c.botLevels![i] as BotLevel) : l));
        if (typeof c.deal16 === 'boolean') next.deal16 = c.deal16;
        if (c.clock === null) next.clock = null;
        else if (c.clock && rules.clockBankOptions.includes(c.clock.bankSec) && rules.clockIncrementOptions.includes(c.clock.incrementSec)) next.clock = { bankSec: c.clock.bankSec, incrementSec: c.clock.incrementSec };
        if (typeof c.timer === 'number' && c.timer > 0) next.clock = null;
        this.config = next;
        return this.broadcast();
      }
      case 'removeSeat': {
        if (!isHost) return fail('Only the host can remove players.', 'host');
        if (this.state) return fail('Players cannot be removed during a game.', 'started');
        const target = this.seats[msg.seat];
        if (!target || target === seat) return fail('No such player.', 'bad');
        if (target.conn) {
          this.fail(target.conn, 'removed', 'The host removed you from the room.');
          this.conns.delete(target.conn);
        }
        this.kicked.add(target.token);
        this.seats = this.seats.filter((s) => s !== target);
        this.log(`${target.name} was removed`);
        return this.broadcast();
      }
      case 'start': {
        if (!isHost) return fail('Only the host can start the game.', 'host');
        if (this.state) return fail('The game has already started.', 'started');
        if (this.startingPlayers() < rules.minPlayers) return fail('Need at least 2 players. Turn on computer players or wait for a friend.', 'need-players');
        this.startRound();
        return;
      }
      case 'nextRound': {
        if (!isHost) return fail('Only the host can deal the next round.', 'host');
        if (!this.state || this.state.phase !== 'finished') return fail('The round is not over yet.', 'not-over');
        this.startRound();
        return;
      }
      case 'ready': {
        if (!this.state || this.state.phase !== 'finished') return fail('The round is not over yet.', 'not-over');
        seat.ready = !!msg.on;
        return this.broadcast();
      }
      case 'botSeat': {
        if (!isHost) return fail('Only the host can do that.', 'host');
        const target = this.seats[msg.seat];
        if (!this.state || !target || target.kind !== 'human') return fail('No such player.', 'bad');
        // A connected player only once they have stalled their own turn (see stalled()).
        if (msg.on && target.conn && !this.stalled(msg.seat)) return fail(`${target.name} is still connected.`, 'connected', { name: target.name });
        target.botControl = !!msg.on;
        target.reclaim = false;
        this.log(`${target.name}'s seat ${msg.on ? 'handed to' : 'taken back from'} the computer`);
        this.scheduleTurn();
        return this.broadcast();
      }
      case 'reclaim': {
        if (!seat.botControl) return;
        // Takes effect at the start of this seat's next turn (see scheduleTurn).
        seat.reclaim = true;
        return this.broadcast();
      }
      case 'react': {
        if (!isReaction(msg.id)) return fail('Unknown reaction.', 'bad');
        if (!this.config.emotes) return fail('Emotes are off in this room.', 'emotes-off');
        if (!allowReact(seat)) return fail('Slow down a little.', 'rate-react');
        this.reactSeq += 1;
        return this.sendAll({ t: 'react', seat: seatIndex, id: msg.id, n: this.reactSeq });
      }
      case 'removeWatcher': {
        if (!isHost) return fail('Only the host can do that.', 'host');
        const target = this.watchers.find((w) => w.id === msg.id);
        if (!target) return fail('No such spectator.', 'bad');
        this.banned.add(target.token);
        this.dropWatcher(target, 'removed', 'The host removed you from the room.');
        this.log(`${target.name} was sent away`);
        return this.broadcast();
      }
      case 'sit':
      case 'watch':
        return fail('You already have a seat.', 'bad');
      case 'working':
      case 'endTurn':
      case 'draw': {
        const s = this.state;
        if (!s || s.phase !== 'playing') return fail('No game in progress.', 'no-game');
        if (s.current !== seatIndex || msg.turn !== s.turn) return fail('It is not your turn.', 'turn');
        if (seat.botControl) return fail('The computer is playing this seat.', 'bot-seat');
        const wasStalled = this.moved();
        if (msg.t === 'draw') {
          this.state = reducer(s, { type: 'draw', elapsedMs: this.elapsed() });
          return this.afterMove();
        }
        if (!conservesTiles(s, msg.working)) return fail('Those tiles do not match your rack and the table.', 'illegal');
        // Positions are part of the shared table: they must be present, inside the grid and never overlap or touch.
        const layoutProblem = submittedLayoutIssue(msg.working);
        if (layoutProblem) return fail(`${layoutProblem}.`, 'illegal');
        const working: Working = {
          table: msg.working.table.map((x) => [...x]),
          rack: [...msg.working.rack],
          pos: msg.working.pos.map((p) => ({ r: p.r, c: p.c })),
        };
        const staged = reducer(s, { type: 'setWorking', working });
        if (msg.t === 'working') {
          this.state = staged;
          // Back from idle: a full view clears the host's Bot button (and carries the live table).
          return wasStalled ? this.broadcast() : this.queueLive();
        }
        const done = reducer(staged, { type: 'endTurn', compact: msg.compact !== false, elapsedMs: this.elapsed() });
        if (done.error) {
          this.state = { ...staged, error: null };
          this.broadcastLive();
          return fail(done.error, 'illegal', done.errorCode ? { code: done.errorCode, ...(done.errorParams ?? {}) } : undefined);
        }
        this.state = done;
        return this.afterMove();
      }
      case 'hint': {
        const s = this.state;
        if (!s || s.phase !== 'playing') return fail('No game in progress.', 'no-game');
        if (s.current !== seatIndex || msg.turn !== s.turn) return fail('It is not your turn.', 'turn');
        if (seat.botControl) return fail('The computer is playing this seat.', 'bot-seat');
        this.moved();
        // Asking again on the same turn shows the same hint and costs nothing.
        if (this.hints.last[seatIndex]?.turn === s.turn) return conn.send({ t: 'room', room: this.view(seatIndex) });
        if ((this.hints.used[seatIndex] ?? 0) >= ONLINE_HINTS) return fail('No hints left this round.', 'no-hints');
        // Computed from the turn-start position as this player sees it (planHint hides the pool and other racks).
        const hint = planHint(s, seatIndex);
        this.hints = {
          used: this.hints.used.map((u, i) => (i === seatIndex ? u + 1 : u)),
          last: this.hints.last.map((h, i) => (i === seatIndex ? { turn: s.turn, hint } : h)),
        };
        this.log(`${seat.name} used a hint (${this.hints.used[seatIndex]}/${ONLINE_HINTS})`);
        return this.broadcast();
      }
      case 'review': {
        // Only once the round is over, and only this player's own racks (reviewFor).
        const review = this.state ? reviewFor(this.state, seatIndex) : null;
        if (!review) return fail('The round is not over yet.', 'not-over');
        return conn.send({ t: 'review', review });
      }
      case 'leave':
        return this.leave(conn);
      default:
        return fail('Unknown message.', 'bad');
    }
  }

  /* ---------------------------------------------------------------- game flow */

  startingPlayers(): number {
    return this.config.fillBots ? Math.max(this.config.players, this.seats.length) : this.seats.length;
  }

  private startRound(): void {
    if (!this.state) {
      // First deal: freeze the seating, adding computer players to fill the table.
      const total = this.startingPlayers();
      let b = 0;
      while (this.seats.length < total) {
        this.seats.push({ kind: 'bot', name: BOT_NAMES[b++ % BOT_NAMES.length], token: randomUUID(), pin: '', conn: null, botControl: false, reclaim: false, ready: false, awaySince: null });
      }
    }
    const scores = this.state?.players.map((p) => p.score);
    this.round += 1;
    this.hints = freshHints(this.seats.length);
    for (const s of this.seats) s.ready = false;
    this.state = createGame({
      // Unseeded: the deck order, first seat and computer-player key come straight from node:crypto.
      ...(this.opts.seed ? { seed: `${this.opts.seed}-${this.round}` } : { random: serverRandom }),
      rules: this.config.deal16 ? deal16Rules(rules) : rules,
      turnTimeLimit: this.config.timer,
      clock: this.config.clock,
      scores,
      // Computer seats play the lobby level; a human seat the computer stands in for always plays the substitute level.
      players: this.seats.map((s, i) => ({ name: s.name, isBot: s.kind === 'bot', level: s.kind === 'bot' ? (this.config.botLevels[i] ?? DEFAULT_BOT_LEVEL) : SUBSTITUTE_LEVEL })),
    });
    this.log(`round ${this.round} dealt: ${this.seats.length} players, ${this.state.pool.length} tiles in the pool`);
    this.afterMove();
  }

  private afterMove(): void {
    const s = this.state;
    if (s?.phase === 'finished' && s.result) this.history = addRound(this.history, roundRecord(s.result, this.round, s.players.length));
    this.scheduleTurn();
    this.broadcast();
  }

  /** (Re)arm the single timer for the current turn: a computer move, a turn clock, or an away player's skip. */
  private scheduleTurn(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
    const s = this.state;
    if (!s || s.phase !== 'playing') return this.armStall();
    const turn = s.turn;
    const key = `${this.round}:${turn}`;
    const seat = this.seats[s.current];
    if (this.turnKey !== key) {
      this.turnKey = key;
      this.turnStartedAt = Date.now();
      this.movedAt = this.turnStartedAt;
      // A returning player takes their seat back from the computer at the start of its turn.
      if (seat.botControl && seat.reclaim && seat.conn) {
        seat.botControl = false;
        seat.reclaim = false;
        this.log(`${seat.name} took their seat back`);
      }
    }
    this.armStall();
    if (seat.kind === 'bot' || seat.botControl) {
      // Plan now, play after a human-like pause measured from the start of the turn.
      const { wait } = this.planBot(s, seat);
      this.timer = setTimeout(() => this.botTurn(turn), Math.max(0, this.turnStartedAt + wait - Date.now()));
      return;
    }
    const scale = 1000 * this.opts.timeScale;
    const candidates: number[] = [];
    if (s.turnTimeLimit > 0) candidates.push(this.turnStartedAt + s.turnTimeLimit * scale);
    // Chess clock: the turn ends (draw) when the mover's bank runs out.
    if (s.clock) candidates.push(this.turnStartedAt + s.clock.bankMs[s.current] * this.opts.timeScale);
    if (!seat.conn && this.connectedHumans() > 0) candidates.push(Math.max(this.turnStartedAt, seat.awaySince ?? 0, this.watchedSince) + this.opts.awayTimeoutSec * scale);
    if (candidates.length === 0) return;
    const at = Math.min(...candidates);
    this.deadline = { turn, at };
    this.timer = setTimeout(() => this.timeout(turn), Math.max(0, at - Date.now()));
  }

  /**
   * When the connected player on turn stalls the game (ms), or null: only with
   * no turn timer and no chess clock, since either of those ends the turn anyway.
   */
  private stallAt(): number | null {
    const s = this.state;
    if (!s || s.phase !== 'playing' || s.turnTimeLimit > 0 || s.clock) return null;
    const seat = this.seats[s.current];
    if (seat?.kind !== 'human' || !seat.conn || seat.botControl) return null;
    return Math.max(this.turnStartedAt, this.movedAt) + this.opts.stallSec * 1000 * this.opts.timeScale;
  }

  /** The player in `seat` is connected but has done nothing on their turn for stallSec: the host may hand the seat to the computer. */
  private stalled(seat: number, now = Date.now()): boolean {
    const at = this.stallAt();
    return at !== null && this.state?.current === seat && now >= at;
  }

  /** (Re)arm the timer that shows the host a stalled turn. */
  private armStall(): void {
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = null;
    const at = this.stallAt();
    if (at === null || at <= Date.now()) return;
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null;
      if (this.stalled(this.state?.current ?? -1)) this.broadcast();
    }, at - Date.now());
  }

  /** The player on turn did something, so their turn is not stalled (any more). True when it was. */
  private moved(): boolean {
    const was = this.stalled(this.state!.current);
    this.movedAt = Date.now();
    this.armStall();
    return was;
  }

  /**
   * The level the computer plays a seat at: a computer seat plays its own
   * level; a human seat handed to the computer always plays SUBSTITUTE_LEVEL.
   */
  private botLevel(seat: Seat, index: number): BotLevel {
    return seat.kind === 'bot' ? (this.state?.players[index]?.level ?? DEFAULT_BOT_LEVEL) : SUBSTITUTE_LEVEL;
  }

  /** The computer's move for the current turn and how long (real ms from the turn start) it thinks first. */
  private planBot(s: GameState, seat: Seat): { actions: Action[]; wait: number } {
    const level = this.botLevel(seat, s.current);
    const key = `${this.turnKey}|${level}`;
    // A human seat taken over by the computer starts from its committed position.
    const clean = reducer(s, { type: 'undoTurn' });
    if (this.botPlan?.key !== key) this.botPlan = { key, actions: botActions(clean, level) };
    const actions = this.botPlan.actions;
    if (this.opts.botDelayMs !== undefined) return { actions, wait: this.opts.botDelayMs };
    // Never think past the turn timer or the chess-clock bank (game ms left at the turn start).
    const limit = s.clock ? s.clock.bankMs[s.current] : s.turnTimeLimit * 1000;
    // An empty bank must still cap the pause (0 would mean "no limit").
    const think = thinkTimeMs(clean, actions, s.clock || limit > 0 ? Math.max(1, limit) : 0);
    return { actions, wait: (this.opts.thinkClock ?? REAL_THINK_CLOCK).delay(think * this.opts.timeScale) };
  }

  private botTurn(turn: number): void {
    const s = this.state;
    if (!s || s.phase !== 'playing' || s.turn !== turn) return;
    const seat = this.seats[s.current];
    const { actions } = this.planBot(s, seat);
    const clean = reducer(s, { type: 'undoTurn' });
    const elapsedMs = this.elapsed();
    this.botPlan = null;
    this.state = actions.map((a): Action => (a.type === 'endTurn' || a.type === 'draw' ? { ...a, elapsedMs } : a)).reduce(reducer, clean);
    this.afterMove();
  }

  /** Real time the current turn has taken, in game milliseconds (timeScale undone). */
  private elapsed(): number {
    return Math.max(0, (Date.now() - this.turnStartedAt) / this.opts.timeScale);
  }

  private timeout(turn: number): void {
    const s = this.state;
    if (!s || s.phase !== 'playing' || s.turn !== turn) return;
    this.log(`${s.players[s.current].name} timed out`);
    // The timer can fire a millisecond before Date.now() reaches the deadline; the turn still
    // ran until the deadline, so an emptied chess-clock bank is charged in full.
    const untilDeadline = this.deadline?.turn === turn ? (this.deadline.at - this.turnStartedAt) / this.opts.timeScale : 0;
    this.state = reducer(s, { type: 'timeout', elapsedMs: Math.max(this.elapsed(), untilDeadline) });
    this.afterMove();
  }

  /* ---------------------------------------------------------------- persistence */

  snapshot(now = Date.now()): RoomSnapshot {
    return {
      v: SNAPSHOT_VERSION,
      code: this.code,
      createdAt: this.createdAt,
      lastActive: this.lastActive,
      savedAt: now,
      seats: this.seats.map(({ kind, name, token, pin, botControl, reclaim, ready }) => ({ kind, name, token, pin, botControl, reclaim, ready })),
      host: this.host ? this.seats.indexOf(this.host) : -1,
      config: { ...this.config },
      state: this.state ? { ...this.state, undo: undefined } : null,
      round: this.round,
      history: this.history,
      turnKey: this.turnKey,
      turnElapsedMs: this.state ? Math.max(0, now - this.turnStartedAt) : 0,
      hints: this.hints,
      watchers: this.activeWatchers(now).map(({ id, name, token }) => ({ id, name, token })),
      banned: [...this.banned],
      kicked: [...this.kicked],
    };
  }

  /** Rebuild a room from disk. Nobody is connected yet; turn clocks resume where they were (with a grace period). */
  static restore(snap: RoomSnapshot, opts: RoomOptions, now = Date.now()): Room {
    const room = new Room(snap.code, opts);
    room.createdAt = snap.createdAt;
    room.lastActive = snap.lastActive;
    room.seats = snap.seats.map((s) => ({ ...s, pin: s.pin ?? '', reclaim: !!s.reclaim, ready: !!s.ready, conn: null, awaySince: s.kind === 'human' ? now : null }));
    room.host = room.seats[snap.host] ?? null;
    const migrated = migrateSnapshot(snap);
    room.config = { ...DEFAULT_CONFIG, ...migrated.config };
    room.state = migrated.state;
    room.round = snap.round;
    room.history = snap.history ?? [];
    room.turnKey = snap.turnKey;
    const seats = migrated.state?.players.length ?? 0;
    room.hints = {
      used: Array.from({ length: seats }, (_, i) => Math.max(0, Number(snap.hints?.used?.[i]) || 0)),
      last: Array.from({ length: seats }, (_, i) => snap.hints?.last?.[i] ?? null),
    };
    // Spectators come back by token like players; until then they count as away.
    room.watchers = (snap.watchers ?? []).map((w) => ({ id: w.id, name: w.name, token: w.token, conn: null, awaySince: now }));
    room.watcherSeq = Math.max(0, ...room.watchers.map((w) => w.id));
    room.banned = new Set((snap.banned ?? []).filter((t) => typeof t === 'string'));
    room.kicked = new Set((snap.kicked ?? []).filter((t) => typeof t === 'string'));
    const s = migrated.state;
    if (s && s.phase === 'playing') {
      const limit = (s.clock ? s.clock.bankMs[s.current] : s.turnTimeLimit * 1000) * opts.timeScale;
      const grace = RESUME_GRACE_MS * opts.timeScale;
      const elapsed = limit > 0 ? Math.min(snap.turnElapsedMs, Math.max(0, limit - grace)) : snap.turnElapsedMs;
      room.turnStartedAt = now - elapsed;
    }
    room.scheduleTurn();
    return room;
  }

  /* ---------------------------------------------------------------- views */

  /** A room view for a seat, or (forSeat -1) for the spectator `watcher`. */
  view(forSeat: number, watcher?: Watcher): RoomView {
    const n = this.state ? this.seats.length : this.config.players;
    const seats: SeatView[] = Array.from({ length: Math.max(n, this.seats.length) }, (_, i) => {
      const s = this.seats[i];
      if (s) {
        const level = this.state && (s.kind === 'bot' || s.botControl) ? this.botLevel(s, i) : undefined;
        return { seat: i, kind: s.kind, name: s.name, connected: s.kind === 'bot' || !!s.conn, botControl: s.botControl, reclaim: s.reclaim, ready: s.ready, ...(level ? { level } : {}), ...(this.stalled(i) ? { stalled: true } : {}) };
      }
      return {
        seat: i,
        kind: this.config.fillBots ? 'bot' : 'open',
        name: this.config.fillBots ? BOT_NAMES[(i - this.seats.length) % BOT_NAMES.length] : 'Open seat',
        connected: false,
        botControl: false,
        reclaim: false,
        ready: false,
      };
    });
    return {
      code: this.code,
      you: forSeat,
      myPin: this.seats[forSeat]?.pin ?? '',
      phase: this.phase,
      hostSeat: this.host ? this.seats.indexOf(this.host) : -1,
      config: { ...this.config },
      seats,
      startingPlayers: this.startingPlayers(),
      // Spectators get a view built without any seat: no rack, no pool, no seed.
      game: this.state ? (forSeat < 0 ? spectatorView(this.state) : publicView(this.state, forSeat)) : null,
      turnMsLeft: this.deadline && this.state?.turn === this.deadline.turn ? Math.max(0, this.deadline.at - Date.now()) : null,
      round: this.round,
      history: this.history,
      hints: forSeat < 0 ? { left: 0, hint: null } : this.hintsFor(forSeat),
      watchers: this.watchers.filter((w) => w.conn).map((w) => ({ id: w.id, name: w.name, me: w === watcher })),
      freeSeats: this.freeSeat() < 0 ? 0 : this.state ? this.seats.filter((s) => s.kind === 'bot').length : rules.maxPlayers - this.seats.length,
    };
  }

  /** A seat's hints left this round, and its hint for the turn it is playing now. */
  private hintsFor(seat: number): RoomView['hints'] {
    const s = this.state;
    const left = Math.max(0, ONLINE_HINTS - (this.hints.used[seat] ?? 0));
    const last = this.hints.last[seat];
    const now = !!s && s.phase === 'playing' && s.current === seat && last?.turn === s.turn;
    return { left, hint: now ? last!.hint : null };
  }

  private broadcast(): void {
    // A full view carries the live table too: a live update still waiting is not needed any more.
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.liveTimer = null;
    for (const [conn, seat] of this.conns) conn.send({ t: 'room', room: this.view(this.seats.indexOf(seat)) });
    for (const [conn, w] of this.watcherConns) conn.send({ t: 'room', room: this.view(-1, w) });
    this.onChange?.();
  }

  /** The same message to every player and spectator. */
  private sendAll(msg: ServerMsg): void {
    for (const c of this.conns.keys()) c.send(msg);
    for (const c of this.watcherConns.keys()) c.send(msg);
  }

  /**
   * Send the live table now, or once LIVE_GAP_MS has passed since the last one.
   * However fast the mover sends, the room gets at most one update per gap,
   * always the latest table, and the last one is never dropped.
   */
  private queueLive(): void {
    if (this.liveTimer) return;
    const wait = this.liveAt + LIVE_GAP_MS - Date.now();
    if (wait <= 0) return this.flushLive();
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      if (this.state?.phase === 'playing') this.flushLive();
    }, wait);
  }

  private flushLive(): void {
    this.liveAt = Date.now();
    this.broadcastLive();
    this.onChange?.();
  }

  private broadcastLive(): void {
    const s = this.state!;
    const table = s.working.table.map((x) => [...x]);
    const pos = s.working.pos.map((p) => ({ r: p.r, c: p.c }));
    for (const [conn, seat] of this.conns) {
      if (this.seats.indexOf(seat) !== s.current) conn.send({ t: 'live', turn: s.turn, seat: s.current, table, pos });
    }
    for (const conn of this.watcherConns.keys()) conn.send({ t: 'live', turn: s.turn, seat: s.current, table, pos });
  }

  private log(line: string) {
    this.opts.log?.(`[${this.code}] ${line}`);
  }

  dispose(): void {
    for (const t of [this.timer, this.stallTimer, this.liveTimer]) if (t) clearTimeout(t);
    this.timer = this.stallTimer = this.liveTimer = null;
  }
}

/**
 * Bring an older snapshot up to SNAPSHOT_VERSION, one step at a time; runs
 * once, as the room is saved again in the current format.
 *  v1 -> v2: computer levels saved as 'easy' meant the original bot, which is
 *            'normal' now, so a game saved before the four levels keeps its strength.
 *  v2 -> v3: the game state drops its 32-bit deal seed and RNG state (the pool
 *            is already shuffled and plays out as dealt) and the computer
 *            players get a fresh secret key from `freshKey` (node:crypto).
 */
export function migrateSnapshot(snap: RoomSnapshot, freshKey: () => string = secretKey): RoomSnapshot & { state: GameState | null } {
  if (snap.v === SNAPSHOT_VERSION) return snap as RoomSnapshot & { state: GameState | null };
  let out = snap;
  if (out.v === 1) {
    const config = { ...out.config, botLevels: (out.config?.botLevels ?? DEFAULT_CONFIG.botLevels).map((l) => migrateLegacyLevel(l)) };
    const seats = out.seats;
    const state = out.state
      ? {
          ...out.state,
          players: out.state.players.map((p, i) => {
            const human = seats[i]?.kind === 'human';
            // Human seats: the computer only ever stands in for them at the substitute level.
            return { ...p, level: human ? SUBSTITUTE_LEVEL : migrateLegacyLevel(p.level) };
          }),
        }
      : null;
    out = { ...out, v: 2, config, state };
  }
  return { ...out, v: SNAPSHOT_VERSION, state: out.state ? migrateGameState(out.state, freshKey) : null };
}

/* ==================================================================== manager */

/** Sliding-window counter per key (rate limits). */
class Limiter {
  private hits = new Map<string, number[]>();
  private max: number;
  private windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  /** True when `key` is over the limit (does not count this call). */
  blocked(key: string, now = Date.now()): boolean {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    this.hits.set(key, list);
    return list.length >= this.max;
  }
  hit(key: string, now = Date.now()) {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    list.push(now);
    this.hits.set(key, list);
  }
}

export interface ManagerOptions {
  /** Rooms nobody has touched for this long are closed (ms). Default 24 h. */
  idleTtlMs?: number;
  /** Persist rooms here (data/rooms/*.json); in memory only when absent. */
  dataDir?: string;
  saveDebounceMs?: number;
  /** Wrong name+PIN attempts allowed per client address, and per room, in PIN_WINDOW_MS. */
  pinAttemptsPerIp?: number;
  pinAttemptsPerRoom?: number;
  pinWindowMs?: number;
  /** Rooms one client address may create per hour. */
  roomsPerIpPerHour?: number;
}

export const IDLE_TTL_MS = 24 * 60 * 60 * 1000;

export class RoomManager {
  private rooms = new Map<string, Room>();
  private expiry = new Map<string, ReturnType<typeof setTimeout>>();
  private opts: RoomOptions;
  private store: RoomStore | null = null;
  readonly idleTtlMs: number;
  private pinByIp: Limiter;
  private pinByRoom: Limiter;
  private creates: Limiter;

  constructor(opts: Partial<RoomOptions> = {}, mopts: ManagerOptions = {}) {
    const set = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined));
    this.opts = { ...DEFAULT_ROOM_OPTIONS, ...set };
    this.idleTtlMs = mopts.idleTtlMs ?? IDLE_TTL_MS;
    const win = mopts.pinWindowMs ?? 10 * 60 * 1000;
    this.pinByIp = new Limiter(mopts.pinAttemptsPerIp ?? 5, win);
    this.pinByRoom = new Limiter(mopts.pinAttemptsPerRoom ?? 15, win);
    this.creates = new Limiter(mopts.roomsPerIpPerHour ?? 10, 60 * 60 * 1000);
    if (mopts.dataDir) {
      this.store = new RoomStore({ dir: mopts.dataDir, debounceMs: mopts.saveDebounceMs, log: this.opts.log });
      this.load();
    }
  }

  get size() {
    return this.rooms.size;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code.trim().toUpperCase());
  }

  private track(room: Room) {
    room.onEmpty = () => this.scheduleExpiry(room);
    room.onChange = () => this.store?.schedule(room.code, () => room.snapshot());
    this.rooms.set(room.code, room);
  }

  /** Restore saved rooms (skipping ones idle for longer than the TTL). */
  private load() {
    const now = Date.now();
    let restored = 0;
    for (const raw of this.store!.loadAll()) {
      const snap = raw as RoomSnapshot;
      if (!snap || ![1, 2, SNAPSHOT_VERSION].includes(snap.v) || typeof snap.code !== 'string') continue;
      if (now - snap.lastActive > this.idleTtlMs) {
        this.store!.remove(snap.code);
        continue;
      }
      try {
        const room = Room.restore(snap, this.opts, now);
        this.track(room);
        // A migrated room is written back at once, so the old seed leaves the disk and the new key sticks.
        if (snap.v !== SNAPSHOT_VERSION) room.onChange?.();
        this.scheduleExpiry(room, snap.lastActive + this.idleTtlMs - now);
        restored++;
      } catch (e) {
        this.opts.log?.(`could not restore room ${snap.code}: ${(e as Error).message}`);
      }
    }
    if (restored) this.opts.log?.(`restored ${restored} room${restored === 1 ? '' : 's'} from disk`);
  }

  create(ip = 'local'): Room | null {
    if (this.creates.blocked(ip)) return null;
    this.creates.hit(ip);
    let code = '';
    do {
      // node:crypto's randomInt is unbiased (a plain byte % alphabet length is not).
      code = Array.from({ length: 5 }, () => ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)]).join('');
    } while (this.rooms.has(code));
    const room = new Room(code, this.opts);
    this.track(room);
    this.opts.log?.(`[${code}] room created`);
    return room;
  }

  /** Route one parsed client message. Returns the room the connection now belongs to. */
  dispatch(conn: Conn, current: Room | null, msg: ClientMsg): Room | null {
    const ip = conn.ip ?? 'local';
    if (msg.t === 'create') {
      const room = this.create(ip);
      if (!room) {
        conn.send({ t: 'error', code: 'rate-create', message: 'Too many rooms opened from this address. Try again later.' });
        return current;
      }
      if (current) current.leave(conn);
      room.join(conn, msg.name);
      return room;
    }
    if (msg.t === 'join') {
      const room = typeof msg.room === 'string' ? this.get(msg.room) : undefined;
      if (!room) {
        conn.send({ t: 'error', message: 'No room with that code. Check the code or ask the host for a new link.', code: 'no-room' });
        return current;
      }
      let token = msg.token;
      const pin = typeof msg.pin === 'string' ? msg.pin.trim() : '';
      if (pin && !room.hasToken(token)) {
        // Reclaiming a seat from another device: name + PIN, rate limited per address and per room.
        if (this.pinByIp.blocked(ip) || this.pinByRoom.blocked(room.code)) {
          conn.send({ t: 'error', code: 'rate-pin', message: 'Too many PIN attempts. Wait a few minutes and try again.' });
          return current;
        }
        const seat = room.seatByPin(msg.name, pin);
        if (seat < 0) {
          this.pinByIp.hit(ip);
          this.pinByRoom.hit(room.code);
          conn.send({ t: 'error', code: 'pin', message: 'That name and PIN do not match a seat in this room.' });
          return current;
        }
        token = room.tokenOf(seat) ?? undefined;
      }
      if (current && current !== room) current.leave(conn);
      this.cancelExpiry(room);
      room.join(conn, msg.name, token);
      return room;
    }
    if (msg.t === 'watch') {
      const room = typeof msg.room === 'string' ? this.get(msg.room) : undefined;
      if (!room) {
        conn.send({ t: 'error', message: 'No room with that code. Check the code or ask the host for a new link.', code: 'no-room' });
        return current;
      }
      if (current && current !== room) current.leave(conn);
      room.watch(conn, msg.name);
      return room;
    }
    if (!current) {
      conn.send({ t: 'error', message: 'Join a room first.', code: 'no-room' });
      return null;
    }
    current.handle(conn, msg);
    return current;
  }

  private scheduleExpiry(room: Room, ms = this.idleTtlMs) {
    this.cancelExpiry(room);
    const t = setTimeout(() => {
      if (room.connectedHumans() > 0) return;
      if (Date.now() - room.lastActive < this.idleTtlMs - 1000) return this.scheduleExpiry(room, room.lastActive + this.idleTtlMs - Date.now());
      this.close(room, 'idle');
    }, Math.max(0, ms));
    t.unref?.();
    this.expiry.set(room.code, t);
  }

  private close(room: Room, why: string) {
    room.dispose();
    this.rooms.delete(room.code);
    this.cancelExpiry(room);
    this.store?.remove(room.code);
    this.opts.log?.(`[${room.code}] room closed (${why})`);
  }

  private cancelExpiry(room: Room) {
    const t = this.expiry.get(room.code);
    if (t) clearTimeout(t);
    this.expiry.delete(room.code);
  }

  /** Write every pending room to disk now (shutdown). */
  flush() {
    this.store?.flush();
  }

  dispose() {
    this.flush();
    for (const r of this.rooms.values()) r.dispose();
    for (const t of this.expiry.values()) clearTimeout(t);
    this.rooms.clear();
  }
}
