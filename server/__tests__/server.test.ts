import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { type TileId, compactLayout, layoutFits, layoutIssue, placeWorking, planBotTurn } from '../../src/engine/index.ts';
import { type ClientMsg, type RoomView, type ServerMsg, localState } from '../../src/net/protocol.ts';
import { type Host, type HostOptions, startHost } from '../app.ts';

/* ------------------------------------------------------------------ helpers */

const TILE_RE = /\b(?:teal|coral|amber|plum)\.\d+\.\d+\b|\bJ\.\d+\b/g;

class Client {
  ws!: WebSocket;
  raw: string[] = [];
  msgs: ServerMsg[] = [];
  room: RoomView | null = null;
  seat = -1;
  token = '';
  private waiters: Array<() => void> = [];

  static async open(port: number): Promise<Client> {
    const c = new Client();
    await c.connect(port);
    return c;
  }

  connect(port: number): Promise<void> {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.ws.on('message', (data) => {
      const text = data.toString();
      const msg = JSON.parse(text) as ServerMsg;
      this.raw.push(text);
      this.msgs.push(msg);
      if (msg.t === 'room') this.room = msg.room;
      if (msg.t === 'joined') {
        this.seat = msg.seat;
        this.token = msg.token;
      }
      for (const w of this.waiters.splice(0)) w();
    });
    return new Promise((res, rej) => {
      this.ws.once('open', () => res());
      this.ws.once('error', rej);
    });
  }

  send(msg: ClientMsg) {
    this.ws.send(JSON.stringify(msg));
  }

  /** Resolve once `pred` holds for the latest state (checked after every message). */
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

/** Lay sets out in one row, one empty cell apart (what a client sends with its table). */
const row = (table: TileId[][], r = 0) => {
  let c = 0;
  return table.map((s) => {
    const p = { r, c };
    c += s.length + 1;
    return p;
  });
};
const w = (table: TileId[][], rack: TileId[]) => ({ table, rack, pos: row(table) });

let host: Host | null = null;
const clients: Client[] = [];

async function boot(opts: HostOptions = {}) {
  host = await startHost({ port: 0, host: '127.0.0.1', distDir: '/nonexistent', botDelayMs: 1, ...opts });
  return host;
}

async function client(): Promise<Client> {
  const c = await Client.open(host!.port);
  clients.push(c);
  return c;
}

/** Host creates a room, the others join by code. */
async function room(names: string[]): Promise<Client[]> {
  const [first, ...rest] = names;
  const a = await client();
  a.send({ t: 'create', name: first });
  await a.waitFor(() => a.room, 3000, 'room');
  const out = [a];
  for (const n of rest) {
    const c = await client();
    c.send({ t: 'join', room: a.room!.code, name: n });
    await c.waitFor(() => c.room, 3000, 'join');
    out.push(c);
  }
  await a.waitFor(() => a.room!.seats.filter((s) => s.kind === 'human').length === names.length);
  return out;
}

function turnOf(cs: Client[]) {
  return cs.find((c) => c.game && c.game.phase === 'playing' && c.game.current === c.game.mySeat);
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await host?.close();
  host = null;
});

/* ------------------------------------------------------------------ tests */

