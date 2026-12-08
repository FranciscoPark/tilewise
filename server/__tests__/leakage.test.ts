import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type GameState, GAME_STATE_VERSION } from '../../src/engine/index.ts';
import type { ServerMsg } from '../../src/net/protocol.ts';
import { type Conn, DEFAULT_ROOM_OPTIONS, Room, RoomManager, type RoomOptions, type RoomSnapshot, SNAPSHOT_VERSION, migrateSnapshot } from '../room.ts';

/*
 * Leakage audit: every message the server sends (seated players, spectators,
 * lobby, live table, hints, results, review, reconnects, restored rooms) and
 * every log line is checked against the server's state at the moment it was
 * sent. Nothing may carry the computer players' key, a seed or RNG field, a
 * tile still in the pool, or (while the round is on) a tile on another
 * player's rack that is not on the table. Plus: snapshot migration.
 */

const TILE_RE = /\b(?:teal|coral|amber|plum)\.\d+\.\d+\b|\bJ\.\d+\b/g;
const tick = () => new Promise((r) => setTimeout(r, 0));

interface Sent {
  text: string;
  msg: ServerMsg;
  /** The room's game state when the message left (null in the lobby). */
  state: GameState | null;
  /** Seat of the receiver, or -1 for a spectator. */
  seat: number;
}

const rooms: Room[] = [];
afterEach(() => {
  for (const r of rooms.splice(0)) r.dispose();
});

/** A connection that records every message together with the room state it was sent from. */
function recorder(room: () => Room, seat: number, out: Sent[]): Conn {
  return { send: (msg) => out.push({ text: JSON.stringify(msg), msg, state: room().state, seat }) };
}

/** Everything a receiver may not see in `sent`, or [] when it is clean. */
function leaks(sent: Sent): string[] {
  const { text, state, seat } = sent;
  const found: string[] = [];
  const field = text.match(/"(pool|seed|rng|botKey)"\s*:/);
  if (field) found.push(`field ${field[1]}`);
  if (!state) return found;
  if (state.botKey && text.includes(state.botKey)) found.push('botKey value');
  const shown = new Set(text.match(TILE_RE) ?? []);
  for (const t of state.pool) if (shown.has(t)) found.push(`pool tile ${t}`);
  if (state.phase === 'playing') {
    const onTable = new Set([...state.table.flat(), ...state.working.table.flat()]);
    for (const p of state.players) {
      if (p.seat === seat) continue;
      for (const t of p.rack) if (shown.has(t) && !onTable.has(t)) found.push(`seat ${p.seat} rack tile ${t}`);
    }
  }
  return found;
}

function expectClean(sent: Sent[], what: string) {
  const bad = sent.flatMap((s) => leaks(s).map((l) => `${s.msg.t} to seat ${s.seat}: ${l}`));
  expect(bad, what).toEqual([]);
}

/** Play the round to its end: the humans draw (sometimes after staging a tile and asking for a hint), the computer plays itself. */
async function playOut(r: Room, humans: Map<number, Conn>) {
  for (let i = 0; i < 4000 && r.state?.phase === 'playing'; i++) {
    const s = r.state;
    const c = humans.get(s.current);
    if (c && !r.view(s.current).seats[s.current].botControl) {
      if (s.turn % 3 === 0) r.handle(c, { t: 'hint', turn: s.turn });
      const rack = s.players[s.current].rack;
      // Stage one tile on the table (streamed live to everyone) two rows under the lowest set, then take it back by drawing.
      if (s.turn % 2 === 0 && rack.length > 0) {
        const row = Math.max(-2, ...s.tablePos.map((p) => p.r)) + 2;
        const working = { table: [...s.table.map((x) => [...x]), [rack[0]]], rack: rack.slice(1), pos: [...s.tablePos.map((p) => ({ ...p })), { r: row, c: 0 }] };
        r.handle(c, { t: 'working', turn: s.turn, working });
      }
      r.handle(c, { t: 'draw', turn: s.turn });
    } else await tick();
  }
  expect(r.state?.phase).toBe('finished');
}

