import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../sound.ts', () => ({ play: vi.fn(() => true) }));

import { play } from '../sound.ts';
import { type SoundSnapshot, emitSoundCues, newlyValid, validSetKeys, yourTurnSound } from '../soundCues.ts';
import { STANDARD_RULES } from '../../engine/index.ts';

const base: SoundSnapshot = { turnKey: '0:3', remaining: 30, error: null, phase: 'playing', winner: null, mySeat: 0, edits: 0, workingKey: 'a' };
const snap = (o: Partial<SoundSnapshot> = {}): SoundSnapshot => ({ ...base, ...o });
const played = () => vi.mocked(play).mock.calls.map((c) => c[0]);

describe('sound cue wiring', () => {
  beforeEach(() => vi.mocked(play).mockClear());

  it('"your turn" goes straight to the audio module', () => {
    yourTurnSound();
    expect(played()).toEqual(['yourTurn']);
  });

  it('first render plays nothing (join, reconnect, reload into a finished round)', () => {
    emitSoundCues(null, snap({ phase: 'finished', winner: 0, error: 'x' }));
    expect(played()).toEqual([]);
  });

  it('tile placed: an own edit that changed the table', () => {
    emitSoundCues(snap(), snap({ edits: 1, workingKey: 'b' }));
    expect(played()).toEqual(['place']);
  });

  it('a refused move sounds "invalid", not "placed"', () => {
    emitSoundCues(snap(), snap({ edits: 1, error: 'Not your tile' }));
    expect(played()).toEqual(['invalid']);
  });

  it('table changes not made by the viewer (undo, server sync, other turns) are silent', () => {
    emitSoundCues(snap(), snap({ workingKey: 'b' }));
    emitSoundCues(snap({ turnKey: null }), snap({ turnKey: null, edits: 1, workingKey: 'b' }));
    expect(played()).toEqual([]);
  });

  it('End turn rejected: a new error text sounds once, the same toast staying up does not', () => {
    const e = snap({ error: 'A set is invalid' });
    emitSoundCues(snap(), e);
    emitSoundCues(e, snap({ error: 'A set is invalid' }));
    emitSoundCues(e, snap({ error: 'Play at least one tile' }));
    expect(played()).toEqual(['invalid', 'invalid']);
  });

  it('10 s warning: once, when my clock crosses 10 s', () => {
    emitSoundCues(snap({ remaining: 12 }), snap({ remaining: 11 }));
    emitSoundCues(snap({ remaining: 11 }), snap({ remaining: 10 }));
    emitSoundCues(snap({ remaining: 10 }), snap({ remaining: 9 }));
    expect(played()).toEqual(['warning']);
  });

  it('no warning on someone else\'s turn, at a new turn, or with no timer', () => {
    emitSoundCues(snap({ remaining: 30, turnKey: '0:2' }), snap({ remaining: 5 }));
    emitSoundCues(snap({ turnKey: null, remaining: null }), snap({ turnKey: null, remaining: null }));
    emitSoundCues(snap({ remaining: null }), snap({ remaining: null }));
    expect(played()).toEqual([]);
  });

  it('round end: win and lose variants, only on the transition, nothing for spectators', () => {
    emitSoundCues(snap(), snap({ turnKey: null, phase: 'finished', winner: 0 }));
    emitSoundCues(snap(), snap({ turnKey: null, phase: 'finished', winner: 2 }));
    emitSoundCues(snap({ phase: 'finished', winner: 2 }), snap({ phase: 'finished', winner: 2 }));
    emitSoundCues(snap({ mySeat: -1, turnKey: null }), snap({ mySeat: -1, turnKey: null, phase: 'finished', winner: 1 }));
    expect(played()).toEqual(['win', 'lose']);
  });
});

describe('landing cues: one per move', () => {
  beforeEach(() => vi.mocked(play).mockClear());

  it('a set becoming valid snaps instead of the plain click', () => {
    emitSoundCues(snap({ validSets: [] }), snap({ edits: 1, workingKey: 'b', validSets: ['k1'] }));
    expect(played()).toEqual(['snap']);
  });

  it('a set that was already valid (moved whole, or a tile added elsewhere) just clicks', () => {
    emitSoundCues(snap({ validSets: ['k1'] }), snap({ edits: 1, workingKey: 'b', validSets: ['k1'] }));
    expect(played()).toEqual(['place']);
  });

  it('the last tile leaving the rack gets its own cue, once', () => {
    emitSoundCues(snap({ rackLeft: 1, validSets: [] }), snap({ edits: 1, workingKey: 'b', rackLeft: 0, validSets: ['k1'] }));
    emitSoundCues(snap({ rackLeft: 0 }), snap({ edits: 2, workingKey: 'c', rackLeft: 0 }));
    expect(played()).toEqual(['lastTile', 'place']);
  });

  it('rearranging the rack clicks softly, at any time', () => {
    emitSoundCues(snap({ turnKey: null, rackMoves: 0 }), snap({ turnKey: null, rackMoves: 1 }));
    expect(played()).toEqual(['place']);
  });

  it('a refused move neither clicks nor snaps', () => {
    emitSoundCues(snap({ validSets: [] }), snap({ edits: 1, validSets: [], error: 'No room' }));
    expect(played()).toEqual(['invalid']);
  });

  it('valid set keys ignore order and skip short or invalid sets', () => {
    const keys = validSetKeys([['teal.3.1', 'teal.1.1', 'teal.2.1'], ['coral.5.1'], ['amber.1.1', 'plum.4.1', 'teal.9.1']], STANDARD_RULES);
    expect(keys).toEqual(['teal.1.1,teal.2.1,teal.3.1']);
    expect(newlyValid(['a'], ['a', 'b'])).toEqual(['b']);
    expect(newlyValid(undefined, ['a'])).toEqual(['a']);
  });
});