describe('rooms', () => {
  it('creates a room with a short code and lets friends join by code', async () => {
    await boot();
    const [a, b, c] = await room(['Ana', 'Ben', 'Cy']);
    expect(a.room!.code).toMatch(/^[A-Z2-9]{5}$/);
    expect(a.seat).toBe(0);
    expect(b.seat).toBe(1);
    expect(c.room!.you).toBe(2);
    expect(c.room!.hostSeat).toBe(0);
    expect(a.room!.seats.map((s) => s.name).slice(0, 3)).toEqual(['Ana', 'Ben', 'Cy']);
    // Codes are case-insensitive; unknown codes are rejected.
    const d = await client();
    d.send({ t: 'join', room: a.room!.code.toLowerCase(), name: 'Di' });
    await d.waitFor(() => d.room);
    expect(d.seat).toBe(3);
    const e = await client();
    e.send({ t: 'join', room: 'ZZZZZ', name: 'Ed' });
    expect((await e.nextError()).code).toBe('no-room');
  });

  it('only the host configures and starts; player count sets the tile set', async () => {
    await boot({ botDelayMs: 500 }); // keep the opening deal on screen long enough to inspect
    const [a, b] = await room(['Ana', 'Ben']);
    b.send({ t: 'config', config: { players: 6 } });
    expect((await b.nextError()).code).toBe('host');
    b.send({ t: 'start' });
    expect((await b.nextError()).code).toBe('host');

    // No bots: final count = humans seated (2) -> 106 tiles.
    a.send({ t: 'config', config: { players: 5, timer: 60, fillBots: false } });
    await b.waitFor(() => b.room!.config.timer === 60 && b.room!.startingPlayers === 2);
    a.send({ t: 'config', config: { fillBots: true } });
    await b.waitFor(() => b.room!.startingPlayers === 5 && b.room!.seats.length === 5);
    expect(b.room!.seats.filter((s) => s.kind === 'bot')).toHaveLength(3);
    a.send({ t: 'start' });
    await b.waitFor(() => b.game);
    expect(b.game!.players).toHaveLength(5);
    expect(b.game!.poolCount).toBe(160 - 5 * 14);
    expect(b.game!.turnTimeLimit).toBe(60);
    expect(b.game!.myRack).toHaveLength(14);

    // Late joiners without a seat token are turned away.
    const late = await client();
    late.send({ t: 'join', room: a.room!.code, name: 'Late' });
    expect((await late.nextError()).code).toBe('started');
  });

  it('a 2-human game without bots uses the 106-tile set', async () => {
    await boot();
    const [a, b] = await room(['Ana', 'Ben']);
    a.send({ t: 'config', config: { players: 4, fillBots: false } });
    await b.waitFor(() => b.room!.startingPlayers === 2);
    a.send({ t: 'start' });
    await b.waitFor(() => b.game);
    expect(b.game!.poolCount).toBe(106 - 2 * 14);
  });
});

describe('turn enforcement', () => {
  it('rejects out-of-turn and stale moves', async () => {
    await boot();
    const cs = await room(['Ana', 'Ben']);
    cs[0].send({ t: 'config', config: { fillBots: false } });
    cs[0].send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    const active = turnOf(cs)!;
    const idle = cs.find((c) => c !== active)!;
    const g = idle.game!;
    idle.send({ t: 'draw', turn: g.turn });
    expect((await idle.nextError()).code).toBe('turn');
    idle.send({ t: 'endTurn', turn: g.turn, working: w([idle.game!.myRack.slice(0, 3)], idle.game!.myRack.slice(3)) });
    expect((await idle.nextError()).code).toBe('turn');
    // The active player with a stale turn number is rejected too.
    active.send({ t: 'draw', turn: g.turn - 1 });
    expect((await active.nextError()).code).toBe('turn');
    expect(active.game!.turn).toBe(g.turn);
    expect(active.game!.myRack).toHaveLength(14);
  });

  it('rejects illegal tables and forged tiles, leaving the game where it was', async () => {
    await boot();
    const cs = await room(['Ana', 'Ben']);
    cs[0].send({ t: 'config', config: { fillBots: false } });
    cs[0].send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    const active = turnOf(cs)!;
    const other = cs.find((c) => c !== active)!;
    const g = active.game!;
    const rack = g.myRack;

    // A one-tile "set" is not a legal table.
    active.send({ t: 'endTurn', turn: g.turn, working: w([[rack[0]]], rack.slice(1)) });
    const e1 = await active.nextError();
    expect(e1.code).toBe('illegal');
    expect(e1.message).toMatch(/Invalid set/);

    // Tiles that are not on my rack (another player's) are refused before the rules even run.
    const forged = other.game!.myRack.slice(0, 3);
    active.send({ t: 'endTurn', turn: g.turn, working: w([forged], rack) });
    expect((await active.nextError()).message).toMatch(/do not match/);

    // Dropping tiles (rack shrinks without the tiles reaching the table) is refused as well.
    active.send({ t: 'endTurn', turn: g.turn, working: w([], rack.slice(2)) });
    expect((await active.nextError()).code).toBe('illegal');

    // Garbage payloads don't crash the server.
    active.ws.send('{"t":"endTurn","turn":1,"working":null}');
    active.ws.send('not json');
    await active.nextError();

    // Nothing changed: same turn, same rack, empty table.
    active.send({ t: 'draw', turn: g.turn });
    await active.waitFor(() => active.game!.turn === g.turn + 1);
    expect(active.game!.myRack).toHaveLength(15);
    expect(active.game!.table).toEqual([]);
  });

  it('a turn that runs out of time is rolled back and draws a tile', async () => {
    // timeScale 0.002: the 30 s timer runs for 60 ms.
    await boot({ timeScale: 0.002 });
    const cs = await room(['Ana', 'Ben']);
    cs[0].send({ t: 'config', config: { fillBots: false, timer: 30 } });
    cs[0].send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    const active = turnOf(cs)!;
    const g = active.game!;
    expect(active.room!.turnMsLeft).toBeGreaterThan(0);
    expect(active.room!.turnMsLeft).toBeLessThanOrEqual(60);
    // Stage a (live) change, then go idle.
    active.send({ t: 'working', turn: g.turn, working: w([g.myRack.slice(0, 1)], g.myRack.slice(1)) });
    await active.waitFor(() => active.game!.turn > g.turn, 3000, 'timeout');
    const log = active.game!.log;
    expect(log[log.length - 1]).toMatchObject({ kind: 'timeout', tiles: 1, seat: g.current });
    expect(active.game!.myRack).toHaveLength(15);
    expect(active.game!.table).toEqual([]);
  });
});

