import { createHash, randomFillSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { botRandom } from '../levels.ts';
import { type GameStateV1, GAME_STATE_VERSION, createGame, migrateGameState, reducer } from '../game.ts';
import { type RandomSource, bufferedSource, chacha20Block, randomBelow, randomHex, seededSource, sha256, shuffle, toHex, utf8 } from '../rng.ts';
import { createTileSet } from '../tiles.ts';
import { STANDARD_RULES } from '../rules.ts';

/* Randomness: primitives against published vectors, unbiased sampling, shuffle uniformity, seeded determinism, unseeded games, migration. */

const players = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isBot: i > 0 }));
const crypto = () => bufferedSource((b) => randomFillSync(b));
/** A source that plays back fixed words (and counts how many were taken). */
function scripted(words: number[]): RandomSource & { taken: number } {
  const src = { taken: 0, uint32: () => words[src.taken++] };
  return src;
}

describe('SHA-256', () => {
  it('matches the FIPS 180-4 examples', () => {
    expect(toHex(sha256(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(toHex(sha256('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(toHex(sha256('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });

  it('agrees with node:crypto on every length around the block boundaries, and on non-ASCII text', () => {
    for (let n = 0; n <= 130; n++) {
      const s = 'x'.repeat(n);
      expect(toHex(sha256(s)), `length ${n}`).toBe(createHash('sha256').update(s).digest('hex'));
    }
    for (const s of ['시드-한국어', 'emoji 🀄 tile', 'ünïcödé']) {
      expect(toHex(utf8(s))).toBe(Buffer.from(s, 'utf8').toString('hex'));
      expect(toHex(sha256(s))).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
    }
  });
});

describe('ChaCha20', () => {
  it('matches the RFC 8439 section 2.3.2 block test vector', () => {
    const key = new Uint32Array(8);
    const kb = Uint8Array.from({ length: 32 }, (_, i) => i);
    for (let i = 0; i < 8; i++) key[i] = new DataView(kb.buffer).getUint32(i * 4, true);
    const nonce = new Uint32Array([0x09000000, 0x4a000000, 0x00000000]);
    const out = new Uint32Array(16);
    chacha20Block(key, 1, nonce, out);
    expect(Array.from(out, (w) => w.toString(16).padStart(8, '0')).join(' ')).toBe(
      'e4e7f110 15593bd1 1fdd0f50 c47120a3 c7f4d1c7 0368c033 9aaa2204 4e6cd4c3 466482d2 09aa9f07 05d7c214 a2028bd9 d19c12b5 b94e16de e883d0cb 4e3c50a2',
    );
  });

  it('every output bit is fair over many words (a sanity check of the keystream wiring)', () => {
    const src = seededSource('bits', 'test');
    const ones = new Array(32).fill(0);
    const N = 50000;
    for (let i = 0; i < N; i++) {
      const w = src.uint32();
      for (let b = 0; b < 32; b++) ones[b] += (w >>> b) & 1;
    }
    // 5 standard deviations of a fair coin over N draws.
    for (const c of ones) expect(Math.abs(c - N / 2)).toBeLessThan(5 * Math.sqrt(N / 4));
  });
});

describe('randomBelow (unbiased index selection)', () => {
  it('rejects the top of the range that would bias a modulo, and redraws', () => {
    // 2^32 % 3 = 1, so 0xffffffff is the one value that must be rejected for n = 3.
    const a = scripted([0xffffffff, 5]);
    expect(randomBelow(a, 3)).toBe(2);
    expect(a.taken).toBe(2);
    // 2^32 % 6 = 4: the last four values are rejected, the one below them is kept.
    const b = scripted([0xfffffffc, 0xffffffff, 0xfffffffb]);
    expect(randomBelow(b, 6)).toBe(0xfffffffb % 6);
    expect(b.taken).toBe(3);
    // 2^32 % 106 = 66: the largest kept value maps to 105, the first rejected one is never used.
    const limit = 2 ** 32 - (2 ** 32 % 106);
    const c = scripted([limit, limit - 1]);
    expect(randomBelow(c, 106)).toBe(105);
    expect(c.taken).toBe(2);
  });

  it('never rejects for powers of two, and returns 0 for n = 1', () => {
    for (const n of [1, 2, 8, 2 ** 31, 2 ** 32]) {
      const s = scripted([0xffffffff]);
      expect(randomBelow(s, n)).toBe(0xffffffff % n);
      expect(s.taken).toBe(1);
    }
  });

  it('refuses ranges it cannot serve', () => {
    const s = seededSource('x', 'test');
    for (const n of [0, -1, 1.5, 2 ** 32 + 1, Number.NaN]) expect(() => randomBelow(s, n)).toThrow(RangeError);
  });

  it('is uniform: chi-square over 7 buckets for 70,000 draws (fixed seed)', () => {
    const src = seededSource('below', 'test');
    const k = 7;
    const counts = new Array(k).fill(0);
    const N = 70000;
    for (let i = 0; i < N; i++) counts[randomBelow(src, k)]++;
    const chi = counts.reduce((s, c) => s + (c - N / k) ** 2 / (N / k), 0);
    // df = 6, p = 0.001 critical value 22.46.
    expect(chi).toBeLessThan(22.46);
  });
});

describe('shuffle', () => {
  it('is a permutation', () => {
    const deck = createTileSet(STANDARD_RULES, 4);
    const out = shuffle(deck, seededSource('perm', 'test'));
    expect([...out].sort()).toEqual([...deck].sort());
    expect(out).not.toEqual(deck);
  });

  it('puts every item in every position equally often: chi-square on a 10x10 table over 20,000 seeded shuffles', () => {
    const n = 10;
    const N = 20000;
    const src = seededSource('chi-square', 'test');
    const counts = Array.from({ length: n }, () => new Array(n).fill(0));
    const items = Array.from({ length: n }, (_, i) => i);
    for (let g = 0; g < N; g++) shuffle(items, src).forEach((item, pos) => counts[item][pos]++);
    const e = N / n;
    const chi = counts.flat().reduce((s, c) => s + (c - e) ** 2 / e, 0);
    // (n-1)^2 = 81 degrees of freedom; p = 0.001 critical value 124.8 (the mean is 81).
    expect(chi).toBeLessThan(124.8);
    expect(chi).toBeGreaterThan(40);
  });

  it('every one of the 24 orders of 4 items comes up equally often (seeded, chi-square)', () => {
    const src = seededSource('orders', 'test');
    const seen = new Map<string, number>();
    const N = 24000;
    for (let g = 0; g < N; g++) {
      const k = shuffle([0, 1, 2, 3], src).join('');
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    expect(seen.size).toBe(24);
    const chi = [...seen.values()].reduce((s, c) => s + (c - 1000) ** 2 / 1000, 0);
    // df = 23, p = 0.001 critical value 49.73.
    expect(chi).toBeLessThan(49.73);
  });
});

describe('seeded games', () => {
  it('replay exactly: the same seed deals the same racks, pool, first seat and computer key', () => {
    const a = createGame({ players: players(4), seed: 'replay' });
    const b = createGame({ players: players(4), seed: 'replay' });
    expect(b).toEqual(a);
    // A number and its text are the same seed (?seed=7 and seed: 7).
    expect(createGame({ players: players(3), seed: 7 })).toEqual(createGame({ players: players(3), seed: '7' }));
  });

  it('golden values for the new generator (change only on purpose: every seeded deal moves with them)', () => {
    const src = seededSource('golden', 'deal');
    expect(Array.from({ length: 4 }, () => src.uint32().toString(16).padStart(8, '0')).join(' ')).toBe(GOLDEN.words);
    const g = createGame({ players: players(2), seed: 'golden' });
    expect(g.current).toBe(GOLDEN.first);
    expect(g.players[0].rack.slice(0, 4)).toEqual(GOLDEN.rack0);
    expect(g.pool.slice(-3)).toEqual(GOLDEN.poolTop);
    expect(g.botKey.slice(0, 16)).toBe(GOLDEN.botKey);
  });

  it('two seeds that collided under the old 32-bit FNV-1a squeeze now deal differently', () => {
    const [x, y] = ['room-112789', 'room-349192'];
    expect(legacySeed32(x)).toBe(legacySeed32(y));
    // The old pipeline: mulberry32 from the 32-bit hash, so these two seeds dealt the very same game.
    expect(legacyDeck(legacySeed32(x))).toEqual(legacyDeck(legacySeed32(y)));
    const a = createGame({ players: players(4), seed: x });
    const b = createGame({ players: players(4), seed: y });
    expect(a.pool).not.toEqual(b.pool);
    expect(a.players[0].rack).not.toEqual(b.players[0].rack);
    expect(a.botKey).not.toBe(b.botKey);
  });

  it('the deal and the computer key are separate streams: the key reveals nothing about the deal', () => {
    const g = createGame({ players: players(2), seed: 'streams' });
    expect(g.botKey).toBe(randomHex(seededSource('streams', 'bot')));
    expect(g.botKey).not.toBe(randomHex(seededSource('streams', 'deal')));
  });
});

describe('unseeded games', () => {
  it('need an injected random source (the engine never falls back to the clock)', () => {
    expect(() => createGame({ players: players(2) })).toThrow(/seed or a random source/);
    expect(() => createGame({ players: players(2), seed: '' })).toThrow(/seed or a random source/);
    expect(() => createGame({ players: players(2), seed: 0, random: crypto() })).toThrow(/not both/);
  });

  it('deal differently every time and keep no seed in the state', () => {
    const src = crypto();
    const games = Array.from({ length: 20 }, () => createGame({ players: players(4), random: src }));
    const pools = new Set(games.map((g) => g.pool.join(',')));
    const keys = new Set(games.map((g) => g.botKey));
    expect(pools.size).toBe(20);
    expect(keys.size).toBe(20);
    for (const g of games) {
      expect(g.version).toBe(GAME_STATE_VERSION);
      expect(g.botKey).toMatch(/^[0-9a-f]{64}$/);
      expect(Object.keys(g)).not.toContain('seed');
      expect(Object.keys(g)).not.toContain('rng');
    }
    // The first seat is drawn too: over 20 four-player games every seat should come up (miss chance < 1%).
    expect(new Set(games.map((g) => g.current)).size).toBeGreaterThan(1);
  });

  it('pick the first seat uniformly (seeded source standing in for the CSPRNG, chi-square)', () => {
    const src = seededSource('first-seat', 'test');
    const counts = [0, 0, 0, 0, 0, 0];
    const N = 6000;
    for (let i = 0; i < N; i++) counts[createGame({ players: players(6), random: src }).current]++;
    const chi = counts.reduce((s, c) => s + (c - N / 6) ** 2 / (N / 6), 0);
    // df = 5, p = 0.001 critical value 20.52.
    expect(chi).toBeLessThan(20.52);
  });
});

describe('computer-player randomness (botRandom)', () => {
  it('is fixed by key, turn, seat and purpose, and changes with any of them', () => {
    const base = { botKey: 'k'.repeat(64), turn: 3, current: 1 };
    const draw = (s: typeof base, p = 'plan') => {
      const r = botRandom(s, p);
      return [r(), r(), r.below(13)];
    };
    expect(draw(base)).toEqual(draw(base));
    expect(draw({ ...base, botKey: 'j'.repeat(64) })).not.toEqual(draw(base));
    expect(draw({ ...base, turn: 4 })).not.toEqual(draw(base));
    expect(draw({ ...base, current: 2 })).not.toEqual(draw(base));
    expect(draw(base, 'think')).not.toEqual(draw(base));
    const r = botRandom(base, 'plan');
    for (let i = 0; i < 100; i++) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('migrating a version-1 game state', () => {
  it('drops the 32-bit seed and RNG state, keeps the deal, and the game plays on', () => {
    const g = createGame({ players: players(2), seed: 'old', firstSeat: 0 });
    const { botKey: _k, ...rest } = g;
    const v1: GameStateV1 = { ...rest, version: 1, seed: 123456789, rng: 987654321 };
    const m = migrateGameState(JSON.parse(JSON.stringify(v1)), () => 'f'.repeat(64));
    expect(m.version).toBe(GAME_STATE_VERSION);
    expect(m.botKey).toBe('f'.repeat(64));
    expect(Object.keys(m)).not.toContain('seed');
    expect(Object.keys(m)).not.toContain('rng');
    expect(m.pool).toEqual(g.pool);
    expect(m.players.map((p) => p.rack)).toEqual(g.players.map((p) => p.rack));
    // A draw still takes the top of the pool it was dealt with.
    const after = reducer(m, { type: 'draw' });
    expect(after.players[0].rack).toContain(g.pool[g.pool.length - 1]);
    // A current state passes through untouched.
    expect(migrateGameState(g, () => 'x')).toBe(g);
    expect(() => migrateGameState({ ...g, version: 9 } as never, () => 'x')).toThrow(/version/);
  });
});

/**
 * Golden values. The first four words were cross-checked against OpenSSL:
 * createCipheriv('chacha20', sha256('tilewise/v2/deal\0golden'), zero IV) on zero bytes.
 */
const GOLDEN = {
  words: '7b8298e5 17748c63 474bcf07 c6945a0b',
  first: 1,
  rack0: ['teal.4.1', 'teal.9.1', 'teal.12.1', 'coral.3.1'],
  poolTop: ['plum.9.1', 'coral.6.1', 'coral.7.1'],
  botKey: '8707f23afc409dcd',
};

/** The FNV-1a 32-bit hash that squeezed every seed before version 2. */
function legacySeed32(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The deal pipeline before version 2 (mulberry32 + float index), for the collision test only. */
function legacyDeck(seed: number): string[] {
  let s = seed >>> 0;
  const next = () => {
    let t = (s + 0x6d2b79f5) >>> 0;
    s = t;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = createTileSet(STANDARD_RULES, 4);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
