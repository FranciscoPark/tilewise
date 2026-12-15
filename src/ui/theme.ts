import { useSyncExternalStore } from 'react';
import { DEFAULT_THEMES } from './themeDefaults.ts';

/*
 * The colour theme: a personal display choice, remembered per browser and never sent to a room.
 * Each theme is a [data-theme] token block in styles.css; the theme in use sits on <html data-theme>.
 * index.html sets it before the first paint (same keys and rule as here), so the page never flashes another theme.
 *
 * Only a pick in the theme picker is saved (THEME_KEY), and from then on it is always used. Until then the visitor gets
 * one of DEFAULT_THEMES at random, kept for the tab session (THEME_SESSION_KEY) so a reload does not flip it.
 */

export type ThemeId = 'classic' | 'daylight' | 'midnight' | 'sorbet' | 'snow' | 'holly';
export const THEMES: ThemeId[] = ['classic', 'daylight', 'midnight', 'sorbet', 'snow', 'holly'];
/** The themes a visitor who has not chosen one gets at random (seasonal; see themeDefaults.ts). */
export const DEFAULT_CANDIDATES: readonly ThemeId[] = DEFAULT_THEMES satisfies readonly ThemeId[];
/** The saved choice: set only by a pick in the theme picker. */
export const THEME_KEY = 'tilewise.theme';
/** This tab's random default: kept across reloads in the tab, never taken as a choice. */
export const THEME_SESSION_KEY = 'tilewise.themeSession';

export const isThemeId = (v: unknown): v is ThemeId => THEMES.includes(v as ThemeId);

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
  const start = initialTheme(read('localStorage', THEME_KEY), read('sessionStorage', THEME_SESSION_KEY), painted, Math.random);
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

/** A pick in the theme picker: saved, and used from then on (picking the theme already in use saves it too). */
export function setTheme(id: ThemeId) {
  if (!isThemeId(id) || (id === current && chosen)) return;
  current = id;
  chosen = true;
  write('localStorage', THEME_KEY, id);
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
