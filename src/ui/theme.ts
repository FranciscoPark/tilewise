import { useSyncExternalStore } from 'react';

/*
 * The colour theme: a personal display choice, remembered per browser and never sent to a room.
 * Each theme is a [data-theme] token block in styles.css; the choice sits on <html data-theme>.
 * index.html sets it from storage before the first paint, so the page never flashes another theme.
 */

export type ThemeId = 'classic' | 'daylight' | 'midnight' | 'sorbet';
export const THEMES: ThemeId[] = ['classic', 'daylight', 'midnight', 'sorbet'];
export const DEFAULT_THEME: ThemeId = 'classic';
export const THEME_KEY = 'tilewise.theme';

export const isThemeId = (v: unknown): v is ThemeId => THEMES.includes(v as ThemeId);

function loadTheme(): ThemeId {
  try {
    const saved = globalThis.localStorage?.getItem(THEME_KEY);
    return isThemeId(saved) ? saved : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

let current = loadTheme();
const listeners = new Set<() => void>();

export function getTheme(): ThemeId {
  return current;
}

export function setTheme(id: ThemeId) {
  if (id === current || !isThemeId(id)) return;
  current = id;
  try {
    globalThis.localStorage?.setItem(THEME_KEY, id);
  } catch {
    /* blocked storage: in-memory only */
  }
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
