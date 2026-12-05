import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { type GameState, type TileId, addRound, arrangeTable, roundRecord, scoreTotals } from '../../src/engine/index.ts';
import type { ClientMsg, RoomView, ServerMsg } from '../../src/net/protocol.ts';
import { type Host, type HostOptions, startHost } from '../app.ts';
import { type Conn, DEFAULT_ROOM_OPTIONS, REACT_BURST, RESUME_GRACE_MS, Room, type RoomSnapshot } from '../room.ts';

/* Batch C: rooms survive restarts, PIN rejoin, reactions, play again, leaver handling, rate limits. */

class Client {
  ws!: WebSocket;
  msgs: ServerMsg[] = [];
  room: RoomView | null = null;
  seat = -1;
  token = '';
  pin = '';
  private waiters: Array<() => void> = [];

  static async open(port: number): Promise<Client> {
    const c = new Client();
    c.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    c.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as ServerMsg;
      c.msgs.push(msg);
      if (msg.t === 'room') c.room = msg.room;
      if (msg.t === 'joined') {
        c.seat = msg.seat;
        c.token = msg.token;
        c.pin = msg.pin;
      }
      for (const w of c.waiters.splice(0)) w();
    });
    await new Promise<void>((res, rej) => {
      c.ws.once('open', () => res());
      c.ws.once('error', rej);
    });
    return c;
  }
  send(msg: ClientMsg) {
    this.ws.send(JSON.stringify(msg));
  }
  waitFor<T>(pred: () => T | false | null | undefined, ms = 5000, what = 'condition'): Promise<T> {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`timeout waiting for ${what}`)), ms);
      const check = () => {
        const v = pred();
        if (v) {
          clearTimeout(t);
          res(v);
        } else this.waiters.push(check);
      };
      check();
    });
  }
  nextError(): Promise<Extract<ServerMsg, { t: 'error' }>> {
    const from = this.msgs.length;
    return this.waitFor(() => this.msgs.slice(from).find((m): m is Extract<ServerMsg, { t: 'error' }> => m.t === 'error'), 3000, 'error');
  }
  get game() {
    return this.room?.game ?? null;
  }
  close() {
    this.ws.close();
  }
}

let hosts: Host[] = [];
const clients: Client[] = [];
const dirs: string[] = [];

async function boot(opts: HostOptions = {}) {
  const h = await startHost({ port: 0, host: '127.0.0.1', distDir: '/nonexistent', botDelayMs: 1, ...opts });
  hosts.push(h);
  return h;
}
async function client(h: Host): Promise<Client> {
  const c = await Client.open(h.port);
  clients.push(c);
  return c;
}
function tempDir() {
  const d = mkdtempSync(join(tmpdir(), 'tilewise-test-'));
  dirs.push(d);
  return d;
}
async function room(h: Host, names: string[]): Promise<Client[]> {
  const [first, ...rest] = names;
  const a = await client(h);
  a.send({ t: 'create', name: first });
  await a.waitFor(() => a.room, 3000, 'room');
  const out = [a];
  for (const n of rest) {
    const c = await client(h);
    c.send({ t: 'join', room: a.room!.code, name: n });
    await c.waitFor(() => c.room, 3000, 'join');
    out.push(c);
  }
  await a.waitFor(() => a.room!.seats.filter((s) => s.kind === 'human').length === names.length);
  return out;
}
async function startTwo(h: Host, opts: { timer?: number } = {}) {
  const [a, b] = await room(h, ['Ana', 'Ben']);
  a.send({ t: 'config', config: { fillBots: false, timer: opts.timer ?? 0 } });
  await b.waitFor(() => b.room!.startingPlayers === 2);
  a.send({ t: 'start' });
  await Promise.all([a, b].map((x) => x.waitFor(() => x.game)));
  return [a, b];
}
const active = (cs: Client[]) => cs.find((c) => c.game && c.game.phase === 'playing' && c.game.current === c.game.mySeat)!;

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const h of hosts) await h.close();
  hosts = [];
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Put the current player one tile from going out (server-side state edit), so a round can be finished on demand. */
function rigGoingOut(h: Host, code: string): { tile: TileId; table: TileId[][] } {
  const r = h.rooms.get(code)!;
  const s = r.state!;
  const set: TileId[] = ['teal.1.1', 'teal.2.1', 'teal.3.1'];
  const tile = 'teal.4.1';
  const others = s.players.map((p) => p.rack.filter((x) => ![...set, tile].includes(x)));
  const players = s.players.map((p, i) => ({ ...p, rack: i === s.current ? [tile] : others[i], hasMelded: true }));
  const l = arrangeTable([set], { table: [], pos: [] });
  r.state = { ...s, players, table: l.table, tablePos: l.pos, working: { table: l.table.map((x) => [...x]), rack: [tile], pos: l.pos.map((p) => ({ ...p })) } } as GameState;
  return { tile, table: [[...set, tile]] };
}

