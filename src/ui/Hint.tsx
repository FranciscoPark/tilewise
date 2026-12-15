import { type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type GameState, type Hint, type HintMove, type HintStep, type StepPlan, type StepPlanPlay, type TileId, layoutKey, sameLayout, stepIndexFor, stepParts, stepsEndOk } from '../engine/index.ts';
import { PlanCancelled, holdPlanner, planStepsLater } from './hintPlanner.ts';
import { announce } from './announce.ts';
import { type BoardGuide, BoardContext } from './Board.tsx';
import { finalText, stepText, techniqueName } from './hintWords.ts';
import { useI18n } from './i18n.ts';
import { Icon } from './Icon.tsx';
import { Tile } from './Tile.tsx';

/*
 * Hint and coach panels. The panels sit over the table (Board's `coach` slot).
 * A hint is shown as steps, one at a time: the tiles to pick up and the place
 * they go are marked on the rack and the table (Board's guide), with an arrow
 * between them.
 */

/**
 * The Hint button under the turn buttons. `left` (online) shows the hints left and disables it at 0,
 * unless `reshow`: this turn's hint was hidden and can come back without using another.
 */
export function HintButton({ left, disabled, busy, reshow, onClick }: { left?: number; disabled: boolean; busy?: boolean; reshow?: boolean; onClick: () => void }) {
  const { t } = useI18n();
  const out = left !== undefined && left <= 0 && !reshow;
  const title = left === undefined ? t('hint.titleSolo') : out ? t('hint.none') : t('hint.leftTitle', { count: left });
  return (
    <button className="hint-btn" data-testid="hint" disabled={disabled || out || busy} aria-busy={busy || undefined} onClick={onClick} title={title} aria-label={title}>
      <Icon name="bulb" />
      <span>{busy ? t('hint.busy') : t('hint.button')}</span>
      {left !== undefined && (
        <span className="hint-count" data-testid="hints-left" data-left={Math.max(0, left)}>
          {Math.max(0, left)}
        </span>
      )}
    </button>
  );
}

/** A set laid out small, with the tiles that come from the rack marked. */
export function MiniSet({ set, mark }: { set: TileId[]; mark: Set<TileId> }) {
  return (
    <span className="mini-set">
      {set.map((id) => (
        <span key={id} className={mark.has(id) ? 'mini-from-rack' : ''}>
          <Tile id={id} small />
        </span>
      ))}
    </span>
  );
}

/** The sets a move makes, rack tiles marked. */
export function MoveSets({ move }: { move: HintMove }) {
  const mark = new Set(move.tiles);
  return (
    <div className="move-sets" data-testid="move-sets">
      {move.sets.map((s) => (
        <MiniSet key={s.join()} set={s} mark={mark} />
      ))}
    </div>
  );
}

/** A panel over the table: a title, a body and a row of actions. */
export function CoachPanel({ title, children, actions, testid, tone = 'info', data }: { title: ReactNode; children?: ReactNode; actions?: ReactNode; testid: string; tone?: 'info' | 'miss' | 'good'; data?: Record<string, string | number | undefined> }) {
  // A labelled region; its news is read through the page's live region (announce), so it is not one itself.
  const id = useId();
  return (
    <section className={`coach ${tone}`} data-testid={testid} aria-labelledby={id} {...data}>
      <h2 className="coach-title" id={id}>
        {title}
      </h2>
      {children}
      {actions && <div className="coach-actions">{actions}</div>}
    </section>
  );
}


/** What the Board marks for one step: the tiles to pick up, and the set, empty cells or rack they go to. */
export function stepGuide(step: HintStep, live: boolean): BoardGuide {
  const g: BoardGuide = { tiles: [], sets: [], pick: step.tiles };
  if (step.to.kind === 'rack') return { ...g, dropRack: true };
  if (step.to.kind === 'set') return { ...g, drop: step.to.set };
  // A new set: the cells it will take. Only for the step the table is at, whose layout is the live one.
  if (!live) return g;
  const i = step.after.table.findIndex((s) => s.includes(step.tiles[0]));
  const p = step.after.pos[i];
  return p ? { ...g, dropCells: step.after.table[i].map((_, k) => ({ r: p.r, c: p.c + k })) } : g;
}

