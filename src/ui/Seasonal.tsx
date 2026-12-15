import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useReducedMotion } from './a11y.ts';
import { Scene, type SceneDef } from './Illustration.tsx';
import { SNOW_THEMES, type ThemeId, useSnowfall, useTheme } from './theme.ts';

/*
 * The seasonal themes' extras: falling snow (First Snow) and the Christmas characters (First Snow and Holly).
 * Decorative only: aria-hidden, no pointer events, and only where the screen is otherwise empty:
 *   home      a small scene in each bottom corner on wide screens, a short strip under the buttons on narrow ones;
 *   game      one scene at the foot of the players column (wide layout only; it shows only if there is room);
 *   snow      over the home screen's background, and on the table under the tiles (never over the rack or controls).
 * Snow moves by CSS transform and opacity only, with a fixed number of flakes and no per-frame script. It is off under
 * reduced motion (the system's or the game's own setting), with the Snowfall option off, and paused in a hidden tab.
 * Themes without extras render nothing.
 */

interface Scenes {
  homeLeft: SceneDef;
  homeRight: SceneDef;
  side: SceneDef;
}

const SCENES: Partial<Record<ThemeId, Scenes>> = {
  snow: {
    homeLeft: { w: 260, h: 200, parts: [['bank', 0, 200, 46], ['tree', 128, 186, 120], ['tree', 178, 190, 84], ['snowman', 14, 194, 170]] },
    homeRight: { w: 260, h: 200, parts: [['bank', 60, 200, 46], ['gift2', 40, 196, 36], ['reindeer', 96, 196, 160], ['tree', 196, 190, 92]] },
    side: { w: 180, h: 190, parts: [['bank', 0, 190, 34], ['tree', 104, 180, 104], ['snowman', 18, 186, 160]] },
  },
  holly: {
    homeLeft: { w: 260, h: 220, parts: [['tree', 40, 212, 210], ['gift', 4, 214, 40], ['gift2', 168, 214, 38], ['gift', 196, 214, 30]] },
    homeRight: { w: 260, h: 220, parts: [['reindeer', 6, 214, 150], ['santa', 112, 214, 182]] },
    side: { w: 180, h: 190, parts: [['tree', 30, 182, 176], ['gift', 4, 186, 34], ['gift2', 132, 186, 32]] },
  },
};

/** The themes with Christmas characters. */
export const DECOR_THEMES = Object.keys(SCENES) as ThemeId[];

/** Home screen: the theme's two corner scenes (nothing in other themes). */
export function HomeScenes() {
  const s = SCENES[useTheme()];
  if (!s) return null;
  return (
    <div className="home-scenes" aria-hidden="true" data-testid="home-scenes">
      <Scene scene={s.homeLeft} className="left" />
      <Scene scene={s.homeRight} className="right" />
    </div>
  );
}

/** Game, wide layout: a scene at the foot of the players column, shown only when the column has room for it. */
export function SideScene() {
  const s = SCENES[useTheme()];
  if (!s) return null;
  return (
    <div className="side-scene" aria-hidden="true" data-testid="side-scene">
      <Scene scene={s.side} />
    </div>
  );
}

/* ---------------- snow ---------------- */

/** A small seeded generator (mulberry32): the same snow on every load. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Each flake's place, size, speed, drift and sway. Bigger flakes are nearer: a little faster and more opaque. */
function makeFlakes(n: number, seed: number) {
  const r = rng(seed);
  return Array.from({ length: n }, () => {
    const near = r();
    const d = 26 - near * 12 + r() * 4; // 14s to 30s for a full fall
    return {
      '--x': `${(r() * 100).toFixed(2)}%`,
      '--s': `${(3 + near * 3).toFixed(2)}px`,
      '--o': (0.7 + near * 0.3).toFixed(2),
      '--d': `${d.toFixed(1)}s`,
      '--delay': `${(-r() * d).toFixed(1)}s`,
      '--drift': `${((r() - 0.5) * 80).toFixed(0)}px`,
      '--sway': `${(4 + r() * 10).toFixed(1)}px`,
      '--sway-d': `${(2.8 + r() * 3).toFixed(1)}s`,
    } as React.CSSProperties;
  });
}

/** Light snowfall: a fixed number of flakes on the page and on the table. */
export const FLAKES = { page: makeFlakes(22, 7), table: makeFlakes(14, 11) };

const subscribeVisibility = (cb: () => void) => {
  document.addEventListener('visibilitychange', cb);
  return () => document.removeEventListener('visibilitychange', cb);
};
const useTabHidden = () =>
  useSyncExternalStore(
    subscribeVisibility,
    () => document.hidden,
    () => false,
  );

/** Whether snow falls: a theme with snow, the Snowfall option on, and no reduced motion. */
export function useSnowing(): boolean {
  const theme = useTheme();
  const on = useSnowfall();
  const reduce = useReducedMotion();
  return SNOW_THEMES.includes(theme) && on && !reduce;
}

/**
 * The snow layer. `page`: fixed over the screen's background, behind its content. `table`: the board's first child, a
 * fixed box laid over the felt (kept in step with the board by a ResizeObserver and window resizes, never per frame),
 * so the tiles paint over it.
 */
export function Snowfall({ where }: { where: 'page' | 'table' }) {
  const snowing = useSnowing();
  const hidden = useTabHidden();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const board = el?.parentElement;
    if (where !== 'table' || !el || !board) return;
    const fit = () => {
      const b = board.getBoundingClientRect();
      el.style.setProperty('--snow-x', `${b.left}px`);
      el.style.setProperty('--snow-y', `${b.top}px`);
      el.style.setProperty('--snow-w', `${board.clientWidth}px`);
      el.style.setProperty('--snow-h', `${board.clientHeight}px`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(board);
    addEventListener('resize', fit);
    return () => {
      ro.disconnect();
      removeEventListener('resize', fit);
    };
  }, [where, snowing]);
  if (!snowing) return null;
  return (
    <div ref={ref} className={`snowfall ${where} ${hidden ? 'paused' : ''}`} aria-hidden="true" data-testid={`snowfall-${where}`}>
      {FLAKES[where].map((style, i) => (
        <span key={i} className="snow-flake" style={style} />
      ))}
    </div>
  );
}
