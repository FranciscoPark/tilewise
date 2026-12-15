import { type GameState, type Hint, type StepPlan, type Working, hintPlan, stepsEndOk } from '../engine/index.ts';

/*
 * Hint steps are worked out in a Web Worker when the browser has one (a big
 * rework can take a while to order on a phone); otherwise on the next tick.
 * A plan that cannot be built, or whose last step would not pass End turn,
 * is an error: the card then shows the hint without steps.
 */

let worker: Worker | null | undefined;
let seq = 0;
const waiting = new Map<number, { resolve: (p: StepPlan) => void; reject: (e: Error) => void; here: () => StepPlan }>();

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

/** The hint's steps from `working`. Rejects when they cannot be built. */
export function planStepsLater(base: GameState, hint: Hint, working: Working): Promise<StepPlan> {
  // Browser tests can make building steps fail, to check what the card shows then.
  if (import.meta.env?.DEV && typeof window !== 'undefined' && (window as { __tilewiseFailSteps?: boolean }).__tilewiseFailSteps) return Promise.reject(new Error('failed on purpose'));
  if (hint.kind !== 'play') return Promise.resolve({ kind: hint.kind });
  const w = getWorker();
  if (!w) return new Promise((resolve, reject) => setTimeout(() => {
    try {
      resolve(planHere(base, hint, working));
    } catch (e) {
      reject(e as Error);
    }
  }, 0));
  const id = ++seq;
  return new Promise<StepPlan>((resolve, reject) => {
    waiting.set(id, { resolve, reject, here: () => planHere(base, hint, working) });
    w.postMessage({ id, base: { ...base, undo: undefined }, hint, working });
  });
}
