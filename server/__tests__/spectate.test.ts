import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { type GameState, type TileId, arrangeTable, placeWorking } from '../../src/engine/index.ts';
import { type ClientMsg, type RoomView, type ServerMsg, REACTIONS, WATCHERS_MAX } from '../../src/net/protocol.ts';
import { type Host, type HostOptions, startHost } from '../app.ts';
import { type Conn, DEFAULT_ROOM_OPTIONS, REACT_BURST, Room, type RoomSnapshot } from '../room.ts';

/* Spectators (public view only, a cap, host switches, taking a free seat) and emotes (fixed set, rate limit). */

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
    c.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    c.ws.on('message', (data) => {
      const text = data.toString();
      const msg = JSON.parse(text) as ServerMsg;
      c.raw.push(text);
      c.msgs.push(msg);
      if (msg.t === 'room') c.room = msg.room;
      if (msg.t === 'joined') {
        c.seat = msg.seat;
        c.token = msg.token;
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
async function watcher(h: Host, code: string, name: string): Promise<Client> {
  const w = await client(h);
  w.send({ t: 'watch', room: code, name });
  await w.waitFor(() => w.room, 3000, 'watch');
  return w;
}
const active = (cs: Client[]) => cs.find((c) => c.game && c.game.phase === 'playing' && c.game.current === c.game.mySeat);
/** Poll until `pred` holds across clients (their messages arrive in any order). */
async function until<T>(pred: () => T | false | null | undefined, ms = 8000, what = 'condition'): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const h of hosts) await h.close();
  hosts = [];
});

/** Put the current player one tile from going out, so a round can be finished on demand. */
function rigGoingOut(h: Host, code: string): { table: TileId[][] } {
  const r = h.rooms.get(code)!;
  const s = r.state!;
  const set: TileId[] = ['teal.1.1', 'teal.2.1', 'teal.3.1'];
  const tile = 'teal.4.1';
  const others = s.players.map((p) => p.rack.filter((x) => ![...set, tile].includes(x)));
  const players = s.players.map((p, i) => ({ ...p, rack: i === s.current ? [tile] : others[i], hasMelded: true }));
  const l = arrangeTable([set], { table: [], pos: [] });
  r.state = { ...s, players, table: l.table, tablePos: l.pos, working: { table: l.table.map((x) => [...x]), rack: [tile], pos: l.pos.map((p) => ({ ...p })) } } as GameState;
  return { table: [[...set, tile]] };
}

