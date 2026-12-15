import type { ReactNode } from 'react';

/*
 * Christmas characters for the seasonal themes: a snowman, a decorated tree, Santa, a red-nosed reindeer, presents and a
 * snow bank. Flat shapes on their own grid (120 x 170 for figures), coloured by the theme's --deco-* tokens through the
 * d-* classes in styles.css. Always decorative: Scene renders aria-hidden and takes no pointer events.
 */

interface Part {
  w: number;
  h: number;
  draw: ReactNode;
}

const PARTS = {
  snowman: {
    w: 120,
    h: 170,
    draw: (
      <>
        <ellipse className="d-shadow" cx="60" cy="161" rx="44" ry="7" />
        <path className="d-twig" d="M39 82 L12 64 M21 70 L16 58 M81 82 L108 62 M99 68 L107 56" />
        <circle className="d-snow" cx="60" cy="125" r="34" />
        <circle className="d-snow" cx="60" cy="80" r="25" />
        <circle className="d-snow" cx="60" cy="43" r="19" />
        <circle className="d-ink" cx="60" cy="76" r="2.6" />
        <circle className="d-ink" cx="60" cy="88" r="2.6" />
        <circle className="d-ink" cx="60" cy="112" r="2.8" />
        <circle className="d-ink" cx="60" cy="126" r="2.8" />
        <path className="d-red" d="M41 58 Q60 67 79 58 L81 66 Q60 75 39 66 Z" />
        <path className="d-red" d="M68 66 L75 90 L66 92 L61 68 Z" />
        <path className="d-hat" d="M42 36 Q43 15 60 14 Q77 15 78 36 Z" />
        <rect className="d-cream" x="39" y="31" width="42" height="8" rx="4" />
        <circle className="d-cream" cx="60" cy="12" r="5.5" />
        <circle className="d-ink" cx="53" cy="44" r="2.3" />
        <circle className="d-ink" cx="67" cy="44" r="2.3" />
        <path className="d-carrot" d="M60 48 L77 52 L60 53.5 Z" />
        <circle className="d-ink" cx="52" cy="56" r="1.2" />
        <circle className="d-ink" cx="56" cy="58" r="1.2" />
        <circle className="d-ink" cx="60.5" cy="58.6" r="1.2" />
        <circle className="d-ink" cx="65" cy="58" r="1.2" />
      </>
    ),
  },
  tree: {
    w: 120,
    h: 170,
    draw: (
      <>
        <ellipse className="d-shadow" cx="60" cy="162" rx="40" ry="6" />
        <rect className="d-trunk" x="52" y="136" width="16" height="24" rx="2" />
        <path className="d-green-3" d="M60 70 L105 141 Q60 149 15 141 Z" />
        <path className="d-green-2" d="M60 44 L92 107 Q60 114 28 107 Z" />
        <path className="d-green-1" d="M60 20 L81 70 Q60 76 39 70 Z" />
        <path className="d-garland" d="M38 96 Q62 108 87 92 M24 128 Q62 142 99 122 M45 64 Q62 70 76 60" />
        <circle className="d-red" cx="50" cy="84" r="4.2" />
        <circle className="d-gold" cx="72" cy="80" r="3.6" />
        <circle className="d-gold" cx="40" cy="118" r="4" />
        <circle className="d-red" cx="64" cy="114" r="4.4" />
        <circle className="d-bauble" cx="86" cy="112" r="3.8" />
        <circle className="d-bauble" cx="54" cy="56" r="3" />
        <circle className="d-red" cx="30" cy="136" r="3.6" />
        <circle className="d-gold" cx="84" cy="136" r="4" />
        <polygon className="d-gold" points="60,5 62.7,12.3 70.5,12.6 64.4,17.4 66.5,24.9 60,20.6 53.5,24.9 55.6,17.4 49.5,12.6 57.3,12.3" />
      </>
    ),
  },
  santa: {
    w: 120,
    h: 170,
    draw: (
      <>
        <ellipse className="d-shadow" cx="60" cy="162" rx="40" ry="6" />
        <rect className="d-boot" x="38" y="146" width="18" height="13" rx="5" />
        <rect className="d-boot" x="64" y="146" width="18" height="13" rx="5" />
        <path className="d-arm" d="M38 104 L25 128 M82 104 L95 128" />
        <circle className="d-mitten" cx="24" cy="131" r="7" />
        <circle className="d-mitten" cx="96" cy="131" r="7" />
        <path className="d-red" d="M30 150 Q28 96 60 92 Q92 96 90 150 Z" />
        <rect className="d-cream" x="55" y="96" width="10" height="54" />
        <rect className="d-cream" x="29" y="144" width="62" height="8" rx="4" />
        <rect className="d-ink" x="30" y="122" width="60" height="9" />
        <rect className="d-buckle" x="52.5" y="120.5" width="15" height="12" rx="1.5" />
        <circle className="d-skin" cx="60" cy="66" r="20" />
        <path className="d-cream" d="M39 64 Q37 100 60 106 Q83 100 81 64 Q73 79 60 79 Q47 79 39 64 Z" />
        <ellipse className="d-cream" cx="53.5" cy="77" rx="8" ry="4.5" />
        <ellipse className="d-cream" cx="66.5" cy="77" rx="8" ry="4.5" />
        <circle className="d-nose" cx="60" cy="72" r="3.6" />
        <circle className="d-ink" cx="52" cy="63" r="2.3" />
        <circle className="d-ink" cx="68" cy="63" r="2.3" />
        <path className="d-red" d="M40 54 Q48 22 74 25 Q89 29 95 47 L86 49 Q81 39 73 41 Q78 48 80 54 Z" />
        <rect className="d-cream" x="37" y="49" width="46" height="10" rx="5" />
        <circle className="d-cream" cx="92" cy="51" r="6" />
      </>
    ),
  },
  reindeer: {
    w: 120,
    h: 170,
    draw: (
      <>
        <ellipse className="d-shadow" cx="60" cy="162" rx="38" ry="6" />
        <path className="d-antler" d="M49 46 Q40 30 30 23 M37 31 L28 34 M42 36 Q37 24 41 14 M71 46 Q80 30 90 23 M83 31 L92 34 M78 36 Q83 24 79 14" />
        <rect className="d-fur" x="41" y="140" width="13" height="20" rx="5" />
        <rect className="d-fur" x="66" y="140" width="13" height="20" rx="5" />
        <rect className="d-boot" x="41" y="154" width="13" height="7" rx="2.5" />
        <rect className="d-boot" x="66" y="154" width="13" height="7" rx="2.5" />
        <ellipse className="d-fur" cx="60" cy="122" rx="27" ry="30" />
        <ellipse className="d-tan" cx="60" cy="129" rx="15" ry="20" />
        <ellipse className="d-fur" cx="37" cy="58" rx="11" ry="5.5" transform="rotate(-25 37 58)" />
        <ellipse className="d-fur" cx="83" cy="58" rx="11" ry="5.5" transform="rotate(25 83 58)" />
        <ellipse className="d-fur" cx="60" cy="68" rx="22" ry="24" />
        <ellipse className="d-tan" cx="60" cy="81" rx="14" ry="11" />
        <rect className="d-red" x="43" y="93" width="34" height="7" rx="3.5" />
        <circle className="d-gold" cx="60" cy="102" r="4.5" />
        <circle className="d-nose" cx="60" cy="76" r="7" />
        <circle className="d-shine" cx="57.6" cy="73.6" r="2" />
        <circle className="d-ink" cx="51" cy="62" r="2.9" />
        <circle className="d-ink" cx="69" cy="62" r="2.9" />
        <circle className="d-shine" cx="52" cy="61" r="0.9" />
        <circle className="d-shine" cx="70" cy="61" r="0.9" />
        <path className="d-smile" d="M55 86 Q60 90 65 86" />
      </>
    ),
  },
  gift: {
    w: 44,
    h: 40,
    draw: (
      <>
        <rect className="d-red" x="4" y="14" width="36" height="24" rx="2" />
        <rect className="d-red-lid" x="2" y="9" width="40" height="8" rx="2" />
        <rect className="d-gold" x="19" y="9" width="6" height="29" />
        <path className="d-gold" d="M22 9 Q12 0 11 6 Q12 11 22 9 Q32 0 33 6 Q32 11 22 9 Z" />
      </>
    ),
  },
  gift2: {
    w: 44,
    h: 40,
    draw: (
      <>
        <rect className="d-box" x="6" y="18" width="32" height="20" rx="2" />
        <rect className="d-box-lid" x="4" y="13" width="36" height="7" rx="2" />
        <rect className="d-cream" x="19" y="13" width="6" height="25" />
        <path className="d-bow" d="M22 13 Q13 5 12 10 Q13 15 22 13 Q31 5 32 10 Q31 15 22 13 Z" />
      </>
    ),
  },
  bank: { w: 200, h: 40, draw: <path className="d-bank" d="M0 40 Q20 8 70 12 Q110 2 150 14 Q185 10 200 40 Z" /> },
} satisfies Record<string, Part>;

