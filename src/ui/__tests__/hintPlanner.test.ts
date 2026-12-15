import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameState, Hint, StepPlan, Working } from '../../engine/index.ts';
import { PLAN_TIMEOUT_MS, PlanCancelled, type PlannerWorker, planStepsLater, setPlannerWorker } from '../hintPlanner.ts';

/**
 * A fake planner worker: one thread, jobs answered in order, each taking `ms`
 * (or never, when `hang`). Terminating it drops its queue, like a real worker.
 */
class SlowWorker implements PlannerWorker {
  static made: SlowWorker[] = [];
  private queue: { id: number; table: number }[] = [];
  private busy = false;
  private dead = false;
  private onMessage: ((e: MessageEvent) => void) | null = null;
  constructor(
    private ms: number,
    private hang = false,
  ) {
    SlowWorker.made.push(this);
  }
  addEventListener(type: 'message' | 'error', fn: (e: MessageEvent) => void) {
    if (type === 'message') this.onMessage = fn;
  }
  postMessage(msg: unknown) {
    const m = msg as { id: number; working: Working };
    this.queue.push({ id: m.id, table: Number(m.working.rack[0].slice(1)) });
    this.next();
  }
  terminate() {
    this.dead = true;
    this.queue = [];
  }
  private next() {
    if (this.busy || this.dead || this.hang || !this.queue.length) return;
    const job = this.queue.shift()!;
    this.busy = true;
    setTimeout(() => {
      this.busy = false;
      if (this.dead) return;
      const plan = { kind: 'play', steps: [], target: [], changed: [], played: [], meld: null, from: job.table } as unknown as StepPlan;
      this.onMessage?.({ data: { id: job.id, plan } } as MessageEvent);
      this.next();
    }, this.ms);
  }
}

const base = { undo: undefined } as unknown as GameState;
const hint = { kind: 'play', move: { tiles: [], sets: [], from: [] } } as Hint;
const working = (n: number) => ({ table: [], rack: [`t${n}`], pos: [] }) as unknown as Working;
const outcome = (p: Promise<StepPlan>) => p.then((v) => ({ ok: v as StepPlan & { from: number } }), (e: Error) => ({ err: e }));

describe('hint planner requests', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    SlowWorker.made = [];
  });
  afterEach(() => {
    setPlannerWorker(null);
    vi.useRealTimers();
  });

  it('a superseded request neither times out nor delays the newer one', async () => {
    setPlannerWorker(() => new SlowWorker(6000));
    const old = outcome(planStepsLater(base, hint, working(1)));
    await vi.advanceTimersByTimeAsync(5000);
    const fresh = outcome(planStepsLater(base, hint, working(2)));
    // The old request's 8 s would end at 8 s; the new one needs 6 s from 5 s: it must still arrive, at 11 s.
    await vi.advanceTimersByTimeAsync(6000);
    const a = await old;
    const b = await fresh;
    expect('err' in a && a.err).toBeInstanceOf(PlanCancelled);
    expect('ok' in b && b.ok.from).toBe(2);
  });

  it('several quick table changes end with the newest plan, and only stale ones are cancelled', async () => {
    setPlannerWorker(() => new SlowWorker(3000));
    const all = [1, 2, 3, 4].map((n) => {
      const p = outcome(planStepsLater(base, hint, working(n)));
      return p;
    });
    for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(3000);
    const res = await Promise.all(all);
    expect(res.slice(0, 3).every((r) => 'err' in r && r.err instanceof PlanCancelled)).toBe(true);
    const last = res[3];
    expect('ok' in last && last.ok.from).toBe(4);
    // Well inside the newest request's own budget: nothing timed out.
    expect(res.some((r) => 'err' in r && !(r.err instanceof PlanCancelled))).toBe(false);
  });

  it('a planner that really hangs falls back after PLAN_TIMEOUT_MS, and the next request gets a fresh worker', async () => {
    let hang = true;
    setPlannerWorker(() => new SlowWorker(100, hang));
    const stuck = outcome(planStepsLater(base, hint, working(1)));
    await vi.advanceTimersByTimeAsync(PLAN_TIMEOUT_MS - 1);
    let settled = false;
    void stuck.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    hang = false;
    await vi.advanceTimersByTimeAsync(2);
    const r = await stuck;
    expect('err' in r && !(r.err instanceof PlanCancelled) && /too long/.test(r.err.message)).toBe(true);
    const next = outcome(planStepsLater(base, hint, working(2)));
    await vi.advanceTimersByTimeAsync(200);
    const n = await next;
    expect('ok' in n && n.ok.from).toBe(2);
    expect(SlowWorker.made.length).toBeGreaterThanOrEqual(2);
  });
});