describe('spectators', () => {
  it('a late arrival watches live and never receives a rack, the pool or the seed', async () => {
    const h = await boot();
    const cs = await room(h, ['Ana', 'Ben']);
    const [a] = cs;
    const code = a.room!.code;
    a.send({ t: 'config', config: { players: 4, fillBots: true } });
    a.send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    // Joining a started game still says so (the seat PIN path); watching is the other way in.
    const late = await client(h);
    late.send({ t: 'join', room: code, name: 'Late' });
    expect((await late.nextError()).code).toBe('started');
    const w = await watcher(h, code, 'Wes');
    expect(w.seat).toBe(-1);
    expect(w.room!.you).toBe(-1);
    expect(w.room!.myPin).toBe('');
    expect(w.game!.mySeat).toBe(-1);
    expect(w.game!.myRack).toEqual([]);
    expect(w.game!.players).toHaveLength(4);
    expect(w.game!.players.every((p) => p.rackCount > 0)).toBe(true);
    expect(w.room!.hints).toEqual({ left: 0, hint: null });
    await a.waitFor(() => a.room!.watchers?.length === 1);
    expect(a.room!.watchers).toEqual([{ id: expect.any(Number), name: 'Wes', me: false }]);
    expect(w.room!.watchers![0].me).toBe(true);

    // Players stage a set (live frames) and draw; computer seats play.
    /** Tiles shown on the live table (public while staged), which then went back to the rack with the draw. */
    const staged = new Set<TileId>();
    for (let i = 0; i < 24; i++) {
      const mover = await until(() => active(cs), 8000, 'a human on turn');
      const g = mover.game!;
      if (i === 0) {
        for (const id of g.myRack.slice(0, 2)) staged.add(id);
        // Computer seats may have played already: the staged set goes beside what is on the table.
        const working = placeWorking({ table: [...g.table, g.myRack.slice(0, 2)], rack: g.myRack.slice(2) }, { table: g.table, pos: g.tablePos });
        mover.send({ t: 'working', turn: g.turn, working });
        await w.waitFor(() => w.msgs.some((m) => m.t === 'live'));
      }
      mover.send({ t: 'draw', turn: g.turn });
      await mover.waitFor(() => mover.game!.turn > g.turn || mover.game!.phase !== 'playing');
      if (mover.game!.phase !== 'playing') break;
    }
    const live = h.rooms.get(code)!;
    await w.waitFor(() => w.game!.turn === live.state!.turn, 5000, 'spectator catches up');
    expect(w.game!.players.map((p) => p.rackCount)).toEqual(live.state!.players.map((p) => p.rack.length));
    expect(w.msgs.some((m) => m.t === 'live')).toBe(true);
    expect(w.game!.log.length).toBeGreaterThan(0);

    // Every frame the spectator got: no hidden key, and no tile that sits in any rack or in the pool.
    const state = live.state!;
    const hidden = new Set([...state.pool, ...state.players.flatMap((p) => p.rack)].filter((id) => !staged.has(id)));
    let frames = 0;
    for (const raw of w.raw) {
      frames++;
      const msg = JSON.parse(raw) as ServerMsg;
      if (msg.t === 'joined') continue; // the spectator's own token (checked above: no seat, no PIN)
      expect(raw).not.toMatch(/"(pool|seed|rng|working|rack|pin|token)"\s*:/);
      if (msg.t === 'room') expect(msg.room.game?.myRack ?? []).toEqual([]);
      for (const id of raw.match(TILE_RE) ?? []) expect(hidden.has(id), `spectator saw hidden tile ${id}`).toBe(false);
    }
    expect(frames).toBeGreaterThan(10);
  });

  it('a spectator cannot act on the game', async () => {
    const h = await boot();
    const cs = await room(h, ['Ana', 'Ben']);
    const [a] = cs;
    a.send({ t: 'config', config: { fillBots: false } });
    a.send({ t: 'start' });
    await Promise.all(cs.map((c) => c.waitFor(() => c.game)));
    const w = await watcher(h, a.room!.code, 'Wes');
    const g = w.game!;
    const before = JSON.stringify(h.rooms.get(a.room!.code)!.state);
    const tries: ClientMsg[] = [
      { t: 'draw', turn: g.turn },
      { t: 'endTurn', turn: g.turn, working: { table: [], rack: [], pos: [] } },
      { t: 'working', turn: g.turn, working: { table: [], rack: [], pos: [] } },
      { t: 'hint', turn: g.turn },
      { t: 'review' },
      { t: 'config', config: { spectators: false } },
      { t: 'start' },
      { t: 'nextRound' },
      { t: 'ready', on: true },
      { t: 'botSeat', seat: 0, on: true },
      { t: 'removeSeat', seat: 1 },
      { t: 'removeWatcher', id: 1 },
      { t: 'reclaim' },
    ];
    for (const m of tries) {
      w.send(m);
      expect((await w.nextError()).code, m.t).toBe('watching');
    }
    expect(JSON.stringify(h.rooms.get(a.room!.code)!.state)).toBe(before);
    // Taking a seat mid-round is refused too.
    w.send({ t: 'sit' });
    expect((await w.nextError()).code).toBe('no-seat');
  });

  it(`takes at most ${WATCHERS_MAX} spectators; a dropped one comes back by token`, async () => {
    const h = await boot();
    const [a] = await room(h, ['Ana']);
    const code = a.room!.code;
    const ws: Client[] = [];
    for (let i = 0; i < WATCHERS_MAX; i++) ws.push(await watcher(h, code, `W${i}`));
    await a.waitFor(() => a.room!.watchers?.length === WATCHERS_MAX);
    const extra = await client(h);
    extra.send({ t: 'watch', room: code, name: 'Extra' });
    const err = await extra.nextError();
    expect(err.code).toBe('watch-full');
    expect(err.params).toEqual({ max: WATCHERS_MAX });
    // One drops: only connected spectators count, so the place is free for someone else at once.
    const { token } = ws[0];
    ws[0].close();
    await a.waitFor(() => a.room!.watchers?.length === WATCHERS_MAX - 1);
    extra.send({ t: 'watch', room: code, name: 'Extra' });
    await extra.waitFor(() => extra.room);
    expect(extra.seat).toBe(-1);
    // The dropped one finds the room full again; once another leaves, they come back by token as the same spectator.
    const back = await client(h);
    back.send({ t: 'join', room: code, name: 'ignored', token });
    expect((await back.nextError()).code).toBe('watch-full');
    ws[1].close();
    await a.waitFor(() => a.room!.watchers?.length === WATCHERS_MAX - 1);
    back.send({ t: 'join', room: code, name: 'ignored', token });
    await back.waitFor(() => back.room);
    expect(back.seat).toBe(-1);
    expect(back.token).toBe(token);
    expect(back.room!.watchers!.find((x) => x.me)!.name).toBe('W0');
  });

  it(`spectators who connect and leave at once never squat the ${WATCHERS_MAX} places`, async () => {
    const h = await boot();
    const [a] = await room(h, ['Ana']);
    const code = a.room!.code;
    for (let i = 0; i < WATCHERS_MAX * 3; i++) {
      const g = await watcher(h, code, `ghost${i}`);
      g.close();
      await new Promise((r) => g.ws.once('close', r));
    }
    const real = await watcher(h, code, 'Real friend');
    expect(real.seat).toBe(-1);
    await a.waitFor(() => a.room!.watchers?.some((w) => w.name === 'Real friend'));
    // Dropped places are kept for a while, but never more than the cap.
    expect(h.rooms.get(code)!.snapshot().watchers!.length).toBeLessThanOrEqual(WATCHERS_MAX + 1);
  });

  it('the host turns watching off (spectators are sent away) and removes a spectator', async () => {
    const h = await boot();
    const [a, b] = await room(h, ['Ana', 'Ben']);
    const code = a.room!.code;
    expect(a.room!.config.spectators).toBe(true);
    const w1 = await watcher(h, code, 'Wes');
    const w2 = await watcher(h, code, 'Wyn');
    // Only the host.
    b.send({ t: 'removeWatcher', id: w1.room!.watchers!.find((x) => x.me)!.id });
    expect((await b.nextError()).code).toBe('host');
    a.send({ t: 'removeWatcher', id: w1.room!.watchers!.find((x) => x.me)!.id });
    expect((await w1.nextError()).code).toBe('removed');
    await a.waitFor(() => a.room!.watchers?.length === 1);
    // Sent away for good from that browser: its token is refused.
    const again = await client(h);
    again.send({ t: 'join', room: code, name: 'Wes', token: w1.token });
    expect((await again.nextError()).code).toBe('removed');
    // Watching off, during a game too: the rest leave, nobody new gets in.
    a.send({ t: 'config', config: { fillBots: false } });
    a.send({ t: 'start' });
    await b.waitFor(() => b.game);
    b.send({ t: 'config', config: { spectators: false } });
    expect((await b.nextError()).code).toBe('host');
    a.send({ t: 'config', config: { spectators: false } });
    expect((await w2.nextError()).code).toBe('watch-off');
    await a.waitFor(() => a.room!.config.spectators === false && a.room!.watchers?.length === 0);
    const late = await client(h);
    late.send({ t: 'watch', room: code, name: 'Late' });
    expect((await late.nextError()).code).toBe('watch-off');
    // Other settings still cannot change mid-game.
    a.send({ t: 'config', config: { timer: 60, spectators: true } });
    expect((await a.nextError()).code).toBe('started');
    expect(h.rooms.get(code)!.config.spectators).toBe(false);
  });

  it('a spectator takes a free seat in the lobby, and a computer seat between rounds', async () => {
    const h = await boot();
    const names = ['Ana', 'Ben', 'Cy', 'Di', 'Ed', 'Flo'];
    const cs = await room(h, names);
    const [a] = cs;
    const code = a.room!.code;
    // A full lobby: a seventh friend is turned away by join but can watch, then sits when a seat frees.
    const g = await client(h);
    g.send({ t: 'join', room: code, name: 'Gus' });
    expect((await g.nextError()).code).toBe('full');
    const w = await watcher(h, code, 'Gus');
    expect(w.room!.freeSeats).toBe(0);
    w.send({ t: 'sit' });
    expect((await w.nextError()).code).toBe('no-seat');
    cs[5].send({ t: 'leave' });
    await w.waitFor(() => w.room!.freeSeats === 1);
    w.send({ t: 'sit' });
    await w.waitFor(() => w.seat === 5 && w.room!.you === 5);
    expect(w.room!.seats[5]).toMatchObject({ kind: 'human', name: 'Gus', connected: true });
    expect(w.room!.myPin).toMatch(/^\d{4}$/);
    expect(w.room!.watchers).toEqual([]);

    // Between rounds: a computer seat.
    const h2 = await boot();
    const [x, y] = await room(h2, ['Ana', 'Ben']);
    const code2 = x.room!.code;
    x.send({ t: 'config', config: { players: 3, fillBots: true } });
    x.send({ t: 'start' });
    await y.waitFor(() => y.game);
    const v = await watcher(h2, code2, 'Vi');
    expect(v.room!.freeSeats).toBe(0);
    const mover = await until(() => active([x, y]), 8000, 'a human on turn');
    const rig = rigGoingOut(h2, code2);
    mover.send({ t: 'endTurn', turn: mover.game!.turn, working: { table: rig.table, rack: [], pos: [{ r: 0, c: 0 }] } });
    await v.waitFor(() => v.game!.phase === 'finished' && v.room!.freeSeats === 1, 5000, 'round over');
    // The spectator sees the results (every rack is revealed to everyone then).
    expect(v.game!.result).not.toBeNull();
    v.send({ t: 'sit' });
    await v.waitFor(() => v.seat === 2 && v.room!.you === 2);
    expect(v.room!.seats[2]).toMatchObject({ kind: 'human', name: 'Vi' });
    x.send({ t: 'nextRound' });
    await v.waitFor(() => v.room!.round === 2 && v.game!.phase === 'playing');
    expect(v.game!.mySeat).toBe(2);
    expect(v.game!.myRack.length).toBe(14);
    expect(v.game!.players[2]).toMatchObject({ name: 'Vi', isBot: false });
  });

  it('spectators survive a host restart: saved with the room, back by token', () => {
    const opts = { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 };
    const r = new Room('ABCDE', opts);
    const a: Conn = { send: () => {} };
    const b: Conn = { send: () => {} };
    let joined: Extract<ServerMsg, { t: 'joined' }> | null = null;
    const w: Conn = { send: (m) => m.t === 'joined' && (joined = m) };
    r.join(a, 'Ana');
    r.join(b, 'Ben');
    r.handle(a, { t: 'config', config: { fillBots: false } });
    r.handle(a, { t: 'start' });
    r.watch(w, 'Wes');
    const token = joined!.token;
    const snap = JSON.parse(JSON.stringify(r.snapshot())) as RoomSnapshot;
    expect(snap.watchers).toEqual([{ id: 1, name: 'Wes', token }]);
    const back = Room.restore(snap, opts);
    const sent: ServerMsg[] = [];
    back.join({ send: (m) => sent.push(m) }, 'x', token);
    expect(sent[0]).toMatchObject({ t: 'joined', seat: -1, token });
    const view = sent.find((m): m is Extract<ServerMsg, { t: 'room' }> => m.t === 'room')!.room;
    expect(view.you).toBe(-1);
    expect(view.game!.myRack).toEqual([]);
    expect(view.watchers).toEqual([{ id: 1, name: 'Wes', me: true }]);
    r.dispose();
    back.dispose();
  });
});