export type PartName = keyof typeof PARTS;
export const PART_NAMES = Object.keys(PARTS) as PartName[];

/** A part placed on a scene: its left edge, its baseline (bottom) and its height, in scene units. */
export type Placement = [name: PartName, x: number, bottom: number, height: number];
export interface SceneDef {
  w: number;
  h: number;
  parts: Placement[];
}

/** A small scene of parts, scaled by CSS. Decorative: hidden from assistive technology, no pointer events. */
export function Scene({ scene, className = '' }: { scene: SceneDef; className?: string }) {
  return (
    <svg className={`xmas-scene ${className}`} viewBox={`0 0 ${scene.w} ${scene.h}`} aria-hidden="true" focusable="false">
      {scene.parts.map(([name, x, bottom, h], i) => {
        const p: Part = PARTS[name];
        return (
          <svg key={i} x={x} y={bottom - h} width={(p.w / p.h) * h} height={h} viewBox={`0 0 ${p.w} ${p.h}`} preserveAspectRatio="xMidYMax meet">
            {p.draw}
          </svg>
        );
      })}
    </svg>
  );
}

/** One part on its own (the character sheet in the browser check). */
export function Figure({ name }: { name: PartName }) {
  const p: Part = PARTS[name];
  return <Scene scene={{ w: p.w, h: p.h, parts: [[name, 0, p.h, p.h]] }} />;
}