describe('table positions', () => {
  async function opened() {
    await boot({ seed: 'pos' });
    const cs = await room(['Ana', 'Ben', 'Cy']);
    cs[0].send({ t: 'config', config: { fillBots: false } });
    cs[0].send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    const active = turnOf(cs)!;
    // Hand the active player a 36-point opening run by swapping tiles on the (authoritative) server state.
    const r = host!.rooms.get(cs[0].room!.code)!;
    const state = r.state!;
    const meld = ['teal.11.1', 'teal.12.1', 'teal.13.1'];
    const racks = state.players.map((p) => [...p.rack]);
    const pool = [...state.pool];
    const mine = racks[state.current];
    for (const m of meld) {
      if (mine.includes(m)) continue;
      const x = mine.find((t) => !meld.includes(t))!;
      const holder = pool.includes(m) ? pool : racks.find((rk) => rk.includes(m))!;
      holder[holder.indexOf(m)] = x;
      mine[mine.indexOf(x)] = m;
    }
    r.state = { ...state, pool, players: state.players.map((p, i) => ({ ...p, rack: racks[i] })), working: { ...state.working, rack: [...mine] } };
    const rack = [...mine];
    return { cs, active, meld, rack };
  }

  it('stores and broadcasts the positions a player commits, and streams them live', async () => {
    const { cs, active, meld, rack } = await opened();
    const turn = active.game!.turn;
    const working = { table: [meld], rack: rack.filter((t) => !meld.includes(t)), pos: [{ r: 4, c: 6 }] };
    active.send({ t: 'working', turn, working });
    for (const c of cs.filter((x) => x !== active)) {
      const live = await c.waitFor(() => c.msgs.find((m): m is Extract<ServerMsg, { t: 'live' }> => m.t === 'live' && m.table.length === 1));
      expect(live.pos).toEqual([{ r: 4, c: 6 }]);
    }
    active.send({ t: 'endTurn', turn, working });
    for (const c of cs) {
      await c.waitFor(() => c.game!.turn > turn, 3000, 'turn passes');
      expect(c.game!.tablePos).toEqual([{ r: 4, c: 6 }]);
      expect(c.game!.table).toEqual([meld]);
    }
  });

  it('compacts an overflowing table on End turn and broadcasts the same compacted layout to everyone', async () => {
    const { cs, active, meld, rack } = await opened();
    const turn = active.game!.turn;
    // Far outside the 20 x 6 logical table: row 30, column 40.
    const working = { table: [meld], rack: rack.filter((t) => !meld.includes(t)), pos: [{ r: 30, c: 40 }] };
    active.send({ t: 'endTurn', turn, working });
    const expected = compactLayout({ table: [meld], pos: [{ r: 30, c: 40 }] });
    for (const c of cs) {
      await c.waitFor(() => c.game!.turn > turn, 3000, 'turn passes');
      expect({ table: c.game!.table, pos: c.game!.tablePos }).toEqual(expected);
      expect(layoutFits({ table: c.game!.table, pos: c.game!.tablePos })).toBe(true);
      // The next turn's live table starts from the compacted positions too.
      expect(c.game!.livePos).toEqual(expected.pos);
    }
    // Moved the least distance that fits: into the last visible row, pulled in from the right edge.
    expect(expected.pos).toEqual([{ r: 5, c: 17 }]);
  });

  it('commits positions untouched when the player has Auto off (compact: false)', async () => {
    const { cs, active, meld, rack } = await opened();
    const turn = active.game!.turn;
    const working = { table: [meld], rack: rack.filter((t) => !meld.includes(t)), pos: [{ r: 30, c: 40 }] };
    active.send({ t: 'endTurn', turn, working, compact: false });
    for (const c of cs) {
      await c.waitFor(() => c.game!.turn > turn, 3000, 'turn passes');
      expect(c.game!.tablePos).toEqual([{ r: 30, c: 40 }]);
    }
  });

  it('rejects overlapping, touching, missing and off-grid positions, and forged tiles at a valid spot', async () => {
    const { cs, active, meld, rack } = await opened();
    const turn = active.game!.turn;
    const rest = rack.filter((t) => !meld.includes(t));
    const split = [[meld[0]], [meld[1], meld[2]]];
    const attempts: [unknown, RegExp][] = [
      [{ table: split, rack: rest, pos: [{ r: 0, c: 0 }, { r: 0, c: 0 }] }, /overlap/],
      [{ table: split, rack: rest, pos: [{ r: 0, c: 0 }, { r: 0, c: 1 }] }, /touch/],
      [{ table: [meld], rack: rest }, /position/],
      [{ table: [meld], rack: rest, pos: [{ r: 0, c: 46 }] }, /edge/],
      [{ table: [meld], rack: rest, pos: [{ r: -1, c: 0 }] }, /edge/],
      [{ table: [meld], rack: rest, pos: [{ r: 'x', c: 0 }] }, /Bad set position/],
    ];
    for (const [working, re] of attempts) {
      active.send({ t: 'endTurn', turn, working } as ClientMsg);
      const e = await active.nextError();
      expect(e.code).toBe('illegal');
      expect(e.message).toMatch(re);
    }
    // A clean layout, but with a tile this player does not hold.
    const other = cs.find((c) => c !== active)!;
    active.send({ t: 'endTurn', turn, working: { table: [[...meld, other.game!.myRack[0]]], rack: rest, pos: [{ r: 0, c: 0 }] } });
    expect((await active.nextError()).message).toMatch(/do not match/);
    // Nothing was committed.
    expect(active.game!.turn).toBe(turn);
    expect(active.game!.table).toEqual([]);
    expect(active.game!.tablePos).toEqual([]);
  });
});

