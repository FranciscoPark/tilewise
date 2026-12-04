/**
 * "Your turn" cue trigger: pure logic, so it can be unit tested without a DOM.
 *
 * A turn start is identified by (round, turn number). The cue fires when the
 * viewer's turn key appears and differs from the last one cued, so it fires
 * once per turn start and never again for the same turn: not on re-render, not
 * after Undo turn or a rejected End turn (the turn number does not change),
 * and not after a reconnect or reload (the last key is kept in sessionStorage).
 */
export interface CueView {
  phase: 'playing' | 'finished';
  current: number;
  mySeat: number;
  turn: number;
}

/** The viewer's current turn as a key, or null when it is not their turn. */
export function myTurnKey(view: CueView, round: number | string): string | null {
  if (view.phase !== 'playing' || view.mySeat < 0 || view.current !== view.mySeat) return null;
  return `${round}:${view.turn}`;
}

/** Should the cue fire for `key`, given the last key cued? Returns the key to remember. */
export function nextCue(last: string | null, key: string | null): { fire: boolean; last: string | null } {
  if (key === null || key === last) return { fire: false, last };
  return { fire: true, last: key };
}

/** sessionStorage helpers that never throw. */
export const cueMemory = {
  load(storageKey: string | null): string | null {
    if (!storageKey) return null;
    try {
      return sessionStorage.getItem(storageKey);
    } catch {
      return null;
    }
  },
  save(storageKey: string | null, value: string | null) {
    if (!storageKey || value === null) return;
    try {
      sessionStorage.setItem(storageKey, value);
    } catch {
      /* private mode: in-memory only */
    }
  },
};

/** A short haptic buzz where supported (not iOS Safari); fails silently. */
export function buzz(ms = 150) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(ms);
  } catch {
    /* unsupported */
  }
}
