/**
 * Sound cues, synthesised with WebAudio (no audio files, no dependencies).
 *
 * - Quiet by default: a low master volume; a mute toggle remembered in localStorage.
 * - The AudioContext is created lazily on the first user gesture (browser autoplay
 *   policies), never at import time.
 * - Nothing plays while the tab is hidden, except the "your turn" cue.
 * - Tile landings never pile up into noise: within a short window only the first one sounds.
 *
 * Every call to play() is reported to `window.__tilewiseSoundSpy` when a test
 * installs one, so browser tests can check which cues fire without hearing them.
 */
export type Cue = 'yourTurn' | 'place' | 'invalid' | 'warning' | 'win' | 'lose' | 'snap' | 'lastTile' | 'emote';

export const SOUND_MUTE_KEY = 'tilewise.soundMuted';
/** Master volume (0..1). Kept low on purpose. */
const VOLUME = 0.18;

/* ---------------- mute preference ---------------- */

function loadMuted(): boolean {
  try {
    return globalThis.localStorage?.getItem(SOUND_MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

let muted = loadMuted();
const listeners = new Set<() => void>();

export function isMuted(): boolean {
  return muted;
}

export function setMuted(on: boolean) {
  if (on === muted) return;
  muted = on;
  try {
    globalThis.localStorage?.setItem(SOUND_MUTE_KEY, on ? '1' : '0');
  } catch {
    /* blocked storage: in-memory only */
  }
  if (!on) unlock();
  for (const l of listeners) l();
}

export function subscribeMuted(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Re-read the stored preference (tests; another tab changing it). */
export function reloadMuted() {
  const m = loadMuted();
  if (m === muted) return;
  muted = m;
  for (const l of listeners) l();
}

/* ---------------- audio context (lazy) ---------------- */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

/** Create / resume the AudioContext. Only effective inside a user gesture. */
export function unlock() {
  if (muted) return;
  try {
    const AC: typeof AudioContext | undefined = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
    if (!AC) return;
    if (!ctx) {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = VOLUME;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') void ctx.resume();
  } catch {
    /* no audio */
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const gesture = () => {
    unlock();
    if (ctx && ctx.state === 'running') for (const ev of GESTURES) window.removeEventListener(ev, gesture, true);
  };
  const GESTURES = ['pointerdown', 'keydown', 'touchend'] as const;
  for (const ev of GESTURES) window.addEventListener(ev, gesture, true);
  window.addEventListener('storage', (e) => e.key === SOUND_MUTE_KEY && reloadMuted());
}

/* ---------------- synthesis ---------------- */

interface Note {
  /** Start offset (s). */
  at: number;
  freq: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
  /** Glide to this frequency over the note. */
  to?: number;
  /** Low-pass cutoff (Hz) to soften buzzy waveforms. */
  lp?: number;
}

// Original little motifs (frequencies in Hz).
const CUES: Record<Cue, Note[]> = {
  // Rising two-note chime.
  yourTurn: [
    { at: 0, freq: 659.3, dur: 0.16, type: 'sine', gain: 0.9 },
    { at: 0.13, freq: 987.8, dur: 0.28, type: 'sine', gain: 0.8 },
  ],
  // Soft wooden "tock".
  place: [{ at: 0, freq: 540, to: 320, dur: 0.07, type: 'triangle', gain: 0.9 }],
  // A set clicks into place: the tock, then a soft high tick a beat later.
  snap: [
    { at: 0, freq: 620, to: 360, dur: 0.06, type: 'triangle', gain: 0.8 },
    { at: 0.055, freq: 1568, dur: 0.07, type: 'sine', gain: 0.32 },
  ],
  // The last tile leaves the rack: a short, slightly bigger sparkle.
  lastTile: [
    { at: 0, freq: 587.3, dur: 0.1, type: 'triangle', gain: 0.7 },
    { at: 0.07, freq: 880, dur: 0.1, type: 'triangle', gain: 0.7 },
    { at: 0.14, freq: 1174.7, dur: 0.24, type: 'sine', gain: 0.6 },
  ],
  // Someone else's reaction pops up: one soft, short bubble note (the only cue a spectator hears).
  emote: [{ at: 0, freq: 880, to: 1046.5, dur: 0.09, type: 'sine', gain: 0.4 }],
  // Low double buzz, filtered.
  invalid: [
    { at: 0, freq: 196, dur: 0.1, type: 'square', gain: 0.45, lp: 900 },
    { at: 0.13, freq: 165, dur: 0.14, type: 'square', gain: 0.45, lp: 900 },
  ],
  // Two quick ticks.
  warning: [
    { at: 0, freq: 1318.5, dur: 0.05, type: 'sine', gain: 0.7 },
    { at: 0.16, freq: 1318.5, dur: 0.05, type: 'sine', gain: 0.7 },
  ],
  // Bright rising arpeggio.
  win: [
    { at: 0, freq: 523.3, dur: 0.14, type: 'triangle', gain: 0.8 },
    { at: 0.11, freq: 659.3, dur: 0.14, type: 'triangle', gain: 0.8 },
    { at: 0.22, freq: 784, dur: 0.14, type: 'triangle', gain: 0.8 },
    { at: 0.33, freq: 1046.5, dur: 0.42, type: 'triangle', gain: 0.85 },
  ],
  // Gentle falling phrase.
  lose: [
    { at: 0, freq: 440, dur: 0.2, type: 'sine', gain: 0.7 },
    { at: 0.18, freq: 370, dur: 0.2, type: 'sine', gain: 0.7 },
    { at: 0.36, freq: 293.7, to: 277.2, dur: 0.45, type: 'sine', gain: 0.7 },
  ],
};

function render(notes: Note[]) {
  if (!ctx || !master || ctx.state !== 'running') return;
  const t0 = ctx.currentTime + 0.01;
  for (const n of notes) {
    const start = t0 + n.at;
    const end = start + n.dur;
    const osc = ctx.createOscillator();
    osc.type = n.type ?? 'sine';
    osc.frequency.setValueAtTime(n.freq, start);
    if (n.to) osc.frequency.exponentialRampToValueAtTime(n.to, end);
    const env = ctx.createGain();
    const peak = n.gain ?? 0.8;
    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(peak, start + Math.min(0.012, n.dur / 4));
    env.gain.exponentialRampToValueAtTime(0.0001, end);
    let node: AudioNode = osc;
    if (n.lp) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = n.lp;
      osc.connect(f);
      node = f;
    }
    node.connect(env);
    env.connect(master);
    osc.start(start);
    osc.stop(end + 0.02);
  }
}

/** Cues for tiles landing: when several fire close together (a block of tiles, quick taps) only the first sounds. */
const TAPS: ReadonlySet<Cue> = new Set(['place', 'snap', 'lastTile']);
const TAP_GAP_MS = 90;
let lastTap = -Infinity;

/**
 * Play a cue. Returns whether it was allowed to sound (not muted, and the tab is
 * visible or the cue is "your turn"); it may still be silent before the first gesture.
 */
export function play(cue: Cue): boolean {
  const hidden = typeof document !== 'undefined' && document.hidden === true;
  let allowed = !muted && (!hidden || cue === 'yourTurn');
  let throttled = false;
  if (allowed && TAPS.has(cue)) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    throttled = now - lastTap < TAP_GAP_MS;
    if (throttled) allowed = false;
    else lastTap = now;
  }
  try {
    const spy = (globalThis as any).__tilewiseSoundSpy;
    if (typeof spy === 'function') spy(cue, throttled ? { played: false, muted, hidden, throttled } : { played: allowed, muted, hidden });
  } catch {
    /* test hook */
  }
  if (!allowed) return false;
  try {
    render(CUES[cue]);
  } catch {
    /* audio failure is never fatal */
  }
  return true;
}