describe('privacy', () => {
  it('a client never receives another rack, the pool, or the seed', async () => {
    await boot();
    const cs = await room(['Ana', 'Ben', 'Cy']);
    cs[0].send({ t: 'config', config: { players: 6, fillBots: true } });
    cs[0].send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    // Play some turns: humans draw, bots play.
    await playUntil(cs, (c) => c.game!.turn >= 40 || c.game!.phase === 'finished', 'draw');
    // Computer players keep moving (and a last draw may be in flight) until it is a human's turn: let every
    // client catch up with the server before comparing.
    const live = host!.rooms.get(cs[0].room!.code)!;
    const sorted = (x: readonly string[]) => [...x].sort().join();
    await Promise.all(cs.map((c) => c.waitFor(() => c.game!.turn === live.state!.turn && sorted(c.game!.myRack) === sorted(live.state!.players[c.seat].rack), 5000, 'clients catch up')));

    const state = live.state!;
    for (const c of cs) {
      const others = new Set(state.players.filter((p) => p.seat !== c.seat).flatMap((p) => p.rack));
      const pool = new Set(state.pool);
      for (const raw of c.raw) {
        expect(raw).not.toMatch(/"(pool|seed|rng|working)"\s*:/);
        const msg = JSON.parse(raw) as ServerMsg;
        if (msg.t === 'room' && msg.room.game?.result) continue; // racks are revealed when the round ends
        expect(raw).not.toMatch(/"rack"\s*:/);
        for (const id of raw.match(TILE_RE) ?? []) {
          expect(others.has(id), `seat ${c.seat} saw ${id} from another rack`).toBe(false);
          expect(pool.has(id), `seat ${c.seat} saw pool tile ${id}`).toBe(false);
        }
      }
      // And their own view of their rack is exactly the server's.
      expect([...c.game!.myRack].sort()).toEqual([...state.players[c.seat].rack].sort());
    }
  });

  it('live table updates go to the other players only, never the mover\'s rack', async () => {
    await boot();
    const cs = await room(['Ana', 'Ben', 'Cy']);
    cs[0].send({ t: 'config', config: { fillBots: false } });
    cs[0].send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    const active = turnOf(cs)!;
    const g = active.game!;
    const staged = g.myRack.slice(0, 2);
    active.send({ t: 'working', turn: g.turn, working: { table: [staged], rack: g.myRack.slice(2), pos: [{ r: 3, c: 9 }] } });
    for (const c of cs.filter((x) => x !== active)) {
      const live = await c.waitFor(() => c.msgs.find((m): m is Extract<ServerMsg, { t: 'live' }> => m.t === 'live'));
      expect(live).toEqual({ t: 'live', turn: g.turn, seat: g.current, table: [staged], pos: [{ r: 3, c: 9 }] });
    }
    expect(active.msgs.some((m) => m.t === 'live')).toBe(false);
    const rest = new Set(g.myRack.slice(2));
    for (const c of cs.filter((x) => x !== active)) for (const raw of c.raw) for (const id of raw.match(TILE_RE) ?? []) expect(rest.has(id)).toBe(false);
  });
});

