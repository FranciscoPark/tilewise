import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { PongMsg, ServerMsg } from '../../src/net/protocol.ts';
import { type Host, startHost } from '../app.ts';
import { type Conn, DEFAULT_ROOM_OPTIONS, Room, type RoomOptions, type RoomSnapshot } from '../room.ts';

/* Dropped connections: resume by token, newest connection wins, the away grace period, restart restore, keep-alive. */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A test connection that records what the room sends it. */
function conn(): Conn & { msgs: ServerMsg[]; token: () => string; errors: () => string[] } {
  const msgs: ServerMsg[] = [];
  return {
    msgs,
    send: (m) => msgs.push(m),
    token: () => [...msgs].reverse().find((m): m is Extract<ServerMsg, { t: 'joined' }> => m.t === 'joined')!.token,
    errors: () => msgs.flatMap((m) => (m.t === 'error' && m.code ? [m.code] : [])),
  };
}

const rooms: Room[] = [];
let hosts: Host[] = [];
afterEach(async () => {
  for (const r of rooms.splice(0)) r.dispose();
  for (const h of hosts) await h.close();
  hosts = [];
});

/** Ana (seat 0, host) and Ben (seat 1) start a 2-player game without computer players. */
function twoPlayers(opts: Partial<RoomOptions> = {}, timer = 0) {
  const r = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9, ...opts });
  rooms.push(r);
  const a = conn();
  const b = conn();
  r.join(a, 'Ana');
  r.join(b, 'Ben');
  r.handle(a, { t: 'config', config: { fillBots: false, players: 2, timer } });
  r.handle(a, { t: 'start' });
  const s = r.state!;
  const cs = [a, b];
  return { r, a, b, mover: cs[s.current], other: cs[1 - s.current], moverSeat: s.current };
}

/** Stage one rack tile alone on the table (a legal 'working' update that is not committed). */
function stage(r: Room, c: Conn) {
  const s = r.state!;
  const rack = s.players[s.current].rack;
  const tile = rack[0];
  r.handle(c, { t: 'working', turn: s.turn, working: { table: [tile].map((x) => [x]), rack: rack.slice(1), pos: [{ r: 0, c: 0 }] } });
  return tile;
}

describe('resume by token', () => {
  it('a returning player gets the same seat, the same rack and the move they had staged', () => {
    const { r, mover, other, moverSeat } = twoPlayers();
    const rack = [...r.state!.players[moverSeat].rack].sort();
    const tile = stage(r, mover);
    r.disconnect(mover);
    expect(r.view(1 - moverSeat).seats[moverSeat].connected).toBe(false);

    const back = conn();
    r.join(back, 'anything', mover.token());
    const joined = back.msgs.find((m) => m.t === 'joined');
    expect(joined).toMatchObject({ seat: moverSeat });
    const view = r.view(moverSeat);
    expect(view.seats[moverSeat].connected).toBe(true);
    expect([...view.game!.myRack].sort()).toEqual(rack); // committed rack, unchanged
    expect(view.game!.liveTable).toEqual([[tile]]); // the staged move survived
    expect(r.view(1 - moverSeat).game!.liveTable).toEqual([[tile]]); // and the others see the same table
    expect(other.errors()).toEqual([]);
  });
});

describe('the same seat from two places', () => {
  it('the newest connection takes the seat; the older one is told and its late close changes nothing', () => {
    const { r, a, b } = twoPlayers();
    const second = conn();
    r.join(second, 'Ben', b.token());
    expect(b.errors()).toEqual(['replaced']);
    expect(r.view(0).seats[1].connected).toBe(true);
    // The old socket closes afterwards: the seat stays online with the new connection.
    r.disconnect(b);
    expect(r.view(0).seats[1].connected).toBe(true);
    // And the old connection cannot act for the seat any more.
    const turn = r.state!.turn;
    const current = r.state!.current;
    if (current === 1) r.handle(b, { t: 'draw', turn });
    expect(r.state!.turn).toBe(turn);
    // The new one can.
    if (current === 1) {
      r.handle(second, { t: 'draw', turn });
      expect(r.state!.turn).toBe(turn + 1);
    }
    expect(a.errors()).toEqual([]);
  });
});

