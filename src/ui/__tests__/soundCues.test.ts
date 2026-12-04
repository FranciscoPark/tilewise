import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../sound.ts', () => ({ play: vi.fn(() => true) }));

import { play } from '../sound.ts';
import { type SoundSnapshot, emitSoundCues, yourTurnSound } from '../soundCues.ts';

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
