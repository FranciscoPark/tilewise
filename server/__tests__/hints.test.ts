import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { type GameState, type TileId, ONLINE_HINTS, arrangeTable } from '../../src/engine/index.ts';
import type { ClientMsg, RoomView, ServerMsg } from '../../src/net/protocol.ts';
import { type Host, type HostOptions, startHost } from '../app.ts';

/* Online hints (2 per player per round, counted on the server) and the post-game review. */

class Client {
  ws!: WebSocket;
  msgs: ServerMsg[] = [];
  room: RoomView | null = null;
  seat = -1;
  token = '';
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
  /** The next message of a kind after now. */
  next<K extends ServerMsg['t']>(t: K): Promise<Extract<ServerMsg, { t: K }>> {
    const from = this.msgs.length;
    return this.waitFor(() => this.msgs.slice(from).find((m): m is Extract<ServerMsg, { t: K }> => m.t === t), 3000, t);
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
async function startTwo(h: Host): Promise<Client[]> {
  const a = await client(h);
  a.send({ t: 'create', name: 'Ana' });
  await a.waitFor(() => a.room, 3000, 'room');
  const b = await client(h);
  b.send({ t: 'join', room: a.room!.code, name: 'Ben' });
  await b.waitFor(() => b.room, 3000, 'join');
  a.send({ t: 'config', config: { fillBots: false } });
  await b.waitFor(() => b.room!.startingPlayers === 2);
  a.send({ t: 'start' });
  await Promise.all([a, b].map((x) => x.waitFor(() => x.game)));
  return [a, b];
}
const myTurn = (c: Client) => c.game?.phase === 'playing' && c.game.current === c.game.mySeat;

/** The player on turn draws; returns once every client has seen the next turn. */
async function draw(all: Client[]) {
  const mover = all.find(myTurn)!;
  const turn = mover.game!.turn;
  mover.send({ t: 'draw', turn });
  await Promise.all(all.map((x) => x.waitFor(() => x.game!.turn > turn)));
}

/** Pass the turn back to `c` (everyone else draws). */
async function untilTurn(c: Client, all: Client[]) {
  while (!myTurn(c)) await draw(all);
}

/** Ask for a hint and wait for the room view that answers it. */
async function askHint(c: Client) {
  const turn = c.game!.turn;
  c.send({ t: 'hint', turn });
  await c.waitFor(() => c.room!.hints.hint && c.game!.turn === turn, 3000, 'hint');
  return c.room!.hints;
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const h of hosts) await h.close();
  hosts = [];
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('online hints', () => {
  it('each player gets 2 per round; a 3rd is refused; asking again on the same turn is free', async () => {
    const h = await boot();
    const [a, b] = await startTwo(h);
    expect(ONLINE_HINTS).toBe(2);
    expect(a.room!.hints).toEqual({ left: ONLINE_HINTS, hint: null });
    for (let i = 1; i <= ONLINE_HINTS; i++) {
      await untilTurn(a, [a, b]);
      const first = await askHint(a);
      expect(first.left).toBe(ONLINE_HINTS - i);
      // Same turn again: same hint, nothing charged.
      a.send({ t: 'hint', turn: a.game!.turn });
      await a.next('room');
      expect(a.room!.hints).toEqual(first);
      // The other player's count is untouched.
      expect(b.room!.hints.left).toBe(ONLINE_HINTS);
      await draw([a, b]);
      // The hint is only shown on the turn it was asked for.
      expect(a.room!.hints.hint).toBeNull();
    }
    await untilTurn(a, [a, b]);
    a.send({ t: 'hint', turn: a.game!.turn });
    expect((await a.next('error')).code).toBe('no-hints');
    expect(a.room!.hints).toEqual({ left: 0, hint: null });
    // Ben still has all of his.
    await untilTurn(b, [a, b]);
    expect((await askHint(b)).left).toBe(ONLINE_HINTS - 1);
  });

  it('only on your own turn', async () => {
    const h = await boot();
    const [a, b] = await startTwo(h);
    const waiting = myTurn(a) ? b : a;
    waiting.send({ t: 'hint', turn: waiting.game!.turn });
    expect((await waiting.next('error')).code).toBe('turn');
    expect(waiting.room!.hints.left).toBe(ONLINE_HINTS);
  });

  it('a hint only uses tiles from your own rack and the table', async () => {
    const h = await boot();
    const [a, b] = await startTwo(h);
    for (let k = 0; k < 6; k++) {
      const c = [a, b].find(myTurn)!;
      if (c.room!.hints.left === 0) break;
      const { hint } = await askHint(c);
      if (hint!.kind === 'play') {
        const visible = new Set([...c.game!.myRack, ...c.game!.table.flat()]);
        expect(hint!.move.sets.flat().every((x) => visible.has(x))).toBe(true);
        expect(hint!.move.tiles.every((x) => c.game!.myRack.includes(x))).toBe(true);
      } else expect(hint!.kind).toBe('draw');
      await draw([a, b]);
    }
  });

  it('the count survives a reconnect and a host restart, and the 3rd is still refused; a room saved with more used than the limit loads with none left', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'tilewise-hints-'));
    dirs.push(dataDir);
    const h1 = await boot({ dataDir, saveDebounceMs: 5 });
    const [a, b] = await startTwo(h1);
    const code = a.room!.code;
    await untilTurn(a, [a, b]);
    expect((await askHint(a)).left).toBe(1);
    await draw([a, b]);
    await untilTurn(a, [a, b]);
    const shown = await askHint(a);
    expect(shown.left).toBe(0);

    // Reconnect (a page reload): same count, and the hint for this turn is shown again.
    a.close();
    const a2 = await client(h1);
    a2.send({ t: 'join', room: code, name: 'Ana', token: a.token });
    await a2.waitFor(() => a2.game);
    expect(a2.room!.hints).toEqual(shown);
    await draw([a2, b]);

    // Host restart: the ledger is saved with the room.
    await new Promise((r) => setTimeout(r, 50));
    const port = h1.port;
    await h1.close();
    hosts = hosts.filter((x) => x !== h1);
    // As if saved when the limit was 3: Ana had used all 3, which is more than the limit now.
    const file = join(dataDir, 'rooms', `${code}.json`);
    const saved = JSON.parse(readFileSync(existsSync(file) ? file : join(dataDir, `${code}.json`), 'utf8'));
    saved.hints.used[a.seat] = 3;
    writeFileSync(existsSync(file) ? file : join(dataDir, `${code}.json`), JSON.stringify(saved));
    const h2 = await boot({ dataDir, port, saveDebounceMs: 5 });
    const a3 = await client(h2);
    const b3 = await client(h2);
    a3.send({ t: 'join', room: code, name: 'Ana', token: a.token });
    b3.send({ t: 'join', room: code, name: 'Ben', token: b.token });
    await a3.waitFor(() => a3.game);
    await b3.waitFor(() => b3.game);
    expect(a3.room!.hints.left).toBe(0);
    expect(b3.room!.hints.left).toBe(ONLINE_HINTS);
    await untilTurn(a3, [a3, b3]);
    a3.send({ t: 'hint', turn: a3.game!.turn });
    expect((await a3.next('error')).code).toBe('no-hints');
  });

