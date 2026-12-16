/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Rgba, colour, contrast, deltaE, over, parseThemeSheet, rawToken } from '../themeTokens.ts';

// Read as files: the stylesheet is the single source of the theme tokens.
const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const INDEX_HTML = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
const sheet = parseThemeSheet(CSS);
const NEW_THEMES = ['daylight', 'midnight', 'sorbet', 'snow', 'holly'];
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
  // Hint steps: the dashed "put here" outline on the felt and around the rack (the "pick up" ring is --accent, above).
  ['--guide-drop', '--felt-1'],
  ['--guide-drop', '--felt-2'],
  ['--guide-drop', '--rack-1'],
  ['--guide-drop', '--rack-2'],
  ['--guide-drop-ink', '--guide-drop'], // the "put here" tag's arrow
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

describe('theme token blocks', () => {
  it('has a block for every theme the picker offers', async () => {
    const { THEMES } = await import('../theme.ts');
    expect([...sheet.themes.keys()].sort()).toEqual([...NEW_THEMES].sort());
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
          if (r < min) fails.push(`${key} ${r.toFixed(2)}`);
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

/** A minimal Storage stand-in (the unit tests run in Node). */
function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), map: m };
}

/** The season id written by a pick this season (themeDefaults.ts). */
const SEASON = '2026-xmas';
/** A pick saved this season: the theme with the season id beside it. */
const inSeason = (id: string, extra: Record<string, string> = {}) => ({ 'tilewise.theme': id, 'tilewise.themeSeason': SEASON, ...extra });

/** themeDefaults.ts with the season switched off (set back to Classic and no season id). */
const SEASON_OFF = { DEFAULT_THEMES: ['classic'], THEME_SEASON: null };

async function load(storage: unknown, session: unknown = fakeStorage(), defaults?: typeof SEASON_OFF) {
  vi.resetModules();
  vi.doUnmock('../themeDefaults.ts');
  if (defaults) vi.doMock('../themeDefaults.ts', () => defaults);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', session);
  return import('../theme.ts');
}

const blocked = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
};

describe('the theme a page load starts in', () => {
  it('a saved choice always wins, Classic included', async () => {
    const { initialTheme } = await load(fakeStorage());
    for (const saved of ['classic', 'daylight', 'snow']) expect(initialTheme(saved, 'holly', 'holly', () => 0.9)).toEqual({ theme: saved, chosen: true });
  });

  it('with no choice: one of the defaults, drawn by the random source and kept for the session', async () => {
    const { initialTheme, DEFAULT_CANDIDATES } = await load(fakeStorage());
    expect(DEFAULT_CANDIDATES).toEqual(['snow', 'holly']);
    expect(initialTheme(null, null, undefined, () => 0)).toEqual({ theme: 'snow', chosen: false, draw: 'snow' });
    expect(initialTheme(null, null, undefined, () => 0.49)).toEqual({ theme: 'snow', chosen: false, draw: 'snow' });
    expect(initialTheme(null, null, undefined, () => 0.5)).toEqual({ theme: 'holly', chosen: false, draw: 'holly' });
    expect(initialTheme(null, null, undefined, () => 0.999999)).toEqual({ theme: 'holly', chosen: false, draw: 'holly' });
    // Unknown stored values are not choices.
    expect(initialTheme('neon', null, undefined, () => 0.7).theme).toBe('holly');
  });

  it("this tab's earlier pick is kept (a reload does not flip it); the page's own pick stands in when session storage is blocked", async () => {
    const { initialTheme } = await load(fakeStorage());
    expect(initialTheme(null, 'holly', 'snow', () => 0)).toEqual({ theme: 'holly', chosen: false });
    expect(initialTheme(null, null, 'holly', () => 0)).toEqual({ theme: 'holly', chosen: false, draw: 'holly' });
    // A session value outside the default list (an old season) is drawn again.
    expect(initialTheme(null, 'sorbet', 'sorbet', () => 0)).toEqual({ theme: 'snow', chosen: false, draw: 'snow' });
  });

  it('the default list can be set back to Classic alone', async () => {
    const { initialTheme } = await load(fakeStorage());
    expect(initialTheme(null, null, undefined, () => 0.8, ['classic'])).toEqual({ theme: 'classic', chosen: false, draw: 'classic' });
  });

  it('both defaults come up over many fresh sessions, about half each', async () => {
    const { initialTheme } = await load(fakeStorage());
    let n = 0;
    const rand = () => ((n = (n * 1103515245 + 12345) % 2 ** 31), n / 2 ** 31);
    const counts = { snow: 0, holly: 0 } as Record<string, number>;
    for (let i = 0; i < 1000; i++) counts[initialTheme(null, null, undefined, rand).theme]++;
    expect(counts.snow + counts.holly).toBe(1000);
    expect(counts.snow).toBeGreaterThan(400);
    expect(counts.holly).toBeGreaterThan(400);
  });
});

