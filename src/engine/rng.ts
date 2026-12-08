/*
 * Randomness for the engine. Two kinds of source, one interface:
 *
 *  - Unseeded games (the default online and in solo play) take a RandomSource
 *    the caller injects: node:crypto on the server, crypto.getRandomValues in
 *    the browser (see bufferedSource). The engine itself never imports
 *    platform crypto, so it stays DOM-free, Node-free and synchronous.
 *  - Seeded games (tests, `npm run simulate`, ?seed=, TILEWISE_SEED) use
 *    seededSource(): the seed string is hashed with SHA-256 to a 256-bit key
 *    for a ChaCha20 keystream. Fully reproducible, no squeeze to 32 bits, and
 *    the output cannot be predicted without the seed.
 *
 * Every index is drawn with randomBelow(), which rejects the few values that
 * would bias a plain modulo, so every shuffle order is equally likely.
 */

/** A uniform source of 32-bit unsigned integers. */
export interface RandomSource {
  uint32(): number;
}

const TWO_32 = 0x1_0000_0000;

/**
 * Uniform integer in [0, n) with no bias: values from the top of the 32-bit
 * range that would make some results more likely are rejected and redrawn.
 */
export function randomBelow(src: RandomSource, n: number): number {
  if (!Number.isInteger(n) || n < 1 || n > TWO_32) throw new RangeError(`randomBelow: bad range ${n}`);
  // Largest multiple of n that fits in 32 bits; values at or above it are redrawn.
  const limit = TWO_32 - (TWO_32 % n);
  for (;;) {
    const x = src.uint32();
    if (x < limit) return x % n;
  }
}

/** Fisher-Yates shuffle with unbiased index selection; returns a new array. */
export function shuffle<T>(items: readonly T[], src: RandomSource): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomBelow(src, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A float in [0, 1) with 32 bits of precision (probabilities, not indices). */
export const randomFloat = (src: RandomSource) => src.uint32() / TWO_32;

/** `words` 32-bit words from `src` as lowercase hex (a secret key). */
export function randomHex(src: RandomSource, words = 8): string {
  let s = '';
  for (let i = 0; i < words; i++) s += (src.uint32() >>> 0).toString(16).padStart(8, '0');
  return s;
}

/**
 * Wrap a platform CSPRNG that fills a Uint32Array (crypto.getRandomValues,
 * node:crypto's randomFillSync) as a RandomSource, fetching `size` words at a time.
 */
export function bufferedSource(fill: (buf: Uint32Array<ArrayBuffer>) => unknown, size = 256): RandomSource {
  const buf = new Uint32Array(size);
  let i = size;
  return {
    uint32() {
      if (i >= size) {
        fill(buf);
        i = 0;
      }
      return buf[i++];
    },
  };
}

/* ------------------------------------------------------------------ */
/* SHA-256 (FIPS 180-4)                                                */
/* ------------------------------------------------------------------ */

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** UTF-8 bytes of a string (the engine has no DOM or Node globals to lean on). */
export function utf8(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/** SHA-256 of `data` (a UTF-8 string or bytes). */
export function sha256(data: string | Uint8Array): Uint8Array {
  const msg = typeof data === 'string' ? utf8(data) : data;
  const bitLen = msg.length * 8;
  const total = Math.ceil((msg.length + 9) / 64) * 64;
  const m = new Uint8Array(total);
  m.set(msg);
  m[msg.length] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(total - 8, Math.floor(bitLen / TWO_32));
  dv.setUint32(total - 4, bitLen >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(off + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[t] + w[t]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i]);
  return out;
}

export const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/* ------------------------------------------------------------------ */
/* ChaCha20 keystream (RFC 8439 block function)                        */
/* ------------------------------------------------------------------ */

/** The ChaCha20 block for `key` (8 words), block `counter` and `nonce` (3 words), into `out` (16 words). */
export function chacha20Block(key: Uint32Array, counter: number, nonce: Uint32Array, out: Uint32Array): void {
  const s = new Uint32Array(16);
  s[0] = 0x61707865;
  s[1] = 0x3320646e;
  s[2] = 0x79622d32;
  s[3] = 0x6b206574;
  s.set(key, 4);
  s[12] = counter >>> 0;
  s.set(nonce, 13);
  const x = new Uint32Array(s);
  const qr = (a: number, b: number, c: number, d: number) => {
    x[a] += x[b];
    x[d] = rotl(x[d] ^ x[a], 16);
    x[c] += x[d];
    x[b] = rotl(x[b] ^ x[c], 12);
    x[a] += x[b];
    x[d] = rotl(x[d] ^ x[a], 8);
    x[c] += x[d];
    x[b] = rotl(x[b] ^ x[c], 7);
  };
  for (let i = 0; i < 10; i++) {
    qr(0, 4, 8, 12);
    qr(1, 5, 9, 13);
    qr(2, 6, 10, 14);
    qr(3, 7, 11, 15);
    qr(0, 5, 10, 15);
    qr(1, 6, 11, 12);
    qr(2, 7, 8, 13);
    qr(3, 4, 9, 14);
  }
  for (let i = 0; i < 16; i++) out[i] = x[i] + s[i];
}

const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));

/** A ChaCha20 keystream as a RandomSource (32-byte key, zero nonce, words read little-endian). */
export function chachaSource(key: Uint8Array): RandomSource {
  if (key.length !== 32) throw new RangeError('chachaSource: key must be 32 bytes');
  const kv = new DataView(key.buffer, key.byteOffset, 32);
  const k = new Uint32Array(8);
  for (let i = 0; i < 8; i++) k[i] = kv.getUint32(i * 4, true);
  const nonce = new Uint32Array(3);
  const block = new Uint32Array(16);
  let counter = 0;
  let i = 16;
  return {
    uint32() {
      if (i >= 16) {
        if (counter >= TWO_32) throw new Error('chachaSource: keystream exhausted');
        chacha20Block(k, counter++, nonce, block);
        i = 0;
      }
      return block[i++];
    },
  };
}

/** A seed as the text that is hashed: numbers and strings alike, so `?seed=7` and `seed: 7` deal the same. */
export const seedText = (seed: number | string) => String(seed);

/**
 * Deterministic source for an explicit seed. `purpose` separates independent
 * streams from one seed (the deal, the computer players' key).
 */
export function seededSource(seed: number | string, purpose: string): RandomSource {
  return chachaSource(sha256(`tilewise/v2/${purpose}\u0000${seedText(seed)}`));
}

/**
 * The FNV-1a 32-bit hash games used before version 2 (kept for tests that show
 * why it was replaced: different seeds collided on the same deal).
 */
export function legacySeed32(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  return h >>> 0;
}
