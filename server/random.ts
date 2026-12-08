import { randomFillSync } from 'node:crypto';
import { bufferedSource, randomHex } from '../src/engine/index.ts';

/** The server's randomness for unseeded deals and secret keys: node:crypto's CSPRNG. */
export const serverRandom = bufferedSource((buf) => randomFillSync(buf));

/** A fresh 256-bit secret (hex), e.g. a computer-player key for a migrated game. */
export const secretKey = () => randomHex(serverRandom);
