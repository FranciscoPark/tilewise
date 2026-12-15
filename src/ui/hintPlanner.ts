import { type GameState, type Hint, type StepPlan, type Working, hintPlan, stepsEndOk } from '../engine/index.ts';

/*
 * Hint steps are worked out in a Web Worker when the browser has one (a big
 * rework can take a while to order on a phone); otherwise on the next tick.
 *
 * Only the newest request matters (the card always wants steps for the table
 * as it is now), so a new request supersedes the one before: its timer is
 * cleared, it rejects with PlanCancelled (which callers ignore), and if the
 * worker is still busy with it the worker is restarted so the new request
 * runs at once instead of waiting behind stale work. Each request has its own
 * timeout (PLAN_TIMEOUT_MS): it rejects only that request and restarts the
 * worker; any other live request is posted again to the new worker. A plan
 * that cannot be built, or whose last step would not pass End turn, is an
 * error: the card then shows the hint without steps, with "Try again". The
 * worker runs only while a hint card holds it (holdPlanner).
 */

/** How long a plan may take before the card gives up on it (a planner that hung). */
export const PLAN_TIMEOUT_MS = 8000;

/** A request that a newer one replaced (or that was dropped when the planner stopped): not a failure. */
export class PlanCancelled extends Error {
  constructor() {
    super('superseded');
  }
}

type Dev = { __tilewiseFailSteps?: boolean; __tilewiseHangSteps?: boolean; __tilewiseStepsDelayMs?: number; __tilewiseStepsTimeoutMs?: number };
/** Switches for browser tests (dev builds only): fail, hang, or delay the planner; a shorter timeout. */
const dev = (): Dev => (import.meta.env?.DEV && typeof window !== 'undefined' ? (window as Dev) : {});

/** What the planner needs of a worker (a real Worker, or a fake in tests). */
export interface PlannerWorker {
  postMessage(msg: unknown): void;
  terminate(): void;
  addEventListener(type: 'message' | 'error', fn: (e: MessageEvent) => void): void;
}
const realWorker = (): PlannerWorker | null => (typeof Worker === 'undefined' ? null : new Worker(new URL('./hintWorker.ts', import.meta.url), { type: 'module' }));
let makeWorker: () => PlannerWorker | null = realWorker;
/** Tests: plan with this worker instead (null: back to the real one). */
export function setPlannerWorker(factory: (() => PlannerWorker | null) | null) {
  stopWorker();
  makeWorker = factory ?? realWorker;
  worker = undefined;
}

interface Job {
  msg: { id: number; base: GameState; hint: Hint; working: Working };
  resolve: (p: StepPlan) => void;
  reject: (e: Error) => void;
  here: () => StepPlan;
  timer: ReturnType<typeof setTimeout>;
}

let worker: PlannerWorker | null | undefined;
let holders = 0;
let stopTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;
/** Requests posted to the worker and not answered yet. */
const waiting = new Map<number, Job>();

function settle(id: number): Job | undefined {
  const job = waiting.get(id);
  if (job) {
    waiting.delete(id);
    clearTimeout(job.timer);
  }
  return job;
}

function stopWorker() {
  worker?.terminate();
  worker = undefined;
  for (const id of [...waiting.keys()]) settle(id)!.reject(new PlanCancelled());
}

/** A fresh worker; requests still waiting are posted to it again (none is dropped by a restart). */
function restartWorker() {
  worker?.terminate();
  worker = undefined;
  const w = getWorker();
  for (const job of waiting.values()) {
    if (w) w.postMessage(job.msg);
    else runHere(job);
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

function getWorker(): PlannerWorker | null {
  if (worker !== undefined) return worker;
  let w: PlannerWorker | null = null;
  try {
    w = makeWorker();
  } catch {
    w = null;
  }
  worker = w;
  w?.addEventListener('message', (e: MessageEvent<{ id: number; plan?: StepPlan; error?: string }>) => {
    if (worker !== w) return;
    const job = settle(e.data.id);
    if (!job) return;
    if (e.data.plan) job.resolve(e.data.plan);
    else job.reject(new Error(e.data.error ?? 'no plan'));
  });
  w?.addEventListener('error', () => {
    if (worker !== w) return;
    // A worker that cannot start: plan on the main thread from now on.
    worker = null;
    for (const job of [...waiting.values()]) runHere(job);
  });
  return w;
}

function planHere(base: GameState, hint: Hint, working: Working): StepPlan {
  const plan = hintPlan(base, hint, working);
  if (plan.kind === 'play' && !stepsEndOk(base, plan.steps)) throw new Error('The steps do not end on a table End turn accepts');
  return plan;
}

function runHere(job: Job) {
  setTimeout(() => {
    if (!waiting.has(job.msg.id)) return;
    try {
      const p = job.here();
      settle(job.msg.id)?.resolve(p);
    } catch (e) {
      settle(job.msg.id)?.reject(e as Error);
    }
  }, 0);
}

/** The hint's steps from `working`, superseding any earlier request. Rejects when they cannot be built in time (or with PlanCancelled when superseded). */
export function planStepsLater(base: GameState, hint: Hint, working: Working): Promise<StepPlan> {
  if (hint.kind !== 'play') return Promise.resolve({ kind: hint.kind });
  if (dev().__tilewiseFailSteps) return Promise.reject(new Error('failed on purpose'));
  // Supersede: older requests are cancelled; if the worker is busy with one, restart it so this one runs first.
  const busy = waiting.size > 0 && !!worker;
  for (const id of [...waiting.keys()]) settle(id)!.reject(new PlanCancelled());
  if (busy) {
    worker!.terminate();
    worker = undefined;
  }
  const id = ++seq;
  const limit = dev().__tilewiseStepsTimeoutMs ?? PLAN_TIMEOUT_MS;
  return new Promise<StepPlan>((resolve, reject) => {
    const job: Job = {
      msg: { id, base: { ...base, undo: undefined }, hint, working },
      resolve,
      reject,
      here: () => planHere(base, hint, working),
      timer: setTimeout(() => {
        // Only this request gives up; the worker (hung on it) starts afresh for any other.
        if (!settle(id)) return;
        reject(new Error('planning took too long'));
        restartWorker();
      }, limit),
    };
    waiting.set(id, job);
    if (dev().__tilewiseHangSteps) return;
    const send = () => {
      if (!waiting.has(id)) return;
      const w = getWorker();
      if (w) w.postMessage(job.msg);
      else runHere(job);
    };
    const delay = dev().__tilewiseStepsDelayMs ?? 0;
    if (delay > 0) setTimeout(send, delay);
    else send();
  });
}