describe('disconnects', () => {
  it('rejoins the same seat with the seat token and keeps the rack', async () => {
    await boot();
    const [a, b, c] = await room(['Ana', 'Ben', 'Cy']);
    a.send({ t: 'config', config: { fillBots: false } });
    a.send({ t: 'start' });
    await Promise.all([a, b, c].map((x) => x.waitFor(() => x.game)));
    const rack = [...b.game!.myRack];
    const { token, seat } = b;
    b.close();
    await a.waitFor(() => !a.room!.seats[seat].connected, 3000, 'offline flag');

    const b2 = await client();
    b2.send({ t: 'join', room: a.room!.code, name: 'ignored', token });
    await b2.waitFor(() => b2.game);
    expect(b2.seat).toBe(seat);
    expect(b2.game!.mySeat).toBe(seat);
    expect(b2.game!.myRack.slice().sort()).toEqual(rack.slice().sort());
    expect(b2.room!.seats[seat]).toMatchObject({ name: 'Ben', connected: true });
    await a.waitFor(() => a.room!.seats[seat].connected);
    // A wrong token is not a seat.
    const x = await client();
    x.send({ t: 'join', room: a.room!.code, name: 'X', token: 'nope' });
    expect((await x.nextError()).code).toBe('started');
  });

  it('an away player\'s turns time out and draw; the room survives the host leaving', async () => {
    await boot({ timeScale: 0.002, awayTimeoutSec: 20 }); // away limit: 40 ms
    const [a, b, c] = await room(['Ana', 'Ben', 'Cy']);
    a.send({ t: 'config', config: { fillBots: false, timer: 0 } });
    a.send({ t: 'start' });
    await Promise.all([a, b, c].map((x) => x.waitFor(() => x.game)));
    a.close(); // the host walks away
    await b.waitFor(() => b.room!.hostSeat === 1, 3000, 'host handover');
    // Remaining players just draw; Ana's turns must time out on their own.
    await playUntil([b, c], (x) => x.game!.log.some((e) => e.seat === 0 && e.kind === 'timeout'), 'draw');
    const ana = b.game!.players[0];
    expect(ana.rackCount).toBeGreaterThan(14);
    // The new host can hand the empty seat to the computer.
    b.send({ t: 'botSeat', seat: 0, on: true });
    await b.waitFor(() => b.room!.seats[0].botControl);
    // And a connected player cannot be taken over.
    b.send({ t: 'botSeat', seat: 2, on: true });
    expect((await b.nextError()).code).toBe('connected');
    // Ana comes back: the computer keeps her seat until she takes it back, which happens at the seat's next turn.
    const a2 = await client();
    a2.send({ t: 'join', room: b.room!.code, name: 'Ana', token: a.token });
    await a2.waitFor(() => a2.game);
    expect(a2.seat).toBe(0);
    await b.waitFor(() => b.room!.seats[0].connected);
    expect(b.room!.seats[0].botControl).toBe(true);
    a2.send({ t: 'reclaim' });
    await b.waitFor(() => b.room!.seats[0].reclaim);
    await playUntil([b, c], (x) => !x.room!.seats[0].botControl, 'draw');
    // Her seat is hers again exactly as its turn starts: it waits for her now.
    await a2.waitFor(() => a2.game!.current === 0 && !a2.room!.seats[0].botControl);
    expect(b.room!.hostSeat).toBe(1);
  });
});

