import { type RuleSet, type TileId, analyzeSet } from '../engine/index.ts';
import { type Cue, play } from './sound.ts';

/**
 * When the board plays which sound cue: pure diffing of two render snapshots,
 * so the wiring is unit-testable without a DOM. The "your turn" cue is not here:
 * it rides on the existing turn-cue trigger (turnCue.ts / Board) via yourTurnSound().
 */
export interface SoundSnapshot {
  /** myTurnKey(view, round): non-null while it is the viewer's turn. */
  turnKey: string | null;
  /** Seconds left on the current turn clock, or null. */
  remaining: number | null;
  /** Text of the error toast, or null. */
  error: string | null;
  phase: 'playing' | 'finished';
  /** Round winner once finished. */
  winner: number | null;
  mySeat: number;
  /** Counter bumped by the viewer's own table edits (drag / tap moves). */
  edits: number;
  /** Identity of the viewer's working table + rack. */
  workingKey: string;
  /** Keys of the valid sets on the viewer's working table (see validSetKeys). */
  validSets?: readonly string[];
  /** Tiles left on the viewer's working rack while it is their turn, else null. */
  rackLeft?: number | null;
  /** Counter bumped by the viewer's own rack rearrangements (local only, any time). */
  rackMoves?: number;
}

/** One key per valid set of 3+ tiles on a table (its tiles, sorted). */
export function validSetKeys(table: readonly (readonly TileId[])[], rules: RuleSet): string[] {
  return table.filter((s) => s.length >= 3 && analyzeSet([...s], rules).valid).map((s) => [...s].sort().join(','));
}

/** Valid sets in `next` that were not valid (or not there) in `prev`: the sets that just clicked into place. */
export function newlyValid(prev: readonly string[] | undefined, next: readonly string[] | undefined): string[] {
  const before = new Set(prev ?? []);
  return (next ?? []).filter((k) => !before.has(k));
}

/** Seconds left at which the turn-timer warning sounds. */
export const WARN_AT = 10;

export function cuesBetween(prev: SoundSnapshot | null, next: SoundSnapshot): Cue[] {
  // First render (joining, reconnecting, reloading): never replay anything.
  if (!prev) return [];
  const out: Cue[] = [];
  // A tile placed: the viewer moved something and the table actually changed (a refused move does not count).
  // One cue per move: the last tile leaving the rack, else a set becoming valid, else the plain click.
  if (next.turnKey !== null && next.turnKey === prev.turnKey && next.edits !== prev.edits && next.workingKey !== prev.workingKey) {
    if (prev.rackLeft && next.rackLeft === 0) out.push('lastTile');
    else if (newlyValid(prev.validSets, next.validSets).length > 0) out.push('snap');
    else out.push('place');
  } else if ((next.rackMoves ?? 0) !== (prev.rackMoves ?? 0)) out.push('place');
  // A refused move or End turn: a new error message appears.
  if (next.error && next.error !== prev.error) out.push('invalid');
  // The turn clock crosses 10 s on the viewer's own turn (once per turn).
  if (next.turnKey !== null && next.turnKey === prev.turnKey && next.remaining !== null && prev.remaining !== null && prev.remaining > WARN_AT && next.remaining <= WARN_AT && next.remaining > 0) out.push('warning');
  // The round ends: a win or a loss for the viewer (spectators hear nothing).
  if (prev.phase === 'playing' && next.phase === 'finished' && next.mySeat >= 0) out.push(next.winner === next.mySeat ? 'win' : 'lose');
  return out;
}

/** Play the cues for a render-to-render change. */
export function emitSoundCues(prev: SoundSnapshot | null, next: SoundSnapshot): Cue[] {
  const cues = cuesBetween(prev, next);
  for (const c of cues) play(c);
  return cues;
}

/** The turn has come to the viewer (fires even in a background tab). */
export function yourTurnSound() {
  play('yourTurn');
}
