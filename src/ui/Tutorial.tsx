import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { type Action, type GameState, checkTurn, reducer } from '../engine/index.ts';
import { publicView } from '../net/protocol.ts';
import { Board, engineErrorKey } from './Board.tsx';
import { CoachPanel } from './Hint.tsx';
import { type MessageKey, useI18n } from './i18n.ts';
import { announce } from './announce.ts';
import { nameText } from './Name.tsx';
import { Icon } from './Icon.tsx';
import { BOT_NAMES } from './seats.ts';
import { AUTO_FIT_KEY, usePref } from './usePref.ts';
import { TUTORIAL_STEPS, nextStep, opponentTurn, stackDeck, tutorialGame } from './tutorial.ts';

/*
 * The tutorial: a guided first game on the real table and engine, with the
 * fixed deal and steps from tutorial.ts. Each step says what to do and moves
 * on once the table shows it was done. It can be restarted or left at any time.
 */

const YOU = 0;
/** Pause before the scripted opponent moves (ms), so its play can be followed. */
const OPPONENT_MS = 1200;

type TutorialAction = Action | { type: '__replace'; state: GameState } | { type: '__opponent'; turn: number };

const tutorialReducer = (s: GameState, a: TutorialAction): GameState => {
  if (a.type === '__replace') return a.state;
  if (a.type === '__opponent') {
    if (s.phase !== 'playing' || s.turn !== a.turn || s.current === YOU) return s;
    const move = opponentTurn(s);
    return stackDeck(move.type === 'draw' ? reducer(s, move) : reducer(reducer(s, move), { type: 'endTurn' }));
  }
  return stackDeck(reducer(s, a));
};

export function Tutorial({ name, onExit, onPlay }: { name: string; onExit: () => void; onPlay: () => void }) {
  const { t } = useI18n();
  const opponent = BOT_NAMES[0];
  const fresh = useCallback(() => tutorialGame(name, opponent), [name, opponent]);
  const [state, dispatch] = useReducer(tutorialReducer, undefined, fresh);
  const [at, setAt] = useState(0);
  const [autoFit, setAutoFit] = usePref(AUTO_FIT_KEY, true);
  const stateRef = useRef(state);
  stateRef.current = state;

  // Dev-only hook used by the browser test script to inspect the game.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as any).__tilewise = { getState: () => stateRef.current, replace: (s: GameState) => dispatch({ type: '__replace', state: s }) };
  }, []);

  // Move on as soon as the table shows the step was done (several at once if the player got ahead).
  const step = nextStep(state, at);
  useEffect(() => {
    if (step !== at) setAt(step);
  }, [step, at]);
  const current = TUTORIAL_STEPS[step];

  // The scripted opponent.
  useEffect(() => {
    if (state.phase !== 'playing' || state.current === YOU) return;
    const id = window.setTimeout(() => dispatch({ type: '__opponent', turn: state.turn }), OPPONENT_MS);
    return () => window.clearTimeout(id);
  }, [state.turn, state.current, state.phase]);

  const restart = () => {
    dispatch({ type: '__replace', state: fresh() });
    setAt(0);
  };

  const myTurn = state.phase === 'playing' && state.current === YOU;
  const view = useMemo(() => publicView(state, YOU), [state]);
  const waiting = current.myTurn && !myTurn && state.phase === 'playing';
  const last = step === TUTORIAL_STEPS.length - 1;
  const numbered = TUTORIAL_STEPS.length - 2;
  // Each step is read out as it comes (the board's keyboard stop is already on the tiles it points at).
  const stepText = waiting ? t('tutorial.waiting', { name: opponent }) : t(`tutorial.${current.id}.text` as MessageKey, { name: opponent });
  useEffect(() => {
    announce(t('say.step', { title: t(`tutorial.${current.id}.title` as MessageKey), text: stepText }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.id, waiting]);

  const coach = (
    <CoachPanel
      testid="tutorial-step"
      tone={last ? 'good' : 'info'}
      title={
        <>
          <Icon name="cap" /> {t(`tutorial.${current.id}.title` as MessageKey)}
        </>
      }
      actions={
        <>
          {!last && (
            <button className="ghost-btn tiny" onClick={restart} data-testid="tutorial-restart">
              {t('tutorial.restart')}
            </button>
          )}
          {last ? (
            <>
              <button className="ghost-btn tiny" onClick={restart} data-testid="tutorial-restart">
                {t('tutorial.again')}
              </button>
              <button className="ghost-btn tiny" onClick={onExit} data-testid="tutorial-home">
                {t('results.home')}
              </button>
              <button className="primary tiny" onClick={onPlay} data-testid="tutorial-play">
                {t('tutorial.play')}
              </button>
            </>
          ) : (
            current.next && (
              <button className="primary tiny" onClick={() => setAt((i) => i + 1)} data-testid="tutorial-next">
                {t('tutorial.next')}
              </button>
            )
          )}
        </>
      }
    >
      {step > 0 && !last && (
        <p className="coach-note" data-testid="tutorial-progress">
          {t('tutorial.progress', { at: step, total: numbered })}
        </p>
      )}
      <p className="coach-text" data-testid="tutorial-text" data-step={current.id}>
        {stepText}
      </p>
    </CoachPanel>
  );

  return (
    <div className="tutorial-screen" data-testid="tutorial-screen" data-step={current.id}>
      <Board
        view={view}
        working={myTurn ? state.working : null}
        idleRack={state.players[YOU].rack}
        canAct={myTurn}
        autopilot={false}
        onAutopilot={() => {}}
        autoFit={autoFit}
        onAutoFit={setAutoFit}
        round={0}
        remaining={null}
        error={state.error ? { text: state.error, key: engineErrorKey(state.errorCode), params: state.errorParams } : null}
        check={myTurn ? checkTurn(state) : null}
        canUndoStep={myTurn && (state.undo?.past.length ?? 0) > 0}
        canRedoStep={myTurn && (state.undo?.future.length ?? 0) > 0}
        dispatch={dispatch}
        onQuit={onExit}
        waitingText={(who) => nameText(t, 'game.thinking', { name: who })}
        guide={waiting || last ? null : { tiles: current.tiles ?? [], sets: [], end: current.button === 'end', draw: current.button === 'draw' }}
        coach={coach}
        noAutopilot
        noPractice
      />
    </div>
  );
}
