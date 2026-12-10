import type { TileId } from '../engine/index.ts';

/*
 * Touch gestures on top of the pointer drag (useTileDrag): pure helpers, so the
 * decisions are unit-testable without a DOM.
 *   long-press   hold a tile without moving: on the table it picks up the whole
 *                set (where the rules let you move it), on the rack it starts a
 *                multi-selection that further taps add to;
 *   flick        a quick downward fling of a tile dragged from the table sends it
 *                back to the rack, wherever it is let go.
 */

/** Hold this long without moving to long-press (ms). */
export const LONG_PRESS_MS = 450;

export interface Sample {
  x: number;
  y: number;
  /** When the pointer was there (ms, the event's timeStamp). */
  t: number;
}

/** Only the last stretch of a drag decides whether it ended in a flick (ms). */
const FLICK_WINDOW = 120;
/** Speed (px/ms) and distance (px) a fling needs; it must head mostly down, toward the rack. */
const FLICK_SPEED = 0.9;
const FLICK_MIN = 28;

/** Did a drag end in a downward flick? `samples` are its pointer positions, oldest first. */
export function isFlick(samples: readonly Sample[]): boolean {
  if (samples.length < 2) return false;
  const end = samples[samples.length - 1];
  const start = samples.find((s) => end.t - s.t <= FLICK_WINDOW) ?? samples[0];
  const dt = end.t - start.t;
  if (dt <= 0) return false;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  return dy >= FLICK_MIN && dy > Math.abs(dx) * 1.2 && Math.hypot(dx, dy) / dt >= FLICK_SPEED;
}

/** What a long-press on `tile` does. */
export type LongPress = 'set' | 'select' | null;

export function longPressAction(opts: {
  tile: TileId;
  /** Index of the table set holding the tile, or -1 when it is on the rack. */
  set: number;
  /** The rules let the viewer move that whole set now (after the opening meld, or a set placed this turn). */
  canMoveSet: boolean;
  /** The tile itself may be moved (drag) now. */
  canDrag: boolean;
}): LongPress {
  if (opts.set >= 0 && opts.canMoveSet) return 'set';
  return opts.canDrag ? 'select' : null;
}

/** A long-press adds the tile to the selection (it stays selected if it already was). */
export function selectHeld(selection: readonly TileId[], tile: TileId): TileId[] {
  return selection.includes(tile) ? [...selection] : [...selection, tile];
}

/** In multi-select, a tap toggles a tile in or out of the selection. */
export function toggleTapped(selection: readonly TileId[], tile: TileId): TileId[] {
  return selection.includes(tile) ? selection.filter((x) => x !== tile) : [...selection, tile];
}

/**
 * Tiles a flick sends back to the rack: only tiles placed on the table this turn
 * (tiles that were there at the start of the turn may never go to a rack). All
 * or nothing, like a block move.
 */
export function flickBack(tiles: readonly TileId[], opts: { inRack: (t: TileId) => boolean; startTable: ReadonlySet<TileId> }): TileId[] {
  if (tiles.length === 0 || tiles.some((t) => opts.inRack(t) || opts.startTable.has(t))) return [];
  return [...tiles];
}
