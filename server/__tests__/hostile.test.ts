import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { TileId, Working } from '../../src/engine/index.ts';
import { type ClientMsg, type RoomView, type ServerMsg, NAME_MAX } from '../../src/net/protocol.ts';
import { type Host, type HostOptions, startHost } from '../app.ts';
import { type Conn, DEFAULT_ROOM_OPTIONS, LIVE_GAP_MS, Room, cleanName } from '../room.ts';

/* Hostile and careless clients: broken frames, odd names, floods, idle players and sockets, removed people coming back. */

class Client {
  ws!: WebSocket;
  msgs: ServerMsg[] = [];
  room: RoomView | null = null;
  seat = -1;
  token = '';
  closed: number | null = null;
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
      }
      for (const w of c.waiters.splice(0)) w();
    });
    c.ws.on('close', (code) => {
      c.closed = code;
      for (const w of c.waiters.splice(0)) w();
    });
    // The server may close a socket mid-send in these tests; that is the point.
    c.ws.on('error', () => {});
    await new Promise<void>((res, rej) => {
      c.ws.once('open', () => res());
      c.ws.once('error', rej);
    });
    return c;
  }
  send(msg: ClientMsg) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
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
  get lives() {
    return this.msgs.filter((m): m is Extract<ServerMsg, { t: 'live' }> => m.t === 'live');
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
/** Two humans, no computer players; returns [mover, other]. */
async function startTwo(h: Host, timer = 0): Promise<[Client, Client]> {
  const [a, b] = await room(h, ['Ana', 'Ben']);
  a.send({ t: 'config', config: { fillBots: false, timer } });
  await b.waitFor(() => b.room!.startingPlayers === 2);
  a.send({ t: 'start' });
  await Promise.all([a, b].map((x) => x.waitFor(() => x.game)));
  return a.game!.current === a.seat ? [a, b] : [b, a];
}
/** Rack tile `i` laid alone on the still-empty table: a different, valid live table for each i. */
function stagedWorking(c: Client, i: number): Working {
  const g = c.game!;
  const tile = g.myRack[i % g.myRack.length];
  return { table: [[tile]], rack: g.myRack.filter((t) => t !== tile), pos: [{ r: 0, c: 0 }] };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const h of hosts) await h.close();
  hosts = [];
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('broken frames never take the host down', () => {
  it('an oversized frame or invalid UTF-8 drops only that connection; everyone else is still served', async () => {
    const h = await boot();
    const [a] = await room(h, ['Ana']);
    const code = a.room!.code;
    const big = await client(h);
    big.ws.send(JSON.stringify({ t: 'react', id: 'x'.repeat(70 * 1024) }));
    await big.waitFor(() => big.closed !== null, 3000, 'oversized frame closes the socket');
    expect(big.closed).toBe(1009);
    const utf = await client(h);
    utf.ws.send(Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), { binary: false });
    await utf.waitFor(() => utf.closed !== null, 3000, 'invalid UTF-8 closes the socket');
    expect(utf.closed).toBe(1007);
    // The host still answers: the room is there, a new friend joins it, and the first player sees them.
    const b = await client(h);
    b.send({ t: 'join', room: code, name: 'Ben' });
    await b.waitFor(() => b.room, 3000, 'join after the bad frames');
    await a.waitFor(() => a.room!.seats.some((s) => s.name === 'Ben'));
    const res = await fetch(`http://127.0.0.1:${h.port}/health`);
    expect((await res.json()).rooms).toBe(1);
  });
});

describe('names', () => {
  it('strips direction controls and zero-width characters, cuts by code point, and falls back when nothing is left', () => {
    expect(cleanName('\u202eabc 민수😀', 'P')).toBe('abc 민수😀');
    expect(cleanName('a\u200e\u200fb\u202a\u202b\u202c\u202dc\u2066\u2067\u2068\u2069d', 'P')).toBe('abcd');
    const cut = cleanName('a'.repeat(NAME_MAX - 1) + '😀😀', 'P');
    expect([...cut]).toHaveLength(NAME_MAX);
    expect(cut.endsWith('😀')).toBe(true);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(cleanName('a'.repeat(15) + '😀', 'P'))).toBe(false);
    expect(cleanName('\u202e\u2066 \u200b', 'Player 2')).toBe('Player 2');
    // Real right-to-left names and joined emoji are kept as typed.
    expect(cleanName('محمد علي', 'P')).toBe('محمد علي');
    expect(cleanName('זאב', 'P')).toBe('זאב');
    expect(cleanName('👩\u200d👩\u200d👧', 'P')).toBe('👩\u200d👩\u200d👧');
  });

  it('a joining player and a spectator get the cleaned name', async () => {
    const h = await boot();
    const [a] = await room(h, ['Ana']);
    const b = await client(h);
    b.send({ t: 'join', room: a.room!.code, name: '\u202eevil' });
    await b.waitFor(() => b.room);
    const blank = await client(h);
    blank.send({ t: 'join', room: a.room!.code, name: '\u2067\u2069' });
    await blank.waitFor(() => blank.room);
    const w = await client(h);
    w.send({ t: 'watch', room: a.room!.code, name: 'x\u202e' });
    await w.waitFor(() => w.room);
    await a.waitFor(() => a.room!.seats.filter((s) => s.kind === 'human').length === 3 && a.room!.watchers?.length === 1);
    expect(a.room!.seats.map((s) => s.name).slice(0, 3)).toEqual(['Ana', 'evil', 'Player 3']);
    expect(a.room!.watchers![0].name).toBe('x');
  });
});

