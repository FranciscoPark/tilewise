import { describe, expect, it } from 'vitest';
import { STANDARD_RULES, createGame, tileId as t } from '../../engine/index.ts';
import { rackArrangement } from '../../net/storage.ts';
import {
  DEAL_COLS,
  MIN_COLS,
  RACK_ROWS,
  colsOf,
  deserialize,
  emptyLayout,
  findTile,
  placeTile,
  positions,
  reconcile,
  serialize,
  sortBlocks,
  sortLayout,
  tilesOf,
} from '../rackLayout.ts';

const rules = STANDARD_RULES;
const game = () => createGame({ seed: 'rack', players: [{ name: 'A', isBot: false }, { name: 'B', isBot: true }] });
const hand14 = () => game().players[0].rack;
/** Tiles from the pool (never in the hand). */
const pool = (k: number) => game().pool.slice(0, k);

describe('rack slots: dealing and drawing', () => {
  it('a 14-tile hand fills the top row (10) then the second row (4)', () => {
    const hand = hand14();
    const l = reconcile(emptyLayout(), hand);
    expect(l.cells).toHaveLength(RACK_ROWS);
    expect(colsOf(l)).toBe(MIN_COLS);
    expect(l.cells[0].slice(0, DEAL_COLS)).toEqual(hand.slice(0, 10));
    expect(l.cells[1].slice(0, 4)).toEqual(hand.slice(10));
    expect(l.cells[0].slice(DEAL_COLS).every((c) => c === null)).toBe(true);
  });

  it('a drawn tile goes to the first free slot and nothing else moves', () => {
    const hand = hand14();
    let l = reconcile(emptyLayout(), hand);
    // The player parks a tile in the far corner of the second row.
    l = placeTile(l, hand[0], { r: 1, c: 12 });
    const before = positions(l);
    const [drawn, drawn2] = pool(2);
    l = reconcile(l, [...hand, drawn]);
    expect(findTile(l, drawn)).toEqual({ r: 0, c: 0 }); // the gap the parked tile left
    for (const [id, pos] of before) expect(findTile(l, id)).toEqual(pos);
    l = reconcile(l, [...hand, drawn, drawn2]);
    expect(findTile(l, drawn2)).toEqual({ r: 0, c: 10 });
  });

  it('tiles back from the table (Undo) return to their previous slots', () => {
    const hand = hand14();
    let l = reconcile(emptyLayout(), hand);
    l = placeTile(l, hand[3], { r: 1, c: 9 });
    const remembered = positions(l);
    const played = [hand[3], hand[5]];
    l = reconcile(l, hand.filter((x) => !played.includes(x)), { remembered });
    expect(findTile(l, hand[3])).toBeNull();
    l = reconcile(l, hand, { remembered });
    expect(findTile(l, hand[3])).toEqual({ r: 1, c: 9 });
    expect(findTile(l, hand[5])).toEqual({ r: 0, c: 5 });
  });

  it('grows past two rows of 14 with more columns and holds 30+ tiles', () => {
    const many = [...hand14(), ...pool(18)];
    expect(many.length).toBe(32);
    let l = reconcile(emptyLayout(), many.slice(0, 14));
    l = reconcile(l, many);
    expect(l.cells).toHaveLength(2);
    expect(colsOf(l)).toBe(16);
    expect(tilesOf(l).sort()).toEqual([...many].sort());
    // Shrinks back (only trailing empty columns) when the hand gets smaller.
    l = reconcile(l, many.slice(0, 14));
    expect(colsOf(l)).toBe(MIN_COLS);
  });

  it('a big fresh hand is dealt evenly across both rows', () => {
    const many = Array.from({ length: 13 }, (_, i) => t('teal', i + 1, 1)).concat(Array.from({ length: 13 }, (_, i) => t('amber', i + 1, 1)), [t('plum', 1, 1), t('plum', 2, 1), t('plum', 3, 1), t('plum', 4, 1)]);
    const l = reconcile(emptyLayout(), many);
    expect(colsOf(l)).toBe(15);
    expect(l.cells.every((row) => row.every((c) => c !== null))).toBe(true);
  });
});

