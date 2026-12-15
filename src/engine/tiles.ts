import { type RuleSet, tileSetSpec } from './rules.ts';

/**
 * Tile IDs are plain strings that encode the tile, so state stays serialisable
 * and any ID can be decoded without a lookup table:
 *   "<color>.<number>.<copy>"  e.g. "teal.7.2"
 *   "J.<index>"                e.g. "J.1"
 */
export type TileId = string;

export type TileInfo =
  | { id: TileId; joker: false; color: string; number: number; copy: number }
  | { id: TileId; joker: true; index: number };

const infoCache = new Map<TileId, TileInfo>();

export function tileInfo(id: TileId): TileInfo {
  const cached = infoCache.get(id);
  if (cached) return cached;
  const parts = id.split('.');
  let info: TileInfo;
  if (parts[0] === 'J' && parts.length === 2) {
    info = { id, joker: true, index: Number(parts[1]) };
  } else if (parts.length === 3) {
    info = { id, joker: false, color: parts[0], number: Number(parts[1]), copy: Number(parts[2]) };
  } else {
    throw new Error(`Bad tile id: ${id}`);
  }
  infoCache.set(id, info);
  return info;
}

export function isJoker(id: TileId): boolean {
  return id.startsWith('J.');
}

/** The same key for the same tiles whatever their order (a set's identity). */
export const setKey = (set: readonly TileId[]): string => [...set].sort().join(',');

export function tileId(color: string, number: number, copy: number): TileId {
  return `${color}.${number}.${copy}`;
}

export function jokerId(index: number): TileId {
  return `J.${index}`;
}

/** Colour/number key shared by all copies of a tile ("teal.7"). Jokers -> "J". */
export function tileKey(id: TileId): string {
  const t = tileInfo(id);
  return t.joker ? 'J' : `${t.color}.${t.number}`;
}

/** Full, ordered tile set for a player count, derived from the rule set. */
export function createTileSet(rules: RuleSet, players: number): TileId[] {
  const spec = tileSetSpec(rules, players);
  const ids: TileId[] = [];
  for (let copy = 1; copy <= spec.copies; copy++) {
    for (const color of rules.colors) {
      for (let n = rules.minNumber; n <= rules.maxNumber; n++) ids.push(tileId(color, n, copy));
    }
  }
  for (let j = 1; j <= spec.jokers; j++) ids.push(jokerId(j));
  return ids;
}

/** Value of a tile left on a rack at the end of the round. */
export function rackPenalty(id: TileId, rules: RuleSet): number {
  const t = tileInfo(id);
  return t.joker ? rules.jokerPenalty : t.number;
}

export function rackTotal(rack: readonly TileId[], rules: RuleSet): number {
  return rack.reduce((sum, id) => sum + rackPenalty(id, rules), 0);
}

export function sortRack(rack: readonly TileId[], by: 'color' | 'number', rules: RuleSet): TileId[] {
  const colorIdx = (c: string) => rules.colors.indexOf(c);
  return [...rack].sort((a, b) => {
    const ta = tileInfo(a);
    const tb = tileInfo(b);
    if (ta.joker || tb.joker) return ta.joker === tb.joker ? a.localeCompare(b) : ta.joker ? 1 : -1;
    if (by === 'color') {
      return colorIdx(ta.color) - colorIdx(tb.color) || ta.number - tb.number || ta.copy - tb.copy;
    }
    return ta.number - tb.number || colorIdx(ta.color) - colorIdx(tb.color) || ta.copy - tb.copy;
  });
}
