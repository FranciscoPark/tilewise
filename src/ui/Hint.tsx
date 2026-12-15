import { type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type GameState, type Hint, type HintMove, type HintStep, type StepPlan, type TileId, type Working, hintPlan, layoutKey, sameArrangement, stepIndexFor } from '../engine/index.ts';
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
export function stepGuide(step: HintStep, working: Working | null, live: boolean): BoardGuide {
  const g: BoardGuide = { tiles: [], sets: [], pick: step.tiles };
  if (step.to.kind === 'rack') return { ...g, dropRack: true };
  if (step.to.kind === 'set') return { ...g, drop: step.to.set };
  // A new set: the cells it will take, while the table is where this step starts from.
  if (!live || !working) return g;
  const i = step.after.table.findIndex((s) => s.includes(step.tiles[0]));
  const p = step.after.pos[i];
  return p ? { ...g, dropCells: step.after.table[i].map((_, k) => ({ r: p.r, c: p.c + k })) } : g;
}

/**
 * The hint as steps. `base` is the player's game at the start of the turn as
 * they can see it (their rack, the committed table); the steps start from the
 * table and rack shown now (the Board's, which is the practice sketch while
 * practising) and follow the player: doing a step by hand moves on to the next.
 */
export function HintSteps({ hint, base, onClose }: { hint: Hint; base: GameState; onClose: () => void }) {
  const { t, lang } = useI18n();
  const board = useContext(BoardContext);
  const working = board?.working ?? null;
  const rules = base.rules;
  const make = (w: Working | null): StepPlan | null => {
    try {
      return hintPlan(base, hint, w ?? base.working);
    } catch {
      return null;
    }
  };
  const [plan, setPlan] = useState<StepPlan | null>(() => make(working));
  const [viewing, setViewing] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const steps = plan?.kind === 'play' ? plan.steps : [];
  const live = plan?.kind === 'play' && working ? stepIndexFor(steps, working, plan.target) : 0;
  const lastLive = useRef(Math.max(0, live));
  if (live >= 0) lastLive.current = live;
  const off = plan?.kind === 'play' && live < 0;
  // Doing a step (by hand or for you) moves the view to the step that is next.
  useEffect(() => setViewing(null), [live]);
  const shown = Math.min(viewing ?? lastLive.current, steps.length);
  const total = steps.length;
  const done = plan?.kind === 'play' && shown === total;
  const step = plan?.kind === 'play' && !done ? steps[shown] : null;

  const words = step ? stepText(step, t, rules, lang) : null;
  const final = plan?.kind === 'play' ? finalText(plan, t, rules, lang) : '';

  // Point at the step's tiles and target (or Draw, or End turn once done); nothing while the table is off the steps.
  useEffect(() => {
    if (!board) return;
    if (!plan) board.setGuide(null);
    else if (plan.kind !== 'play') board.setGuide({ tiles: [], sets: [], draw: true });
    else if (off) board.setGuide(null);
    else if (done) board.setGuide({ tiles: [], sets: [], end: live === total });
    else if (step) board.setGuide(stepGuide(step, working, shown === live));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, shown, live, off, done, working]);
  useEffect(() => () => board?.setGuide(null), [board?.setGuide]);

  // Each step is read out as it comes up (screen readers get the same steps, in order).
  const said = useRef('');
  useEffect(() => {
    let text: string;
    if (!plan) return;
    if (plan.kind !== 'play') text = t('say.hint', { text: t(plan.kind === 'draw' ? 'hint.draw' : 'hint.pass') });
    else if (off) text = t('say.hintOff', { text: t('hint.off') });
    else if (done) text = t('say.hint', { text: live === total ? `${t('hint.done')} ${final}` : final });
    else text = t('say.hintStep', { n: shown + 1, count: total, text: [`${techniqueName(step!, t, rules)}.`, words!.text, words!.result, words!.leaves].filter(Boolean).join(' ') });
    if (text === said.current) return;
    said.current = text;
    announce(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, shown, off, done, lang]);

  const recompute = () => {
    setPlan(make(working));
    setViewing(null);
  };
  /**
   * Do the step on screen now, with the move animation. When the tiles sit in the same sets but elsewhere on the
   * table than the steps expect (the player moved them there by hand), the same move is worked out for where they
   * are; the list of steps stays as it is unless that move turns out different.
   */
  const doStep = () => {
    if (!board || plan?.kind !== 'play' || shown !== live || live >= total || !working) return;
    const s = steps[live];
    if (layoutKey(s.before) === layoutKey(working) && s.before.rack.join() === working.rack.join()) return board.perform(s.action, s.tiles);
    const again = make(working);
    if (!again || again.kind !== 'play' || !again.steps.length) return;
    const first = again.steps[0];
    if (!sameArrangement(first.after, s.after)) setPlan(again);
    board.perform(first.action, first.tiles);
  };

  const title = (
    <>
      <Icon name="bulb" /> {t('hint.title')}
      {plan?.kind === 'play' && total > 0 && (
        <span className="hint-step-of" data-testid="hint-step-of">
          {t('hint.stepOf', { n: Math.min(shown + 1, total), count: total })}
        </span>
      )}
    </>
  );

  if (!plan || plan.kind !== 'play') {
    // No move: one plain sentence and a single step, draw (or pass).
    const kind = plan?.kind ?? 'draw';
    return (
      <CoachPanel
        testid="hint-card"
        title={title}
        actions={
          <button className="ghost-btn tiny" onClick={onClose} data-testid="hint-close">
            {t('hint.hide')}
          </button>
        }
      >
        <p className="coach-text" data-testid="hint-text" data-kind={kind}>
          {t(kind === 'pass' ? 'hint.pass' : 'hint.draw')}
        </p>
      </CoachPanel>
    );
  }

  const canDo = !!board?.canAct && !off && shown === live && live < total;
  return (
    <CoachPanel
      testid="hint-card"
      title={title}
      data={{ 'data-step': shown, 'data-live': live, 'data-count': total, 'data-off': off ? 'true' : undefined }}
      actions={
        <>
          <button className="ghost-btn tiny" onClick={() => setShowAll((x) => !x)} aria-expanded={showAll} data-testid="hint-all">
            {t(showAll ? 'hint.oneStep' : 'hint.allSteps')}
          </button>
          <button className="ghost-btn tiny" onClick={onClose} data-testid="hint-close">
            {t('hint.hide')}
          </button>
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
      {step && words ? (
        <div className="hint-step" data-testid="hint-step">
          <span className="hint-tech" data-testid="hint-tech" data-technique={step.technique}>
            {techniqueName(step, t, rules)}
          </span>
          <p className="coach-text" data-testid="hint-text" data-kind="play" data-technique={step.technique}>
            {words.text}
          </p>
          <StepVisual step={step} />
          {(words.result || words.leaves) && <p className="coach-note">{[words.result, words.leaves].filter(Boolean).join(' ')}</p>}
          {!off && shown > live && live >= 0 && <p className="coach-note">{t('hint.ahead', { n: live + 1 })}</p>}
        </div>
      ) : (
        <div className="hint-step" data-testid="hint-step">
          <p className="coach-text" data-testid="hint-text" data-kind="play" data-technique="done">
            {live === total ? `${t('hint.done')} ` : ''}
            {final}
          </p>
          <MoveSets move={{ tiles: plan.played, sets: plan.changed, from: [] }} />
        </div>
      )}
      <div className="hint-nav">
        <button className="ghost-btn tiny" onClick={() => setViewing(Math.max(0, shown - 1))} disabled={shown === 0} data-testid="hint-back">
          {t('hint.back')}
        </button>
        <button className="ghost-btn tiny" onClick={() => setViewing(Math.min(total, shown + 1))} disabled={shown >= total} data-testid="hint-next">
          {t('hint.next')}
        </button>
        {!done && (
          <button className="primary tiny" onClick={doStep} disabled={!canDo} data-testid="hint-do">
            {t('hint.doStep')}
          </button>
        )}
      </div>
      {showAll && (
        <ol className="hint-list" data-testid="hint-list" aria-label={t('hint.listLabel')}>
          {steps.map((s, i) => {
            const w = stepText(s, t, rules, lang);
            return (
              <li key={i} aria-current={i === shown ? 'step' : undefined} className={i < live || live === total ? 'done' : ''}>
                <button className="link-btn" onClick={() => setViewing(i)} data-testid={`hint-list-${i}`}>
                  <span className="hint-list-n" aria-hidden>
                    {i < live || live === total ? '✓' : `${i + 1}.`}
                  </span>
                  <span>
                    <b>{techniqueName(s, t, rules)}</b> {w.text}
                  </span>
                </button>
              </li>
            );
          })}
          <li aria-current={done ? 'step' : undefined} className="final">
            <button className="link-btn" onClick={() => setViewing(total)} data-testid="hint-list-final">
              <span className="hint-list-n" aria-hidden>
                ★
              </span>
              <span>{final}</span>
            </button>
          </li>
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