/** Ana (host) and Ben seated, two computer players, one spectator; every message and log line recorded. */
function table(opts: Partial<RoomOptions> = {}) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const r = new Room('LEAKS', { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 0, log: (l) => logs.push(l), ...opts });
  rooms.push(r);
  const a = recorder(() => r, 0, sent);
  const b = recorder(() => r, 1, sent);
  const w = recorder(() => r, -1, sent);
  r.join(a, 'Ana');
  r.join(b, 'Ben');
  r.watch(w, 'Wes');
  r.handle(a, { t: 'config', config: { players: 4, fillBots: true } });
  return { r, a, b, w, sent, logs };
}

const tokenOf = (sent: Sent[], seat: number) => [...sent].reverse().find((s): s is Sent & { msg: Extract<ServerMsg, { t: 'joined' }> } => s.msg.t === 'joined' && s.seat === seat)!.msg.token;

describe('leakage audit', () => {
  it('an unseeded room: two rounds, hints, live moves, results, review, reconnect and a restart leak nothing', async () => {
    const { r, a, b, w, sent, logs } = table();
    r.handle(a, { t: 'start' });
    const first = r.state!;
    expect(first.botKey).toMatch(/^[0-9a-f]{64}$/);
    await playOut(
      r,
      new Map([
        [0, a],
        [1, b],
      ]),
    );
    r.handle(a, { t: 'review' });
    r.handle(b, { t: 'review' });
    r.handle(a, { t: 'ready', on: true });
    r.handle(a, { t: 'nextRound' });
    // A fresh key every round, from node:crypto.
    expect(r.state!.botKey).not.toBe(first.botKey);

    // Ben drops and comes back by token mid-round.
    r.disconnect(b);
    const b2 = recorder(() => r, 1, sent);
    r.join(b2, 'Ben', tokenOf(sent, 1));

    // The host restarts: the room comes back from its snapshot, which (server-side only) holds the pool and key.
    const snap: RoomSnapshot = JSON.parse(JSON.stringify(r.snapshot()));
    expect((snap.state as GameState).botKey).toBe(r.state!.botKey);
    expect(snap.state!.pool.length).toBeGreaterThan(0);
    r.dispose();
    let r2!: Room;
    const restored = Room.restore(snap, { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 0, log: (l) => logs.push(l) });
    r2 = restored;
    rooms.push(r2);
    const a3 = recorder(() => r2, 0, sent);
    const b3 = recorder(() => r2, 1, sent);
    const w3 = recorder(() => r2, -1, sent);
    r2.join(a3, 'Ana', tokenOf(sent, 0));
    r2.join(b3, 'Ben', tokenOf(sent, 1));
    r2.watch(w3, 'Wes');
    await playOut(
      r2,
      new Map([
        [0, a3],
        [1, b3],
      ]),
    );
    r2.handle(b3, { t: 'review' });
    void w;

    const kinds = new Set(sent.map((s) => s.msg.t));
    for (const k of ['joined', 'room', 'live', 'review'] as const) expect(kinds, k).toContain(k);
    expect(sent.some((s) => s.msg.t === 'room' && s.msg.room.hints.hint)).toBe(true);
    expect(sent.filter((s) => s.seat === -1).length).toBeGreaterThan(20);
    // The check can see a rack: each player's own tiles do show up in their own messages.
    expect(sent.some((s) => s.seat === 0 && s.state?.phase === 'playing' && s.state.players[0].rack.some((t) => s.text.includes(`"${t}"`)))).toBe(true);
    expectClean(sent, `${sent.length} messages`);

    // Server log lines: no key, no tiles at all.
    expect(logs.length).toBeGreaterThan(5);
    for (const l of logs) {
      expect(l).not.toMatch(TILE_RE);
      expect(l).not.toMatch(/[0-9a-f]{32}/);
    }
  }, 60000);

  it('a seeded room (TILEWISE_SEED) deals reproducibly and still never sends the key', async () => {
    const one = table({ seed: 'leak-seed' });
    one.r.handle(one.a, { t: 'start' });
    const two = table({ seed: 'leak-seed' });
    two.r.handle(two.a, { t: 'start' });
    expect(two.r.state!.pool).toEqual(one.r.state!.pool);
    expect(two.r.state!.botKey).toBe(one.r.state!.botKey);
    await playOut(
      one.r,
      new Map([
        [0, one.a],
        [1, one.b],
      ]),
    );
    expectClean(one.sent, 'seeded room');
    for (const s of one.sent) expect(s.text).not.toContain('leak-seed');
  }, 60000);

  it('the lobby view carries no game at all', () => {
    const { sent } = table();
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) expect(s.state).toBeNull();
    expectClean(sent, 'lobby');
  });
});