/* ------------------------------------------------------------------ full game */

/**
 * Each connected client takes its turns: 'plan' uses the built-in planner on
 * the client's *public* view (the same thing the UI's Auto mode does), 'draw' always draws.
 */
async function playUntil(cs: Client[], done: (c: Client) => boolean, mode: 'plan' | 'draw', ms = 60000) {
  const handled = new Set<string>();
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('game did not finish')), ms);
    const tick = () => {
      if (cs.some((c) => c.game && done(c))) {
        clearTimeout(t);
        resolve();
        return;
      }
      for (const c of cs) {
        const g = c.game;
        if (!g || g.phase !== 'playing' || g.current !== g.mySeat) continue;
        const key = `${c.room!.round}:${g.turn}`;
        if (handled.has(key)) continue;
        handled.add(key);
        const plan = mode === 'plan' ? planBotTurn(localState(g)) : null;
        // Like the UI's Auto mode: the planner thinks in sets, positions are arranged around the current table.
        if (plan) c.send({ t: 'endTurn', turn: g.turn, working: placeWorking(plan, { table: g.table, pos: g.tablePos }) });
        else c.send({ t: 'draw', turn: g.turn });
      }
    };
    for (const c of cs) c.ws.on('message', () => setImmediate(tick));
    tick();
  });
}

describe('full game', () => {
  it('six scripted clients play a complete game to the results', async () => {
    await boot({ seed: 'full-6' });
    const cs = await room(['P1', 'P2', 'P3', 'P4', 'P5', 'P6']);
    cs[0].send({ t: 'config', config: { players: 6, fillBots: false } });
    cs[0].send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    expect(cs[0].game!.poolCount).toBe(160 - 6 * 14);

    const errors: string[] = [];
    for (const c of cs) c.ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.t === 'error') errors.push(m.message); });
    await playUntil(cs, (c) => c.game!.phase === 'finished', 'plan', 120000);
    await Promise.all(cs.map((c) => c.waitFor(() => c.game!.phase === 'finished')));

    expect(errors).toEqual([]); // every planned turn was accepted by the server
    // Everyone sees the same table, laid out without overlaps.
    for (const c of cs) expect({ t: c.game!.table, p: c.game!.tablePos }).toEqual({ t: cs[0].game!.table, p: cs[0].game!.tablePos });
    expect(layoutIssue(cs[0].game!.table, cs[0].game!.tablePos)).toBeNull();
    const r = cs[0].game!.result!;
    expect(r.standings).toHaveLength(6);
    expect(r.standings.reduce((s, x) => s + x.roundScore, 0)).toBe(0);
    for (const c of cs) expect(c.game!.result).toEqual(r);
    // Tile conservation across the whole game.
    const g = cs[0].game!;
    expect(g.table.flat().length + g.poolCount + r.standings.reduce((s, x) => s + x.tilesLeft, 0)).toBe(160);
    expect(g.turn).toBeGreaterThan(6);

    // Next round keeps cumulative scores.
    cs[0].send({ t: 'nextRound' });
    await cs[1].waitFor(() => cs[1].game!.phase === 'playing' && cs[1].room!.round === 2);
    expect(cs[1].game!.players.map((p) => p.score)).toEqual(g.players.map((p) => p.score));
  });

  it('three humans with three computer players finish a game', async () => {
    await boot({ seed: 'mixed-6' });
    const cs = await room(['Ana', 'Ben', 'Cy']);
    cs[0].send({ t: 'config', config: { players: 6, fillBots: true, timer: 0 } });
    cs[0].send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    expect(cs[0].game!.players.filter((p) => p.isBot)).toHaveLength(3);
    await playUntil(cs, (c) => c.game!.phase === 'finished', 'plan', 120000);
    await Promise.all(cs.map((c) => c.waitFor(() => c.game!.phase === 'finished')));
    expect(cs[2].game!.result!.standings.reduce((s, x) => s + x.roundScore, 0)).toBe(0);
  });
});
