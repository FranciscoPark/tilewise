/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFICIENCIES, HARD_DELTA_E, TILE_COLOURS, confusedPairs, simulate } from '../colourVision.ts';
import { Tile } from '../Tile.tsx';
import { colour, deltaE, parseThemeSheet } from '../themeTokens.ts';

const CSS = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const sheet = parseThemeSheet(CSS);
const THEMES = ['classic', 'daylight', 'midnight', 'sorbet', 'snow', 'holly'];

describe('colour-vision simulation', () => {
  it('leaves greys alone and pulls red and green together for red-green deficiencies', () => {
    for (const kind of DEFICIENCIES) {
      const grey = simulate([128, 128, 128, 1], kind);
      expect(Math.max(...grey.slice(0, 3).map((v) => Math.abs(v - 128)))).toBeLessThanOrEqual(2);
    }
    const red: [number, number, number, number] = [200, 40, 40, 1];
    const green: [number, number, number, number] = [40, 160, 40, 1];
    const typical = deltaE(red, green);
    expect(deltaE(simulate(red, 'protanopia'), simulate(green, 'protanopia'))).toBeLessThan(typical / 2);
    expect(deltaE(simulate(red, 'deuteranopia'), simulate(green, 'deuteranopia'))).toBeLessThan(typical / 2);
    // Tritanopia confuses blue and green, not red and green.
    expect(deltaE(simulate(red, 'tritanopia'), simulate(green, 'tritanopia'))).toBeGreaterThan(typical / 2);
  });

  it('reports the tile colour pairs each theme leaves hard to tell apart', () => {
    const report = confusedPairs(sheet, THEMES);
    // Printed for the record: which pairs a theme leaves to the shape marks.
    console.info(
      `Tile colour pairs under deltaE ${HARD_DELTA_E}:\n${report.map((p) => `  ${p.theme} ${p.vision}: ${p.pair.join(' / ')} (${p.deltaE})`).join('\n') || '  none'}`,
    );
    // With typical colour vision every theme keeps its four tile colours apart.
    expect(report.filter((p) => p.vision === 'typical')).toEqual([]);
    // The known pairs: coral and amber under red-green deficiencies. Pinned, so a theme change that adds or removes one
    // shows up here. First Snow and Holly add none: their reds are the darkest ink and their golds the lightest that still
    // reach 4.5:1, so every pair stays at deltaE 20 or more by lightness (see the next check). (Classic's numbers were darkened to 4.5:1; coral sits darker than amber so the pair stays as far
    // apart for deuteranopia as before, deltaE 8.4 against 8.3.)
    expect(report.map((p) => `${p.theme} ${p.vision} ${p.pair.join('/')}`)).toEqual([
      'classic deuteranopia coral/amber',
      'daylight protanopia coral/amber',
      'daylight deuteranopia coral/amber',
      'sorbet protanopia coral/amber',
      'sorbet deuteranopia coral/amber',
    ]);
    expect(report.find((p) => p.theme === 'classic' && p.vision === 'deuteranopia')!.deltaE).toBeGreaterThanOrEqual(8);
    // The Christmas themes' weakest pairs, with the margin they have (First Snow's red and gold only just clear 20).
    const weakest = (theme: string, vision: (typeof DEFICIENCIES)[number]) => {
      const ink = (c: string) => simulate(colour(sheet, theme, `--c-${c}`), vision);
      return Math.min(...TILE_COLOURS.flatMap((a, i) => TILE_COLOURS.slice(i + 1).map((b) => deltaE(ink(a), ink(b)))));
    };
    expect(weakest('snow', 'deuteranopia')).toBeGreaterThanOrEqual(20);
    expect(weakest('holly', 'protanopia')).toBeGreaterThanOrEqual(22);
    expect(weakest('holly', 'deuteranopia')).toBeGreaterThanOrEqual(22);
    // Classic's tile inks, darkened from the shipped 13,138,140 / 224,83,47 / 185,128,10 (plum unchanged).
    expect(TILE_COLOURS.map((c) => colour(sheet, 'classic', `--c-${c}`).slice(0, 3).join(','))).toEqual(['12,122,124', '165,53,25', '146,101,8', '122,62,161']);
  });

  it('every colour has its own shape, drawn twice (big and beside the number); a joker has its star instead', () => {
    const shapes = TILE_COLOURS.map((c) => {
      const html = renderToStaticMarkup(createElement(Tile, { id: `${c}.7.1` }));
      const glyphs = [...html.matchAll(/<svg class="(glyph|glyph-mark)"[^>]*>(.*?)<\/svg>/g)];
      expect(glyphs.map((g) => g[1])).toEqual(['glyph', 'glyph-mark']);
      expect(glyphs[0][2]).toBe(glyphs[1][2]);
      return glyphs[0][2];
    });
    expect(new Set(shapes).size).toBe(4);
    const joker = renderToStaticMarkup(createElement(Tile, { id: 'J.1' }));
    expect(joker).toContain('joker-mark');
    expect(joker).not.toContain('glyph');
  });

  it('with the option on, the shape is bigger and the mark beside the number shows', () => {
    const rule = (sel: string) => new RegExp(`${sel.replace(/[.[\]'()*]/g, '\\$&')} \\{([^}]*)\\}`).exec(CSS)?.[1] ?? '';
    expect(rule('.tile .glyph-mark')).toContain('display: none');
    expect(rule(":root[data-shapes='on'] .tile .glyph-mark")).toContain('display: block');
    const size = (body: string) => Number(/width: calc\(var\(--tw\) \* ([\d.]+)\)/.exec(body)?.[1]);
    expect(size(rule(":root[data-shapes='on'] .tile .glyph"))).toBeGreaterThanOrEqual(1.5 * size(rule('.tile .glyph')));
    // Mini tiles grow a little too, so the shapes stay readable in hints, the review, theme swatches and results.
    expect(rule(":root[data-shapes='on'] .tile.small")).toMatch(/--tw: 2\dpx/);
  });
});