describe('theme preference', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('with nothing saved: a default theme, not saved as a choice, and the same one again in the same tab', async () => {
    const store = fakeStorage();
    const session = fakeStorage();
    const th = await load(store, session);
    expect(th.DEFAULT_CANDIDATES).toContain(th.getTheme());
    expect(th.themeChosen()).toBe(false);
    expect(store.map.has(th.THEME_KEY)).toBe(false);
    expect(session.map.get(th.THEME_SESSION_KEY)).toBe(th.getTheme());
    const again = await load(store, session);
    expect(again.getTheme()).toBe(th.getTheme());
    // Something unknown in storage is not a choice either.
    expect((await load(fakeStorage({ 'tilewise.theme': 'neon' }))).DEFAULT_CANDIDATES).toContain('snow');
  });

  it('the season has an id, and a saved pick counts only if it was made in that season', async () => {
    const { SEASON: season, THEME_SEASON_KEY, savedChoice } = await load(fakeStorage());
    expect([season, THEME_SEASON_KEY]).toEqual([SEASON, 'tilewise.themeSeason']);
    expect(savedChoice('classic', SEASON)).toBe('classic');
    expect(savedChoice('classic', null)).toBe(null);
    expect(savedChoice('midnight', '2025-xmas')).toBe(null);
    expect(savedChoice('neon', SEASON)).toBe(null);
    expect(savedChoice('sorbet', null, null)).toBe('sorbet');
    expect(savedChoice('sorbet', '2025-xmas', null)).toBe('sorbet');
  });

  it('a pick saved before this season (Classic or not) is set aside: a seasonal default, the old pick still stored', async () => {
    for (const id of ['classic', 'midnight', 'sorbet', 'snow']) {
      const store = fakeStorage({ 'tilewise.theme': id });
      const session = fakeStorage();
      const th = await load(store, session);
      expect(th.DEFAULT_CANDIDATES).toContain(th.getTheme());
      expect(th.themeChosen()).toBe(false);
      expect(session.map.get(th.THEME_SESSION_KEY)).toBe(th.getTheme());
      expect([store.map.get(th.THEME_KEY), store.map.has(th.THEME_SEASON_KEY)]).toEqual([id, false]);
      // A reload in the same tab keeps the tab's default; the old pick is still not used, and still stored.
      const again = await load(store, session);
      expect([again.getTheme(), again.themeChosen()]).toEqual([th.getTheme(), false]);
      expect(store.map.get(th.THEME_KEY)).toBe(id);
    }
    // A pick saved in an earlier season is set aside the same way.
    const old = await load(fakeStorage({ 'tilewise.theme': 'classic', 'tilewise.themeSeason': '2025-xmas' }), fakeStorage({ 'tilewise.themeSession': 'holly' }));
    expect([old.getTheme(), old.themeChosen()]).toEqual(['holly', false]);
  });

  it('a pick made this season is honoured in every new session, Classic included', async () => {
    for (const id of ['classic', 'midnight', 'holly']) {
      const th = await load(fakeStorage(inSeason(id)), fakeStorage({ 'tilewise.themeSession': id === 'holly' ? 'snow' : 'holly' }));
      expect([th.getTheme(), th.themeChosen()]).toEqual([id, true]);
    }
  });

  it('a pick is saved with the season id and read back in new sessions, over a pre-season pick too', async () => {
    const store = fakeStorage({ 'tilewise.theme': 'sorbet' });
    const th = await load(store);
    th.setTheme('classic');
    expect([store.map.get(th.THEME_KEY), store.map.get(th.THEME_SEASON_KEY)]).toEqual(['classic', SEASON]);
    // New sessions (fresh session storage) all get the pick.
    for (let i = 0; i < 3; i++) expect((await load(store, fakeStorage())).getTheme()).toBe('classic');
  });

  it('season off: a browser that did not choose in the season gets its pre-season pick back; an in-season pick stays', async () => {
    for (const id of ['classic', 'sorbet']) {
      const th = await load(fakeStorage({ 'tilewise.theme': id }), fakeStorage({ 'tilewise.themeSession': 'holly' }), SEASON_OFF);
      expect([th.SEASON, th.DEFAULT_CANDIDATES]).toEqual([null, ['classic']]);
      expect([th.getTheme(), th.themeChosen()]).toEqual([id, true]);
    }
    const chose = await load(fakeStorage(inSeason('holly')), fakeStorage(), SEASON_OFF);
    expect([chose.getTheme(), chose.themeChosen()]).toEqual(['holly', true]);
    // The whole run: a pre-season pick, set aside in the season, back after it.
    const store = fakeStorage({ 'tilewise.theme': 'midnight' });
    expect((await load(store)).themeChosen()).toBe(false);
    expect((await load(store, fakeStorage(), SEASON_OFF)).getTheme()).toBe('midnight');
    // A browser that never chose gets Classic, and a pick with the season off saves no season id.
    const none = fakeStorage();
    const off = await load(none, fakeStorage(), SEASON_OFF);
    expect([off.getTheme(), off.themeChosen()]).toEqual(['classic', false]);
    off.setTheme('daylight');
    expect([none.map.get('tilewise.theme'), none.map.has('tilewise.themeSeason')]).toEqual(['daylight', false]);
  });

  it('picking the theme that is already showing (the random default) saves it as the choice', async () => {
    const store = fakeStorage({ 'tilewise.theme': 'classic' });
    const th = await load(store, fakeStorage({ 'tilewise.themeSession': 'holly' }));
    expect([th.getTheme(), th.themeChosen()]).toEqual(['holly', false]);
    th.setTheme('holly');
    expect([store.map.get(th.THEME_KEY), store.map.get(th.THEME_SEASON_KEY), th.themeChosen()]).toEqual(['holly', SEASON, true]);
    expect((await load(store, fakeStorage({ 'tilewise.themeSession': 'snow' }))).getTheme()).toBe('holly');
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
    const th = await load(blocked, blocked);
    expect(th.DEFAULT_CANDIDATES).toContain(th.getTheme());
    th.setTheme('daylight');
    expect(th.getTheme()).toBe('daylight');
    const off = await load(blocked, blocked, SEASON_OFF);
    expect(off.getTheme()).toBe('classic');
    off.setTheme('midnight');
    expect(off.getTheme()).toBe('midnight');
  });

  it('Snowfall is on until switched off, and remembered', async () => {
    const store = fakeStorage();
    const th = await load(store);
    expect(th.getSnowfall()).toBe(true);
    th.setSnowfall(false);
    expect(store.map.get(th.SNOWFALL_KEY)).toBe('0');
    expect((await load(store)).getSnowfall()).toBe(false);
    expect(th.SNOW_THEMES).toEqual(['snow']);
  });
});

