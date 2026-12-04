import { describe, expect, it } from 'vitest';
import { STANDARD_RULES, createGame, createTileSet, tileInfo, tileKey, tileSetSize, tileSetSpec, type RuleSet } from '../index.ts';

const rules = STANDARD_RULES;
const players = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isBot: true }));

describe('tile set composition', () => {
  const expected: Record<number, { total: number; copies: number; jokers: number }> = {
    2: { total: 106, copies: 2, jokers: 2 },
    3: { total: 106, copies: 2, jokers: 2 },
    4: { total: 106, copies: 2, jokers: 2 },
    5: { total: 160, copies: 3, jokers: 4 },
    6: { total: 160, copies: 3, jokers: 4 },
  };
  for (const n of [2, 3, 4, 5, 6]) {
    it(`${n} players: ${expected[n].total} tiles, ${expected[n].copies} copies, ${expected[n].jokers} jokers`, () => {
      const set = createTileSet(rules, n);
      expect(set.length).toBe(expected[n].total);
      expect(tileSetSize(rules, n)).toBe(expected[n].total);
      expect(new Set(set).size).toBe(set.length); // unique ids
      const jokers = set.filter((id) => tileInfo(id).joker);
      expect(jokers.length).toBe(expected[n].jokers);
      const perKey = new Map<string, number>();
      for (const id of set) if (!tileInfo(id).joker) perKey.set(tileKey(id), (perKey.get(tileKey(id)) ?? 0) + 1);
      expect(perKey.size).toBe(4 * 13);
      for (const count of perKey.values()) expect(count).toBe(expected[n].copies);
    });
  }

  it('jokers come from the rule set, not from copies', () => {
    const custom: RuleSet = { ...rules, tileSets: [{ minPlayers: 2, maxPlayers: 6, copies: 3, jokers: 1 }] };
    const set = createTileSet(custom, 4);
    expect(set.filter((id) => tileInfo(id).joker).length).toBe(1);
    expect(set.length).toBe(4 * 13 * 3 + 1);
  });

  it('rejects unsupported player counts', () => {
    expect(() => tileSetSpec(rules, 7)).toThrow();
    expect(() => createGame({ players: players(1) })).toThrow();
    expect(() => createGame({ players: players(7) })).toThrow();
  });
});

describe('deal', () => {
  for (const n of [2, 3, 4, 5, 6]) {
    it(`${n} players: 14 tiles each, pool = total - 14n`, () => {
      const g = createGame({ players: players(n), seed: `deal-${n}` });
      const total = n <= 4 ? 106 : 160;
      for (const p of g.players) expect(p.rack.length).toBe(14);
      expect(g.pool.length).toBe(total - 14 * n);
      const all = [...g.pool, ...g.players.flatMap((p) => p.rack)];
      expect(new Set(all).size).toBe(total);
    });
  }

  it('is deterministic for a seed and differs across seeds', () => {
    const a = createGame({ players: players(4), seed: 'x' });
    const b = createGame({ players: players(4), seed: 'x' });
    const c = createGame({ players: players(4), seed: 'y' });
    expect(a.pool).toEqual(b.pool);
    expect(a.pool).not.toEqual(c.pool);
  });

  it('state is plain JSON-serialisable', () => {
    const g = createGame({ players: players(6), seed: 1 });
    expect(JSON.parse(JSON.stringify(g))).toEqual(g);
  });
});
