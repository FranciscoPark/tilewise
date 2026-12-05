import { useSyncExternalStore } from 'react';

/*
 * The polite live region: one place every screen sends short messages for screen readers (turn changes, what an
 * opponent played, why a set is invalid, a hint, reconnecting, the results). Messages are coalesced so fast computer
 * turns never flood it: what arrives within a short window is read as one message, a burst of more than MAX_PARTS keeps
 * only the newest few behind a count, and a new message is never read sooner than MIN_GAP_MS after the last one.
 */

/** Messages that arrive within this long of the first one are read together (ms). */
export const WINDOW_MS = 400;
/** Never two messages closer than this (ms). */
export const MIN_GAP_MS = 1200;
/** At most this many parts in one message; older ones are summed up as "N more". */
export const MAX_PARTS = 3;

/** One message from a batch: up to MAX_PARTS parts read in order, older ones folded into `more(n)`. */
export function combine(parts: readonly string[], more: (n: number) => string): string {
  const uniq = parts.filter((p, i) => p && parts.indexOf(p) === i);
  if (uniq.length <= MAX_PARTS) return uniq.join(' ');
  const keep = uniq.slice(-(MAX_PARTS - 1));
  return [more(uniq.length - keep.length), ...keep].join(' ');
}

export interface Clock {
  now: () => number;
  setTimeout: (f: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
}

/** Collects messages and hands each coalesced one to `say`. */
export class Announcer {
  private parts: { text: string; key?: string }[] = [];
  private timer: unknown = null;
  private last = -Infinity;
  constructor(
    private say: (text: string) => void,
    private more: (n: number) => string,
    private clock: Clock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (id) => clearTimeout(id as number) },
  ) {}

  /** Queue a message; one with the same `key` as a waiting one replaces it (a selection count, a set's position). */
  push(text: string, key?: string) {
    if (!text) return;
    if (key) this.parts = this.parts.filter((p) => p.key !== key);
    // A sentence ends before the next part starts.
    this.parts.push({ text: /[.!?…。]$/.test(text) ? text : `${text}.`, key });
    if (this.timer !== null) return;
    const wait = Math.max(WINDOW_MS, this.last + MIN_GAP_MS - this.clock.now());
    this.timer = this.clock.setTimeout(() => this.flush(), wait);
  }

  /** Read what is waiting now. */
  flush() {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    if (!this.parts.length) return;
    const text = combine(
      this.parts.map((p) => p.text),
      this.more,
    );
    this.parts = [];
    this.last = this.clock.now();
    this.say(text);
  }

  /** Forget what is waiting (leaving a screen). */
  clear() {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.parts = [];
  }
}

/* ---------------- the page's live region ---------------- */

let spoken = { text: '', n: 0 };
const listeners = new Set<() => void>();
let moreText: (n: number) => string = (n) => `${n} more.`;

const page = new Announcer(
  (text) => {
    spoken = { text, n: spoken.n + 1 };
    for (const l of listeners) l();
  },
  (n) => moreText(n),
);

/** Say something politely (coalesced; see Announcer). A `key` lets a newer message of the same kind replace one still waiting. */
export function announce(text: string, key?: string) {
  page.push(text, key);
}

/** The words for "N more" in the current language (set by the live region component). */
export function setMoreText(f: (n: number) => string) {
  moreText = f;
}

export function clearAnnouncements() {
  page.clear();
}

const getSpoken = () => spoken;
export function useSpoken(): { text: string; n: number } {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getSpoken,
    getSpoken,
  );
}
