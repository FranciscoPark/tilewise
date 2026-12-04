/*
 * The same table-arrangement property as src/engine/__tests__/arrangement.property.test.ts,
 * over the real server path: scripted WebSocket clients (5 humans + 1 computer
 * player) submit human-like layouts all over the grid; after every commit each
 * client must receive the same table, with exactly the submitted sets and,
 * with compaction on, only their spacing changed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { type TableLayout, analyzeSet, layoutIssue, placeWorking, planBotTurn } from '../../src/engine/index.ts';
import { expectSpacingOnly, humanLayout, rng, seqKeys } from '../../src/engine/__tests__/arrangeProps.ts';
import { type ClientMsg, type RoomView, type ServerMsg, localState } from '../../src/net/protocol.ts';
import { type Host, startHost } from '../app.ts';

class Client {
  ws!: WebSocket;
  room: RoomView | null = null;
  errors: string[] = [];
  private waiters: Array<() => void> = [];
  open(port: number): Promise<void> {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as ServerMsg;
      if (msg.t === 'room') this.room = msg.room;
      if (msg.t === 'error') this.errors.push(msg.message);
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
  waitFor<T>(pred: () => T | false | null | undefined, ms = 8000, what = 'condition'): Promise<T> {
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
  get game() {
    return this.room?.game ?? null;
  }
}

let host: Host | null = null;
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.ws.close();
  await host?.close();
  host = null;
});

async function sixSeatRoom(seed: string): Promise<Client[]> {
  host = await startHost({ port: 0, host: '127.0.0.1', distDir: '/nonexistent', botDelayMs: 1, seed });
  const cs: Client[] = [];
  for (let i = 0; i < 5; i++) {
    const c = new Client();
    await c.open(host.port);
    clients.push(c);
    if (i === 0) c.send({ t: 'create', name: 'P0' });
    else c.send({ t: 'join', room: cs[0].room!.code, name: `P${i}` });
    await c.waitFor(() => c.room, 3000, 'room');
    cs.push(c);
  }
  cs[0].send({ t: 'config', config: { players: 6, fillBots: true } });
  await cs[0].waitFor(() => cs[0].room!.startingPlayers === 6, 3000, 'config');
  cs[0].send({ t: 'start' });
  await Promise.all(cs.map((c) => c.waitFor(() => c.game, 3000, 'deal')));
  return cs;
}

const tableOf = (c: Client): TableLayout => ({ table: c.game!.table, pos: c.game!.tablePos });

describe('server path: commits never merge or reshape sets (5 humans + 1 computer player over WebSockets)', () => {
  for (const seed of ['ws-arrange-1', 'ws-arrange-2']) {
    it(`seed ${seed}`, async () => {
      const cs = await sixSeatRoom(seed);
      const rnd = rng(seed.length * 131 + seed.charCodeAt(seed.length - 1));
      let humanCommits = 0;
      let compacted = 0;
      for (let step = 0; step < 400 && cs[0].game!.phase === 'playing' && humanCommits < 60; step++) {
        const g = cs[0].game!;
        const turn = g.turn;
        const before = tableOf(cs[0]);
        const active = cs.find((c) => c.game!.current === c.game!.mySeat && c.game!.turn === turn);
        if (!active) {
          // A computer player's turn: wait for it, then check the table it left.
          const after = await cs[0].waitFor(() => (cs[0].game!.turn > turn || cs[0].game!.phase !== 'playing') && tableOf(cs[0]), 8000, 'bot turn');
          expect(layoutIssue(after.table, after.pos)).toBeNull();
          expect(after.table.flat().length).toBeGreaterThanOrEqual(before.table.flat().length);
          continue;
        }
        const view = active.game!;
        const plan = planBotTurn(localState(view));
        if (!plan) {
          active.send({ t: 'draw', turn });
        } else {
          const placed = placeWorking(plan, { table: view.table, pos: view.tablePos });
          const pos = humanLayout(placed.table, placed.pos, rnd);
          const working = { table: placed.table, rack: placed.rack, pos };
          expect(layoutIssue(working.table, working.pos)).toBeNull();
          const compact = rnd(6) !== 0;
          active.send({ t: 'endTurn', turn, working, compact });
          // Snapshot each client's table at the first broadcast after the commit (a computer player may move right after).
          const seen = await Promise.all(cs.map((c) => c.waitFor(() => (c.game!.turn > turn || c.game!.phase !== 'playing') && tableOf(c), 8000, 'commit')));
          expect(active.errors).toEqual([]);
          const submitted: TableLayout = { table: working.table.map((s) => analyzeSet(s, view.rules).ordered ?? s), pos };
          const after = seen[0];
          // Every client sees the identical committed table.
          for (const t of seen) expect(t).toEqual(after);
          expect(seqKeys(after.table)).toEqual(seqKeys(submitted.table));
          if (compact) {
            expectSpacingOnly(submitted, after, `${seed} turn ${turn}`);
            if (JSON.stringify(after.pos) !== JSON.stringify(submitted.pos)) compacted++;
          } else expect(after).toEqual(submitted);
          humanCommits++;
          continue;
        }
        await Promise.all(cs.map((c) => c.waitFor(() => c.game!.turn > turn || c.game!.phase !== 'playing', 8000, 'draw')));
      }
      expect(humanCommits).toBeGreaterThan(10);
      expect(compacted).toBeGreaterThan(3);
    }, 60000);
  }
});
