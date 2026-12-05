import { isMuted } from './sound.ts';

/**
 * Short vibrations for touch play (select, drop, a refused move) through
 * navigator.vibrate, where the device has it (not iOS Safari).
 *
 * Off while sound is off or the player prefers reduced motion; never throws.
 */
export type Haptic = 'select' | 'drop' | 'invalid';

const PATTERNS: Record<Haptic, number | number[]> = {
  select: 12,
  drop: 18,
  invalid: [28, 40, 28],
};

function reducedMotion(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Vibrate for `kind`. Returns whether a vibration was asked for. */
export function haptic(kind: Haptic): boolean {
  if (isMuted() || reducedMotion()) return false;
  try {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
    return navigator.vibrate(PATTERNS[kind]) !== false;
  } catch {
    return false;
  }
}
