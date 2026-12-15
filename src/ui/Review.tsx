import { useEffect, useMemo, useRef, useState } from 'react';
import { type GameReview, type Miss, type ReviewStep, type TileId, type Working, findMiss, placeWorking } from '../engine/index.ts';
import type { PublicGame } from '../net/protocol.ts';
import { Board } from './Board.tsx';
import { CoachPanel, MoveSets } from './Hint.tsx';
import { type MessageKey, useI18n } from './i18n.ts';
import { announce } from './announce.ts';
import { nameText } from './Name.tsx';
import { Icon } from './Icon.tsx';

/*
 * Post-game review: the finished round on the real table, one turn at a time.
 * Every turn shows the table before (and the tiles the turn put down, glowing);
 * the viewer's own turns also show their rack, and a missed play (a legal move
 * with more rack tiles than they played) can be shown on the board instead.
 * Misses are worked out a turn at a time in the background, current turn first.
 */

/** Search time per turn when looking for missed plays (ms). */
const REVIEW_BUDGET_MS = 150;

const noop = () => {};

/** The viewer's rack to show on step `i`: their rack at that turn, else the closest earlier (or later) one. */
function rackAt(steps: ReviewStep[], i: number): TileId[] {
  for (let k = i; k >= 0; k--) if (steps[k].rack) return steps[k].rack!;
  return steps.find((s) => s.rack)?.rack ?? [];
}