describe('live-table flooding', () => {
  it(`coalesces live updates to one per ${LIVE_GAP_MS} ms per room; the latest table wins and the last one always arrives`, async () => {
    const h = await boot({ msgsPerSec: 1e6 });
    const [mover, other] = await startTwo(h);
    const turn = mover.game!.turn;
    const t0 = Date.now();
    const N = 500;
    for (let i = 0; i < N; i++) mover.send({ t: 'working', turn, working: stagedWorking(mover, i) });
    const last = stagedWorking(mover, N - 1);
    await other.waitFor(() => other.lives.some((l) => JSON.stringify(l.table) === JSON.stringify(last.table)), 3000, 'the last table');
    const secs = (Date.now() - t0) / 1000;
    await sleep(LIVE_GAP_MS * 2);
    const lives = other.lives;
    expect(lives.length).toBeLessThanOrEqual(Math.ceil((secs * 1000) / LIVE_GAP_MS) + 2);
    expect(lives.length).toBeLessThan(N / 10);
    expect(JSON.stringify(lives.at(-1)!.table)).toBe(JSON.stringify(last.table));
  });

  it('live moves are not saved one by one', async () => {
    const r = new Room('SAVES', DEFAULT_ROOM_OPTIONS);
    const msgs: ServerMsg[][] = [[], []];
    const conns: Conn[] = msgs.map((m) => ({ send: (x: ServerMsg) => m.push(x) }));
    r.join(conns[0], 'Ana');
    r.join(conns[1], 'Ben');
    r.handle(conns[0], { t: 'config', config: { fillBots: false } });
    r.handle(conns[0], { t: 'start' });
    let saves = 0;
    r.onChange = () => saves++;
    const s = r.state!;
    const mover = conns[s.current];
    const rack = s.players[s.current].rack;
    for (let i = 0; i < 200; i++) {
      const tile = rack[i % rack.length] as TileId;
      r.handle(mover, { t: 'working', turn: s.turn, working: { table: [[tile]], rack: rack.filter((t) => t !== tile), pos: [{ r: 0, c: 0 }] } });
    }
    await sleep(LIVE_GAP_MS * 2);
    expect(saves).toBeLessThanOrEqual(2);
    r.dispose();
  });

  it('a connection over the message budget is closed; an honest pace (one every 120 ms) never is', async () => {
    const h = await boot();
    const [mover, other] = await startTwo(h);
    const turn = mover.game!.turn;
    // Honest: the client sends at most one live move per 120 ms (plus keep-alive pings).
    for (let i = 0; i < 25; i++) {
      mover.send({ t: 'working', turn, working: stagedWorking(mover, i) });
      if (i % 8 === 0) mover.ws.send(JSON.stringify({ t: 'ping', n: i }));
      await sleep(120);
    }
    expect(mover.closed).toBeNull();
    // A flood: 20,000 at once.
    const before = other.lives.length;
    for (let i = 0; i < 20000 && mover.ws.readyState === WebSocket.OPEN; i++) mover.ws.send(JSON.stringify({ t: 'working', turn, working: stagedWorking(mover, i) }));
    await mover.waitFor(() => mover.closed !== null, 5000, 'the flood closes the socket');
    expect(mover.closed).toBe(1008);
    await sleep(LIVE_GAP_MS * 2);
    expect(other.lives.length - before).toBeLessThanOrEqual(3);
    // The room goes on: the flooder's seat shows as away, the other player is still served.
    await other.waitFor(() => !other.room!.seats[mover.seat].connected);
  });
});

