/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const INDEX_HTML = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');

/** A fresh copy of the store over a stubbed browser: `saved` is localStorage, `reduce` the system setting. */
async function load({ saved = {}, reduce = false, blocked = false }: { saved?: Record<string, string>; reduce?: boolean; blocked?: boolean } = {}) {
  vi.resetModules();
  const store = new Map(Object.entries(saved));
  const dataset: Record<string, string> = {};
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => {
      if (blocked) throw new Error('blocked');
      return store.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (blocked) throw new Error('blocked');
      store.set(k, v);
    },
  });
  vi.stubGlobal('document', { documentElement: { dataset } });
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: () => {} }));
  const mod = await import('../a11y.ts');
  return { mod, store, dataset };
}

describe('accessibility settings store', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts from the defaults, and ignores unknown saved values', async () => {
    const { mod } = await load();
    expect(mod.getA11y()).toEqual({ shapes: false, text: 'normal', tiles: 'normal', motion: 'system' });
    const odd = await load({ saved: { 'tilewise.textSize': 'huge', 'tilewise.tileSize': 'tiny', 'tilewise.motion': 'fast', 'tilewise.shapes': 'yes' } });
    expect(odd.mod.getA11y()).toEqual(mod.DEFAULT_A11Y);
  });

  it('reads what was saved', async () => {
    const { mod } = await load({ saved: { 'tilewise.shapes': '1', 'tilewise.textSize': 'larger', 'tilewise.tileSize': 'large', 'tilewise.motion': 'reduce' } });
    expect(mod.getA11y()).toEqual({ shapes: true, text: 'larger', tiles: 'large', motion: 'reduce' });
  });

  it('saves a change, puts it on <html> and tells subscribers; a default leaves its attribute off', async () => {
    const { mod, store, dataset } = await load();
    const seen = vi.fn();
    mod.subscribeA11y(seen);
    mod.setA11y({ text: 'large', shapes: true });
    expect(store.get('tilewise.textSize')).toBe('large');
    expect(store.get('tilewise.shapes')).toBe('1');
    expect(dataset).toEqual({ text: 'large', shapes: 'on' });
    mod.setA11y({ tiles: 'large', motion: 'reduce' });
    expect(dataset).toEqual({ text: 'large', shapes: 'on', tiles: 'large', motion: 'reduce' });
    mod.setA11y({ text: 'normal', shapes: false, tiles: 'normal', motion: 'system' });
    expect(dataset).toEqual({});
    expect(seen).toHaveBeenCalledTimes(3);
    // No change, no news; an unknown value is refused.
    mod.setA11y({ text: 'normal' });
    mod.setA11y({ text: 'giant' as never });
    expect(seen).toHaveBeenCalledTimes(3);
    expect(mod.getA11y().text).toBe('normal');
  });

  it('works in memory when storage is blocked', async () => {
    const { mod, dataset } = await load({ blocked: true });
    expect(mod.getA11y()).toEqual(mod.DEFAULT_A11Y);
    mod.setA11y({ text: 'larger' });
    expect(mod.getA11y().text).toBe('larger');
    expect(dataset.text).toBe('larger');
  });

  it('reduced motion follows the system by default and can be forced on', async () => {
    expect((await load()).mod.reducesMotion()).toBe(false);
    expect((await load({ reduce: true })).mod.reducesMotion()).toBe(true);
    const { mod } = await load();
    mod.setA11y({ motion: 'reduce' });
    expect(mod.reducesMotion()).toBe(true);
    expect(mod.systemReducesMotion()).toBe(false);
  });

  it('index.html applies the same keys and values before the first paint', async () => {
    const { mod } = await load();
    for (const key of Object.values(mod.A11Y_KEYS)) expect(INDEX_HTML).toContain(`'${key}'`);
    expect(INDEX_HTML).toContain('/^(large|larger)$/');
    expect(INDEX_HTML).toMatch(/root\.shapes = 'on'/);
    expect(INDEX_HTML).toMatch(/root\.tiles = 'large'/);
    expect(INDEX_HTML).toMatch(/root\.motion = 'reduce'/);
  });

  it('styles.css has a size for every text and tile size, and forcing reduced motion mirrors every system rule', async () => {
    const { mod } = await load();
    for (const t of mod.TEXT_SIZES.filter((x) => x !== 'normal')) expect(CSS).toContain(`:root[data-text='${t}'] {`);
    expect(CSS).toContain(":root[data-tiles='large'] .rack {");
    const rules = (body: string) => [...body.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) => m[1].split(',').map((s) => `${s.trim()} {${m[2].replace(/\s+/g, ' ')}}`));
    const system: string[] = [];
    for (const m of CSS.matchAll(/@media \(prefers-reduced-motion: reduce\) \{/g)) {
      let i = m.index + m[0].length;
      for (let depth = 1; depth; i++) depth += CSS[i] === '{' ? 1 : CSS[i] === '}' ? -1 : 0;
      system.push(...rules(CSS.slice(m.index + m[0].length, i - 1)));
    }
    const mirror = CSS.indexOf('*/', CSS.indexOf('Reduced motion forced on in the Accessibility settings')) + 2;
    const forced = rules(CSS.slice(mirror)).filter((r) => r.startsWith(":root[data-motion='reduce'] "));
    expect(system.length).toBeGreaterThan(10);
    expect(forced.map((r) => r.slice(":root[data-motion='reduce'] ".length)).sort()).toEqual([...system].sort());
  });
});
