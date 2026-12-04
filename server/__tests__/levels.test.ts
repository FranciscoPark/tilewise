import { describe, expect, it } from 'vitest';
import { type Action, type GameState, INSTANT_THINK_CLOCK, botActions, reducer } from '../../src/engine/index.ts';
import type { ServerMsg } from '../../src/net/protocol.ts';
import { type Conn, DEFAULT_ROOM_OPTIONS, Room, type RoomSnapshot, SNAPSHOT_VERSION, migrateSnapshot } from '../room.ts';

/* Computer levels on the server: per-seat lobby levels, substitutes always Easy, think time, and the v1 -> v2 migration. */

function conn(): Conn & { msgs: ServerMsg[] } {
  const msgs: ServerMsg[] = [];
  return { msgs, send: (m) => msgs.push(m) };
}
const lastRoom = (c: { msgs: ServerMsg[] }) => [...c.msgs].reverse().find((m): m is Extract<ServerMsg, { t: 'room' }> => m.t === 'room')!.room;
const waitUntil = async (pred: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
};
/** What the computer would do on this turn at a level, from the committed position. */
const expected = (s: GameState, level: 'easy' | 'hard') => {
  const clean = reducer(s, { type: 'undoTurn' });
  return botActions(clean, level).reduce((x: GameState, a: Action) => reducer(x, a), clean);
};

describe('computer levels in rooms', () => {
  it('the host can pick any of the four levels per seat; the default is Easy', () => {
    const r = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 });
    const a = conn();
    r.join(a, 'Ana');
    expect(lastRoom(a).config.botLevels.every((l) => l === 'easy')).toBe(true);
    r.handle(a, { t: 'config', config: { players: 5, botLevels: ['easy', 'beginner', 'easy', 'normal', 'hard', 'expert' as never] } });
    expect(lastRoom(a).config.botLevels).toEqual(['easy', 'beginner', 'easy', 'normal', 'hard', 'easy']);
    r.handle(a, { t: 'start' });
    // Ana is human: her seat's level is the substitute level, whatever the lobby row says.
    expect(r.state!.players.map((p) => p.level)).toEqual(['easy', 'beginner', 'easy', 'normal', 'hard']);
    r.dispose();
  });

  it("a human seat handed to the computer mid-game plays at Easy, even when the lobby said Hard for that seat", async () => {
    const r = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9, seed: 'substitute' });
    const a = conn();
    const b = conn();
    r.join(a, 'Ana');
    r.join(b, 'Ben');
    r.handle(a, { t: 'config', config: { fillBots: false, botLevels: ['hard', 'hard', 'hard', 'hard', 'hard', 'hard'] } });
    r.handle(a, { t: 'start' });
    r.disconnect(b);
    // Play until it is Ben's turn with a position where Easy and Hard would move differently.
    let target: GameState | null = null;
    for (let i = 0; i < 80 && r.state!.phase === 'playing'; i++) {
      const s = r.state!;
      if (s.current === 1) {
        const easy = expected(s, 'easy');
        if (JSON.stringify(easy.table) !== JSON.stringify(expected(s, 'hard').table)) {
          target = s;
          break;
        }
        r.state = botActions(s, 'hard').reduce(reducer, s); // skip ahead (test-only)
        continue;
      }
      r.handle(a, { t: 'draw', turn: s.turn });
    }
    expect(target).not.toBeNull();
    // Hand Ben's seat to the computer; the move must be the Easy one. (A short fixed pause stands in for the think time.)
    (r as unknown as { opts: { botDelayMs: number } }).opts.botDelayMs = 5;
    r.handle(a, { t: 'botSeat', seat: 1, on: true });
    expect(lastRoom(a).seats[1].botControl).toBe(true);
    await waitUntil(() => r.state!.turn !== target!.turn);
    const want = expected(target!, 'easy');
    expect(r.state!.table).toEqual(want.table);
    expect(r.state!.players[1].rack).toEqual(want.players[1].rack);
    r.dispose();
  });

  it('computer seats pause before moving (think time), and an injected instant clock skips the pause', async () => {
    // Real think time: nothing happens for at least ~1 s.
    const slow = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, seed: 'think' });
    const a = conn();
    slow.join(a, 'Ana');
    slow.handle(a, { t: 'config', config: { players: 2, fillBots: true } });
    slow.handle(a, { t: 'start' });
    if (slow.state!.current === 0) slow.handle(a, { t: 'draw', turn: slow.state!.turn });
    const turn = slow.state!.turn;
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 700));
    expect(slow.state!.turn).toBe(turn);
    await waitUntil(() => slow.state!.turn !== turn, 4000);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
    slow.dispose();

    // Test clock: the computer moves straight away.
    const fast = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, seed: 'think', thinkClock: INSTANT_THINK_CLOCK });
    const b = conn();
    fast.join(b, 'Ana');
    fast.handle(b, { t: 'config', config: { players: 2, fillBots: true } });
    fast.handle(b, { t: 'start' });
    if (fast.state!.current === 0) fast.handle(b, { t: 'draw', turn: fast.state!.turn });
    const t1 = Date.now();
    const turn2 = fast.state!.turn;
    await waitUntil(() => fast.state!.turn !== turn2, 1000);
    expect(Date.now() - t1).toBeLessThan(500);
    fast.dispose();
  });

  it('the think time never runs past the turn timer', async () => {
    // A 30 s timer scaled down 100x = 300 ms per turn: the computer must move inside it, not time out.
    const r = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, seed: 'timer', timeScale: 0.01 });
    const a = conn();
    r.join(a, 'Ana');
    r.handle(a, { t: 'config', config: { players: 2, fillBots: true, timer: 30 } });
    r.handle(a, { t: 'start' });
    if (r.state!.current === 0) r.handle(a, { t: 'draw', turn: r.state!.turn });
    const turn = r.state!.turn;
    const t0 = Date.now();
    await waitUntil(() => r.state!.turn !== turn, 2000);
    expect(Date.now() - t0).toBeLessThan(300);
    expect(r.state!.log.at(-1)!.kind).not.toBe('timeout');
    r.dispose();
  });
});

