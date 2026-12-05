/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Rgba, colour, contrast, deltaE, over, parseThemeSheet, rawToken } from '../themeTokens.ts';

// Read as files: the stylesheet is the single source of the theme tokens.
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const INDEX_HTML = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
const sheet = parseThemeSheet(CSS);
const NEW_THEMES = ['daylight', 'midnight', 'sorbet'];
const ALL = ['classic', ...NEW_THEMES];
const COLOURS = ['teal', 'coral', 'amber', 'plum'];

/** `fg` on `bg`: a see-through fg is painted over `under` (the bg itself unless given) first. */
const ratio = (theme: string, fg: string, bg: string, under = bg) => {
  const b = colour(sheet, theme, bg);
  return contrast(over(colour(sheet, theme, fg), over(colour(sheet, theme, under), b)), b);
};

/** Text: 4.5:1. */
const TEXT: [string, string][] = [
  ['--text', '--bg'],
  ['--text', '--panel'],
  ['--text', '--panel-2'],
  ['--muted', '--bg'],
  ['--muted', '--panel'], // also the spectator's dock and its "for the players" note
  ['--muted', '--panel-2'],
  ['--accent-ink', '--accent'],
  ['--accent-ink', '--accent-hi'],
  ['--accent', '--bg'], // "Your turn" in the dock
  ['--accent', '--panel'], // the turn timer on a card
  ['--mark', '--bg'],
  ['--mark', '--panel'],
  ['--mark', '--panel-2'],
  ['--mark-ink', '--mark'],
  ['--good', '--panel'],
  ['--good', '--panel-2'],
  ['--good-ink', '--good'],
  ['--bad', '--bg'],
  ['--bad', '--panel'],
  ['--bad-ink', '--bad'],
  ['--bad-text', '--bad-surface'],
  ['--few-ink', '--few'],
  ['--few-ink', '--few-strong'],
  ['--note-ink', '--note-bg'],
  ['--bubble-ink', '--bubble'], // a reaction on a card or the top bar
  ['--on-felt', '--felt-1'],
  ['--on-felt', '--felt-2'],
  ['--joker-ink', '--joker-face'],
  // Tile numbers on their own face (Sorbet tints each colour's face).
  ...COLOURS.flatMap((c): [string, string][] => [
    [`--c-${c}`, `--face-${c}`],
    [`--c-${c}`, `--face-hi-${c}`],
  ]),
];

/** Control edges, focus rings, icons and the selection / turn / last-play rings: 3:1 against what they sit on. */
const NON_TEXT: [string, string, string?][] = [
  ['--field-edge', '--panel'],
  ['--field-edge', '--bg'],
  ['--btn-edge', '--panel'],
  ['--btn-edge', '--panel-2'],
  ['--btn-edge', '--bg'],
  ...['--bg', '--panel', '--panel-2', '--felt-1', '--felt-2', '--rack-1', '--rack-2'].map((bg): [string, string] => ['--focus', bg]),
  ...['--bg', '--panel', '--felt-1', '--felt-2', '--rack-1', '--rack-2'].map((bg): [string, string] => ['--accent', bg]),
  ['--recent', '--felt-1'],
  ['--recent', '--felt-2'],
  ['--few', '--panel'],
  ['--few-strong', '--panel'],
  ['--mark', '--panel-2'], // the home screen's mode icons
  ['--mini-rim', '--panel', '--face'], // the tile icon beside a tile count: its rim, or its face where the rim is clear
  // Disabled: its own fill and ink, still readable.
  ['--off-ink', '--off'],
  // Practice: the sketched table's frame, and the bar's frame and focus rings on its backing.
  ['--sketch-edge', '--felt-1'],
  ['--sketch-edge', '--felt-2'],
  // Game feel: the line under a set that just became valid.
  ['--snap', '--felt-1'],
  ['--snap', '--felt-2'],
  // Multi-select and set pickup: the selection ring on the felt and the rack (above), and in the dragged ghost on the page.
  ['--accent', '--panel-2'],
  // Reactions: a bubble's shape on a player card and on the top bar.
  ['--bubble', '--panel'],
  ['--bubble', '--panel-2'],
];

