import { type GameState, type Hint, type StepPlan, type Working, hintPlan, stepsEndOk } from '../engine/index.ts';

/*
 * Hint steps are worked out in a Web Worker when the browser has one (a big
 * rework can take a while to order on a phone); otherwise on the next tick.
 * A plan that cannot be built, whose last step would not pass End turn, or
 * that takes longer than PLAN_TIMEOUT_MS, is an error: the card then shows
 * the hint without steps, with "Try again". The worker runs only while a hint
 * card holds it (holdPlanner), so a closed game does not keep it alive.
 */

/** How long a plan may take before the card gives up on it (a planner that hung). */
export const PLAN_TIMEOUT_MS = 8000;

type Dev = { __tilewiseFailSteps?: boolean; __tilewiseHangSteps?: boolean; __tilewiseStepsDelayMs?: number; __tilewiseStepsTimeoutMs?: number };
/** Switches for browser tests (dev builds only): fail, hang, or delay the planner; a shorter timeout. */
const dev = (): Dev => (import.meta.env?.DEV && typeof window !== 'undefined' ? (window as Dev) : {});

let worker: Worker | null | undefined;
let holders = 0;
let stopTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (p: StepPlan) => void; reject: (e: Error) => void; here: () => StepPlan }>();

function stopWorker() {
  worker?.terminate();
  worker = undefined;
  for (const [id, w] of waiting) {
    waiting.delete(id);
    w.reject(new Error('planner stopped'));
  }
}

/** Keep the planner while a hint card is open; the returned function lets it go (the last one stops the worker). */
export function holdPlanner(): () => void {
  holders++;
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = null;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    // Stopped a moment later, so a card that is only re-mounted (or the next hint) keeps the same worker.
    if (--holders === 0) stopTimer = setTimeout(() => holders === 0 && stopWorker(), 2000);
  };
}

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./hintWorker.ts', import.meta.url), { type: 'module' });
    worker?.addEventListener('message', (e: MessageEvent<{ id: number; plan?: StepPlan; error?: string }>) => {
      const w = waiting.get(e.data.id);
      if (!w) return;
      waiting.delete(e.data.id);
      if (e.data.plan) w.resolve(e.data.plan);
      else w.reject(new Error(e.data.error ?? 'no plan'));
    });
    worker?.addEventListener('error', () => {
      // A worker that cannot start: plan on the main thread from now on.
      for (const [id, w] of waiting) {
        waiting.delete(id);
        try {
          w.resolve(w.here());
        } catch (err) {
          w.reject(err as Error);
        }
      }
      worker = null;
    });
  } catch {
    worker = null;
  }
  return worker;
}

function planHere(base: GameState, hint: Hint, working: Working): StepPlan {
  const plan = hintPlan(base, hint, working);
  if (plan.kind === 'play' && !stepsEndOk(base, plan.steps)) throw new Error('The steps do not end on a table End turn accepts');
  return plan;
}

function ask(base: GameState, hint: Hint, working: Working): Promise<StepPlan> {
  if (dev().__tilewiseFailSteps) return Promise.reject(new Error('failed on purpose'));
  if (dev().__tilewiseHangSteps) return new Promise(() => {});
  const w = getWorker();
  if (!w)
    return new Promise((resolve, reject) =>
      setTimeout(() => {
        try {
          resolve(planHere(base, hint, working));
        } catch (e) {
          reject(e as Error);
        }
      }, 0),
    );
  const id = ++seq;
  return new Promise<StepPlan>((resolve, reject) => {
    waiting.set(id, { resolve, reject, here: () => planHere(base, hint, working) });
    w.postMessage({ id, base: { ...base, undo: undefined }, hint, working });
  });
}

/** The hint's steps from `working`. Rejects when they cannot be built in time. */
export function planStepsLater(base: GameState, hint: Hint, working: Working): Promise<StepPlan> {
  if (hint.kind !== 'play') return Promise.resolve({ kind: hint.kind });
  const delay = dev().__tilewiseStepsDelayMs ?? 0;
  const limit = dev().__tilewiseStepsTimeoutMs ?? PLAN_TIMEOUT_MS;
  const work = delay > 0 ? new Promise<void>((r) => setTimeout(r, delay)).then(() => ask(base, hint, working)) : ask(base, hint, working);
  return new Promise<StepPlan>((resolve, reject) => {
    const timer = setTimeout(() => {
      // A planner that hung: give up on this request, and start the worker afresh next time.
      stopWorker();
      reject(new Error('planning took too long'));
    }, limit);
    work.then(
      (p) => (clearTimeout(timer), resolve(p)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}