describe('rack slots: placing', () => {
  const row = (ids: (string | null)[]) => ids;
  const base = () => {
    const l = emptyLayout(6);
    l.cells[0] = row(['a', 'b', 'c', null, 'd', null]);
    l.cells[1] = row([null, 'e', null, null, null, null]);
    return l;
  };

  it('moves a tile into an empty slot in the other row and leaves a gap behind', () => {
    const l = placeTile(base(), 'b', { r: 1, c: 4 });
    expect(l.cells[0]).toEqual(['a', null, 'c', null, 'd', null]);
    expect(l.cells[1]).toEqual([null, 'e', null, null, 'b', null]);
  });

  it('dropping on an occupied slot inserts and shifts neighbours right into the next gap', () => {
    const l = placeTile(base(), 'e', { r: 0, c: 1 });
    expect(l.cells[0]).toEqual(['a', 'e', 'b', 'c', 'd', null]);
    expect(l.cells[1].every((c) => c === null)).toBe(true);
  });

  it('shifts left when there is no gap to the right', () => {
    const l = emptyLayout(4);
    l.cells[0] = ['a', null, 'b', 'c'];
    const out = placeTile(l, 'x', { r: 0, c: 3 });
    expect(out.cells[0]).toEqual(['a', 'b', 'c', 'x']);
  });

  it('a full row widens the tray', () => {
    const l = emptyLayout(3);
    l.cells[0] = ['a', 'b', 'c'];
    const out = placeTile(l, 'x', { r: 0, c: 1 });
    expect(colsOf(out)).toBe(4);
    expect(out.cells[0]).toEqual(['a', 'x', 'b', 'c']);
    expect(out.cells[1]).toEqual([null, null, null, null]);
  });

  it('moving within a row reuses the slot the tile left', () => {
    const l = placeTile(base(), 'a', { r: 0, c: 2 });
    expect(l.cells[0]).toEqual([null, 'b', 'a', 'c', 'd', null]);
  });

  it('dropping a tile on its own slot changes nothing', () => {
    expect(placeTile(base(), 'c', { r: 0, c: 2 })).toEqual(base());
  });
});

describe('rack slots: sorting', () => {
  const hand = [t('teal', 7, 1), t('coral', 7, 1), t('teal', 8, 1), 'J.1', t('teal', 9, 1), t('amber', 7, 1), t('coral', 2, 1), t('coral', 3, 1), t('plum', 11, 1)];

  it('runs sort ("789"): colour then number, blocks are consecutive runs, jokers last', () => {
    const blocks = sortBlocks(hand, 'color', rules);
    expect(blocks).toEqual([[t('teal', 7, 1), t('teal', 8, 1), t('teal', 9, 1)], [t('coral', 2, 1), t('coral', 3, 1)], [t('coral', 7, 1)], [t('amber', 7, 1)], [t('plum', 11, 1)], ['J.1']]);
  });

  it('groups sort ("777"): number then colour, blocks are same-number groups', () => {
    const blocks = sortBlocks(hand, 'number', rules);
    expect(blocks[0]).toEqual([t('coral', 2, 1)]);
    expect(blocks.find((b) => b.length === 3)).toEqual([t('teal', 7, 1), t('coral', 7, 1), t('amber', 7, 1)]);
    expect(blocks[blocks.length - 1]).toEqual(['J.1']);
  });

  it('lays blocks into the two rows with a gap between them', () => {
    const l = sortLayout(hand, 'color', rules);
    expect(colsOf(l)).toBe(MIN_COLS);
    expect(l.cells[0]).toEqual([t('teal', 7, 1), t('teal', 8, 1), t('teal', 9, 1), null, t('coral', 2, 1), t('coral', 3, 1), null, t('coral', 7, 1), null, t('amber', 7, 1), null, t('plum', 11, 1), null, 'J.1']);
    expect(tilesOf(l)).toHaveLength(hand.length);
  });

  it('a block that would be cut moves to the second row', () => {
    const tiles = [...Array.from({ length: 10 }, (_, i) => t('teal', i + 1, 1)), ...Array.from({ length: 6 }, (_, i) => t('coral', i + 1, 1))];
    const l = sortLayout(tiles, 'color', rules);
    expect(l.cells[0].slice(0, 10).every((x) => x?.startsWith('teal'))).toBe(true);
    expect(l.cells[1].slice(0, 6).every((x) => x?.startsWith('coral'))).toBe(true);
  });

  it('packs tightly (no gaps) and widens when the hand is too big for gaps', () => {
    const tiles: string[] = [];
    for (let n = 1; n <= 13; n += 2) for (const c of rules.colors) tiles.push(t(c, n, 1)); // 28 isolated tiles, 28 blocks in runs mode
    tiles.push(t('teal', 2, 2), t('coral', 4, 2));
    const l = sortLayout(tiles, 'color', rules);
    expect(colsOf(l)).toBe(15);
    expect(tilesOf(l)).toHaveLength(30);
    expect(l.cells.flat().filter((c) => c === null)).toHaveLength(0);
  });
});

describe('rack slots: persistence across a reconnect', () => {
  it('serialises, restores and reconciles to the same arrangement', () => {
    const hand = hand14();
    let l = reconcile(emptyLayout(), hand);
    l = placeTile(l, hand[2], { r: 1, c: 11 });
    l = placeTile(l, hand[7], { r: 1, c: 0 });
    const store = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };
    const key = rackArrangement.key('abcde', 2);
    expect(key).toBe('tilewise.rack.ABCDE.2');
    rackArrangement.save(key, serialize(l));
    // "Reload": a fresh client reads the arrangement back and reconciles it with the hand the server sends.
    const restored = deserialize(rackArrangement.load(key));
    expect(restored).not.toBeNull();
    const again = reconcile(restored!, [...hand].reverse());
    expect(again).toEqual(l);
    delete (globalThis as any).localStorage;
  });

  it('ignores corrupt saved data', () => {
    expect(deserialize('not json')).toBeNull();
    expect(deserialize('[[1,2]]')).toBeNull();
    expect(deserialize('[["a"],["b","c"]]')).toBeNull();
    expect(deserialize(null)).toBeNull();
  });
});