/**
 * On a see-through backing over the felt (the practice bar and switch sit on the table): [colour, backing, felt, min],
 * measured against the backing as painted over the felt.
 */
const ON_BACKING: [string, string, string, number][] = ['--felt-1', '--felt-2'].flatMap((felt): [string, string, string, number][] => [
  ['--text', '--bg-a92', felt, 4.5], // "Practice sketch: only you see this"
  ['--bad', '--bg-a92', felt, 4.5], // why Keep this is off
  ['--text', '--bg-a85', felt, 4.5], // the Practice switch
  ['--sketch-edge', '--bg-a92', felt, 3], // the bar's dashed frame
  ['--focus', '--bg-a92', felt, 3], // focus rings on the bar's buttons
]);

/**
 * Classic is the look the game shipped with and stays exactly as it is, so it is held to what it measures
 * today: these pairs sit under the bar, are pinned here so they cannot slip further, and every other pair passes.
 */
const CLASSIC_AS_IS: Record<string, number> = {
  '--on-felt/--felt-1': 3.13,
  '--on-felt/--felt-2': 3.63,
  '--btn-edge/--panel': 1.56,
  '--btn-edge/--panel-2': 1.29,
  '--btn-edge/--bg': 1.78,
  '--c-teal/--face-teal': 3.74,
  '--c-teal/--face-hi-teal': 4.11,
  '--c-coral/--face-coral': 3.45,
  '--c-coral/--face-hi-coral': 3.79,
  '--c-amber/--face-amber': 3.06,
  '--c-amber/--face-hi-amber': 3.36,
};

describe('theme token blocks', () => {
  it('has a block for every theme the picker offers', async () => {
    const { THEMES } = await import('../theme.ts');
    expect([...sheet.themes.keys()].sort()).toEqual(NEW_THEMES);
    expect(THEMES).toEqual(ALL);
  });

  it('every theme sets every colour token of :root (nothing leaks from the page theme into a preview)', () => {
    const literal = [...sheet.root].filter(([, v]) => /^(#|rgba?\()/.test(v)).map(([k]) => k);
    expect(literal.length).toBeGreaterThan(50);
    for (const theme of NEW_THEMES) {
      const missing = literal.filter((k) => !sheet.themes.get(theme)!.has(k) && !sheet.derived.has(k));
      expect(missing, theme).toEqual([]);
    }
    // The see-through tints (name-aN) follow their base colour at N% in every new theme.
    for (const [k, v] of sheet.derived) {
      const m = /^--([\w-]+?)-a([\d_]+)$/.exec(k)!;
      expect(v).toBe(`color-mix(in srgb, var(--${m[1]}) ${m[2].replace('_', '.')}%, transparent)`);
    }
  });

  it('every token resolves to a colour in every theme', () => {
    const tokens = [...TEXT, ...NON_TEXT, ...ON_BACKING].flat().filter((x): x is string => typeof x === 'string');
    for (const theme of ALL) for (const t of tokens) expect(() => colour(sheet, theme, t), `${theme} ${t}`).not.toThrow();
  });

  it('keeps colour literals inside the token blocks', () => {
    const outside = CSS.replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(:root, \[data-theme\]|\[data-theme\][^{]*|\[data-theme='\w+'\]) \{[^}]*\}/g, '')
      .match(/#[0-9a-f]{3,8}\b|rgba?\(/gi);
    expect(outside).toBeNull();
  });
});

describe('contrast in every theme', () => {
  for (const theme of ALL) {
    it(`${theme}: text and tile numbers 4.5:1, edges, rings and icons 3:1`, () => {
      const fails: string[] = [];
      for (const [pairs, min] of [
        [TEXT, 4.5],
        [NON_TEXT, 3],
      ] as const) {
        for (const [fg, bg, under] of pairs as [string, string, string?][]) {
          const r = ratio(theme, fg, bg, under);
          const key = `${fg}/${bg}`;
          if (theme === 'classic' && key in CLASSIC_AS_IS) expect(r, key).toBeGreaterThanOrEqual(CLASSIC_AS_IS[key] - 0.005);
          else if (r < min) fails.push(`${key} ${r.toFixed(2)}`);
        }
      }
      expect(fails).toEqual([]);
    });
  }
});

describe('on see-through backings in every theme', () => {
  for (const theme of ALL) {
    it(`${theme}: the practice bar's text, frame and focus rings over the felt`, () => {
      const fails: string[] = [];
      for (const [fg, backing, felt, min] of ON_BACKING) {
        const base = over(colour(sheet, theme, backing), colour(sheet, theme, felt));
        const r = contrast(over(colour(sheet, theme, fg), base), base);
        if (r < min) fails.push(`${fg}/${backing}/${felt} ${r.toFixed(2)}`);
      }
      expect(fails).toEqual([]);
    });
  }
});

describe('signals stay apart in every theme', () => {
  const de = (theme: string, a: string, b: string) => deltaE(colour(sheet, theme, a), colour(sheet, theme, b));
  for (const theme of ALL) {
    it(`${theme}: the four tile colours, the turn accent and the low-tiles colour are told apart`, () => {
      const tiles = COLOURS.map((c) => `--c-${c}`);
      for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) expect(de(theme, tiles[i], tiles[j]), `${tiles[i]} ${tiles[j]}`).toBeGreaterThanOrEqual(30);
      for (const signal of ['--accent', '--few', '--few-strong']) for (const t of tiles) expect(de(theme, signal, t), `${signal} ${t}`).toBeGreaterThanOrEqual(20);
      expect(de(theme, '--accent', '--few')).toBeGreaterThanOrEqual(40);
      expect(de(theme, '--accent', '--few-strong')).toBeGreaterThanOrEqual(40);
      // The pressed primary differs from the resting one; a disabled label reads as off next to a live one.
      expect(de(theme, '--accent', '--accent-hi')).toBeGreaterThanOrEqual(3);
      expect(de(theme, '--off-ink', '--text')).toBeGreaterThanOrEqual(20);
    });
  }

  it('the accent is only the turn, the primary action and the selection: everything else uses --mark', () => {
    for (const theme of NEW_THEMES) expect(rawToken(sheet, theme, '--mark'), theme).not.toBe('var(--accent)');
  });
});

/** A minimal localStorage stand-in (the unit tests run in Node). */
function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), map: m };
}

