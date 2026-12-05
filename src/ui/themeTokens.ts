/*
 * Reads the theme token blocks out of styles.css and resolves them to colours, for the contrast checks
 * in __tests__/themes.test.ts. Understands what the token blocks use: hex, rgb()/rgba(), transparent,
 * var() and color-mix(in srgb, <colour> N%, transparent).
 */

export type Rgba = [number, number, number, number];
type Block = Map<string, string>;

export interface ThemeSheet {
  root: Block;
  derived: Block;
  themes: Map<string, Block>;
}

export function parseThemeSheet(css: string): ThemeSheet {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const sheet: ThemeSheet = { root: new Map(), derived: new Map(), themes: new Map() };
  for (const [, sel, body] of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const s = sel.trim().replace(/\s+/g, ' ');
    const decls: Block = new Map();
    for (const d of body.split(';')) {
      const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(d);
      if (m) decls.set(m[1], m[2]);
    }
    if (s === ':root, [data-theme]') sheet.root = decls;
    else if (s === "[data-theme]:not([data-theme='classic'])") sheet.derived = decls;
    else {
      const t = /^\[data-theme='(\w+)'\]$/.exec(s);
      if (t) sheet.themes.set(t[1], decls);
    }
  }
  return sheet;
}

/** The raw value of a token in a theme: its own block, then the shared tints, then :root (Classic). */
export function rawToken(sheet: ThemeSheet, theme: string, name: string): string | undefined {
  const own = sheet.themes.get(theme)?.get(name);
  if (own !== undefined) return own;
  if (theme !== 'classic' && sheet.derived.has(name)) return sheet.derived.get(name);
  return sheet.root.get(name);
}

function parseColour(v: string): Rgba | null {
  v = v.trim();
  if (v === 'transparent') return [0, 0, 0, 0];
  let m = /^#([0-9a-f]{3,8})$/i.exec(v);
  if (m) {
    let h = m[1];
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    const n = [0, 2, 4, 6].map((i) => parseInt(h.slice(i, i + 2) || 'ff', 16));
    return [n[0], n[1], n[2], n[3] / 255];
  }
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  return null;
}

/** A token resolved to a colour in a theme (throws if it is not one). */
export function colour(sheet: ThemeSheet, theme: string, name: string, depth = 0): Rgba {
  const raw = rawToken(sheet, theme, name);
  if (raw === undefined) throw new Error(`${theme}: no ${name}`);
  if (depth > 10) throw new Error(`${theme}: ${name} loops`);
  const ref = /^var\((--[\w-]+)\)$/.exec(raw);
  if (ref) return colour(sheet, theme, ref[1], depth + 1);
  const mix = /^color-mix\(in srgb, var\((--[\w-]+)\) ([\d.]+)%, transparent\)$/.exec(raw);
  if (mix) {
    const [r, g, b, a] = colour(sheet, theme, mix[1], depth + 1);
    return [r, g, b, (a * Number(mix[2])) / 100];
  }
  const c = parseColour(raw);
  if (!c) throw new Error(`${theme}: ${name} is not a colour (${raw})`);
  return c;
}

/** `fg` painted over `bg` (bg opaque). */
export function over(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3];
  return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)).concat(1) as Rgba;
}

function luminance([r, g, b]: Rgba): number {
  const [R, G, B] = [r, g, b].map((c) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

/** WCAG contrast ratio of two opaque colours. */
export function contrast(a: Rgba, b: Rgba): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

function lab(c: Rgba): [number, number, number] {
  const [R, G, B] = c.slice(0, 3).map((v) => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const xyz = [(0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, 0.2126 * R + 0.7152 * G + 0.0722 * B, (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883];
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [fx, fy, fz] = xyz.map(f);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** How far apart two colours look (CIE76 delta E: about 2.3 is just noticeable, 20 and up reads as a different colour). */
export function deltaE(a: Rgba, b: Rgba): number {
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
