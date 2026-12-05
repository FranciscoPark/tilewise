import { afterEach, describe, expect, it, vi } from 'vitest';

async function load({ muted = false, reduced = false, vibrate }: { muted?: boolean; reduced?: boolean; vibrate?: unknown }) {
  vi.resetModules();
  vi.stubGlobal('localStorage', { getItem: () => (muted ? '1' : null), setItem: () => {} });
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduced && q.includes('reduce') }));
  vi.stubGlobal('navigator', vibrate === undefined ? {} : { vibrate });
  return import('../haptics.ts');
}

describe('haptics', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('vibrates a short pattern per kind where supported', async () => {
    const vibrate = vi.fn((_p: number | number[]) => true);
    const h = await load({ vibrate });
    expect(h.haptic('select')).toBe(true);
    expect(h.haptic('drop')).toBe(true);
    expect(h.haptic('invalid')).toBe(true);
    expect(vibrate.mock.calls.map((c) => c[0])).toEqual([12, 18, [28, 40, 28]]);
  });

  it('is off while sound is off', async () => {
    const vibrate = vi.fn((_p: number | number[]) => true);
    const h = await load({ muted: true, vibrate });
    expect(h.haptic('drop')).toBe(false);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('is off when the player prefers reduced motion', async () => {
    const vibrate = vi.fn((_p: number | number[]) => true);
    const h = await load({ reduced: true, vibrate });
    expect(h.haptic('select')).toBe(false);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('feature-detects: no vibrate, or one that throws, is silently skipped', async () => {
    expect((await load({})).haptic('drop')).toBe(false);
    const h = await load({
      vibrate: () => {
        throw new Error('blocked');
      },
    });
    expect(h.haptic('invalid')).toBe(false);
  });
});