describe('stored rooms from before the four levels (snapshot v1)', () => {
  const v1 = (): RoomSnapshot => {
    const r = new Room('ABCDE', { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 });
    const a = conn();
    r.join(a, 'Ana');
    r.handle(a, { t: 'config', config: { players: 3, fillBots: true } });
    r.handle(a, { t: 'start' });
    const snap = JSON.parse(JSON.stringify(r.snapshot())) as RoomSnapshot;
    r.dispose();
    // What an old server wrote: 'easy' meant the original bot.
    return {
      ...snap,
      v: 1,
      config: { ...snap.config, botLevels: ['easy', 'hard', 'easy', 'easy', 'easy', 'hard'] as never },
      state: { ...snap.state!, players: snap.state!.players.map((p, i) => ({ ...p, level: (['easy', 'hard', 'easy'] as const)[i] as never })) },
    };
  };

  it("maps the old 'easy' to 'normal' so a saved game keeps its strength", () => {
    const m = migrateSnapshot(v1());
    expect(m.v).toBe(SNAPSHOT_VERSION);
    expect(m.config.botLevels).toEqual(['normal', 'hard', 'normal', 'normal', 'normal', 'hard']);
    // Seat 0 is human (substitute level); the computer seats keep their old strength.
    expect(m.state!.players.map((p) => p.level)).toEqual(['easy', 'hard', 'normal']);
  });

  it('restores the room migrated and saves it as v2, so the mapping happens once', () => {
    const back = Room.restore(v1(), { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 });
    const again = back.snapshot();
    expect(again.v).toBe(SNAPSHOT_VERSION);
    expect(again.config.botLevels.slice(0, 3)).toEqual(['normal', 'hard', 'normal']);
    expect(again.state!.players.map((p) => p.level)).toEqual(['easy', 'hard', 'normal']);
    // A v2 snapshot is left alone: its 'easy' is the new Easy.
    const twice = Room.restore(JSON.parse(JSON.stringify(again)) as RoomSnapshot, { ...DEFAULT_ROOM_OPTIONS, botDelayMs: 1e9 });
    expect(twice.snapshot().state!.players.map((p) => p.level)).toEqual(['easy', 'hard', 'normal']);
    expect(migrateSnapshot(again)).toBe(again);
    back.dispose();
    twice.dispose();
  });
});
