import { type Action, type GameState, type UndoHistory, type Working, checkTurn, reducer, sketchIssue } from '../engine/index.ts';
import { type PublicGame, localState } from '../net/protocol.ts';

/*
 * Practice mode: on your own turn, try ideas on a private copy of the table and
 * rack. Pure functions over that copy (the "sketch"), so Reset / Keep are
 * unit-testable. Nothing here dispatches or sends anything: the real turn only
 * changes when the caller applies `keepAction`, which the engine checks again.
 */

export interface Sketch {
  /** The real working copy when practice started: Reset and Practice off return to exactly this. */
  real: Working;
  working: Working;
  undo?: UndoHistory;
}

const copy = (w: Working): Working => ({ table: w.table.map((s) => [...s]), rack: [...w.rack], pos: w.pos.map((p) => ({ r: p.r, c: p.c })) });

export function startSketch(real: Working): Sketch {
  return { real: copy(real), working: copy(real) };
}

/** Reset: back to the real turn as it was when practice started. */
export function resetSketch(s: Sketch): Sketch {
  return startSketch(s.real);
}

/** The sketch as a game state. With `free`, the opening meld does not hold anything back (try anything). */
function sketchState(view: PublicGame, s: Sketch, free: boolean): GameState {
  const st = localState(view, s.working, s.undo);
  if (!free) return st;
  return { ...st, players: st.players.map((p, i) => (i === view.mySeat ? { ...p, hasMelded: true } : p)) };
}

/** Actions that edit the sketch (everything else, like End turn or Draw, is unavailable while practising). */
const EDITS = new Set<Action['type']>(['move', 'moveMany', 'moveSet', 'undoStep', 'redoStep', 'undoTurn']);

export interface SketchError {
  text: string;
  code: string | null;
  params: Record<string, number> | null;
}

/** Apply a table / rack edit to the sketch. A refused move leaves it unchanged and says why. */
export function applyToSketch(view: PublicGame, s: Sketch, action: Action): { sketch: Sketch; error: SketchError | null } {
  if (!EDITS.has(action.type)) return { sketch: s, error: null };
  const next = reducer(sketchState(view, s, true), action);
  if (next.error) return { sketch: s, error: { text: next.error, code: next.errorCode ?? null, params: next.errorParams ?? null } };
  return { sketch: { ...s, working: next.working, undo: next.undo }, error: null };
}

/** Has the sketch moved away from the real turn? */
export function sketchChanged(s: Sketch): boolean {
  return JSON.stringify(s.working) !== JSON.stringify(s.real);
}

/**
 * Why "Keep this" is not possible, or null when it is: the engine's sketchIssue under the real rules, and every set on
 * the sketch must be valid (a legal turn so far; the opening meld may still be short, more can follow).
 */
export function keepIssue(view: PublicGame, s: Sketch): { code: string; error: string; params?: Record<string, number> } | null {
  const st = sketchState(view, s, false);
  const issue = sketchIssue(st, s.working);
  if (issue) return issue;
  const bad = checkTurn(st, s.working).sets.length;
  return bad ? { code: 'invalid-set', error: 'Invalid sets on the table', params: { count: bad } } : null;
}

/** The real action that takes the sketch over as your moves so far. */
export function keepAction(s: Sketch): Action {
  return { type: 'applyWorking', working: copy(s.working) };
}