export function Review({ review, onClose }: { review: GameReview; onClose: () => void }) {
  const { t } = useI18n();
  const steps = review.steps;
  const me = review.seat;
  const [index, setIndex] = useState(0);
  const [better, setBetter] = useState(false);
  const step = steps[index] as ReviewStep | undefined;
  const own = useMemo(() => steps.flatMap((s, i) => (s.rack ? [i] : [])), [steps]);

  /* ---------------- missed plays, worked out in the background ---------------- */
  const misses = useRef(new Map<number, Miss | null>());
  const [checked, setChecked] = useState(0);
  const indexRef = useRef(index);
  indexRef.current = index;
  useEffect(() => {
    misses.current = new Map();
    setChecked(0);
    let id = 0;
    const work = () => {
      const cur = indexRef.current;
      const i = steps[cur]?.rack && !misses.current.has(cur) ? cur : own.find((k) => !misses.current.has(k));
      if (i === undefined) return;
      misses.current.set(i, findMiss(review, steps[i], REVIEW_BUDGET_MS));
      setChecked(misses.current.size);
      id = window.setTimeout(work, 16);
    };
    id = window.setTimeout(work, 60);
    return () => window.clearTimeout(id);
  }, [review, steps, own]);
  const miss = misses.current.get(index);
  const allChecked = checked >= own.length;
  const missCount = [...misses.current.values()].filter(Boolean).length;
  const nextMiss = own.find((k) => k > index && misses.current.get(k));
  useEffect(() => setBetter(false), [index]);
  // Each step is read out as it is shown: which turn, and what was done.
  useEffect(() => {
    const s = steps[index];
    if (!s) return;
    const who = review.players[s.seat]?.name ?? '?';
    const mineNow = s.seat === me;
    const head = mineNow ? t('review.titleMine', { turn: s.turn }) : t('review.titleOther', { turn: s.turn, name: who });
    announce(`${head}. ${t(`review.did.${s.kind}` as MessageKey, { name: mineNow ? t('review.youName') : who, count: s.tiles })}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  const go = (i: number) => setIndex(Math.max(0, Math.min(steps.length - 1, i)));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Arrows on the table or the rack move between tiles there (Board handles them first).
      if (e.defaultPrevented || (e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
      else if (e.key === 'ArrowRight') setIndex((i) => Math.min(steps.length - 1, i + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [steps.length]);

  /* ---------------- the table for this step ---------------- */
  const melded = useMemo(() => {
    // Who had opened by each step: a player is in play after their first meld.
    const out: boolean[][] = [];
    const now = review.players.map(() => false);
    for (const s of steps) {
      out.push([...now]);
      if (s.kind === 'meld') now[s.seat] = true;
    }
    return out;
  }, [review, steps]);

  const board = useMemo(() => {
    if (!step) return null;
    const rack = rackAt(steps, index);
    const mine = step.seat === me;
    const view: PublicGame = {
      rules: review.rules,
      players: review.players.map((p) => ({ seat: p.seat, name: p.name, isBot: false, rackCount: step.counts[p.seat] ?? 0, hasMelded: melded[index][p.seat], score: 0 })),
      poolCount: 0,
      table: step.before.table,
      tablePos: step.before.pos,
      liveTable: step.after.table,
      livePos: step.after.pos,
      current: step.seat,
      turn: step.turn,
      turnTimeLimit: 0,
      phase: 'playing',
      log: [],
      result: null,
      lastMove: null,
      clock: null,
      myRack: rack,
      mySeat: me,
    };
    let working: Working | null = null;
    if (mine && better && miss) working = placeWorking(miss.working, step.before);
    else if (mine) {
      const down = new Set(step.after.table.flat());
      working = { table: step.after.table, rack: rack.filter((x) => !down.has(x)), pos: step.after.pos };
    }
    return { view, working };
  }, [step, steps, index, me, review, melded, better, miss]);

  if (!step || !board) {
    return (
      <main className="setup">
        <div className="setup-card">
          <p className="notice">{t('review.empty')}</p>
          <button className="primary" onClick={onClose} data-testid="review-close">
            {t('review.close')}
          </button>
        </div>
      </main>
    );
  }

  const mine = step.seat === me;
  const name = review.players[step.seat]?.name ?? '?';
  const title = mine ? t('review.titleMine', { turn: step.turn }) : nameText(t, 'review.titleOther', { turn: step.turn, name });
  const did = mine ? t(`review.did.${step.kind}` as MessageKey, { name: t('review.youName'), count: step.tiles }) : nameText(t, `review.did.${step.kind}` as MessageKey, { name, count: step.tiles });
  const playedNothing = step.kind !== 'play' && step.kind !== 'meld';
  let tone: 'info' | 'miss' | 'good' = 'info';
  let verdict: string | null = null;
  if (mine && miss === undefined) verdict = t('review.checking');
  else if (mine && miss) {
    tone = 'miss';
    verdict = playedNothing ? t('review.missNone', { count: miss.move.tiles.length }) : t('review.missFewer', { played: miss.played, count: miss.move.tiles.length });
  } else if (mine) {
    tone = 'good';
    verdict = playedNothing ? t('review.goodNone') : t('review.good');
  }

  const coach = (
    <CoachPanel
      testid="review-card"
      tone={tone}
      title={title}
      actions={
        mine && miss ? (
          <button className="guide-btn tiny" onClick={() => setBetter((b) => !b)} aria-pressed={better} data-testid={better ? 'review-actual' : 'review-better'}>
            {better ? t('review.showActual') : t('review.showBetter')}
          </button>
        ) : undefined
      }
    >
      <p className="coach-text" data-testid="review-did">
        {did}
      </p>
      {verdict && (
        <p className="coach-text review-verdict" data-testid="review-verdict" data-miss={mine && miss ? 'true' : mine && miss === null ? 'false' : undefined}>
          {verdict}
        </p>
      )}
      {mine && miss && <MoveSets move={miss.move} />}
      {mine && miss && better && <p className="coach-note">{t('review.betterNote')}</p>}
      <p className="coach-note" data-testid="review-summary" data-done={allChecked ? 'true' : 'false'} data-misses={missCount}>
        {allChecked ? t('review.summary', { count: missCount, turns: own.length }) : t('review.progress', { done: checked, total: own.length })}
      </p>
    </CoachPanel>
  );

  const controls = (
    <div className="review-ctrls" role="group" aria-label={t('review.title')}>
      <span className="review-pos" data-testid="review-pos">
        {t('review.counter', { at: index + 1, total: steps.length })}
      </span>
      <div className="review-pair">
        <button className="guide-btn" onClick={() => go(index - 1)} disabled={index === 0} data-testid="review-prev" aria-label={t('review.prev')}>
          <Icon name="prev" />
          <span>{t('review.prev')}</span>
        </button>
        <button className="guide-btn" onClick={() => go(index + 1)} disabled={index >= steps.length - 1} data-testid="review-next" aria-label={t('review.next')}>
          <span>{t('review.next')}</span>
          <Icon name="next" />
        </button>
      </div>
      <button className="guide-btn" onClick={() => nextMiss !== undefined && go(nextMiss)} disabled={nextMiss === undefined} data-testid="review-next-miss">
        {t('review.nextMiss')}
      </button>
      <button className="guide-btn primary" onClick={onClose} data-testid="review-close">
        {t('review.close')}
      </button>
    </div>
  );

  return (
    <div className="review-screen" data-testid="review-screen" data-step={index} data-seat={step.seat} data-mine={mine ? 'true' : 'false'}>
      <Board
        view={board.view}
        working={board.working}
        idleRack={rackAt(steps, index)}
        canAct={false}
        autopilot={false}
        onAutopilot={noop}
        autoFit
        onAutoFit={noop}
        round={0}
        remaining={null}
        error={null}
        check={null}
        dispatch={noop}
        onQuit={onClose}
        waitingText={() => title}
        statusText={title}
        guide={mine && better && miss ? { tiles: miss.move.tiles, sets: [] } : null}
        coach={coach}
        controls={controls}
        quiet
        noAutopilot
      />
    </div>
  );
}
