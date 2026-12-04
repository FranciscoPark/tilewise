import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { savedLevel } from '../../net/storage.ts';

/* The solo level is remembered in localStorage, versioned, and an old unversioned value is migrated once. */

describe('saved solo level', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  });
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it('round-trips every level in the v2 format', () => {
    expect(savedLevel.load()).toBeNull();
    for (const l of ['beginner', 'easy', 'normal', 'hard'] as const) {
      savedLevel.save(l);
      expect(store.get('tilewise.botLevel')).toBe(`v2:${l}`);
      expect(savedLevel.load()).toBe(l);
    }
  });

  it("reads an old unversioned 'easy' as 'normal' and rewrites it, so the mapping happens once", () => {
    store.set('tilewise.botLevel', 'easy');
    expect(savedLevel.load()).toBe('normal');
    expect(store.get('tilewise.botLevel')).toBe('v2:normal');
    store.set('tilewise.botLevel', 'hard');
    expect(savedLevel.load()).toBe('hard');
    expect(store.get('tilewise.botLevel')).toBe('v2:hard');
    // The new Easy, saved as v2, stays Easy.
    savedLevel.save('easy');
    expect(savedLevel.load()).toBe('easy');
    store.set('tilewise.botLevel', 'v2:expert');
    expect(savedLevel.load()).toBeNull();
  });
});