describe('away grace period', () => {
  // awayTimeoutSec 20 at timeScale 0.005: an away player's turn passes after 100 ms.
  const fast = { timeScale: 0.005, awayTimeoutSec: 20 };

  it('a short blip on your turn costs nothing', async () => {
    const { r, mover } = twoPlayers(fast);
    const turn = r.state!.turn;
    r.disconnect(mover);
    await sleep(40);
    r.join(conn(), 'x', mover.token());
    await sleep(200);
    expect(r.state!.turn).toBe(turn);
    expect(r.state!.log.some((e) => e.kind === 'timeout')).toBe(false);
    expect(r.view(0).turnMsLeft).toBeNull(); // no timer, and nobody is away
  });

  it('a player who stays away while others wait has the turn passed (drawing a tile), as the timer would', async () => {
    const { r, mover, other, moverSeat } = twoPlayers(fast);
    const turn = r.state!.turn;
    const before = r.state!.players[moverSeat].rack.length;
    stage(r, mover);
    r.disconnect(mover);
    // The waiting player sees the countdown.
    const left = r.view(1 - moverSeat).turnMsLeft!;
    expect(left).toBeGreaterThan(50);
    expect(left).toBeLessThanOrEqual(100);
    await sleep(180);
    expect(r.state!.turn).toBe(turn + 1);
    expect(r.state!.log.at(-1)).toMatchObject({ seat: moverSeat, kind: 'timeout' });
    // The staged tile went back and one was drawn: no tile lost or duplicated.
    expect(r.state!.players[moverSeat].rack.length).toBe(before + 1);
    expect(r.state!.table).toEqual([]);
    expect(other.errors()).toEqual([]);
  });

  it('nobody connected: nobody is waiting, so no turn is passed; the grace starts when someone returns', async () => {
    const { r, a, b, mover, moverSeat } = twoPlayers(fast);
    const turn = r.state!.turn;
    r.disconnect(a);
    r.disconnect(b);
    await sleep(250);
    expect(r.state!.turn).toBe(turn);
    // The other player comes back: the away player gets the full grace from now, not a turn passed at once.
    const otherConn = mover === a ? b : a;
    r.join(conn(), 'x', otherConn.token());
    await sleep(30);
    expect(r.state!.turn).toBe(turn);
    expect(r.view(1 - moverSeat).turnMsLeft!).toBeGreaterThan(30);
    await sleep(150);
    expect(r.state!.turn).toBe(turn + 1);
    expect(r.state!.log.at(-1)).toMatchObject({ seat: moverSeat, kind: 'timeout' });
  });

  it('with a turn timer, the sooner of the timer and the away grace applies', async () => {
    // Timer 30 s -> 150 ms; away grace 100 ms.
    const { r, mover, moverSeat } = twoPlayers(fast, 30);
    r.disconnect(mover);
    expect(r.view(1 - moverSeat).turnMsLeft!).toBeLessThanOrEqual(100);
    r.join(conn(), 'x', mover.token());
    // Back in time: only the turn timer is left.
    expect(r.view(moverSeat).turnMsLeft!).toBeGreaterThan(100);
  });
});

describe('restart restore', () => {
  it('a saved room comes back with the staged move, waits for its players, and resumes by token', async () => {
    const opts = { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9, timeScale: 0.005, awayTimeoutSec: 20 };
    const { r, mover, other, moverSeat } = twoPlayers(opts);
    const tile = stage(r, mover);
    const snap = JSON.parse(JSON.stringify(r.snapshot())) as RoomSnapshot;
    const back = Room.restore(snap, opts);
    rooms.push(back);
    expect(back.state!.working.table).toEqual([[tile]]);
    // Nobody is connected after the restart: the away grace does not run yet.
    expect(back.view(0).turnMsLeft).toBeNull();
    await sleep(150);
    expect(back.state!.turn).toBe(snap.state!.turn);
    // The waiting player returns first, then the player on turn, before the grace runs out.
    const o = conn();
    back.join(o, 'x', other.token());
    expect(o.msgs.find((m) => m.t === 'joined')).toMatchObject({ seat: 1 - moverSeat });
    expect(back.view(1 - moverSeat).turnMsLeft!).toBeGreaterThan(50);
    const m = conn();
    back.join(m, 'x', mover.token());
    expect(back.view(moverSeat).game!.liveTable).toEqual([[tile]]);
    expect(back.view(moverSeat).turnMsLeft).toBeNull();
    await sleep(150);
    expect(back.state!.turn).toBe(snap.state!.turn);
  });
});

describe('keep-alive', () => {
  it('answers a ping with a pong, outside any room', async () => {
    const h = await startHost({ port: 0, host: '127.0.0.1', distDir: '/nonexistent' });
    hosts.push(h);
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}/ws`);
    const got: (ServerMsg | PongMsg)[] = [];
    ws.on('message', (d) => got.push(JSON.parse(d.toString())));
    await new Promise((res) => ws.once('open', res));
    ws.send(JSON.stringify({ t: 'ping', n: 7 }));
    for (let i = 0; i < 50 && !got.length; i++) await sleep(10);
    expect(got).toEqual([{ t: 'pong', n: 7 }]);
    ws.close();
  });
});
