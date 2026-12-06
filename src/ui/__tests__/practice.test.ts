import { describe, expect, it } from 'vitest';
import { type GameState, type TileId, arrangeTable, createGame, reducer } from '../../engine/index.ts';
import { publicView } from '../../net/protocol.ts';
import { applyToSketch, keepAction, keepIssue, resetSketch, sketchChanged, startSketch } from '../practice.ts';

/** Seat 0's turn in a 2-player game with a chosen rack and committed table. */
function staged(rack: TileId[], table: TileId[][], melded: boolean): GameState {
  const g = createGame({ seed: 'practice', turnTimeLimit: 0, players: [{ name: 'You', isBot: false }, { name: 'Bot', isBot: true }] });
  const used = new Set([...rack, ...table.flat()]);
  const rest = [...g.pool, ...g.players.flatMap((p) => p.rack)].filter((t) => !used.has(t));
  const l = arrangeTable(table, { table: [], pos: [] });
  const players = g.players.map((p, i) => ({ ...p, rack: i === 0 ? [...rack] : rest.slice(0, 14), hasMelded: i === 0 ? melded : true }));
  return { ...g, players, pool: rest.slice(14), current: 0, table: l.table, tablePos: l.pos, working: { table: l.table.map((s) => [...s]), rack: [...rack], pos: l.pos.map((p) => ({ ...p })) }, undo: undefined };
}

const RUN: TileId[] = ['amber.1.1', 'amber.2.1', 'amber.3.1'];
const RACK: TileId[] = ['teal.10.1', 'teal.11.1', 'teal.12.1', 'amber.4.1', 'coral.5.1'];

describe('practice mode: a private sketch of your turn', () => {
  it('starts as an exact copy of the real turn and never shares arrays with it', () => {
    const st = staged(RACK, [RUN], true);
    const s = startSketch(st.working);
    expect(s.working).toEqual(st.working);
    s.working.rack.pop();
    s.working.table[0].pop();
    expect(st.working.rack).toEqual(RACK);
    expect(st.working.table[0]).toEqual(RUN);
  });

  it('edits change the sketch only; Reset returns exactly the real state', () => {
    const st = staged(RACK, [RUN], true);
    const view = publicView(st, 0);
    let s = startSketch(st.working);
    s = applyToSketch(view, s, { type: 'move', tile: 'teal.10.1', to: { zone: 'cell', r: 3, c: 4 } }).sketch;
    s = applyToSketch(view, s, { type: 'moveSet', set: 0, to: { r: 4, c: 10 } }).sketch;
    expect(sketchChanged(s)).toBe(true);
    expect(s.working.rack).not.toContain('teal.10.1');
    expect(st.working.rack).toContain('teal.10.1');
    const r = resetSketch(s);
    expect(r.working).toEqual(st.working);
    expect(r.undo).toBeUndefined();
    expect(sketchChanged(r)).toBe(false);
  });

  it('has its own step undo', () => {
    const st = staged(RACK, [RUN], true);
    const view = publicView(st, 0);
    let s = applyToSketch(view, startSketch(st.working), { type: 'move', tile: 'coral.5.1', to: { zone: 'cell', r: 3, c: 4 } }).sketch;
    s = applyToSketch(view, s, { type: 'undoStep' }).sketch;
    expect(s.working).toEqual(st.working);
  });

  it('a refused move leaves the sketch as it was and says why', () => {
    const st = staged(RACK, [RUN], true);
    const view = publicView(st, 0);
    const s = startSketch(st.working);
    const r = applyToSketch(view, s, { type: 'move', tile: 'amber.1.1', to: { zone: 'rack' } });
    expect(r.sketch).toBe(s);
    expect(r.error?.code).toBe('not-your-tiles');
  });

  it('End turn and Draw do nothing to the sketch', () => {
    const st = staged(RACK, [RUN], true);
    const view = publicView(st, 0);
    const s = startSketch(st.working);
    expect(applyToSketch(view, s, { type: 'endTurn' }).sketch).toBe(s);
    expect(applyToSketch(view, s, { type: 'draw' }).sketch).toBe(s);
  });

  it('before the opening meld you may still try table ideas, but cannot keep them', () => {
    const st = staged(RACK, [RUN], false);
    const view = publicView(st, 0);
    const s = applyToSketch(view, startSketch(st.working), { type: 'move', tile: 'amber.4.1', to: { zone: 'set', set: 0 } });
    expect(s.error).toBeNull();
    expect(keepIssue(view, s.sketch)?.code).toBe('touch-before-meld');
    // The engine refuses the same arrangement on its own.
    const kept = reducer(st, keepAction(s.sketch));
    expect(kept.errorCode).toBe('touch-before-meld');
    expect(kept.working).toEqual(st.working);
  });

  it('Keep this: a sketch reachable with ordinary moves becomes the real turn so far, as one undoable step', () => {
    const st = staged(RACK, [RUN], false);
    const view = publicView(st, 0);
    let s = startSketch(st.working);
    for (const [k, id] of (['teal.10.1', 'teal.11.1', 'teal.12.1'] as const).entries()) s = applyToSketch(view, s, { type: 'move', tile: id, to: { zone: 'cell', r: 3, c: 2 + k } }).sketch;
    // The opening meld may still be short (10+11+12 is 33 here, but any valid set would do): the turn is not over.
    expect(keepIssue(view, s)).toBeNull();
    const kept = reducer(st, keepAction(s));
    expect(kept.error).toBeNull();
    expect(kept.working).toEqual(s.working);
    expect(reducer(kept, { type: 'undoStep' }).working).toEqual(st.working);
  });

  it('Keep this refuses a sketch whose tiles do not match the turn', () => {
    const st = staged(RACK, [RUN], true);
    const view = publicView(st, 0);
    const s = startSketch(st.working);
    const forged = { ...s, working: { ...s.working, rack: [...s.working.rack, 'plum.9.1'] } };
    expect(keepIssue(view, forged)?.code).toBe('tiles-mismatch');
    expect(reducer(st, keepAction(forged)).errorCode).toBe('tiles-mismatch');
  });

  it('Keep this waits for a legal turn so far: a lone tile or a broken set keeps it unavailable, with the reason', () => {
    const st = staged(RACK, [RUN], true);
    const view = publicView(st, 0);
    let s = applyToSketch(view, startSketch(st.working), { type: 'move', tile: 'coral.5.1', to: { zone: 'cell', r: 5, c: 2 } }).sketch;
    expect(keepIssue(view, s)).toMatchObject({ code: 'invalid-set', params: { count: 1 } });
    s = applyToSketch(view, s, { type: 'move', tile: 'teal.10.1', to: { zone: 'cell', r: 7, c: 2 } }).sketch;
    expect(keepIssue(view, s)).toMatchObject({ code: 'invalid-set', params: { count: 2 } });
    // The engine on its own still takes an unfinished arrangement (the real turn may pass through one); the gate is Keep's.
    expect(reducer(st, keepAction(s)).error).toBeNull();
    // Mend it: the lone tiles go back, a valid run goes down, and Keep is available.
    s = applyToSketch(view, s, { type: 'undoStep' }).sketch;
    s = applyToSketch(view, s, { type: 'undoStep' }).sketch;
    s = applyToSketch(view, s, { type: 'move', tile: 'amber.4.1', to: { zone: 'set', set: 0 } }).sketch;
    expect(sketchChanged(s)).toBe(true);
    expect(keepIssue(view, s)).toBeNull();
  });
});
