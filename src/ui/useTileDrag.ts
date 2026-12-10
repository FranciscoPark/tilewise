import { useCallback, useEffect, useRef, useState } from 'react';
import type { Cell, DropTarget, TileId } from '../engine/index.ts';
import { LONG_PRESS_MS, type LongPress, type Sample, isFlick } from './touchGestures.ts';

/*
 * Pointer-events drag and drop: one code path for mouse, pen and touch.
 * Drop zones are plain DOM attributes:
 *   data-drop="rack"   the rack, with data-slot="<row>-<col>" on its slots;
 *   data-drop="table"  the table grid, with data-cw / data-ch (cell size in px):
 *                      the cell under the pointer is computed, so the grid needs no per-cell elements.
 * Two things can be dragged:
 *   a tile             any [data-tile];
 *   a whole set        by its grip bar ([data-set-handle="<index>"]), or by any of its tiles with Shift held.
 * A press without movement counts as a tap (used for tap-to-select).
 * Touch and pen also long-press (hold still, see touchGestures.ts): the caller
 * either turns the press into a set drag or starts a multi-selection. A touch
 * drag of table tiles that ends in a downward flick can be sent back to the rack.
 */

export interface Ghost {
  x: number;
  y: number;
  /** Tiles under the pointer: one for a tile drag, the whole set for a set drag. */
  tiles: TileId[];
  /** For a set drag: which tile of the set the pointer holds (keeps the ghost aligned). */
  grab: number;
}

const THRESHOLD = 6;
const EDGE = 36;

export interface DropHit {
  target: DropTarget;
  key: string;
  /** Rack slot under the pointer, when dropping on the rack. */
  slot?: { r: number; c: number };
  /** Table cell under the pointer, when dropping on the table. */
  cell?: Cell;
}

/** A block lands by its first tile: shift a table cell left by the grabbed tile's offset. */
function groupHit(hit: DropHit, grab: number): DropHit {
  if (!hit.cell || grab <= 0) return hit;
  const cell = { r: hit.cell.r, c: Math.max(0, hit.cell.c - grab) };
  const side = hit.target.zone === 'cell' ? hit.target.side : undefined;
  return { ...hit, cell, target: { zone: 'cell', ...cell, side }, key: `cell:${cell.r}-${cell.c}-${side}` };
}

export function targetAt(x: number, y: number): DropHit | null {
  const els = document.elementsFromPoint(x, y) as HTMLElement[];
  const zone = els.find((el) => el.dataset?.drop);
  if (!zone) return null;
  const drop = zone.dataset.drop!;
  if (drop === 'rack') {
    const slotEl = els.find((el) => el.dataset?.slot !== undefined);
    if (!slotEl) return { target: { zone: 'rack' }, key: 'rack' };
    const [r, c] = slotEl.dataset.slot!.split('-').map(Number);
    return { target: { zone: 'rack' }, key: `slot:${r}-${c}`, slot: { r, c } };
  }
  if (drop === 'table') {
    const box = zone.getBoundingClientRect();
    const cw = Number(zone.dataset.cw);
    const ch = Number(zone.dataset.ch);
    const fx = (x - box.left) / cw;
    const c = Math.floor(fx);
    const r = Math.floor((y - box.top) / ch);
    if (r < 0 || c < 0) return null;
    // Which half of the cell: decides the set a drop into a one-cell gap between two sets joins.
    const side = fx - c < 0.5 ? 'left' : 'right';
    return { target: { zone: 'cell', r, c, side }, key: `cell:${r}-${c}-${side}`, cell: { r, c } };
  }
  return null;
}

/** Scroll the table when a drag comes close to its edge, so far cells stay reachable. */
function edgeScroll(x: number, y: number): boolean {
  const board = document.querySelector<HTMLElement>('[data-autoscroll]');
  if (!board) return false;
  const b = board.getBoundingClientRect();
  if (x < b.left || x > b.right || y < b.top || y > b.bottom) return false;
  const step = (d: number) => (d < EDGE ? Math.ceil((EDGE - d) / 3) : 0);
  const dx = step(b.right - x) - step(x - b.left);
  const dy = step(b.bottom - y) - step(y - b.top);
  board.scrollLeft += dx;
  board.scrollTop += dy;
  return dx !== 0 || dy !== 0;
}

/** Which tile (cell) of a set of `len` tiles is under the pointer at `x`. */
function grabOf(el: HTMLElement, len: number, x: number): number {
  const setEl = el.closest<HTMLElement>('[data-set]');
  const cw = Number(document.querySelector<HTMLElement>('[data-drop="table"]')?.dataset.cw ?? 40);
  const left = setEl?.getBoundingClientRect().left ?? x;
  return Math.max(0, Math.min(len - 1, Math.floor((x - left) / cw)));
}

export interface SetDrag {
  set: number;
  tiles: TileId[];
  /** Index of the tile (cell) of the set the pointer grabbed. */
  grab: number;
}

/** Modifier keys held on a tap (multi-select: Shift = range, Ctrl/Cmd = toggle). */
export interface TapMods {
  shift: boolean;
  toggle: boolean;
}

