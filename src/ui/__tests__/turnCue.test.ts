import { describe, expect, it } from 'vitest';
import { type CueView, myTurnKey, nextCue } from '../turnCue.ts';

const view = (turn: number, current: number, mySeat = 0, phase: CueView['phase'] = 'playing'): CueView => ({ turn, current, mySeat, phase });

/** Feed a sequence of views through the trigger; return the turn numbers it fired for. */
function fired(views: CueView[], round = 1, last: string | null = null): number[] {
  const out: number[] = [];
  for (const v of views) {
    const r = nextCue(last, myTurnKey(v, round));
    if (r.fire) out.push(v.turn);
    last = r.last;
  }
  return out;
}

describe('"your turn" cue trigger', () => {
  it('fires once when the turn passes to me, including the first turn of the game', () => {
    expect(fired([view(1, 0)])).toEqual([1]);
    expect(fired([view(1, 1), view(2, 2), view(3, 0), view(3, 0), view(4, 1), view(5, 0)])).toEqual([3, 5]);
  });

  it('does not fire again on re-render, after Undo turn or after a rejected End turn (same turn number)', () => {
    // Undo / rejected End turn: the view changes (table, rack, error) but it is still turn 3 and still mine.
    expect(fired([view(3, 0), view(3, 0), view(3, 0), view(3, 0)])).toEqual([3]);
  });

  it('does not fire after a reconnect: the last cued key is restored from session storage', () => {
    const remembered = myTurnKey(view(7, 0), 1);
    expect(fired([view(7, 0)], 1, remembered)).toEqual([]);
    expect(fired([view(7, 0), view(8, 1), view(9, 0)], 1, remembered)).toEqual([9]);
  });

  it('a new round restarts turn numbers, and still cues', () => {
    let last = nextCue(null, myTurnKey(view(1, 0), 1)).last;
    expect(nextCue(last, myTurnKey(view(1, 0), 2)).fire).toBe(true);
    last = myTurnKey(view(1, 0), 2);
    expect(nextCue(last, myTurnKey(view(1, 0), 2)).fire).toBe(false);
  });

  it('never fires for other players, spectators or a finished round', () => {
    expect(fired([view(1, 1), view(2, 2)])).toEqual([]);
    expect(fired([view(4, 0, -1)])).toEqual([]);
    expect(fired([view(4, 0, 0, 'finished')])).toEqual([]);
  });
});