  it('a new round gives everyone 2 again', async () => {
    const h = await boot();
    const [a, b] = await startTwo(h);
    const c = [a, b].find(myTurn)!;
    await askHint(c);
    // Finish the round on the server: the current player goes out.
    const r = h.rooms.get(a.room!.code)!;
    rig(r);
    const tile = 'teal.4.1';
    c.send({ t: 'endTurn', turn: c.game!.turn, working: { table: [['teal.1.1', 'teal.2.1', 'teal.3.1', tile]], rack: [], pos: [{ r: 0, c: 0 }] } });
    await a.waitFor(() => a.game!.phase === 'finished');
    a.send({ t: 'nextRound' });
    await c.waitFor(() => c.room!.round === 2);
    expect(c.room!.hints.left).toBe(ONLINE_HINTS);
  });
});

/** Put the current player one tile from going out (server-side state edit). */
function rig(r: NonNullable<ReturnType<Host['rooms']['get']>>) {
  const s = r.state!;
  const set: TileId[] = ['teal.1.1', 'teal.2.1', 'teal.3.1'];
  const tile = 'teal.4.1';
  const others = s.players.map((p) => p.rack.filter((x) => ![...set, tile].includes(x)));
  const players = s.players.map((p, i) => ({ ...p, rack: i === s.current ? [tile] : others[i], hasMelded: true }));
  const l = arrangeTable([set], { table: [], pos: [] });
  r.state = { ...s, players, table: l.table, tablePos: l.pos, working: { table: l.table.map((x) => [...x]), rack: [tile], pos: l.pos.map((p) => ({ ...p })) } } as GameState;
}