export function useTileDrag(opts: {
  enabled: boolean;
  canDrag: (id: TileId) => boolean;
  /** Tiles that travel together when `id` is dragged (a multi-selection), or null for just `id`. */
  groupFor?: (id: TileId) => TileId[] | null;
  /** A multi-tile block was dropped. */
  onGroupDrop?: (tiles: TileId[], hit: DropHit) => void;
  /** The set a set-drag would pick up (from its handle index, or the set holding a tile), or null. */
  setFor: (handle: number | null, tile: TileId | null) => { set: number; tiles: TileId[] } | null;
  onDrop: (id: TileId, hit: DropHit) => void;
  onSetDrop: (drag: SetDrag, hit: DropHit) => void;
  onTap: (id: TileId, mods: TapMods) => void;
  /** A touch / pen press held still on a tile: 'set' picks up its set, 'select' was handled (no tap follows), null does nothing. */
  onLongPress?: (id: TileId) => LongPress;
  /** A tile (or block) drag ended in a downward flick: return true when it was sent back to the rack (no drop follows). */
  onFlick?: (tiles: TileId[]) => boolean;
}) {
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [hover, setHover] = useState<DropHit | null>(null);
  const [setDrag, setSetDrag] = useState<SetDrag | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanup.current?.(), []);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    const o = optsRef.current;
    if (!o.enabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const target = e.target as HTMLElement;
    const handleEl = target.closest<HTMLElement>('[data-set-handle]');
    const tileEl = handleEl ? null : target.closest<HTMLElement>('[data-tile]');
    let drag: SetDrag | null = null;
    let id: TileId | null = null;
    let group: TileId[] | null = null;
    const mods: TapMods = { shift: e.shiftKey, toggle: e.ctrlKey || e.metaKey };
    if (handleEl || (tileEl && e.shiftKey && tileEl.closest('[data-drop="table"]'))) {
      const s = o.setFor(handleEl ? Number(handleEl.dataset.setHandle) : null, tileEl?.dataset.tile ?? null);
      if (!s) return;
      drag = { ...s, grab: grabOf((handleEl ?? tileEl)!, s.tiles.length, e.clientX) };
    } else if (tileEl) {
      id = tileEl.dataset.tile!;
      if (!o.canDrag(id)) {
        // Locked tiles can still be tapped (tap-to-insert onto them is handled by the table's click).
        return;
      }
    } else return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    let active = false;
    const hitFor = (x: number, y: number) => {
      const hit = targetAt(x, y);
      if (!drag || !hit?.cell) return hit;
      // A set is placed by its first cell: shift by the grabbed offset.
      const cell = { r: hit.cell.r, c: hit.cell.c - drag.grab };
      return { ...hit, cell, target: { zone: 'cell' as const, ...cell }, key: `set:${cell.r}-${cell.c}` };
    };

    let last = { x: sx, y: sy };
    /**
     * Recent pointer positions (flick detection), timed by each event's own timestamp: when the finger was there, not
     * when this handler got to run (a busy page delays and batches handlers, which would misjudge the flick's speed).
     */
    const samples: Sample[] = [{ x: sx, y: sy, t: e.timeStamp }];
    const touchLike = e.pointerType !== 'mouse';
    /** A long-press fired: the release is not a tap. */
    let held = false;
    const lift = (x: number, y: number) => {
      active = true;
      setGhost({ x, y, tiles: drag ? drag.tiles : (group ?? [id!]), grab: drag ? drag.grab : group ? group.indexOf(id!) : 0 });
      setSetDrag(drag);
      const h = hitFor(x, y);
      setHover((prev) => (prev?.key === h?.key ? prev : h));
    };
    const press =
      id && touchLike && o.onLongPress
        ? window.setTimeout(() => {
            if (active || !id) return;
            const kind = optsRef.current.onLongPress!(id);
            if (!kind) return;
            held = true;
            if (kind !== 'set') return;
            const s = optsRef.current.setFor(null, id);
            if (!s || !tileEl) return;
            // The whole set comes up under the finger at once.
            drag = { ...s, grab: grabOf(tileEl, s.tiles.length, last.x) };
            id = null;
            lift(last.x, last.y);
          }, LONG_PRESS_MS)
        : 0;
    // Keep scrolling while the pointer rests near the table's edge, not only while it moves.
    const tick = window.setInterval(() => {
      if (!active || !edgeScroll(last.x, last.y)) return;
      const h = hitFor(last.x, last.y);
      setHover((prev) => (prev?.key === h?.key ? prev : h));
    }, 40);

    const move = (ev: PointerEvent) => {
      last = { x: ev.clientX, y: ev.clientY };
      samples.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
      if (samples.length > 8) samples.shift();
      if (!active && Math.hypot(ev.clientX - sx, ev.clientY - sy) < THRESHOLD) return;
      if (!active) {
        window.clearTimeout(press);
        // The block is decided when the drag starts (a long-press may just have grown the selection).
        if (id && !drag) {
          const g = optsRef.current.groupFor?.(id) ?? null;
          group = g && g.length > 1 ? g : null;
        }
      }
      edgeScroll(ev.clientX, ev.clientY);
      lift(ev.clientX, ev.clientY);
    };
    const up = (ev: PointerEvent) => {
      done();
      if (active) {
        samples.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp });
        // Flicking is a touch / pen gesture: a fast mouse drag is still an ordinary drop.
        if (!drag && id && touchLike && isFlick(samples) && optsRef.current.onFlick?.(group ?? [id])) return;
        const hit = hitFor(ev.clientX, ev.clientY);
        if (hit && drag) optsRef.current.onSetDrop(drag, hit);
        else if (hit && group) optsRef.current.onGroupDrop?.(group, groupHit(hit, group.indexOf(id!)));
        else if (hit && id) optsRef.current.onDrop(id, hit);
      } else if (id && !held) {
        optsRef.current.onTap(id, mods);
      }
    };
    const done = () => {
      window.clearInterval(tick);
      window.clearTimeout(press);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', done);
      setGhost(null);
      setHover(null);
      setSetDrag(null);
      cleanup.current = null;
    };
    cleanup.current?.();
    cleanup.current = done;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', done);
  }, []);

  return { ghost, hover, hoverKey: hover?.key ?? null, setDrag, onPointerDown };
}
