import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { type Action, type GameReview, type GameState, type Hint, type RoundRecord, SUBSTITUTE_LEVEL, addRound, botActions, checkTurn, createGame, planHint, reducer, reviewFor, roundRecord, thinkTimeMs } from '../engine/index.ts';
import { localState, publicView } from '../net/protocol.ts';
import { Board, engineErrorKey } from './Board.tsx';
import { HintButton, HintSteps } from './Hint.tsx';
import { useI18n } from './i18n.ts';
import { nameText } from './Name.tsx';
import { Results } from './Results.tsx';
import { Review } from './Review.tsx';
import { browserRandom } from './random.ts';
import { BOT_NAMES } from './seats.ts';
import { AUTO_FIT_KEY, usePref } from './usePref.ts';
import { SPEED_THINK, type Settings, rulesFor } from './Setup.tsx';

/** Solo play: you (seat 0) against computer players, all in the browser. */

const HUMAN = 0;

type UiAction = Action | { type: '__replace'; state: GameState } | { type: '__botTurn'; turn: number; actions: Action[]; compact: boolean; elapsedMs: number } | { type: '__timeout'; turn: number; elapsedMs: number };
/** UI reducer: engine actions, plus a computer turn (planned when the turn started, played after its think time). */
const uiReducer = (s: GameState, a: UiAction): GameState => {
  if (a.type === '__replace') return a.state;
  if (a.type === '__botTurn') {
    if (s.phase !== 'playing' || s.turn !== a.turn) return s;
    // Computer turns follow the viewer's Auto setting too: with Auto off nothing is compacted.
    return a.actions
      .map((x): Action => (x.type === 'endTurn' ? { ...x, compact: a.compact, elapsedMs: a.elapsedMs } : x.type === 'draw' ? { ...x, elapsedMs: a.elapsedMs } : x))
      .reduce(reducer, s);
  }
  if (a.type === '__timeout') return s.phase === 'playing' && s.turn === a.turn ? reducer(s, { type: 'timeout', elapsedMs: a.elapsedMs }) : s;
  return reducer(s, a);
};

function newGame(settings: Settings, scores?: number[], round = 0): GameState {
  return createGame({
    // ?seed= deals reproducibly; otherwise the deal comes from crypto.getRandomValues.
    ...(settings.seed ? { seed: `${settings.seed}-${round}` } : { random: browserRandom }),
    rules: rulesFor(settings),
    turnTimeLimit: settings.timeLimit,
    clock: settings.clock,
    scores,
    players: Array.from({ length: settings.players }, (_, i) =>
      // Your own seat: the Bot (autoplay) switch always plays at the substitute level.
      i === HUMAN ? { name: settings.name, isBot: false, level: SUBSTITUTE_LEVEL } : { name: BOT_NAMES[i - 1], isBot: true, level: settings.level },
    ),
  });
}