describe('emotes', () => {
  it('only the fixed set, rate limited per person, to players and spectators', async () => {
    const h = await boot();
    const [a, b] = await room(h, ['Ana', 'Ben']);
    const w = await watcher(h, a.room!.code, 'Wes');
    for (const id of ['👍', 'free text!', '<b>x</b>', '', 'NICE']) {
      a.send({ t: 'react', id });
      expect((await a.nextError()).code, id).toBe('bad');
    }
    a.send({ t: 'react', id: 'nice' });
    const got = await b.waitFor(() => b.msgs.find((m): m is Extract<ServerMsg, { t: 'react' }> => m.t === 'react'));
    expect(got).toMatchObject({ seat: 0, id: 'nice' });
    await w.waitFor(() => w.msgs.some((m) => m.t === 'react' && m.id === 'nice'));
    // A small burst, then "slow down".
    for (let i = 1; i < REACT_BURST; i++) a.send({ t: 'react', id: REACTIONS[i] });
    await b.waitFor(() => b.msgs.filter((m) => m.t === 'react').length === REACT_BURST);
    a.send({ t: 'react', id: 'gg' });
    expect((await a.nextError()).code).toBe('rate-react');
    // Ben's budget is his own.
    b.send({ t: 'react', id: 'thanks' });
    await a.waitFor(() => a.msgs.some((m) => m.t === 'react' && m.id === 'thanks' && m.seat === 1));
    // A spectator's emote reaches everyone as a spectator emote.
    w.send({ t: 'react', id: 'wow' });
    const ww = await a.waitFor(() => a.msgs.find((m): m is Extract<ServerMsg, { t: 'watchReact' }> => m.t === 'watchReact'));
    expect(ww).toMatchObject({ name: 'Wes', id: 'wow', watcher: w.room!.watchers!.find((x) => x.me)!.id });
    for (let i = 1; i < REACT_BURST; i++) w.send({ t: 'react', id: 'wow' });
    await a.waitFor(() => a.msgs.filter((m) => m.t === 'watchReact').length === REACT_BURST);
    w.send({ t: 'react', id: 'wow' });
    expect((await w.nextError()).code).toBe('rate-react');
  });

  it('the host turns emotes off for the room, or for spectators only', async () => {
    const h = await boot();
    const [a, b] = await room(h, ['Ana', 'Ben']);
    const w = await watcher(h, a.room!.code, 'Wes');
    a.send({ t: 'config', config: { spectatorEmotes: false } });
    await w.waitFor(() => w.room!.config.spectatorEmotes === false);
    w.send({ t: 'react', id: 'nice' });
    expect((await w.nextError()).code).toBe('emotes-off');
    b.send({ t: 'react', id: 'nice' });
    await a.waitFor(() => a.msgs.some((m) => m.t === 'react'));
    b.send({ t: 'config', config: { emotes: false } });
    expect((await b.nextError()).code).toBe('host');
    a.send({ t: 'config', config: { emotes: false } });
    await b.waitFor(() => b.room!.config.emotes === false);
    b.send({ t: 'react', id: 'gg' });
    expect((await b.nextError()).code).toBe('emotes-off');
    expect(w.msgs.filter((m) => m.t === 'watchReact')).toEqual([]);
  });
});
