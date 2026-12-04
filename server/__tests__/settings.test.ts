import { describe, expect, it } from 'vitest';
import type { ServerMsg } from '../../src/net/protocol.ts';
import { type Conn, DEFAULT_ROOM_OPTIONS, Room } from '../room.ts';

/* Batch D on the server: bot levels per seat, the 16-tile deal, the chess clock (server-authoritative). */

function conn(): Conn & { msgs: ServerMsg[] } {
  const msgs: ServerMsg[] = [];
  return { msgs, send: (m) => msgs.push(m) };
}
const lastRoom = (c: { msgs: ServerMsg[] }) => [...c.msgs].reverse().find((m): m is Extract<ServerMsg, { t: 'room' }> => m.t === 'room')!.room;
const waitUntil = async (pred: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('room settings', () => {
  it('validates bot levels, the deal option and the clock; only the host may change them', () => {
    const r = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 });
    const a = conn();
    const b = conn();
    r.join(a, 'Ana');
    r.join(b, 'Ben');
    r.handle(b, { t: 'config', config: { deal16: true } });
    expect(b.msgs.some((m) => m.t === 'error' && m.code === 'host')).toBe(true);
    r.handle(a, { t: 'config', config: { botLevels: ['easy', 'easy', 'hard', 'nonsense' as never, 'hard', 'easy'], deal16: true, clock: { bankSec: 300, incrementSec: 5 } } });
    let cfg = lastRoom(b).config;
    expect(cfg.botLevels).toEqual(['easy', 'easy', 'hard', 'easy', 'hard', 'easy']);
    expect(cfg.deal16).toBe(true);
    expect(cfg.clock).toEqual({ bankSec: 300, incrementSec: 5 });
    // Odd clock values are ignored; choosing a per-turn timer switches the clock off.
    r.handle(a, { t: 'config', config: { clock: { bankSec: 7, incrementSec: 5 } } });
    expect(lastRoom(b).config.clock).toEqual({ bankSec: 300, incrementSec: 5 });
    r.handle(a, { t: 'config', config: { timer: 45 } });
    cfg = lastRoom(b).config;
    expect(cfg.timer).toBe(45);
    expect(cfg.clock).toBeNull();
    r.handle(a, { t: 'config', config: { timer: 90 } });
    expect(lastRoom(b).config.timer).toBe(90);
    r.dispose();
  });

  it('deals 16 at 5-6 players with the option and gives bot seats their level', () => {
    const r = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 });
    const a = conn();
    r.join(a, 'Ana');
    r.handle(a, { t: 'config', config: { players: 5, fillBots: true, deal16: true, botLevels: ['easy', 'hard', 'easy', 'hard', 'easy', 'easy'] } });
    r.handle(a, { t: 'start' });
    expect(lastRoom(a).game!.myRack).toHaveLength(16);
    expect(r.state!.players.map((p) => p.level)).toEqual(['easy', 'hard', 'easy', 'hard', 'easy']);
    expect(lastRoom(a).game!.poolCount).toBe(160 - 5 * 16);
    r.dispose();
  });
});

describe('chess clock (server-authoritative)', () => {
  it('charges the mover, adds the increment, and an empty bank auto-draws', async () => {
    // timeScale 0.001: a 180 s bank lasts 180 ms of real time.
    const r = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9, timeScale: 0.001 });
    const a = conn();
    const b = conn();
    r.join(a, 'Ana');
    r.join(b, 'Ben');
    r.handle(a, { t: 'config', config: { fillBots: false, clock: { bankSec: 180, incrementSec: 10 } } });
    r.handle(a, { t: 'start' });
    const g = lastRoom(a).game!;
    expect(g.clock!.bankMs).toEqual([180000, 180000]);
    expect(g.turnTimeLimit).toBe(0);
    const mover = g.current;
    const c = mover === 0 ? a : b;
    // The mover draws at once: almost nothing comes off, the increment goes on.
    r.handle(c, { t: 'draw', turn: g.turn });
    const bank = lastRoom(a).game!.clock!.bankMs[mover];
    expect(bank).toBeGreaterThan(180000 + 10000 - 20000);
    expect(bank).toBeLessThanOrEqual(190000);
    // The other player does nothing: the bank runs out (~180 ms real) and the turn draws and passes.
    const other = 1 - mover;
    const rackBefore = r.state!.players[other].rack.length;
    await waitUntil(() => r.state!.current === mover, 3000);
    expect(r.state!.players[other].rack.length).toBe(rackBefore + 1);
    expect(r.state!.log[r.state!.log.length - 1]).toMatchObject({ seat: other, kind: 'timeout' });
    expect(r.state!.clock!.bankMs[other]).toBe(10000);
    // The clock is in every player's view, and the deadline follows the bank.
    expect(lastRoom(b).game!.clock!.bankMs[other]).toBe(10000);
    expect(lastRoom(a).turnMsLeft).not.toBeNull();
    r.dispose();
  });
});
