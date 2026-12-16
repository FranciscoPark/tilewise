import { useSyncExternalStore } from 'react';
import { DEFAULT_THEMES, THEME_SEASON } from './themeDefaults.ts';

/*
 * The colour theme: a personal display choice, remembered per browser and never sent to a room.
 * Each theme is a [data-theme] token block in styles.css; the theme in use sits on <html data-theme>.
 * index.html sets it before the first paint (same keys and rule as here), so the page never flashes another theme.
 *
 * Only a pick in the theme picker is saved (THEME_KEY), and from then on it is used. Until then the visitor gets one of
 * DEFAULT_THEMES at random, kept for the tab session (THEME_SESSION_KEY) so a reload does not flip it.
 * While a season is on (THEME_SEASON in themeDefaults.ts), a pick counts only if it was made in that season: a pick is
 * saved with the season id (THEME_SEASON_KEY), and one saved before the season is left in storage but set aside, so the
 * visitor gets the seasonal default once, until they pick again. With no season on, every saved pick counts.
 */

export type ThemeId = 'classic' | 'daylight' | 'midnight' | 'sorbet' | 'snow' | 'holly';
export const THEMES: ThemeId[] = ['classic', 'daylight', 'midnight', 'sorbet', 'snow', 'holly'];
/** The themes a visitor who has not chosen one gets at random (seasonal; see themeDefaults.ts). */
export const DEFAULT_CANDIDATES: readonly ThemeId[] = DEFAULT_THEMES satisfies readonly ThemeId[];
/** The saved choice: set only by a pick in the theme picker. */
export const THEME_KEY = 'tilewise.theme';
/** This tab's random default: kept across reloads in the tab, never taken as a choice. */
export const THEME_SESSION_KEY = 'tilewise.themeSession';
/** The season the saved choice was made in (written with every pick while a season is on). */
export const THEME_SEASON_KEY = 'tilewise.themeSeason';
/** The season now on, or null (see themeDefaults.ts). */
export const SEASON: string | null = THEME_SEASON;

export const isThemeId = (v: unknown): v is ThemeId => THEMES.includes(v as ThemeId);

/**
 * The saved choice that counts now: any valid saved pick when no season is on; during a season, only one saved with
 * that season's id (a pick from before the season is set aside, not deleted, and counts again once the season is off).
 */
export function savedChoice(saved: unknown, savedSeason: unknown, season: string | null = SEASON): ThemeId | null {
  if (!isThemeId(saved)) return null;
  return season === null || savedSeason === season ? saved : null;
}

export interface InitialTheme {
  theme: ThemeId;
  /** The visitor picked it themselves (it came from THEME_KEY). */
  chosen: boolean;
  /** A new random default to keep for the session (only when one was drawn). */
  draw?: ThemeId;
}

/**
 * Which theme a page load starts in: the saved choice; else this tab's earlier default; else the one the first-paint
 * script already put on the page (when session storage is blocked it could not keep it); else a fresh random pick.
 */
export function initialTheme(saved: unknown, session: unknown, painted: unknown, random: () => number, defaults: readonly ThemeId[] = DEFAULT_CANDIDATES): InitialTheme {
  if (isThemeId(saved)) return { theme: saved, chosen: true };
  const known = (v: unknown): v is ThemeId => defaults.includes(v as ThemeId);
  if (known(session)) return { theme: session, chosen: false };
  if (known(painted)) return { theme: painted, chosen: false, draw: painted };
  const pick = defaults[Math.min(defaults.length - 1, Math.floor(random() * defaults.length))];
  return { theme: pick, chosen: false, draw: pick };
}

function read(storage: 'localStorage' | 'sessionStorage', key: string): string | null {
  try {
    return globalThis[storage]?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(storage: 'localStorage' | 'sessionStorage', key: string, value: string) {
  try {
    globalThis[storage]?.setItem(key, value);
  } catch {
    /* blocked storage: in-memory only */
  }
}

function loadTheme(): InitialTheme {
  const painted = typeof document === 'undefined' ? undefined : document.documentElement.dataset.theme;
  const saved = savedChoice(read('localStorage', THEME_KEY), read('localStorage', THEME_SEASON_KEY));
  const start = initialTheme(saved, read('sessionStorage', THEME_SESSION_KEY), painted, Math.random);
  if (start.draw) write('sessionStorage', THEME_SESSION_KEY, start.draw);
  return start;
}

const start = loadTheme();
let current = start.theme;
let chosen = start.chosen;
const listeners = new Set<() => void>();

export function getTheme(): ThemeId {
  return current;
}

/** Whether the theme in use is the visitor's own pick (false while it is the random default). */
export function themeChosen(): boolean {
  return chosen;
}

/**
 * A pick in the theme picker: saved (with the season id while a season is on), and used from then on. Picking the
 * theme already in use saves it too.
 */
export function setTheme(id: ThemeId) {
  if (!isThemeId(id) || (id === current && chosen)) return;
  current = id;
  chosen = true;
  write('localStorage', THEME_KEY, id);
  if (SEASON !== null) write('localStorage', THEME_SEASON_KEY, SEASON);
  applyTheme(id);
  for (const l of listeners) l();
}

export function subscribeTheme(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Puts the theme on <html> and matches the browser's theme-color to the theme's background. */
export function applyTheme(id: ThemeId = current) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = id;
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
}

export function useTheme(): ThemeId {
  return useSyncExternalStore(subscribeTheme, getTheme, getTheme);
}

/* ---------------- snowfall: on by default in the themes that have it, remembered per browser ---------------- */

export const SNOWFALL_KEY = 'tilewise.snowfall';
/** The themes with falling snow (decorations are in Seasonal.tsx). */
export const SNOW_THEMES: readonly ThemeId[] = ['snow'];

let snowfall = read('localStorage', SNOWFALL_KEY) !== '0';
const snowListeners = new Set<() => void>();

export function getSnowfall(): boolean {
  return snowfall;
}

export function setSnowfall(on: boolean) {
  if (on === snowfall) return;
  snowfall = on;
  write('localStorage', SNOWFALL_KEY, on ? '1' : '0');
  for (const l of snowListeners) l();
}

const subscribeSnowfall = (cb: () => void) => {
  snowListeners.add(cb);
  return () => snowListeners.delete(cb);
};

export function useSnowfall(): boolean {
  return useSyncExternalStore(subscribeSnowfall, getSnowfall, getSnowfall);
}