describe('persistence', () => {
  it('snapshot -> JSON -> restore gives back the same room', () => {
    const r = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 });
    const sent: ServerMsg[] = [];
    const conn: Conn = { send: (m) => sent.push(m) };
    const conn2: Conn = { send: () => {} };
    r.join(conn, 'Ana');
    r.join(conn2, 'Ben');
    r.handle(conn, { t: 'config', config: { fillBots: true, players: 3, timer: 60 } });
    r.handle(conn, { t: 'start' });
    const snap = JSON.parse(JSON.stringify(r.snapshot())) as RoomSnapshot;
    const back = Room.restore(snap, { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 });
    const strip = (v: RoomView) => ({ ...v, turnMsLeft: null, seats: v.seats.map((s) => ({ ...s, connected: s.kind === 'bot' })) });
    expect(strip(back.view(0))).toEqual(strip(r.view(0)));
    expect(back.state).toEqual({ ...r.state, undo: undefined });
    expect(snap.seats[0].pin).toMatch(/^\d{4}$/);
    r.dispose();
    back.dispose();
  });

  it('resumes the turn clock where it was, with a grace period to reconnect', () => {
    const opts = { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 };
    const r = new Room('ABCDE', opts);
    const a: Conn = { send: () => {} };
    const b: Conn = { send: () => {} };
    r.join(a, 'Ana');
    r.join(b, 'Ben');
    r.handle(a, { t: 'config', config: { fillBots: false, timer: 60 } });
    r.handle(a, { t: 'start' });
    const t0 = Date.now();
    const snap = r.snapshot(t0 + 10000); // 10 s into the turn
    const back = Room.restore(snap, opts, t0 + 50000);
    const left = back.view(0).turnMsLeft!;
    expect(left).toBeGreaterThan(49000 - 2000 - (t0 + 50000 - Date.now()) - 1000); // ~50 s left, not 10
    const late = Room.restore({ ...snap, turnElapsedMs: 58000 }, opts, Date.now());
    expect(late.view(0).turnMsLeft!).toBeGreaterThanOrEqual(RESUME_GRACE_MS - 1500);
    for (const x of [r, back, late]) x.dispose();
  });

  it('a restarted host reloads its rooms and the game continues where it was', async () => {
    const dataDir = tempDir();
    const h1 = await boot({ dataDir, saveDebounceMs: 5 });
    const [a, b] = await startTwo(h1);
    const code = a.room!.code;
    const mover = active([a, b]);
    mover.send({ t: 'draw', turn: mover.game!.turn });
    await a.waitFor(() => a.game!.turn === 2);
    await b.waitFor(() => b.game!.turn === 2);
    const before = { turn: a.game!.turn, racks: [a.game!.myRack.slice().sort(), b.game!.myRack.slice().sort()], pool: a.game!.poolCount, current: a.game!.current };
    await new Promise((r) => setTimeout(r, 50));
    const port = h1.port;
    await h1.close();
    hosts = hosts.filter((x) => x !== h1);
    expect(readdirSync(join(dataDir, 'rooms'))).toEqual([`${code}.json`]);

    const h2 = await boot({ dataDir, port, saveDebounceMs: 5 });
    expect(h2.rooms.size).toBe(1);
    const a2 = await client(h2);
    const b2 = await client(h2);
    // Ben is back first; Ana (the host) keeps the host role while she reconnects.
    b2.send({ t: 'join', room: code, name: 'Ben', token: b.token });
    await b2.waitFor(() => b2.game);
    expect(b2.room!.hostSeat).toBe(a.seat);
    a2.send({ t: 'join', room: code, name: 'Ana', token: a.token });
    await a2.waitFor(() => a2.game);
    expect(a2.room!.hostSeat).toBe(a.seat);
    expect(a2.seat).toBe(a.seat);
    expect(a2.game!.turn).toBe(before.turn);
    expect(a2.game!.current).toBe(before.current);
    expect(a2.game!.poolCount).toBe(before.pool);
    expect([a2.game!.myRack.slice().sort(), b2.game!.myRack.slice().sort()]).toEqual(before.racks);
    // ...and play goes on.
    const next = active([a2, b2]);
    next.send({ t: 'draw', turn: next.game!.turn });
    await a2.waitFor(() => a2.game!.turn === before.turn + 1);
  });

  it('writes atomically (no temp files left) and drops rooms idle for longer than the TTL', async () => {
    const dataDir = tempDir();
    const h1 = await boot({ dataDir, saveDebounceMs: 5, idleTtlMs: 300 });
    const [a] = await room(h1, ['Ana']);
    const code = a.room!.code;
    await new Promise((r) => setTimeout(r, 40));
    const files = readdirSync(join(dataDir, 'rooms'));
    expect(files).toEqual([`${code}.json`]);
    expect(JSON.parse(readFileSync(join(dataDir, 'rooms', files[0]), 'utf8')).code).toBe(code);
    a.close();
    await new Promise((r) => setTimeout(r, 600));
    expect(h1.rooms.size).toBe(0);
    expect(readdirSync(join(dataDir, 'rooms'))).toEqual([]);
  });

  it('skips stale or broken files on start', async () => {
    const dataDir = tempDir();
    const h1 = await boot({ dataDir, saveDebounceMs: 5 });
    const [a] = await room(h1, ['Ana']);
    const code = a.room!.code;
    await new Promise((r) => setTimeout(r, 40));
    await h1.close();
    hosts = [];
    const file = join(dataDir, 'rooms', `${code}.json`);
    const snap = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...snap, lastActive: Date.now() - 25 * 3600 * 1000 }));
    writeFileSync(join(dataDir, 'rooms', 'BROKEN.json'), '{nope');
    const h2 = await boot({ dataDir });
    expect(h2.rooms.size).toBe(0);
  });
});