type Steps =
  | { status: 'working' }
  /** `key`: the table it failed for (a different table is tried again). */
  | { status: 'failed'; key: string }
  | { status: 'none'; kind: 'draw' | 'pass' }
  /** `done`: steps finished before the plan was last rebuilt from the live table (kept so the numbering carries on). */
  | { status: 'ready'; plan: StepPlanPlay; done: HintStep[] };

/**
 * The hint as steps. `base` is the player's game at the start of the turn as
 * they can see it (their rack, the committed table); the steps start from the
 * table and rack shown now (the Board's, which is the practice sketch while
 * practising) and follow the player: doing a step by hand moves on to the next.
 * Whenever the table is at a step but not exactly as planned (the other copy of
 * a tile was used, or a set sits elsewhere), the rest of the steps are worked
 * out again from the live table, so the marks always sit on the tiles that are
 * there. Steps are worked out off the main thread (hintPlanner). A long hint
 * comes in parts of at most PART_STEPS steps, each finishing a set.
 */
export function HintSteps({ hint, base, onClose }: { hint: Hint; base: GameState; onClose: () => void }) {
  const { t, lang } = useI18n();
  const board = useContext(BoardContext);
  const working = board?.working ?? null;
  const rules = base.rules;
  const [state, setState] = useState<Steps>({ status: 'working' });
  const [viewing, setViewing] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [partsOpen, setPartsOpen] = useState(1);
  const tableKey = working ? layoutKey(working) + working.rack.join() : '';
  /** The live table, for results that arrive later: one planned from another table is dropped. */
  const liveKey = useRef(tableKey);
  liveKey.current = tableKey;
  const asked = useRef(0);
  /** The table the newest request was planned from. */
  const inFlight = useRef<string | null>(null);
  /**
   * Ask for steps from the live table. Only the newest request counts, and only while the table is still the one it
   * was planned from (a result for a table the player has since changed, say by undoing a move, is dropped).
   */
  const request = (onPlan: (p: StepPlan) => void, onFail: () => void) => {
    const id = ++asked.current;
    const from = tableKey;
    inFlight.current = from;
    planStepsLater(base, hint, working ?? base.working).then(
      (p) => {
        if (id !== asked.current) return;
        inFlight.current = null;
        if (from === liveKey.current) onPlan(p);
      },
      (e) => {
        // Superseded (a newer request replaced it) or dropped: not a failure, and nothing was checked.
        if (e instanceof PlanCancelled || id !== asked.current) return;
        inFlight.current = null;
        if (from === liveKey.current) onFail();
      },
    );
  };
  /** Work the steps out from the live table; `done` are the steps already behind the player. */
  const plan = (done: HintStep[]) =>
    request(
      (p) => setState(p.kind === 'play' ? { status: 'ready', plan: p, done } : { status: 'none', kind: p.kind }),
      () => setState({ status: 'failed', key: liveKey.current }),
    );
  // Planner hold: the worker is stopped when no card needs it (see hintPlanner).
  useEffect(() => holdPlanner(), []);
  // First plan; and again whenever a request was dropped (the table changed while it was out) or failed for another table.
  useEffect(() => {
    if (state.status === 'working' && inFlight.current !== tableKey) plan([]);
    else if (state.status === 'failed' && state.key !== tableKey && inFlight.current !== tableKey) plan([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, tableKey]);
  /** Start over from the table as it is: new steps, new parts. Local only, so it costs no hint. */
  const restart = () => {
    setViewing(null);
    setPartsOpen(1);
    setState({ status: 'working' });
    plan([]);
  };

  const ready = state.status === 'ready' ? state : null;
  const steps = useMemo(() => (ready ? [...ready.done, ...ready.plan.steps] : []), [ready]);
  const total = steps.length;
  const offset = ready?.done.length ?? 0;
  const liveNew = ready && working ? stepIndexFor(ready.plan.steps, working, ready.plan.target) : 0;
  const live = ready ? (liveNew < 0 ? -1 : offset + liveNew) : 0;
  const lastLive = useRef(0);
  if (live >= 0) lastLive.current = live;
  const offPlan = !!ready && liveNew < 0;
  /*
   * Off the steps: maybe the player did one of them in another order, or made the same progress another way. The
   * rest is worked out from the table as it is; if that is shorter than what was left, carry on quietly with it.
   * Only a move that did not bring the table closer gets the "different move" note.
   */
  const [checked, setChecked] = useState('');
  const off = offPlan && checked === tableKey;
  useEffect(() => {
    if (!ready || !offPlan || !working || checked === tableKey) return;
    const left = total - lastLive.current;
    const key = tableKey;
    request(
      (p) => {
        if (p.kind === 'play' && p.steps.length < left) setState({ status: 'ready', plan: p, done: steps.slice(0, Math.max(0, total - p.steps.length)) });
        else setChecked(key);
      },
      () => setChecked(key),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, offPlan, tableKey]);
  // At a step, but not exactly as planned (another copy, another place): plan the rest again from the live table.
  const exact = !!ready && !!working && (liveNew >= ready.plan.steps.length || (liveNew >= 0 && sameLayout(ready.plan.steps[liveNew].before, working)));
  const rebinding = useRef('');
  useEffect(() => {
    if (!ready || offPlan || exact || !working) return;
    const key = layoutKey(working) + working.rack.join();
    if (rebinding.current === key) return;
    rebinding.current = key;
    plan(steps.slice(0, live));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, offPlan, exact, working]);

  const parts = useMemo(() => (ready ? stepParts(steps, ready.plan.target, rules) : [[0, 0] as [number, number]]), [ready, steps, rules]);
  const partOf = (i: number) => Math.max(0, parts.findIndex(([a, b]) => i >= a && i < b));
  // Doing a step (by hand or for you) moves the view to the step that is next.
  useEffect(() => setViewing(null), [live]);
  const at = lastLive.current;
  // The player finished a part: it says so and waits for "Next part" before showing more.
  const partEnd = parts.findIndex(([, b]) => b === at);
  const partDone = !!ready && at < total && partEnd >= 0 && partEnd + 1 >= partsOpen && viewing === null;
  // Between parts the table may be half rebuilt: say whether End turn would accept it there.
  const partEndOk = partDone && stepsEndOk(base, steps.slice(0, at));
  const partDoneText = partDone ? t(partEndOk ? 'hint.partDone' : 'hint.partDoneOpen', { p: partEnd + 1, parts: parts.length }) : '';
  const shown = Math.min(viewing ?? at, total);
  const done = !!ready && shown === total;
  const step = ready && !done && !partDone ? steps[shown] : null;
  const shownPart = partOf(Math.min(shown, total - 1));
  const words = step ? stepText(step, t, rules, lang) : null;
  const final = ready ? finalText(ready.plan, t, rules, lang) : '';

  // Point at the step's tiles and target (Draw, or End turn once done); nothing while working or off the steps.
  useEffect(() => {
    if (!board) return;
    if (state.status === 'none') board.setGuide({ tiles: [], sets: [], draw: true });
    else if (state.status === 'failed' && hint.kind === 'play') board.setGuide({ tiles: hint.move.tiles, sets: [] });
    else if (!ready || off || !exact) board.setGuide(null);
    else if (done) board.setGuide({ tiles: [], sets: [], end: live === total });
    else if (step && shown >= live) board.setGuide(stepGuide(step, shown === live));
    else board.setGuide(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, shown, live, off, exact, done, partDone]);
  useEffect(() => () => board?.setGuide(null), [board?.setGuide]);

  // Each step is read out as it comes up (screen readers get the same steps, in order).
  const said = useRef('');
  useEffect(() => {
    let text: string | null = null;
    if (state.status === 'none') text = t('say.hint', { text: t(state.kind === 'draw' ? 'hint.draw' : 'hint.pass') });
    else if (state.status === 'failed') text = t('say.hint', { text: t('hint.noSteps') });
    else if (off) text = t('say.hintOff', { text: t('hint.off') });
    else if (!ready || !exact) return;
    else if (done) text = t('say.hint', { text: live === total ? `${t('hint.done')} ${final}` : final });
    else if (partDone) text = t('say.hint', { text: partDoneText });
    else if (step && words) text = t('say.hintStep', { n: shown + 1, count: total, text: [techniqueName(step, t, rules), words.text, words.result, words.leaves].filter(Boolean).join(' ') });
    if (!text || text === said.current) return;
    said.current = text;
    announce(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, shown, off, exact, done, partDone, lang]);

  const recompute = restart;
  /** Do the step on screen now, with the move animation (the table is exactly at it: see the rebinding above). */
  const doStep = () => {
    if (!board || !ready || !exact || shown !== live || live >= total) return;
    const s = ready.plan.steps[liveNew];
    board.perform(s.action, s.tiles);
  };

  const counter =
    ready && total > 0
      ? parts.length > 1
        ? t('hint.partStepOf', { p: shownPart + 1, parts: parts.length, n: Math.min(shown, total - 1) - parts[shownPart][0] + 1, count: parts[shownPart][1] - parts[shownPart][0] })
        : t('hint.stepOf', { n: Math.min(shown + 1, total), count: total })
      : null;
  const title = (
    <>
      <Icon name="bulb" /> {t('hint.title')}
      {counter && !done && (
        <span className="hint-step-of" data-testid="hint-step-of">
          {counter}
        </span>
      )}
    </>
  );
  const close = (
    <button className="ghost-btn tiny" onClick={onClose} data-testid="hint-close">
      {t('hint.hide')}
    </button>
  );

  if (state.status === 'working')
    return (
      <CoachPanel testid="hint-card" title={title} actions={close} data={{ 'data-status': 'working' }}>
        <p className="coach-text" data-testid="hint-text" data-kind="working" aria-busy="true">
          {t('hint.working')}
        </p>
      </CoachPanel>
    );
  if (state.status === 'none')
    // No move: one plain sentence, draw (or pass).
    return (
      <CoachPanel testid="hint-card" title={title} actions={close}>
        <p className="coach-text" data-testid="hint-text" data-kind={state.kind}>
          {t(state.kind === 'pass' ? 'hint.pass' : 'hint.draw')}
        </p>
      </CoachPanel>
    );
  if (state.status === 'failed' || !ready)
    // The steps could not be worked out: the move itself, as the finished sets (rack tiles marked and glowing).
    return (
      <CoachPanel testid="hint-card" title={title} actions={close} data={{ 'data-status': 'failed' }}>
        <p className="coach-text" data-testid="hint-text" data-kind="play" data-technique="no-steps">
          {t('hint.noSteps')}
        </p>
        {hint.kind === 'play' && <MoveSets move={hint.move} />}
        <div className="hint-nav">
          <button className="primary tiny" onClick={restart} data-testid="hint-retry">
            {t('hint.retry')}
          </button>
        </div>
      </CoachPanel>
    );

  const partEndIdx = parts[shownPart][1];
  const nextLocked = shownPart + 1 < parts.length && shown + 1 >= partEndIdx && shownPart + 1 >= partsOpen && shown < total;
  const canDo = !!board?.canAct && exact && !off && shown === live && live < total && !partDone;
  return (
    <CoachPanel
      testid="hint-card"
      title={title}
      data={{ 'data-status': exact || off ? 'ready' : 'working', 'data-step': shown, 'data-live': live, 'data-count': total, 'data-off': off ? 'true' : undefined, 'data-parts': parts.length, 'data-part': shownPart, 'data-part-done': partDone ? 'true' : undefined }}
      actions={
        <>
          <button className="ghost-btn tiny" onClick={() => setShowAll((x) => !x)} aria-expanded={showAll} data-testid="hint-all">
            {t(showAll ? 'hint.oneStep' : 'hint.allSteps')}
          </button>
          {close}
        </>
      }
    >
      {off && (
        <div className="hint-off" data-testid="hint-off" role="status">
          <p className="coach-text">{t('hint.off')}</p>
          <button className="primary tiny" onClick={recompute} data-testid="hint-recompute">
            {t('hint.recompute')}
          </button>
        </div>
      )}
      {partDone ? (
        <div className="hint-step" data-testid="hint-step">
          <p className="coach-text" data-testid="hint-text" data-kind="play" data-technique="part-done" data-end-ok={partEndOk ? 'true' : 'false'}>
            {partDoneText}
          </p>
          <button
            className="primary tiny"
            onClick={() => {
              setPartsOpen(partEnd + 2);
              setViewing(null);
            }}
            data-testid="hint-next-part"
          >
            {t('hint.nextPart')}
          </button>
        </div>
      ) : step && words ? (
        <div className="hint-step" data-testid="hint-step">
          {techniqueName(step, t, rules) && (
            <span className="hint-tech" data-testid="hint-tech" data-technique={step.technique}>
              {techniqueName(step, t, rules)}
            </span>
          )}
          <p className="coach-text" data-testid="hint-text" data-kind="play" data-technique={step.technique} title={words.text}>
            {words.text}
          </p>
          <StepVisual step={step} />
          {(words.result || words.leaves) && <p className="coach-note">{[words.result, words.leaves].filter(Boolean).join(' ')}</p>}
          {!off && shown > live && live >= 0 && <p className="coach-note">{t('hint.ahead', { n: live + 1 })}</p>}
          {!exact && !off && <p className="coach-note">{t('hint.working')}</p>}
        </div>
      ) : (
        <div className="hint-step" data-testid="hint-step">
          <p className="coach-text" data-testid="hint-text" data-kind="play" data-technique="done">
            {live === total ? `${t('hint.done')} ` : ''}
            {final}
          </p>
          <MoveSets move={{ tiles: ready.plan.played, sets: ready.plan.changed, from: [] }} />
        </div>
      )}
      {!partDone && (
        <div className="hint-nav">
          <button className="ghost-btn tiny" onClick={() => setViewing(Math.max(0, shown - 1))} disabled={shown === 0} data-testid="hint-back">
            {t('hint.back')}
          </button>
          <button className="ghost-btn tiny" onClick={() => setViewing(Math.min(total, shown + 1))} disabled={shown >= total || nextLocked} data-testid="hint-next">
            {t('hint.next')}
          </button>
          {!done && (
            <button className="primary tiny" onClick={doStep} disabled={!canDo} data-testid="hint-do">
              {t('hint.doStep')}
            </button>
          )}
        </div>
      )}
      {showAll && (
        <ol className="hint-list" data-testid="hint-list" aria-label={t('hint.listLabel')}>
          {steps.map((s, i) => {
            // Only the parts opened so far are listed.
            if (partOf(i) >= partsOpen && parts.length > 1) return null;
            const w = stepText(s, t, rules, lang);
            const name = techniqueName(s, t, rules);
            return (
              <li key={i} aria-current={i === shown ? 'step' : undefined} className={i < live || live === total ? 'done' : ''}>
                <button className="link-btn" onClick={() => setViewing(i)} data-testid={`hint-list-${i}`}>
                  <span className="hint-list-n" aria-hidden>
                    {i < live || live === total ? '✓' : `${i + 1}.`}
                  </span>
                  <span>
                    {name && <b>{name} </b>}
                    {w.text}
                  </span>
                </button>
              </li>
            );
          })}
          {parts.length > 1 && partsOpen < parts.length ? (
            <li className="later" data-testid="hint-list-later">
              <span className="hint-list-n" aria-hidden>
                …
              </span>
              <span>{t('hint.laterParts', { count: total - parts[partsOpen - 1][1] })}</span>
            </li>
          ) : (
            <li aria-current={done ? 'step' : undefined} className="final">
              <button className="link-btn" onClick={() => setViewing(total)} data-testid="hint-list-final">
                <span className="hint-list-n" aria-hidden>
                  ★
                </span>
                <span>{final}</span>
              </button>
            </li>
          )}
        </ol>
      )}
    </CoachPanel>
  );
}

/** A step at a glance: the tiles to move, then the set they make (moved tiles marked). */
function StepVisual({ step }: { step: HintStep }) {
  const mark = useMemo(() => new Set(step.tiles), [step]);
  return (
    <div className="step-visual" data-testid="step-visual">
      <MiniSet set={step.tiles} mark={mark} />
      <span className="step-arrow" aria-hidden>
        →
      </span>
      {step.to.kind === 'rack' ? <Icon name="undo" /> : <MiniSet set={step.result} mark={mark} />}
    </div>
  );
}
