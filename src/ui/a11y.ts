import { useSyncExternalStore } from 'react';

/*
 * Accessibility settings: personal display choices, remembered per browser and never sent to a room (like the theme).
 *   shapes   bigger shape marks on tiles, so colours can be told apart by shape alone;
 *   text     text size (the browser's own font size stays the base: Normal is 100% of it);
 *   tiles    tile size on the table, the rack and in mini tiles;
 *   motion   'system' follows the operating system's reduced-motion setting, 'reduce' forces it on.
 * Each choice sits on <html> as a data attribute that styles.css reads. index.html sets them from storage before the
 * first paint (same keys and values as here), so the page never flashes another size.
 */

export type TextSize = 'normal' | 'large' | 'larger';
export type TileSize = 'normal' | 'large';
export type Motion = 'system' | 'reduce';
export interface A11yPrefs {
  shapes: boolean;
  text: TextSize;
  tiles: TileSize;
  motion: Motion;
}

export const TEXT_SIZES: TextSize[] = ['normal', 'large', 'larger'];
export const TILE_SIZES: TileSize[] = ['normal', 'large'];
export const DEFAULT_A11Y: A11yPrefs = { shapes: false, text: 'normal', tiles: 'normal', motion: 'system' };
export const A11Y_KEYS = { shapes: 'tilewise.shapes', text: 'tilewise.textSize', tiles: 'tilewise.tileSize', motion: 'tilewise.motion' } as const;
/** How much bigger a large tile is than a normal one (table, rack and mini tiles). */
export const LARGE_TILE_SCALE = 1.25;

type Store = Pick<Storage, 'getItem'> | null | undefined;

/** The saved settings; anything missing or unknown falls back to the default. */
export function loadA11y(storage: Store = globalThis.localStorage): A11yPrefs {
  const get = (k: string) => {
    try {
      return storage?.getItem(k) ?? null;
    } catch {
      return null;
    }
  };
  const text = get(A11Y_KEYS.text);
  const tiles = get(A11Y_KEYS.tiles);
  return {
    shapes: get(A11Y_KEYS.shapes) === '1',
    text: TEXT_SIZES.includes(text as TextSize) ? (text as TextSize) : DEFAULT_A11Y.text,
    tiles: TILE_SIZES.includes(tiles as TileSize) ? (tiles as TileSize) : DEFAULT_A11Y.tiles,
    motion: get(A11Y_KEYS.motion) === 'reduce' ? 'reduce' : 'system',
  };
}

/** The <html> data attributes for a set of choices (a default leaves its attribute off). */
export function a11yAttrs(p: A11yPrefs): Record<'shapes' | 'text' | 'tiles' | 'motion', string | undefined> {
  return {
    shapes: p.shapes ? 'on' : undefined,
    text: p.text === 'normal' ? undefined : p.text,
    tiles: p.tiles === 'normal' ? undefined : p.tiles,
    motion: p.motion === 'reduce' ? 'reduce' : undefined,
  };
}

let current = loadA11y();
const listeners = new Set<() => void>();

export function getA11y(): A11yPrefs {
  return current;
}

export function setA11y(patch: Partial<A11yPrefs>) {
  const next = { ...current, ...patch };
  if (!TEXT_SIZES.includes(next.text) || !TILE_SIZES.includes(next.tiles) || (next.motion !== 'system' && next.motion !== 'reduce')) return;
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  try {
    const s = globalThis.localStorage;
    s?.setItem(A11Y_KEYS.shapes, next.shapes ? '1' : '0');
    s?.setItem(A11Y_KEYS.text, next.text);
    s?.setItem(A11Y_KEYS.tiles, next.tiles);
    s?.setItem(A11Y_KEYS.motion, next.motion);
  } catch {
    /* blocked storage: in-memory only */
  }
  applyA11y(next);
  for (const l of listeners) l();
}

export function subscribeA11y(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Puts the choices on <html> (styles.css reads them). */
export function applyA11y(p: A11yPrefs = current) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  for (const [k, v] of Object.entries(a11yAttrs(p))) {
    if (v === undefined) delete root.dataset[k];
    else root.dataset[k] = v;
  }
}

export function useA11y(): A11yPrefs {
  return useSyncExternalStore(subscribeA11y, getA11y, getA11y);
}

/* ---------------- reduced motion: the system setting, or forced on here ---------------- */

const REDUCE_QUERY = '(prefers-reduced-motion: reduce)';
const systemQuery = () => (typeof matchMedia === 'function' ? matchMedia(REDUCE_QUERY) : null);

export function systemReducesMotion(): boolean {
  try {
    return !!systemQuery()?.matches;
  } catch {
    return false;
  }
}

/** Less motion: the system asks for it, or the player forced it on. */
export function reducesMotion(): boolean {
  return current.motion === 'reduce' || systemReducesMotion();
}

const subscribeMotion = (cb: () => void) => {
  const q = systemQuery();
  q?.addEventListener('change', cb);
  const off = subscribeA11y(cb);
  return () => {
    q?.removeEventListener('change', cb);
    off();
  };
};

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeMotion, reducesMotion, reducesMotion);
}

export function useSystemReducedMotion(): boolean {
  return useSyncExternalStore(subscribeMotion, systemReducesMotion, systemReducesMotion);
}