describe('rejoin with a PIN', () => {
  it('name + PIN reclaims the seat from another browser; the old window is told', async () => {
    const h = await boot();
    const [a, b] = await startTwo(h);
    expect(b.pin).toMatch(/^\d{4}$/);
    expect(b.room!.myPin).toBe(b.pin);
    expect(a.room!.myPin).not.toBe('');
    const rack = b.game!.myRack.slice().sort();
    const elsewhere = await client(h);
    elsewhere.send({ t: 'join', room: a.room!.code, name: ' ben ', pin: b.pin });
    await elsewhere.waitFor(() => elsewhere.game);
    expect(elsewhere.seat).toBe(b.seat);
    expect(elsewhere.token).toBe(b.token);
    expect(elsewhere.game!.myRack.slice().sort()).toEqual(rack);
    await b.waitFor(() => b.msgs.some((m) => m.t === 'error' && m.code === 'replaced'));
    // Another player's PIN does not open this seat.
    const wrong = await client(h);
    wrong.send({ t: 'join', room: a.room!.code, name: 'Ben', pin: a.pin });
    expect((await wrong.nextError()).code).toBe('pin');
  });

  it('rate-limits wrong PINs per address', async () => {
    const h = await boot({ pinAttemptsPerIp: 3 });
    const [a, b] = await startTwo(h);
    const guesser = await client(h);
    for (let i = 0; i < 3; i++) {
      guesser.send({ t: 'join', room: a.room!.code, name: 'Ben', pin: b.pin === '0000' ? '0001' : '0000' });
      expect((await guesser.nextError()).code).toBe('pin');
    }
    // Now even the right PIN is refused until the window passes.
    guesser.send({ t: 'join', room: a.room!.code, name: 'Ben', pin: b.pin });
    expect((await guesser.nextError()).code).toBe('rate-pin');
  });
});

describe('rate limits', () => {
  it('caps rooms created per address', async () => {
    const h = await boot({ roomsPerIpPerHour: 2 });
    const c = await client(h);
    c.send({ t: 'create', name: 'A' });
    await c.waitFor(() => c.room);
    c.send({ t: 'create', name: 'A' });
    await c.waitFor(() => c.msgs.filter((m) => m.t === 'joined').length === 2);
    c.send({ t: 'create', name: 'A' });
    expect((await c.nextError()).code).toBe('rate-create');
  });
});

describe('reactions', () => {
  it('broadcasts presets to everyone, rejects unknown ones and floods', async () => {
    const h = await boot();
    const [a, b] = await room(h, ['Ana', 'Ben']);
    a.send({ t: 'react', id: 'nice' });
    const got = await b.waitFor(() => b.msgs.find((m): m is Extract<ServerMsg, { t: 'react' }> => m.t === 'react'));
    expect(got).toMatchObject({ seat: 0, id: 'nice' });
    await a.waitFor(() => a.msgs.some((m) => m.t === 'react'));
    a.send({ t: 'react', id: 'free text!' });
    expect((await a.nextError()).code).toBe('bad');
    // A small burst is fine (REACT_BURST in all), the next one is a flood.
    for (let i = 1; i < REACT_BURST; i++) a.send({ t: 'react', id: 'gg' });
    await a.waitFor(() => a.msgs.filter((m) => m.t === 'react').length === REACT_BURST);
    a.send({ t: 'react', id: 'gg' });
    expect((await a.nextError()).code).toBe('rate-react');
  });
});