describe('online review', () => {
  it('only once the round is over, and only with your own racks', async () => {
    const h = await boot();
    const [a, b] = await startTwo(h);
    a.send({ t: 'review' });
    expect((await a.next('error')).code).toBe('not-over');
    // A few turns, then the round ends.
    for (let k = 0; k < 4; k++) await draw([a, b]);
    const c = [a, b].find(myTurn)!;
    rig(h.rooms.get(a.room!.code)!);
    c.send({ t: 'endTurn', turn: c.game!.turn, working: { table: [['teal.1.1', 'teal.2.1', 'teal.3.1', 'teal.4.1']], rack: [], pos: [{ r: 0, c: 0 }] } });
    await a.waitFor(() => a.game!.phase === 'finished');
    await b.waitFor(() => b.game!.phase === 'finished');
    for (const me of [a, b]) {
      me.send({ t: 'review' });
      const { review } = await me.next('review');
      expect(review.seat).toBe(me.seat);
      expect(review.steps.length).toBe(5);
      for (const step of review.steps) expect(!!step.rack).toBe(step.seat === me.seat);
      // Nothing about the other player's racks or the pool is in the message.
      const other = [a, b].find((x) => x !== me)!;
      const theirFirstRack = h.rooms.get(a.room!.code)!.state!.turns!.find((t) => t.seat === other.seat)!.rack;
      const text = JSON.stringify(review);
      expect(theirFirstRack.filter((x) => !text.includes(`"${x}"`)).length).toBeGreaterThan(0);
      expect(text).not.toContain('"pool"');
    }
    // Room views never carry the turn records.
    expect(JSON.stringify(a.room)).not.toContain('"turns"');
  });

  it('a finished round can still be reviewed after a reconnect and a host restart', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'tilewise-review-'));
    dirs.push(dataDir);
    const h1 = await boot({ dataDir, saveDebounceMs: 5 });
    const [a, b] = await startTwo(h1);
    const code = a.room!.code;
    for (let k = 0; k < 3; k++) await draw([a, b]);
    const c = [a, b].find(myTurn)!;
    rig(h1.rooms.get(code)!);
    c.send({ t: 'endTurn', turn: c.game!.turn, working: { table: [['teal.1.1', 'teal.2.1', 'teal.3.1', 'teal.4.1']], rack: [], pos: [{ r: 0, c: 0 }] } });
    await a.waitFor(() => a.game!.phase === 'finished');
    a.send({ t: 'review' });
    const before = (await a.next('review')).review;

    // Reconnect: same review.
    a.close();
    const a2 = await client(h1);
    a2.send({ t: 'join', room: code, name: 'Ana', token: a.token });
    await a2.waitFor(() => a2.game);
    a2.send({ t: 'review' });
    expect((await a2.next('review')).review).toEqual(before);

    // Host restart: the turn records are saved with the room, so the review is the same.
    await new Promise((r) => setTimeout(r, 50));
    const port = h1.port;
    await h1.close();
    hosts = hosts.filter((x) => x !== h1);
    // As if saved when the limit was 3: Ana had used all 3, which is more than the limit now.
    const file = join(dataDir, 'rooms', `${code}.json`);
    const saved = JSON.parse(readFileSync(existsSync(file) ? file : join(dataDir, `${code}.json`), 'utf8'));
    saved.hints.used[a.seat] = 3;
    writeFileSync(existsSync(file) ? file : join(dataDir, `${code}.json`), JSON.stringify(saved));
    const h2 = await boot({ dataDir, port, saveDebounceMs: 5 });
    const a3 = await client(h2);
    a3.send({ t: 'join', room: code, name: 'Ana', token: a.token });
    await a3.waitFor(() => a3.game);
    expect(a3.game!.phase).toBe('finished');
    a3.send({ t: 'review' });
    expect((await a3.next('review')).review).toEqual(before);
  });
});