/* ------------------------------------------------------------------ */

/** A snapshot as the previous version saved it: GameState version 1 with its 32-bit seed and RNG state. */
function legacySnapshot(v: 1 | 2): { snap: RoomSnapshot; state: GameState } {
  const { r, a } = table({ seed: 'legacy' });
  r.handle(a, { t: 'start' });
  const snap: RoomSnapshot = JSON.parse(JSON.stringify(r.snapshot()));
  const state = snap.state as GameState;
  const { botKey: _k, ...rest } = state;
  const old = { ...rest, version: 1 as const, seed: 0x9e3779b9, rng: 0x1234567 };
  // v1 also saved the original bot as 'easy' (it is 'normal' now).
  if (v === 1) {
    old.players = old.players.map((p) => (p.isBot ? { ...p, level: 'easy' as const } : p));
    snap.config = { ...snap.config, botLevels: snap.config.botLevels.map(() => 'easy' as const) };
  }
  return { snap: { ...snap, v, state: old }, state };
}

describe('snapshot migration', () => {
  for (const v of [1, 2] as const) {
    it(`a v${v} room with a game dealt by the old RNG loads, drops its seed, gets a fresh key and plays to the end`, async () => {
      const { snap, state } = legacySnapshot(v);
      const sent: Sent[] = [];
      const room = Room.restore(snap, { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 0 });
      rooms.push(room);
      const s = room.state!;
      expect(s.version).toBe(GAME_STATE_VERSION);
      expect(s.botKey).toMatch(/^[0-9a-f]{64}$/);
      expect(Object.keys(s)).not.toContain('seed');
      expect(Object.keys(s)).not.toContain('rng');
      // The deal itself is untouched.
      expect(s.pool).toEqual(state.pool);
      expect(s.players.map((p) => p.rack)).toEqual(state.players.map((p) => p.rack));
      if (v === 1) expect(s.players.filter((p) => p.isBot).every((p) => p.level === 'normal')).toBe(true);
      const a = recorder(() => room, 0, sent);
      const b = recorder(() => room, 1, sent);
      room.join(a, 'Ana', snap.seats[0].token);
      room.join(b, 'Ben', snap.seats[1].token);
      await playOut(
        room,
        new Map([
          [0, a],
          [1, b],
        ]),
      );
      expect(room.state!.result).not.toBeNull();
      expectClean(sent, `restored v${v}`);
      const again = room.snapshot();
      expect(again.v).toBe(SNAPSHOT_VERSION);
      expect((again.state as GameState).botKey).toBe(s.botKey);
    }, 60000);
  }

  it('migrates step by step, and a current snapshot passes through unchanged', () => {
    const { snap } = legacySnapshot(1);
    const m = migrateSnapshot(snap, () => 'k'.repeat(64));
    expect(m.v).toBe(SNAPSHOT_VERSION);
    expect((m.state as GameState).botKey).toBe('k'.repeat(64));
    expect(migrateSnapshot(m, () => 'other')).toBe(m);
    // A lobby (no game yet) migrates too.
    expect(migrateSnapshot({ ...snap, v: 2, state: null }).state).toBeNull();
  });

  it('the room manager loads an old room file from disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tilewise-mig-'));
    try {
      const { snap } = legacySnapshot(2);
      const now = Date.now();
      mkdirSync(join(dir, 'rooms'), { recursive: true });
      writeFileSync(join(dir, 'rooms', `${snap.code}.json`), JSON.stringify({ ...snap, lastActive: now, savedAt: now }));
      const m = new RoomManager({ ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 }, { dataDir: dir, saveDebounceMs: 0 });
      const room = m.get(snap.code)!;
      expect(room).toBeDefined();
      expect(room.state!.version).toBe(GAME_STATE_VERSION);
      expect(room.state!.botKey).toMatch(/^[0-9a-f]{64}$/);
      // Written back as v3 straight away (debounce 0), with the same key.
      m.flush();
      const saved = JSON.parse(readFileSync(join(dir, 'rooms', `${snap.code}.json`), 'utf8'));
      expect(saved.v).toBe(SNAPSHOT_VERSION);
      expect(saved.state.botKey).toBe(room.state!.botKey);
      expect(saved.state.seed).toBeUndefined();
      m.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