describe('the first-paint script in index.html', () => {
  /** index.html as Vite serves it (the plugin in vite.config.ts writes the default list and the season in). */
  async function served(defaults?: typeof SEASON_OFF) {
    vi.resetModules();
    vi.doUnmock('../themeDefaults.ts');
    if (defaults) vi.doMock('../themeDefaults.ts', () => defaults);
    const config = (await import('../../../vite.config.ts')).default as { plugins: { name: string; transformIndexHtml?: (html: string) => string }[] };
    const plugin = config.plugins.flat().find((p) => p?.name === 'tilewise-default-themes')!;
    return plugin.transformIndexHtml!(INDEX_HTML);
  }

  /** Runs the theme part of the inline script with the given storage and random number; returns the theme it set. */
  async function paint(local: unknown, session: unknown, random = 0.3, defaults?: typeof SEASON_OFF) {
    const html = await served(defaults);
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
    const root = { dataset: {} as Record<string, string> };
    const ctx = { localStorage: local, sessionStorage: session, document: { documentElement: root }, Math: Object.assign(Object.create(Math), { random: () => random }) };
    runInNewContext(script, ctx);
    return root.dataset.theme;
  }

  it('knows the same keys, themes and default list as theme.ts', async () => {
    const th = await load(fakeStorage());
    expect(INDEX_HTML).toContain(`localStorage.getItem('${th.THEME_KEY}')`);
    expect(INDEX_HTML).toContain(`sessionStorage.getItem('${th.THEME_SESSION_KEY}')`);
    expect(INDEX_HTML).toContain(`localStorage.getItem('${th.THEME_SEASON_KEY}')`);
    expect(INDEX_HTML).toContain(`/^(${th.THEMES.join('|')})$/`);
    expect(await served()).toContain(`var defaults = ${JSON.stringify(th.DEFAULT_CANDIDATES)};`);
    expect(await served()).toContain(`var season = ${JSON.stringify(th.SEASON)};`);
    const off = await served(SEASON_OFF);
    expect(off).toContain('var defaults = ["classic"];');
    expect(off).toContain('var season = null;');
    for (const id of th.DEFAULT_CANDIDATES) expect(th.THEMES).toContain(id);
  });

  it('picks what theme.ts picks: the saved choice, else the tab session, else a random default kept for the tab', async () => {
    const { initialTheme } = await load(fakeStorage());
    expect(await paint(fakeStorage(inSeason('classic')), fakeStorage())).toBe('classic');
    expect(await paint(fakeStorage(), fakeStorage({ 'tilewise.themeSession': 'holly' }), 0)).toBe('holly');
    for (const r of [0, 0.3, 0.5, 0.9]) {
      const session = fakeStorage();
      const theme = await paint(fakeStorage(), session, r);
      expect(theme).toBe(initialTheme(null, null, undefined, () => r).theme);
      expect(session.map.get('tilewise.themeSession')).toBe(theme);
    }
    expect(['snow', 'holly']).toContain(await paint(blocked, blocked));
  });

  it('follows the season rule as theme.ts does, against the same cases', async () => {
    // A pre-season pick (Classic or not, or one from an earlier season): the seasonal default, the pick left stored.
    const preSeason: Record<string, string>[] = [{ 'tilewise.theme': 'classic' }, { 'tilewise.theme': 'sorbet' }, { 'tilewise.theme': 'midnight', 'tilewise.themeSeason': '2025-xmas' }];
    for (const saved of preSeason) {
      for (const r of [0, 0.7]) {
        const th = await load(fakeStorage());
        const local = fakeStorage(saved);
        const session = fakeStorage();
        const theme = await paint(local, session, r);
        expect(theme).toBe(th.initialTheme(th.savedChoice(saved['tilewise.theme'], saved['tilewise.themeSeason'] ?? null), null, undefined, () => r).theme);
        expect(['snow', 'holly']).toContain(theme);
        expect([local.map.get('tilewise.theme'), session.map.get('tilewise.themeSession')]).toEqual([saved['tilewise.theme'], theme]);
        // A reload in the same tab keeps the tab's default, whatever the random source says now.
        expect(await paint(local, session, r < 0.5 ? 0.9 : 0)).toBe(theme);
      }
    }
    // A pick made this season is honoured, any theme.
    for (const id of ['classic', 'daylight', 'holly']) expect(await paint(fakeStorage(inSeason(id)), fakeStorage({ 'tilewise.themeSession': 'snow' }), 0.9)).toBe(id);
    // The theme readable but the season key throwing: treated like blocked storage, not as a choice.
    const flaky = {
      getItem: (k: string) => {
        if (k === 'tilewise.theme') return 'classic';
        throw new Error('blocked');
      },
      setItem: () => {},
    };
    expect(['snow', 'holly']).toContain(await paint(flaky, fakeStorage()));
  });

  it('with the season off: every saved pick counts, and a browser that never chose gets Classic', async () => {
    expect(await paint(fakeStorage({ 'tilewise.theme': 'sorbet' }), fakeStorage({ 'tilewise.themeSession': 'holly' }), 0, SEASON_OFF)).toBe('sorbet');
    expect(await paint(fakeStorage({ 'tilewise.theme': 'classic' }), fakeStorage(), 0, SEASON_OFF)).toBe('classic');
    expect(await paint(fakeStorage(inSeason('holly')), fakeStorage(), 0, SEASON_OFF)).toBe('holly');
    expect(await paint(fakeStorage(), fakeStorage({ 'tilewise.themeSession': 'holly' }), 0.9, SEASON_OFF)).toBe('classic');
    expect(await paint(blocked, blocked, 0.9, SEASON_OFF)).toBe('classic');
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