describe('play again', () => {
  it('keeps a running scoreboard; guests mark ready, the host deals the next round with the same seats', async () => {
    const h = await boot();
    const [a, b] = await startTwo(h);
    const code = a.room!.code;
    for (let round = 1; round <= 2; round++) {
      const mover = await a.waitFor(() => active([a, b]), 3000, 'someone on turn');
      const rig = rigGoingOut(h, code);
      mover.send({ t: 'endTurn', turn: mover.game!.turn, working: { table: rig.table, rack: [], pos: [{ r: 0, c: 0 }] } });
      await a.waitFor(() => a.game!.phase === 'finished' && a.room!.history.length === round, 3000, `round ${round} over`);
      const hist = a.room!.history;
      expect(hist[round - 1].round).toBe(round);
      expect(hist[round - 1].deltas.reduce((x, y) => x + y, 0)).toBe(0);
      const totals = scoreTotals(hist, 2);
      expect(a.game!.players.map((p) => p.score)).toEqual(totals);
      if (round === 2) break;
      // Ben marks ready; Ana sees it; Ana deals again.
      b.send({ t: 'ready', on: true });
      await a.waitFor(() => a.room!.seats[b.seat].ready);
      const seatsBefore = a.room!.seats.map((s) => s.name);
      a.send({ t: 'nextRound' });
      await b.waitFor(() => b.room!.round === 2 && b.game!.phase === 'playing');
      expect(b.room!.seats.map((s) => s.name)).toEqual(seatsBefore);
      expect(b.room!.seats.every((s) => !s.ready)).toBe(true);
      expect(b.game!.players.map((p) => p.score)).toEqual(totals);
    }
    // A guest cannot deal.
    b.send({ t: 'nextRound' });
    expect((await b.nextError()).code).toBe('host');
  });

  it('scoreboard helpers', () => {
    const result = { reason: 'out' as const, winner: 1, standings: [{ seat: 1, roundScore: 20 }, { seat: 0, roundScore: -12 }, { seat: 2, roundScore: -8 }] } as never;
    let hist = addRound([], roundRecord(result, 1, 3));
    hist = addRound(hist, roundRecord(result, 1, 3)); // same round twice: kept once
    expect(hist).toHaveLength(1);
    hist = addRound(hist, roundRecord(result, 2, 3));
    expect(scoreTotals(hist, 3)).toEqual([-24, 40, -16]);
  });
});

describe('leaver handling', () => {
  it('the host hands an absent seat to the computer; the player takes it back at that seat’s next turn', async () => {
    const h = await boot({ botDelayMs: 5 });
    const [a, b] = await startTwo(h);
    const code = a.room!.code;
    b.close();
    await a.waitFor(() => !a.room!.seats[b.seat].connected);
    a.send({ t: 'botSeat', seat: b.seat, on: true });
    await a.waitFor(() => a.room!.seats[b.seat].botControl);
    // Ana just draws; the computer plays Ben's turns.
    const drawLoop = (stop: () => boolean) =>
      a.waitFor(() => {
        const g = a.game!;
        if (stop()) return true;
        if (g.current === a.seat && !a.msgs.some((m) => m.t === 'room' && m.room.game?.turn === g.turn && (m as never as { drew?: boolean }).drew)) {
          a.send({ t: 'draw', turn: g.turn });
        }
        return false;
      }, 8000);
    await drawLoop(() => a.game!.log.filter((e) => e.seat === b.seat).length >= 2);
    const b2 = await client(h);
    b2.send({ t: 'join', room: code, name: 'Ben', token: b.token });
    await b2.waitFor(() => b2.game);
    expect(b2.room!.seats[b.seat].botControl).toBe(true);
    b2.send({ t: 'reclaim' });
    await a.waitFor(() => a.room!.seats[b.seat].reclaim);
    await drawLoop(() => !a.room!.seats[b.seat].botControl);
    // It is Ben's turn and it waits for Ben.
    expect(a.game!.current).toBe(b.seat);
    const turn = a.game!.turn;
    await new Promise((r) => setTimeout(r, 60));
    expect(a.game!.turn).toBe(turn);
    b2.send({ t: 'draw', turn });
    await a.waitFor(() => a.game!.turn === turn + 1);
  });
});
