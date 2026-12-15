/// <reference lib="webworker" />
import { type GameState, type Hint, type Working, hintPlan, stepsEndOk } from '../engine/index.ts';

/*
 * Works out a hint's steps off the main thread (planHint's search is already
 * done; this only orders the moves), so a tap never waits on it.
 */
self.onmessage = (e: MessageEvent<{ id: number; base: GameState; hint: Hint; working: Working }>) => {
  const { id, base, hint, working } = e.data;
  try {
    const plan = hintPlan(base, hint, working);
    if (plan.kind === 'play' && !stepsEndOk(base, plan.steps)) throw new Error('The steps do not end on a table End turn accepts');
    self.postMessage({ id, plan });
  } catch (err) {
    self.postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
