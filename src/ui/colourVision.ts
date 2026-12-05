import { type Rgba, type ThemeSheet, colour, deltaE } from './themeTokens.ts';

/*
 * Colour-vision deficiency simulation for the tile colours (Machado, Oliveira and Fernandes 2009, full severity,
 * applied in linear RGB), and a report of the tile colour pairs each theme leaves hard to tell apart. The report is
 * information for theme work: the "Bigger shape marks" setting is what makes the tiles readable without colour.
 */

export type Deficiency = 'protanopia' | 'deuteranopia' | 'tritanopia';
export const DEFICIENCIES: Deficiency[] = ['protanopia', 'deuteranopia', 'tritanopia'];
export const TILE_COLOURS = ['teal', 'coral', 'amber', 'plum'] as const;

const MATRICES: Record<Deficiency, number[][]> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

const toLinear = (v: number) => {
  v /= 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (v: number) => {
  const c = Math.min(1, Math.max(0, v));
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
};

/** How an opaque colour looks with a deficiency. */
export function simulate(c: Rgba, kind: Deficiency): Rgba {
  const lin = [c[0], c[1], c[2]].map(toLinear);
  const m = MATRICES[kind];
  const out = m.map((row) => toSrgb(row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2]));
  return [out[0], out[1], out[2], c[3]];
}

/** Below this CIE76 difference two tile colours are reported as hard to tell apart (20 and up reads as different). */
export const HARD_DELTA_E = 20;

export interface ConfusedPair {
  theme: string;
  vision: Deficiency | 'typical';
  pair: [string, string];
  deltaE: number;
}

/** Every pair of tile number colours (as printed on their own face) that falls under HARD_DELTA_E, per theme and vision. */
export function confusedPairs(sheet: ThemeSheet, themes: readonly string[]): ConfusedPair[] {
  const out: ConfusedPair[] = [];
  for (const theme of themes) {
    const ink = Object.fromEntries(TILE_COLOURS.map((c) => [c, colour(sheet, theme, `--c-${c}`)]));
    for (const vision of ['typical', ...DEFICIENCIES] as const) {
      const seen = (c: string) => (vision === 'typical' ? ink[c] : simulate(ink[c], vision));
      for (let i = 0; i < TILE_COLOURS.length; i++)
        for (let j = i + 1; j < TILE_COLOURS.length; j++) {
          const a = TILE_COLOURS[i];
          const b = TILE_COLOURS[j];
          const d = deltaE(seen(a), seen(b));
          if (d < HARD_DELTA_E) out.push({ theme, vision, pair: [a, b], deltaE: Math.round(d * 10) / 10 });
        }
    }
  }
  return out;
}