describe('a connected player who stalls an untimed game', () => {
  it('after the idle time the host may hand the seat to the computer; the player takes it back like an away player', async () => {
    const h = await boot({ stallSec: 0.3, botDelayMs: 5 });
    const [a, b] = await room(h, ['Ana', 'Ben']);
    a.send({ t: 'config', config: { fillBots: false, timer: 0 } });
    await b.waitFor(() => b.room!.startingPlayers === 2);
    a.send({ t: 'start' });
    await Promise.all([a, b].map((x) => x.waitFor(() => x.game)));
    // Make it Ben's turn (Ana is the host).
    if (a.game!.current === a.seat) {
      a.send({ t: 'draw', turn: a.game!.turn });
      await a.waitFor(() => a.game!.current === b.seat);
    }
    a.send({ t: 'botSeat', seat: b.seat, on: true });
    expect((await a.nextError()).code).toBe('connected');
    expect(a.room!.seats[b.seat].stalled).toBeFalsy();
    // Any live move restarts the idle time.
    await sleep(200);
    b.send({ t: 'working', turn: b.game!.turn, working: stagedWorking(b, 0) });
    await sleep(200);
    expect(a.room!.seats[b.seat].stalled).toBeFalsy();
    await a.waitFor(() => a.room!.seats[b.seat].stalled, 3000, 'the stalled flag');
    const turn = a.game!.turn;
    a.send({ t: 'botSeat', seat: b.seat, on: true });
    // The computer plays Ben's turn; Ben sees it and takes the seat back for their next turn.
    await a.waitFor(() => a.game!.turn > turn && a.room!.seats[b.seat].botControl, 5000, 'the computer plays the stalled turn');
    await b.waitFor(() => b.room!.seats[b.seat].botControl);
    b.send({ t: 'reclaim' });
    await a.waitFor(() => a.room!.seats[b.seat].reclaim);
    a.send({ t: 'draw', turn: a.game!.turn });
    await a.waitFor(() => a.game!.current === b.seat && !a.room!.seats[b.seat].botControl, 5000, 'Ben back on their own turn');
    const mine = a.game!.turn;
    await sleep(100);
    expect(a.game!.turn).toBe(mine);
  });

  it('never with a turn timer, which ends the turn anyway', async () => {
    const h = await boot({ stallSec: 0.1 });
    const [mover, other] = await startTwo(h, 60);
    await sleep(300);
    const host = mover.room!.hostSeat === mover.seat ? mover : other;
    host.send({ t: 'botSeat', seat: mover.seat, on: true });
    if (host !== mover) expect((await host.nextError()).code).toBe('connected');
    expect(other.room!.seats[mover.seat].stalled).toBeFalsy();
  });
});

describe('room holes', () => {
  it('a player the host removed in the lobby cannot take a seat again with the same token', async () => {
    const h = await boot();
    const [a, b] = await room(h, ['Ana', 'Ben']);
    const code = a.room!.code;
    a.send({ t: 'removeSeat', seat: b.seat });
    expect((await b.nextError()).code).toBe('removed');
    const again = await client(h);
    again.send({ t: 'join', room: code, name: 'Ben again', token: b.token });
    expect((await again.nextError()).code).toBe('removed');
    expect(a.room!.seats.filter((s) => s.kind === 'human').map((s) => s.name)).toEqual(['Ana']);
  });

  it('closes sockets that never join or watch a room', async () => {
    const h = await boot({ joinWithinMs: 150 });
    const idle = await client(h);
    const [a] = await room(h, ['Ana']);
    await idle.waitFor(() => idle.closed !== null, 3000, 'the idle socket closes');
    expect(idle.closed).toBe(1008);
    await sleep(200);
    expect(a.closed).toBeNull();
  });

  it('the spectators the host sent away stay away after a host restart', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'tilewise-test-'));
    dirs.push(dataDir);
    const h = await boot({ dataDir, saveDebounceMs: 0 });
    const [a] = await room(h, ['Ana']);
    const code = a.room!.code;
    const w = await client(h);
    w.send({ t: 'watch', room: code, name: 'Wes' });
    await w.waitFor(() => w.room);
    await a.waitFor(() => a.room!.watchers?.length === 1);
    a.send({ t: 'removeWatcher', id: a.room!.watchers![0].id });
    expect((await w.nextError()).code).toBe('removed');
    await h.close();
    hosts = hosts.filter((x) => x !== h);
    const h2 = await boot({ dataDir });
    const back = await client(h2);
    back.send({ t: 'join', room: code, name: 'Wes', token: w.token });
    expect((await back.nextError()).code).toBe('removed');
  });
});
