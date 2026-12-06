import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A minimal localStorage stand-in (the unit tests run in Node). */
function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), map: m };
}

async function load(storage: ReturnType<typeof fakeStorage>, hidden = false) {
  vi.resetModules();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('document', { hidden });
  return import('../sound.ts');
}

describe('sound mute preference', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('is not muted by default', async () => {
    const s = await load(fakeStorage());
    expect(s.isMuted()).toBe(false);
  });

  it('is saved to localStorage and read back on the next load', async () => {
    const store = fakeStorage();
    const s = await load(store);
    s.setMuted(true);
    expect(store.map.get(s.SOUND_MUTE_KEY)).toBe('1');
    expect((await load(store)).isMuted()).toBe(true);
    (await load(store)).setMuted(false);
    expect(store.map.get(s.SOUND_MUTE_KEY)).toBe('0');
    expect((await load(store)).isMuted()).toBe(false);
  });

  it('notifies subscribers (the toggles) when it changes', async () => {
    const s = await load(fakeStorage());
    const cb = vi.fn();
    const off = s.subscribeMuted(cb);
    s.setMuted(true);
    s.setMuted(true);
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    s.setMuted(false);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('survives blocked storage', async () => {
    const s = await load({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      map: new Map(),
    });
    expect(s.isMuted()).toBe(false);
    s.setMuted(true);
    expect(s.isMuted()).toBe(true);
  });

  it('muted: no cue sounds', async () => {
    const s = await load(fakeStorage({ 'tilewise.soundMuted': '1' }));
    for (const c of ['yourTurn', 'place', 'invalid', 'warning', 'win', 'lose'] as const) expect(s.play(c)).toBe(false);
  });

  it('the emote cue follows the sound switch and is never throttled with tile landings', async () => {
    expect((await load(fakeStorage({ 'tilewise.soundMuted': '1' }))).play('emote')).toBe(false);
    const s = await load(fakeStorage());
    expect(s.play('place')).toBe(true);
    expect(s.play('emote')).toBe(true);
  });

  it('hidden tab: only the "your turn" cue sounds', async () => {
    const s = await load(fakeStorage(), true);
    expect(s.play('yourTurn')).toBe(true);
    for (const c of ['place', 'invalid', 'warning', 'win', 'lose'] as const) expect(s.play(c)).toBe(false);
  });

  it('reports each call to a test spy, without needing an AudioContext', async () => {
    const s = await load(fakeStorage());
    const spy = vi.fn();
    vi.stubGlobal('__tilewiseSoundSpy', spy);
    expect(s.play('place')).toBe(true);
    expect(spy).toHaveBeenCalledWith('place', { played: true, muted: false, hidden: false });
  });

  it('the new cues respect the mute toggle too', async () => {
    const s = await load(fakeStorage({ 'tilewise.soundMuted': '1' }));
    for (const c of ['snap', 'lastTile'] as const) expect(s.play(c)).toBe(false);
  });

  it('tiles landing together sound once, not as a pile-up', async () => {
    const s = await load(fakeStorage());
    const spy = vi.fn();
    vi.stubGlobal('__tilewiseSoundSpy', spy);
    let t = 1000;
    vi.stubGlobal('performance', { now: () => t });
    expect(s.play('place')).toBe(true);
    t += 20;
    expect(s.play('snap')).toBe(false);
    expect(spy).toHaveBeenLastCalledWith('snap', { played: false, muted: false, hidden: false, throttled: true });
    // Other cues are not held back by a landing.
    expect(s.play('invalid')).toBe(true);
    t += 200;
    expect(s.play('place')).toBe(true);
  });
});