export function Game({ settings, onQuit }: { settings: Settings; onQuit: () => void }) {
  const [state, dispatch] = useReducer(uiReducer, settings, (s) => newGame(s));
  const stateRef = useRef(state);
  stateRef.current = state;
  const [round, setRound] = useState(0);
  /** Finished rounds with these settings (the running scoreboard for "Play again"). */
  const [history, setHistory] = useState<RoundRecord[]>([]);
  useEffect(() => {
    if (state.phase === 'finished' && state.result) setHistory((h) => addRound(h, roundRecord(state.result!, round + 1, state.players.length)));
  }, [state.phase, state.result, round, state.players.length]);
  const [autopilot, setAutopilot] = useState(false);
  const [autoFit, setAutoFit] = usePref(AUTO_FIT_KEY, true);
  const [now, setNow] = useState(() => Date.now());
  const [deadline, setDeadline] = useState<{ turn: number; at: number; limit: number } | null>(null);

  const { t } = useI18n();
  const myTurn = state.phase === 'playing' && state.current === HUMAN;
  const view = useMemo(() => publicView(state, HUMAN), [state]);

  // Dev-only hook used by the browser test script to inspect and stage states.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as any).__tilewise = { getState: () => stateRef.current, replace: (s: GameState) => dispatch({ type: '__replace', state: s }) };
  }, []);

  /* ---------------- computer turns (and autopilot for the human) ---------------- */
  useEffect(() => {
    if (state.phase !== 'playing') return;
    const cur = state.players[state.current];
    if (!cur.isBot && !autopilot) return;
    // Plan now (the computer's turn cannot change while it thinks), then pause like a person would:
    // about 1-3 s scaled by the speed setting, never past the turn timer or the chess-clock bank.
    const actions = botActions(state, cur.isBot ? undefined : SUBSTITUTE_LEVEL);
    // (This effect runs as the turn starts; turnStart below is reset by a later effect of the same render.)
    const limit = state.clock ? state.clock.bankMs[state.current] : state.turnTimeLimit * 1000;
    // An empty chess-clock bank still caps the pause (0 would mean "no limit").
    const think = thinkTimeMs(state, actions, state.clock || limit > 0 ? Math.max(1, limit) : 0) * SPEED_THINK[settings.speed];
    const id = window.setTimeout(() => dispatch({ type: '__botTurn', turn: state.turn, actions, compact: autoFit, elapsedMs: Date.now() - turnStart.current }), think);
    return () => window.clearTimeout(id);
  }, [state.turn, state.phase, autopilot, settings.speed, state.current, state.players, autoFit]);

  /* ---------------- turn timer / chess clock ---------------- */
  // The turn clock starts when the turn does; with a chess clock the deadline is the mover's remaining bank.
  const turnStart = useRef(Date.now());
  useEffect(() => {
    turnStart.current = Date.now();
    const s = stateRef.current;
    const ms = s.phase !== 'playing' ? 0 : s.clock ? s.clock.bankMs[s.current] : s.turnTimeLimit * 1000;
    setDeadline(ms > 0 || (s.clock && s.phase === 'playing') ? { turn: s.turn, at: turnStart.current + ms, limit: Math.max(1, Math.round((s.clock ? s.clock.bankMs[s.current] : s.turnTimeLimit * 1000) / 1000)) } : null);
  }, [state.turn, state.phase, state.turnTimeLimit]);
  useEffect(() => {
    if (deadline === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [deadline]);
  // The deadline is set by an effect, one render after the turn changes. Until then it still belongs to the previous
  // turn, so show the new mover's full time (the bank or the turn limit) instead of the previous mover's countdown.
  // `now` only advances on the interval, so it can be older than the turn start: never count from before it.
  const fresh = deadline !== null && deadline.turn === state.turn;
  const fullMs = state.clock ? state.clock.bankMs[state.current] : state.turnTimeLimit * 1000;
  const remaining =
    deadline === null ? null : fresh ? Math.max(0, Math.ceil((deadline.at - Math.max(now, turnStart.current)) / 1000)) : Math.max(0, Math.ceil(fullMs / 1000));
  useEffect(() => {
    if (remaining === 0 && deadline && fresh) dispatch({ type: '__timeout', turn: deadline.turn, elapsedMs: Date.now() - turnStart.current });
  }, [remaining, deadline, fresh]);

  /* ---------------- hints (unlimited in solo play) ---------------- */
  const [hint, setHint] = useState<{ turn: number; hint: Hint | null } | null>(null);
  const shownHint = myTurn && hint?.turn === state.turn ? hint.hint : null;
  // The hint's steps are worked out from what the player can see: their rack and the table at the start of the turn.
  const hintBase = useMemo(() => localState(view), [view.turn, view.table, view.myRack]); // eslint-disable-line react-hooks/exhaustive-deps
  const askHint = () => {
    const turn = state.turn;
    setHint({ turn, hint: null });
    // Let the button show that it is looking before the search runs.
    window.setTimeout(() => {
      const s = stateRef.current;
      if (s.turn === turn && s.phase === 'playing') setHint({ turn, hint: planHint(s, HUMAN) });
    }, 30);
  };

  /** The post-game review, while it is open. */
  const [review, setReview] = useState<GameReview | null>(null);

  // A finished turn charges the mover's chess-clock bank with the time it took.
  const boardDispatch = useCallback((a: Action) => dispatch(a.type === 'endTurn' || a.type === 'draw' ? { ...a, elapsedMs: Date.now() - turnStart.current } : a), []);

  if (review) return <Review review={review} onClose={() => setReview(null)} />;

  return (
    <Board
      view={view}
      working={myTurn ? state.working : null}
      idleRack={state.players[HUMAN].rack}
      canAct={myTurn && !autopilot}
      autopilot={autopilot}
      onAutopilot={setAutopilot}
      autoFit={autoFit}
      onAutoFit={setAutoFit}
      round={round}
      remaining={remaining}
      turnLimit={deadline?.limit ?? state.turnTimeLimit}
      error={state.error ? { text: state.error, key: engineErrorKey(state.errorCode), params: state.errorParams } : null}
      check={myTurn ? checkTurn(state) : null}
      canUndoStep={myTurn && (state.undo?.past.length ?? 0) > 0}
      canRedoStep={myTurn && (state.undo?.future.length ?? 0) > 0}
      dispatch={boardDispatch}
      onQuit={onQuit}
      waitingText={(name) => nameText(t, 'game.thinking', { name })}
      turnExtra={<HintButton disabled={!myTurn || autopilot} busy={myTurn && hint?.turn === state.turn && !hint.hint} onClick={askHint} />}
      coach={shownHint && <HintSteps key={`${state.turn}`} hint={shownHint} base={hintBase} onClose={() => setHint(null)} />}
      results={(close) => (
        <Results
          view={view}
          history={history}
          onAgain={() => {
            const next = round + 1;
            setRound(next);
            dispatch({ type: '__replace', state: newGame(settings, state.players.map((p) => p.score), next) });
          }}
          onClose={close}
          onQuit={onQuit}
          onReview={() => setReview(reviewFor(state, HUMAN))}
        />
      )}
    />
  );
}
