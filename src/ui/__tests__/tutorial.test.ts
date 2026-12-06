import { describe, expect, it } from 'vitest';
import { type GameState, type TileId, STANDARD_RULES, createTileSet, reducer } from '../../engine/index.ts';
import { TUTORIAL, TUTORIAL_STEPS, nextStep, opponentTurn, stackDeck, tutorialGame } from '../tutorial.ts';

/* The tutorial script plays through on the real engine, step by step, with the fixed deal. */

const step = (s: GameState, at: number) => TUTORIAL_STEPS[nextStep(s, at)].id;

/** The scripted opponent moves, and the deck is stacked again for the player's next draw. */
function opponent(s: GameState): GameState {
  s = stackDeck(s);
  expect(s.current).toBe(1);
  const a = opponentTurn(s);
  const next = a.type === 'draw' ? reducer(s, a) : reducer(reducer(s, a), { type: 'endTurn' });
  expect(next.error).toBeNull();
  return stackDeck(next);
}

/** The player commits a table (the rack keeps everything not on it). */
function play(s: GameState, table: TileId[][]): GameState {
  const down = new Set(table.flat());
  const staged = reducer(s, { type: 'setWorking', working: { table, rack: s.players[0].rack.filter((x) => !down.has(x)) } });
  return staged;
}

describe('tutorial script', () => {
  it('deals every tile exactly once, you first', () => {
    const s = tutorialGame('You', 'Ada');
    const all = [...s.players.flatMap((p) => p.rack), ...s.pool].sort();
    expect(all).toEqual(createTileSet(STANDARD_RULES, 2).sort());
    expect(s.current).toBe(0);
    expect(s.pool[s.pool.length - 1]).toBe(TUTORIAL.drawn);
    // The same deal every time.
    expect(tutorialGame('You', 'Ada')).toEqual(s);
  });

  it('every step can be done, in order, ending in a win', () => {
    let s = tutorialGame('You', 'Ada');
    let at = 0;
    expect(step(s, at)).toBe('welcome');
    expect(step(s, 1)).toBe('run'); // Next
    s = play(s, [[...TUTORIAL.run]]);
    expect(step(s, at)).toBe('group');
    s = play(s, [[...TUTORIAL.run], [...TUTORIAL.group]]);
    expect(step(s, at)).toBe('meld');
    s = reducer(s, { type: 'endTurn' });
    expect(s.error).toBeNull();
    at = nextStep(s, at);
    expect(TUTORIAL_STEPS[at].id).toBe('add');

    s = opponent(s);
    expect(s.table).toContainEqual([...TUTORIAL.opponentRun]);
    const amber = s.table.find((x) => x.includes(TUTORIAL.borrowed))!;
    const run = s.table.find((x) => x.includes(TUTORIAL.run[0]))!;
    const group = s.table.find((x) => x.includes(TUTORIAL.group[0]))!;
    s = play(s, [[...run, TUTORIAL.addOn], group, amber.filter((x) => x !== TUTORIAL.borrowed)]);
    expect(step(s, at)).toBe('rework');
    // Adding the 13s without the borrowed amber 13 is not yet the step.
    s = play(s, [[...run, TUTORIAL.addOn], group, amber.filter((x) => x !== TUTORIAL.borrowed), [TUTORIAL.borrowed, ...TUTORIAL.thirteens]]);
    at = nextStep(s, at);
    expect(TUTORIAL_STEPS[at].id).toBe('commit');
    s = reducer(s, { type: 'endTurn' });
    expect(s.error).toBeNull();
    at = nextStep(s, at);
    expect(TUTORIAL_STEPS[at].id).toBe('joker');

    s = opponent(s);
    s = play(s, [...s.table, [...TUTORIAL.jokerRun]]);
    expect(step(s, at)).toBe('joker'); // not until the turn is ended
    s = reducer(s, { type: 'endTurn' });
    at = nextStep(s, at);
    expect(TUTORIAL_STEPS[at].id).toBe('draw');

    s = opponent(s);
    s = reducer(s, { type: 'draw' });
    at = nextStep(s, at);
    expect(TUTORIAL_STEPS[at].id).toBe('win');
    expect(s.players[0].rack.sort()).toEqual([...TUTORIAL.last, TUTORIAL.drawn].sort());

    s = opponent(s);
    s = play(s, [...s.table, [...TUTORIAL.last, TUTORIAL.drawn]]);
    s = reducer(s, { type: 'endTurn' });
    expect(s.phase).toBe('finished');
    expect(s.result?.winner).toBe(0);
    at = nextStep(s, at);
    expect(TUTORIAL_STEPS[at].id).toBe('finish');
  });

  it('the opening rule holds: the opponent run cannot be touched before your meld', () => {
    let s = tutorialGame('You', 'Ada');
    s = reducer(s, { type: 'draw' });
    s = opponent(s);
    const moved = reducer(s, { type: 'move', tile: TUTORIAL.addOn, to: { zone: 'set', set: 0 } });
    expect(moved.errorCode).toBe('meld-first-add');
  });
});
