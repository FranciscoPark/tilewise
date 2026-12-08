import { bufferedSource } from '../engine/index.ts';

/** The browser's randomness for unseeded solo deals: crypto.getRandomValues (a CSPRNG). */
export const browserRandom = bufferedSource((buf) => crypto.getRandomValues(buf));
