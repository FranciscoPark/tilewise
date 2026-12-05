import { type GameState, type TileId, type WorkingInput, STANDARD_RULES, analyzeSet, createGame, sortRack } from '../engine/index.ts';

/*
 * The tutorial's script: a fixed deal on the real engine and the steps of a
 * guided first game. Pure (no DOM), so a unit test can play the whole script.
 *
 * The deal is chosen so every step works: your rack holds a run, a group, a
 * tile to add to your run, two 13s that take a tile off the opponent's run,
 * a joker run, and a short run that the draw step completes so you go out.
 * The opponent's turns are scripted: it opens with amber 10-11-12-13, then
 * only ever draws. The tile you draw is always plum 4 (stackDeck).
 */

const t = (color: string, n: number) => `${color}.${n}.1`;

export const TUTORIAL = {
  run: [t('teal', 10), t('teal', 11), t('teal', 12)],
  group: [t('coral', 9), t('amber', 9), t('plum', 9)],
  addOn: t('teal', 13),
  thirteens: [t('coral', 13), t('plum', 13)],
  borrowed: t('amber', 13),
  jokerRun: [t('coral', 5), 'J.1', t('coral', 7)],
  last: [t('plum', 1), t('plum', 2), t('plum', 3)],
  drawn: t('plum', 4),
  opponentRun: [t('amber', 10), t('amber', 11), t('amber', 12), t('amber', 13)],
} as const;

const MY_RACK: TileId[] = [...TUTORIAL.run, ...TUTORIAL.group, TUTORIAL.addOn, ...TUTORIAL.thirteens, ...TUTORIAL.jokerRun, ...TUTORIAL.last];

/** The scripted deal: you move first, against one scripted opponent. */
export function tutorialGame(you: string, opponent: string): GameState {
  const rules = STANDARD_RULES;
  const g = createGame({ seed: 'tutorial', firstSeat: 0, rules, players: [{ name: you, isBot: false }, { name: opponent, isBot: true, level: 'normal' }] });
  const used = new Set<TileId>([...MY_RACK, ...TUTORIAL.opponentRun, TUTORIAL.drawn]);
  // The rest of the seeded deck, in its shuffled order; plum 4 goes on top of the pool.
  const rest = [...g.players.flatMap((p) => p.rack), ...g.pool].filter((x) => !used.has(x));
  const theirs = [...TUTORIAL.opponentRun, ...rest.slice(0, 10)];
  const players = g.players.map((p, i) => ({ ...p, rack: sortRack(i === 0 ? MY_RACK : theirs, 'color', rules) }));
  return { ...g, players, pool: [...rest.slice(10), TUTORIAL.drawn], working: { table: [], rack: [...players[0].rack], pos: [] }, turns: [] };
}

/**
 * Keep plum 4 where the next draw of yours takes it: on top of the pool on
 * your turn, just under the top on the opponent's (so it draws something else).
 * Applied after every change.
 */
export function stackDeck(s: GameState): GameState {
  const i = s.pool.indexOf(TUTORIAL.drawn);
  if (i < 0 || s.pool.length < 2) return s;
  const want = s.current === 0 ? s.pool.length - 1 : s.pool.length - 2;
  if (i === want) return s;
  const pool = s.pool.filter((x) => x !== TUTORIAL.drawn);
  pool.splice(want, 0, TUTORIAL.drawn);
  return { ...s, pool };
}

/** The opponent's scripted turn: open with the amber run, then always draw. */
export function opponentTurn(s: GameState): { type: 'setWorking'; working: WorkingInput } | { type: 'draw' } {
  const me = s.players[s.current];
  if (!me.hasMelded && TUTORIAL.opponentRun.every((x) => me.rack.includes(x))) {
    return { type: 'setWorking', working: { table: [...s.table, [...TUTORIAL.opponentRun]], rack: me.rack.filter((x) => !(TUTORIAL.opponentRun as readonly string[]).includes(x)) } };
  }
  return { type: 'draw' };
}

/* ------------------------------------------------------------------ steps */

/** The table the player sees: their working copy on their turn, the committed table otherwise. */
const shown = (s: GameState) => (s.current === 0 && s.phase === 'playing' ? s.working.table : s.table);
const hasSet = (table: TileId[][], tiles: readonly TileId[], kind?: 'run' | 'group') =>
  table.some((set) => {
    if (!tiles.every((x) => set.includes(x))) return false;
    const a = analyzeSet(set, STANDARD_RULES);
    return a.valid && (!kind || a.kind === kind);
  });

export interface TutorialStep {
  id: string;
  /** Done when this holds (checked after every change). */
  done?: (s: GameState) => boolean;
  /** Offer a Next button (a step to read). */
  next?: boolean;
  /** Tiles to point at on the rack or the table. */
  tiles?: readonly TileId[];
  /** A button to point at. */
  button?: 'end' | 'draw';
  /** The step happens on the player's own turn (otherwise the panel says the opponent is playing). */
  myTurn?: boolean;
}

export const TUTORIAL_STEPS: TutorialStep[] = [
  // Reading only, but starting to play skips it too.
  { id: 'welcome', next: true, done: (s) => s.turn > 1 || s.working.table.length > 0 },
  { id: 'run', myTurn: true, tiles: TUTORIAL.run, done: (s) => hasSet(shown(s), TUTORIAL.run, 'run') },
  { id: 'group', myTurn: true, tiles: TUTORIAL.group, done: (s) => hasSet(shown(s), TUTORIAL.group, 'group') },
  { id: 'meld', myTurn: true, button: 'end', done: (s) => s.players[0].hasMelded },
  { id: 'add', myTurn: true, tiles: [TUTORIAL.addOn], done: (s) => hasSet(shown(s), [TUTORIAL.addOn, TUTORIAL.run[2]]) },
  { id: 'rework', myTurn: true, tiles: [TUTORIAL.borrowed, ...TUTORIAL.thirteens], done: (s) => hasSet(shown(s), [TUTORIAL.borrowed], 'group') },
  { id: 'commit', myTurn: true, button: 'end', done: (s) => hasSet(s.table, [TUTORIAL.borrowed], 'group') },
  { id: 'joker', myTurn: true, tiles: TUTORIAL.jokerRun, button: 'end', done: (s) => hasSet(s.table, ['J.1']) },
  { id: 'draw', myTurn: true, button: 'draw', done: (s) => s.players[0].rack.includes(TUTORIAL.drawn) || s.phase === 'finished' },
  { id: 'win', myTurn: true, tiles: [...TUTORIAL.last, TUTORIAL.drawn], button: 'end', done: (s) => s.phase === 'finished' && s.result?.winner === 0 },
  { id: 'finish' },
];

/** The first step from `from` on that is not done yet. */
export function nextStep(s: GameState, from: number): number {
  let i = from;
  while (i < TUTORIAL_STEPS.length - 1 && TUTORIAL_STEPS[i].done?.(s)) i++;
  return i;
}
