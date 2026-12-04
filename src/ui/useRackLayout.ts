import { useCallback, useEffect, useRef, useState } from 'react';
import type { RuleSet, TileId } from '../engine/index.ts';
import { rackArrangement } from '../net/storage.ts';
import { type RackLayout, type SlotPos, deserialize, emptyLayout, placeTile, positions, reconcile, serialize, sortLayout, tilesOf } from './rackLayout.ts';

/**
 * Keeps the slot arrangement of the viewer's rack in step with the tiles they
 * hold. The layout is reconciled during render (so a drawn tile never flashes
 * in the wrong place), remembers where tiles sat while they visit the table
 * (so Undo puts them back), and is saved to localStorage when a key is given.
 */
export function useRackLayout(held: readonly TileId[], rules: RuleSet, storageKey: string | null) {
  const [, bump] = useState(0);
  const state = useRef<{ layout: RackLayout; remembered: Map<TileId, SlotPos>; key: string | null; heldKey: string } | null>(null);
  /** A tile coming back from the table to a chosen slot. */
  const pending = useRef<{ tile: TileId; to: SlotPos } | null>(null);

  if (!state.current || state.current.key !== storageKey) {
    const saved = storageKey ? deserialize(rackArrangement.load(storageKey)) : null;
    state.current = { layout: saved ?? emptyLayout(), remembered: new Map(), key: storageKey, heldKey: '\u0000' };
  }
  const s = state.current;
  const heldKey = held.join(',');
  if (s.heldKey !== heldKey) {
    s.heldKey = heldKey;
    const remembered = new Map([...s.remembered, ...positions(s.layout)]);
    let next = reconcile(s.layout, held, { remembered });
    // A drop target only applies to the very next change of hand; a rejected move must not leave it behind.
    const p = pending.current;
    pending.current = null;
    if (p && held.includes(p.tile) && !s.layout.cells.some((row) => row.includes(p.tile))) next = placeTile(next, p.tile, p.to);
    s.remembered = remembered;
    s.layout = next;
  }

  const layout = s.layout;
  useEffect(() => {
    if (storageKey) rackArrangement.save(storageKey, serialize(layout));
  }, [layout, storageKey]);

  const set = useCallback((l: RackLayout) => {
    state.current!.layout = l;
    bump((x) => x + 1);
  }, []);

  /** Move a rack tile to a slot (local only). */
  const place = useCallback((tile: TileId, to: SlotPos) => set(placeTile(state.current!.layout, tile, to)), [set]);
  /** Ask for a tile that is about to arrive from the table to land in this slot. */
  const expect = useCallback((tile: TileId, to: SlotPos) => {
    pending.current = { tile, to };
  }, []);
  const sort = useCallback(
    (by: 'color' | 'number') => {
      set(sortLayout(tilesOf(state.current!.layout), by, rules));
    },
    [rules, set],
  );

  return { layout, place, expect, sort, setLayout: set };
}