async function load(storage: unknown) {
  vi.resetModules();
  vi.stubGlobal('localStorage', storage);
  return import('../theme.ts');
}

describe('theme preference', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('is Classic by default and for anything unknown in storage', async () => {
    expect((await load(fakeStorage())).getTheme()).toBe('classic');
    expect((await load(fakeStorage({ 'tilewise.theme': 'neon' }))).getTheme()).toBe('classic');
  });

  it('is saved per browser and read back on the next load', async () => {
    const store = fakeStorage();
    const th = await load(store);
    th.setTheme('midnight');
    expect(store.map.get(th.THEME_KEY)).toBe('midnight');
    expect((await load(store)).getTheme()).toBe('midnight');
  });

  it('notifies subscribers once per change and ignores unknown ids', async () => {
    const th = await load(fakeStorage());
    const cb = vi.fn();
    const off = th.subscribeTheme(cb);
    th.setTheme('sorbet');
    th.setTheme('sorbet');
    th.setTheme('neon' as never);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(th.getTheme()).toBe('sorbet');
    off();
    th.setTheme('daylight');
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('survives blocked storage', async () => {
    const th = await load({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(th.getTheme()).toBe('classic');
    th.setTheme('daylight');
    expect(th.getTheme()).toBe('daylight');
  });

  it('the first-paint script in index.html knows the same key and themes', async () => {
    const th = await load(fakeStorage());
    const html = INDEX_HTML;
    expect(html).toContain(`localStorage.getItem('${th.THEME_KEY}')`);
    expect(html).toContain(`/^(${th.THEMES.join('|')})$/`);
    expect(html).toContain(`dataset.theme = '${th.DEFAULT_THEME}'`);
  });
});

/** Colour helpers sanity (black on white is 21:1). */
it('contrast and delta E helpers', () => {
  const black: Rgba = [0, 0, 0, 1];
  const white: Rgba = [255, 255, 255, 1];
  expect(contrast(black, white)).toBeCloseTo(21, 5);
  expect(deltaE(black, black)).toBe(0);
  expect(over([0, 0, 0, 0.5], white)[0]).toBeCloseTo(127.5, 5);
});
