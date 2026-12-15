import { type ReactNode, createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type Action,
  type Cell,
  type DropTarget,
  type LogEntry,
  type TableLayout,
  type TileId,
  type TurnCheck,
  type Working,
  GRID_COLS,
  GRID_ROWS,
  analyzeSet,
  canMoveSet,
  checkTurn,
  findTile,
  inGrid,
  isGapCell,
  jokerReading,
  layoutBounds,
  layoutKey,
  tileAt,
} from '../engine/index.ts';
import { type PublicGame, localState } from '../net/protocol.ts';
import { type MessageKey, type T, hasKey, isDefaultName, useI18n } from './i18n.ts';
import { LanguageSwitch } from './Home.tsx';
import { SideScene, Snowfall } from './Seasonal.tsx';
import { Popover } from './Menu.tsx';
import { useFocusTrap } from './focusTrap.ts';
import { Tile } from './Tile.tsx';
import { type Box, type LabelAsk, placeLabels, setBox, setGeometry } from './labelPlace.ts';
import { type DropHit, type TapMods, useTileDrag } from './useTileDrag.ts';
import { useRackLayout } from './useRackLayout.ts';
import { type RackLayout, type SlotPos, placeTile as placeInRack } from './rackLayout.ts';
import { buzz, cueMemory, myTurnKey, nextCue } from './turnCue.ts';
import { type SoundSnapshot, emitSoundCues, newlyValid, validSetKeys, yourTurnSound } from './soundCues.ts';
import { Icon } from './Icon.tsx';
import { SoundToggle } from './SoundToggle.tsx';
import { ThemeChoices } from './ThemePicker.tsx';
import { haptic } from './haptics.ts';
import { flickBack, longPressAction, selectHeld, toggleTapped } from './touchGestures.ts';
import { type Sketch, applyToSketch, keepAction, keepIssue, resetSketch, sketchChanged, startSketch } from './practice.ts';
import { LARGE_TILE_SCALE, getA11y, useA11y, useReducedMotion } from './a11y.ts';
import { A11ySection, setName } from './Accessibility.tsx';
import { announce } from './announce.ts';
import { initial, isolate, nameText } from './Name.tsx';
import { extend, navKey, nudge, rackSpots, step, tableSpots, tableTarget, toggle } from './keyNav.ts';

/*
 * The table screen. It only knows the public view of the game (what any one
 * player is allowed to see) plus the viewer's own in-progress turn, so the same
 * component serves solo play against local bots and online play against a server.
 */

export function useMediaQuery(q: string) {
  const [match, setMatch] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setMatch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [q]);
  return match;
}

/** Table grid cell size for a tile width: the tile plus a small gap, and room above for a set's grip bar. */
export function cellSize(tw: number) {
  return { cw: Math.round(tw * 1.12), ch: Math.round(tw * 1.36 + Math.max(12, tw * 0.42)) };
}
/** How long sets glide to new spots after a commit, and how long the last play glows afterwards (ms). */
const GLIDE_MS = 320;
const GLOW_MS = 3200;
/** How long a landed tile, a set that clicked into place, or the last-tile moment stay marked for their animation (ms). */
const FX_MS = 700;
const MIN_TW = 16;
const FIT_MIN_TW = 13;
const MAX_TW = 56;
/** Smallest tile Auto shrinks to (numerals stay ~8.5px); only below this does the table scroll. */
export const AUTO_MIN_TW = 15;

/**
 * Auto tile size: the default size, or the largest smaller one at which the
 * committed table (plus one spare column and row to drop new tiles into) fits
 * the visible table area without scrollbars.
 */
export function autoTileSize(bounds: { c1: number; r1: number } | null, w: number, h: number, def: number): number {
  if (!bounds) return def;
  for (let tw = def; tw > AUTO_MIN_TW; tw--) {
    const { cw, ch } = cellSize(tw);
    if ((bounds.c1 + 1) * cw <= w && (bounds.r1 + 1) * ch <= h) return tw;
  }
  return AUTO_MIN_TW;
}

function defaultTileSize(players: number, compact: boolean, scale = 1) {
  const tw = compact ? (players >= 5 ? 28 : 30) : players >= 6 ? 34 : players === 5 ? 36 : 40;
  return Math.round(tw * scale);
}

/** A log line's key and params; the viewer's own moves read "You drew a tile", not their name in the third person. */
function logLine(e: LogEntry, view: Pick<PublicGame, 'players' | 'mySeat'>) {
  const mine = e.seat === view.mySeat && hasKey(`log.you.${e.kind}`);
  return { key: (mine ? `log.you.${e.kind}` : `log.${e.kind}`) as MessageKey, params: { name: view.players[e.seat]?.name ?? '?', tiles: e.tiles, count: e.kind === 'play' ? e.tiles : undefined } };
}

/** A log line as text (read out by screen readers). */
export function logText(e: LogEntry, view: Pick<PublicGame, 'players' | 'mySeat'>, t: T) {
  const { key, params } = logLine(e, view);
  return t(key, params);
}

/** A log line on screen: the player's name is isolated (see Name.tsx). */
function LogText({ e, view, t }: { e: LogEntry; view: Pick<PublicGame, 'players' | 'mySeat'>; t: T }) {
  const { key, params } = logLine(e, view);
  return <>{nameText(t, key, params)}</>;
}

/** A rejected action as shown to the player: a translatable code when there is one, else the server's text. */
export interface UiError {
  text: string;
  key?: string;
  params?: Record<string, string | number> | null;
}

const MOVE_CODES = new Set(['tile-unavailable', 'meld-first-move', 'meld-first-add', 'off-table', 'no-set', 'no-room', 'not-your-tiles']);
/** Translation key for an engine error code. */
export const engineErrorKey = (code: string | null | undefined) => (code ? `${MOVE_CODES.has(code) ? 'move' : 'turn'}.${code}` : undefined);

export function errorText(err: UiError, t: T): string {
  // A toast is plain text: a player's name in it is isolated with marks instead of <bdi>.
  const params = typeof err.params?.name === 'string' ? { ...err.params, name: isolate(err.params.name) } : (err.params ?? undefined);
  return err.key && hasKey(err.key) ? t(err.key as MessageKey, params) : err.text;
}

/** "{name} is rearranging…": a long name is cut short, never the rest of the sentence (full text as the tooltip). */
function LiveTag({ name, t }: { name: string; t: T }) {
  const full = t('game.rearranging', { name: isolate(name) });
  const MARK = '\u0001';
  const [before, after = ''] = t('game.rearranging', { name: MARK }).split(MARK);
  return (
    <div className="live-tag" title={full} data-testid="live-tag">
      {before && <span>{before}</span>}
      <bdi className="live-name">{name}</bdi>
      {after && <span>{after}</span>}
    </div>
  );
}

/** Text for a joker's value: "7" in a group, "teal 7" style digit-only in a run (colour shown by the tile). */
const jokerValue = (j: { number: number }) => String(j.number);

/** Tiles of a block in placement order: the set's own order when they form one, else as selected. */
export function blockOrder(tiles: TileId[], rules: PublicGame['rules']): TileId[] {
  if (tiles.length < 2) return tiles;
  const a = analyzeSet(tiles, rules);
  return a.valid && a.ordered ? a.ordered : tiles;
}

/** What the Board points at: a hint step, a tutorial step, a missed play. */
export interface BoardGuide {
  /** Tiles that glow (tutorial, review). */
  tiles: readonly TileId[];
  /** Table sets they use (dashed outline). */
  sets: readonly TileId[];
  draw?: boolean;
  end?: boolean;
  /** A hint step: the tiles to pick up (solid ring, "pick up" tag)... */
  pick?: readonly TileId[];
  /** ...and where they go: the tiles of the set they join, the empty cells a new set takes, or the rack (dashed outline, "put here" tag). */
  drop?: readonly TileId[];
  dropCells?: readonly Cell[];
  dropRack?: boolean;
}

/**
 * What a panel in the coach slot (a hint's step card) can use: the table and
 * rack the viewer sees (the practice sketch while practising), whether they
 * may move, a way to make a move as if they had dragged it (sound, landing and
 * a glide from where the tiles were), and a guide to point at things.
 */
export interface BoardApi {
  working: Working | null;
  canAct: boolean;
  practice: boolean;
  perform: (a: Action, tiles: readonly TileId[]) => void;
  setGuide: (g: BoardGuide | null) => void;
}
export const BoardContext = createContext<BoardApi | null>(null);

export interface BoardProps {
  view: PublicGame;
  /** The viewer's own table + rack while it is their turn. */
  working: Working | null;
  /** The viewer's rack between turns (in their preferred order). */
  idleRack: TileId[];
  canAct: boolean;
  autopilot: boolean;
  onAutopilot: (on: boolean) => void;
  /** Seconds left on the current turn's clock, or null. */
  remaining: number | null;
  /** Full length of the current turn's clock in seconds (the ring), when it is not the per-turn limit (chess clock). */
  turnLimit?: number;
  error: UiError | null;
  check: TurnCheck | null;
  /** Step undo / redo availability for the current turn. */
  canUndoStep?: boolean;
  canRedoStep?: boolean;
  dispatch: (a: Action) => void;
  onQuit: () => void;
  /** Text under the viewer's name when it is not their turn. */
  waitingText: (activeName: string) => ReactNode;
  /** Extra badge / control on an opponent card (online: offline, computer-controlled, ...). */
  seatExtra?: (seat: number) => ReactNode;
  topExtra?: ReactNode;
  /** localStorage key for the rack arrangement (online: per room and seat), or null to keep it in memory. */
  rackKey?: string | null;
  /** Results overlay, rendered when the round is over. */
  results?: (close: () => void) => ReactNode;
  /** Auto: compact the table when you end a turn and size tiles so the whole table fits (no scrolling). */
  autoFit: boolean;
  onAutoFit: (on: boolean) => void;
  /** A reaction bubble to show on a player's card (online). */
  bubbles?: Record<number, { text: string; n: number; icon?: ReactNode }>;
  /** Extra items in the in-game menu (online: seat PIN, mute reactions). */
  menu?: (close: () => void) => ReactNode;
  /** A notice over the table (online: the computer is playing your seat). */
  notice?: ReactNode;
  /** Round number (turn numbers restart each round); part of the "your turn" cue key. */
  round: number;
  /** sessionStorage key remembering the last "your turn" cue (online: per room and seat), so a reconnect does not repeat it. */
  cueKey?: string | null;
  /** Tiles to point at (a hint, a tutorial step, a missed play): `tiles` glow, `sets` mark the table sets they use. */
  guide?: BoardGuide | null;
  /** A panel over the table (tutorial step, hint, review). */
  coach?: ReactNode;
  /** An extra button under the turn buttons (Hint). */
  turnExtra?: ReactNode;
  /** Replaces the turn buttons and the draw column (the review's own controls). */
  controls?: ReactNode;
  /** A replay (review): no "your turn" cue and no sounds. */
  quiet?: boolean;
  /** Hide the Bot (autoplay) switch. */
  noAutopilot?: boolean;
  /** Replaces the status line under the table (the review says which turn it shows). */
  statusText?: ReactNode;
  /** No Practice switch (tutorial steps that expect a specific move). */
  noPractice?: boolean;
  /** Changes whenever the real turn is replaced under the viewer (online: a reconnect); leaves practice. Default: round and turn. */
  practiceKey?: string;
  /** The line to the host is down (online, reconnecting): no long-press gestures until it is back. */
  offline?: boolean;
}

export function Board(props: BoardProps) {
  const { view, idleRack, canAct, autopilot, remaining } = props;
  /*
   * Practice: on your own turn, a private sketch of the table and rack stands in for the real working copy. Edits go
   * to the sketch (practice.ts), never to props.dispatch, so nothing is committed or sent until "Keep this".
   */
  const [sketch, setSketch] = useState<Sketch | null>(null);
  const [sketchError, setSketchError] = useState<UiError | null>(null);
  const practice = sketch !== null;
  const working = sketch ? sketch.working : props.working;
  const error = practice ? sketchError : props.error;
  const sketchRef = useRef(sketch);
  sketchRef.current = sketch;
  const viewRef = useRef(props.view);
  viewRef.current = props.view;
  const sketchDispatch = useCallback((a: Action) => {
    if (a.type === 'clearError') return setSketchError(null);
    const cur = sketchRef.current;
    if (!cur) return;
    const r = applyToSketch(viewRef.current, cur, a);
    if (r.error) setSketchError({ text: r.error.text, key: engineErrorKey(r.error.code), params: r.error.params });
    else setSketch(r.sketch);
  }, []);
  const dispatch = practice ? sketchDispatch : props.dispatch;
  const check = practice ? checkTurn(localState(view, sketch.working)) : props.check;
  const canUndoStep = practice ? (sketch.undo?.past.length ?? 0) > 0 : props.canUndoStep;
  const mySeat = view.mySeat;
  /** A spectator (online): every player is an opponent card, and there is no rack. */
  const watching = mySeat < 0;
  const n = view.players.length;
  /** The viewer's player (a spectator has none: nothing of theirs has melded). */
  const me = view.players[mySeat] ?? { hasMelded: false };
  const myTurn = view.phase === 'playing' && view.current === mySeat && working !== null;
  const { t } = useI18n();
  /** Multi-selection, in the order tiles were picked. */
  const [selection, setSelection] = useState<TileId[]>([]);
  const isSelected = (id: TileId) => selection.includes(id);
  const lastPicked = useRef<TileId | null>(null);
  /** Multi-select on touch: entered by a long-press; taps then add tiles (also table tiles) instead of moving the selection. */
  const [selectMode, setSelectMode] = useState(false);
  useEffect(() => {
    if (selection.length === 0) setSelectMode(false);
  }, [selection.length]);
  const compact = useMediaQuery('(max-width: 760px)');
  const reducedMotion = useReducedMotion();
  /** Large tiles (Accessibility settings): every default size grows by the same factor. */
  const tileScale = useA11y().tiles === 'large' ? LARGE_TILE_SCALE : 1;
  const [tileSize, setTileSize] = useState(() => defaultTileSize(n, window.matchMedia('(max-width: 760px)').matches, getA11y().tiles === 'large' ? LARGE_TILE_SCALE : 1));
  const { autoFit } = props;
  const boardRef = useRef<HTMLDivElement>(null);
  const [showResults, setShowResults] = useState(true);
  const startTable = useMemo(() => new Set(view.table.flat()), [view.table]);

  const clearSelection = useCallback(() => setSelection((cur) => (cur.length ? [] : cur)), []);
  useEffect(() => clearSelection(), [view.turn, clearSelection]);
  useEffect(() => {
    if (view.phase === 'finished') setShowResults(true);
  }, [view.phase]);

  // The last committed play: its tiles keep a quiet ring until the next play...
  const lastMove = view.lastMove;
  const moveKey = lastMove ? `${props.round}:${lastMove.turn}:${lastMove.seat}` : '';
  const recent = useMemo(() => new Set(lastMove?.tiles ?? []), [lastMove]);
  // ...and glow for a few seconds for everyone, starting once the table has settled (after the compaction glide).
  const [glow, setGlow] = useState<{ key: string; tiles: Set<TileId> } | null>(null);
  const glowSeen = useRef<string | null>(null);
  useEffect(() => {
    if (glowSeen.current === null) {
      // First render (joining, reconnecting): do not replay an old move.
      glowSeen.current = moveKey;
      return;
    }
    if (!moveKey || glowSeen.current === moveKey) return;
    glowSeen.current = moveKey;
    setGlow({ key: moveKey, tiles: new Set(lastMove!.tiles) });
    const id = window.setTimeout(() => setGlow(null), GLOW_MS + GLIDE_MS);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moveKey]);
  const [logOpen, setLogOpen] = useState(false);

  /* ---------------- rack slots (client-side arrangement) ---------------- */
  const rack = myTurn ? working!.rack : idleRack;
  const { layout, place, expect, sort, setLayout } = useRackLayout(rack, view.rules, props.rackKey ?? null);
  const inRack = (id: TileId) => rack.includes(id);
  /** Rack tiles in slot (reading) order. */
  const rackOrder = layout.cells.flatMap((row) => row.filter((x): x is TileId => !!x));

  /* ---------------- moves ---------------- */
  /** Bumped by every table edit the viewer makes (drives the "tile placed" sound). */
  const edits = useRef(0);
  /** Bumped by every rack rearrangement (a softer "placed" click). */
  const rackMoves = useRef(0);
  /** Tiles the viewer's last move carried: they settle where they land once the move is accepted. */
  const lastMoved = useRef<TileId[]>([]);
  /** Where tiles were before a move made for the viewer (a hint step), so they can glide to where they land. */
  const flyFrom = useRef<Map<TileId, DOMRect> | null>(null);
  const [coachGuide, setCoachGuide] = useState<BoardGuide | null>(null);
  const move = (tile: TileId, to: DropTarget) => {
    edits.current++;
    lastMoved.current = [tile];
    dispatch({ type: 'move', tile, to });
    clearSelection();
  };
  const moveBlock = (tiles: TileId[], to: DropTarget) => {
    if (tiles.length === 1) return move(tiles[0], to);
    edits.current++;
    lastMoved.current = tiles;
    dispatch({ type: 'moveMany', tiles: blockOrder(tiles, view.rules), to });
    clearSelection();
  };
  /** A tile lands on a rack slot: a local rearrangement, or a table tile coming back. */
  const toSlot = (tile: TileId, slot: SlotPos) => {
    if (inRack(tile)) {
      rackMoves.current++;
      lastMoved.current = [tile];
      place(tile, slot);
      clearSelection();
    } else if (canAct && myTurn) {
      expect(tile, slot);
      move(tile, { zone: 'rack' });
    }
  };
  /** A block lands on the rack: rack tiles line up from the slot; table tiles come back (taken in order). */
  const blockToSlot = (tiles: TileId[], slot: SlotPos) => {
    const own = tiles.filter(inRack);
    const back = tiles.filter((x) => !inRack(x));
    if (own.length) {
      let l = layout;
      own.forEach((x, k) => {
        const c = slot.c + k;
        l = placeInRack(l, x, { r: slot.r, c: Math.min(c, l.cells[0].length - 1) });
      });
      setLayout(l);
      rackMoves.current++;
      lastMoved.current = own;
    }
    if (back.length && canAct && myTurn) {
      edits.current++;
      lastMoved.current = tiles;
      dispatch({ type: 'moveMany', tiles: back, to: { zone: 'rack' } });
    }
    clearSelection();
  };

  const playing = view.phase === 'playing';
  /* ---------------- table layout (shared positions) ---------------- */
  const tableLayout: TableLayout = myTurn ? { table: working!.table, pos: working!.pos } : { table: view.liveTable, pos: view.livePos };
  const editable = canAct && myTurn;
  /** Practice lets you try anything; "Keep this" checks the opening-meld rule. */
  const melded = me.hasMelded || practice;
  /** Before the opening meld, sets already on the table at turn start stay put (as their tiles do). */
  const canMoveWhole = (set: number) => editable && (melded || !tableLayout.table[set]?.some((t) => startTable.has(t)));

  /** Rearranging your own rack works at any time; table tiles move only on your turn (committed ones after the meld). */
  const dragAllowed = (id: TileId) =>
    inRack(id) ||
    (canAct &&
      myTurn &&
      !!working &&
      ((melded && working.table.some((s) => s.includes(id))) || working.table.some((s) => s.includes(id) && !startTable.has(id))));

  /** Tap / click selection: plain tap toggles, Shift picks a range (rack order), Ctrl/Cmd toggles. */
  const pick = (id: TileId, mods: TapMods) => {
    if (mods.shift && lastPicked.current && inRack(id) && inRack(lastPicked.current)) {
      const a = rackOrder.indexOf(lastPicked.current);
      const b = rackOrder.indexOf(id);
      const range = rackOrder.slice(Math.min(a, b), Math.max(a, b) + 1);
      setSelection((cur) => [...cur, ...range.filter((x) => !cur.includes(x))]);
    } else {
      setSelection((cur) => toggleTapped(cur, id));
    }
    lastPicked.current = id;
  };

  const { ghost, hover, hoverKey, setDrag, onPointerDown } = useTileDrag({
    enabled: playing,
    canDrag: dragAllowed,
    groupFor: (id) => (selection.length > 1 && selection.includes(id) && selection.every(dragAllowed) ? blockOrder(selection, view.rules) : null),
    onGroupDrop: (tiles, hit) => {
      if (hit.slot) blockToSlot(tiles, hit.slot);
      else if (canAct && myTurn && hit.target.zone !== 'rack') moveBlock(tiles, hit.target);
      else if (canAct && myTurn && hit.target.zone === 'rack') blockToSlot(tiles, { r: 0, c: 0 });
    },
    setFor: (handle, tile) => {
      if (!editable) return null;
      const set = handle ?? tableLayout.table.findIndex((s) => tile !== null && s.includes(tile));
      return tableLayout.table[set] && canMoveWhole(set) ? { set, tiles: tableLayout.table[set] } : null;
    },
    onDrop: (id: TileId, hit: DropHit) => {
      if (hit.slot) toSlot(id, hit.slot);
      else if (canAct && myTurn && !(hit.target.zone === 'rack' && inRack(id))) move(id, hit.target);
    },
    onSetDrop: (drag, hit) => {
      const at = tableLayout.pos[drag.set];
      // A long-pressed set let go where it was: nothing to do.
      if (at && hit.cell && at.r === hit.cell.r && at.c === hit.cell.c) return;
      if (editable && hit.cell) {
        edits.current++;
        lastMoved.current = drag.tiles;
        dispatch({ type: 'moveSet', set: drag.set, to: hit.cell });
      }
    },
    onTap: (id, mods) => {
      // With tiles selected, a plain tap on a table tile inserts them there (tap-to-move).
      const at = findTile(tableLayout, id);
      if (!selectMode && !mods.shift && !mods.toggle && selection.length > 0 && !selection.includes(id) && at && canAct && myTurn) moveBlock(selection, { zone: 'cell', ...at.cell });
      else pick(id, mods);
    },
    onLongPress: (id) => {
      // Nothing to pick up for a spectator, and nothing new to start while the line is down.
      if (watching || props.offline) return null;
      const set = inRack(id) ? -1 : tableLayout.table.findIndex((s) => s.includes(id));
      const kind = longPressAction({ tile: id, set, canMoveSet: set >= 0 && canMoveWhole(set), canDrag: dragAllowed(id) });
      if (kind === 'select') {
        setSelection((cur) => selectHeld(cur, id));
        setSelectMode(true);
        lastPicked.current = id;
      }
      if (kind) haptic('select');
      return kind;
    },
    onFlick: (tiles) => {
      if (!editable) return false;
      const back = flickBack(tiles, { inRack, startTable });
      if (back.length === 0) return false;
      if (back.length === 1) move(back[0], { zone: 'rack' });
      else {
        edits.current++;
        lastMoved.current = back;
        dispatch({ type: 'moveMany', tiles: back, to: { zone: 'rack' } });
        clearSelection();
      }
      return true;
    },
  });

  /* ---------------- practice: start, reset, keep, leave ---------------- */
  const canPractice = !props.noPractice && !props.controls && canAct && myTurn;
  /** The rack arrangement when practice started (Reset and leaving put it back; Keep keeps the sketched one). */
  const rackBefore = useRef<RackLayout | null>(null);
  const leavePractice = useCallback(() => {
    setSketch(null);
    setSketchError(null);
    if (rackBefore.current) setLayout(rackBefore.current);
    rackBefore.current = null;
  }, [setLayout]);
  const startPractice = () => {
    if (!props.working) return;
    rackBefore.current = layout;
    clearSelection();
    setSketchError(null);
    setSketch(startSketch(props.working));
  };
  const resetPractice = () => {
    if (rackBefore.current) setLayout(rackBefore.current);
    clearSelection();
    setSketchError(null);
    setSketch((cur) => cur && resetSketch(cur));
  };
  const keepBlock = practice ? keepIssue(view, sketch) : null;
  /** Why Keep this is off, once the sketch has changed (like End turn's reason). */
  const keepWhy = keepBlock && sketchChanged(sketch!) ? t('practice.cantKeep', { reason: t(`turn.${keepBlock.code}` as MessageKey, keepBlock.params) }) : null;
  const keepPractice = () => {
    if (!sketch || keepBlock) return;
    rackBefore.current = null;
    setSketch(null);
    setSketchError(null);
    clearSelection();
    props.dispatch(keepAction(sketch));
  };
  // The real turn moved on under the sketch (a new turn, a timeout, a reconnect), or you lost control: back to it.
  const practiceKey = props.practiceKey ?? `${props.round}:${view.turn}`;
  useEffect(() => leavePractice(), [practiceKey, leavePractice]);
  useEffect(() => {
    if (!canAct || !myTurn) leavePractice();
  }, [canAct, myTurn, leavePractice]);

  const dropOn = (target: DropTarget) => {
    if (selection.length > 0 && canAct) moveBlock(selection, target);
  };

  /* ---------------- rubber-band selection (mouse / pen) ---------------- */
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const bandEnded = useRef(0);
  const onBandDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch' || e.button !== 0 || !playing) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-tile],[data-set-handle],button,input,label')) return;
    const zone = target.closest<HTMLElement>('[data-band]');
    if (!zone) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let moved = false;
    const mv = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) return;
      moved = true;
      setBand({ x0, y0, x1: ev.clientX, y1: ev.clientY });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setBand(null);
      if (!moved) return;
      bandEnded.current = Date.now();
      const box = { l: Math.min(x0, ev.clientX), r: Math.max(x0, ev.clientX), t: Math.min(y0, ev.clientY), b: Math.max(y0, ev.clientY) };
      const hits = [...document.querySelectorAll<HTMLElement>('[data-testid="game"] [data-band] [data-tile]')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.left < box.r && r.right > box.l && r.top < box.b && r.bottom > box.t;
        })
        .map((el) => el.dataset.tile!)
        .filter(dragAllowed);
      if (hits.length) setSelection((cur) => (ev.shiftKey || ev.ctrlKey || ev.metaKey ? [...cur, ...hits.filter((x) => !cur.includes(x))] : hits));
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  /* ---------------- keyboard: step undo / redo ---------------- */
  const undoRef = useRef({ canAct, dispatch });
  undoRef.current = { canAct, dispatch };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      if (!undoRef.current.canAct) return;
      e.preventDefault();
      undoRef.current.dispatch({ type: k === 'y' || e.shiftKey ? 'redoStep' : 'undoStep' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // (A keyboard set pickup handles its own Escape first.)
      if (e.key === 'Escape' && !e.defaultPrevented) clearSelection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clearSelection]);

  /* ---------------- keyboard play (see keyNav.ts for the keys) ---------------- */
  // The rack and the table are one tab stop each (roving focus): the tile last focused there, else the first one.
  const [kbRack, setKbRack] = useState<TileId | null>(null);
  const [kbTable, setKbTable] = useState<TileId | null>(null);
  const rackSpotList = rackSpots(layout.cells);
  const tableSpotList = tableSpots(tableLayout);
  const rackStop = kbRack && inRack(kbRack) ? kbRack : (rackOrder[0] ?? null);
  const tableStop = kbTable && tableSpotList.some((x) => x.id === kbTable) ? kbTable : (tableSpotList[0]?.id ?? null);
  /** A set picked up with M, and the cell it would be put down at. */
  const [lift, setLift] = useState<{ set: number; at: Cell } | null>(null);
  useEffect(() => setLift(null), [view.turn, editable]);
  /** A tile to focus once the next render shows it (it moved between the rack and the table, or along the table). */
  const focusNext = useRef<TileId | null>(null);
  const gameRef = useRef<HTMLDivElement>(null);
  /*
   * A swipe that starts on a tile or a set's grip is a drag, never a scroll (both are touch-action: none). Tell the
   * browser too: with the touch moves left unhandled, Chrome still turns a fast swipe (a flick back to the rack, a quick
   * drag) into a fling. It scrolls nothing, but the next touch "stops" it and that tap is swallowed, so Undo move tapped
   * straight after a flick did nothing. A static non-passive listener, so the browser knows of it before a touch starts.
   */
  useEffect(() => {
    const el = gameRef.current;
    if (!el) return;
    const onMove = (e: TouchEvent) => {
      if (e.cancelable && (e.target as Element | null)?.closest?.('[data-tile],[data-set-handle]')) e.preventDefault();
    };
    el.addEventListener('touchmove', onMove, { passive: false });
    return () => el.removeEventListener('touchmove', onMove);
  }, []);
  const select = (id: TileId) => {
    if (watching) return announce(t('say.readOnly'));
    if (!dragAllowed(id)) return announce(t('say.cantMove'));
    const next = toggle(selection, id);
    setSelection(next);
    lastPicked.current = id;
    announce(next.length ? t('say.selected', { count: next.length }) : t('say.cleared'), 'sel');
  };
  /** Only on your own turn, and never for a spectator: say why not. */
  const mayMove = () => {
    if (canAct && myTurn) return true;
    announce(t(watching ? 'say.readOnly' : 'say.cantMove'));
    return false;
  };
  const onTileKey = (zone: 'rack' | 'table') => (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-tile]')?.dataset.tile ?? null;
    const k = navKey(e.key);
    // A picked-up set: the arrows move it, Enter puts it down, Escape puts it back.
    if (lift && zone === 'table') {
      const len = tableLayout.table[lift.set]?.length ?? 1;
      const where = (at: Cell) => t(canMoveSet(tableLayout, lift.set, at) ? 'say.at' : 'say.atNoRoom', { r: at.r + 1, c: at.c + 1 });
      if (k) {
        const at = nudge(lift.at, k, len);
        setLift({ ...lift, at });
        announce(where(at), 'lift');
      } else if (e.key === 'Enter') {
        if (!canMoveSet(tableLayout, lift.set, lift.at)) announce(where(lift.at));
        else {
          edits.current++;
          lastMoved.current = tableLayout.table[lift.set];
          focusNext.current = id;
          dispatch({ type: 'moveSet', set: lift.set, to: lift.at });
          setLift(null);
          announce(t('say.setMoved'));
        }
      } else if (e.key === 'Escape') {
        setLift(null);
        announce(t('say.setBack'));
      } else if (e.key !== 'Tab') return;
      else setLift(null);
      if (e.key !== 'Tab') e.preventDefault();
      return;
    }
    if (k) {
      const to = step(zone === 'rack' ? rackSpotList : tableSpotList, id, k);
      if (to && to !== id) {
        if (e.shiftKey && id && dragAllowed(id) && dragAllowed(to)) {
          const next = extend(selection, id, to);
          setSelection(next);
          announce(t('say.selected', { count: next.length }), 'sel');
        }
        focusNext.current = to;
        (zone === 'rack' ? setKbRack : setKbTable)(to);
      }
      e.preventDefault();
      return;
    }
    // A spectator moves around the table but changes nothing.
    if (watching && [' ', 'Enter', 'n', 'N', 'Backspace', 'Delete', 'm', 'M'].includes(e.key)) {
      announce(t('say.readOnly'));
      e.preventDefault();
      return;
    }
    switch (e.key) {
      case ' ':
        if (id) select(id);
        break;
      case 'Enter': {
        if (!id) return;
        if (selection.length === 0) {
          select(id);
          break;
        }
        if (zone === 'table') {
          const to = tableTarget(tableLayout, id, e.shiftKey);
          if (!to || !mayMove()) break;
          focusNext.current = selection[0];
          moveBlock(selection, to);
        } else {
          const at = rackSpotList.find((x) => x.id === id);
          if (!at || (selection.some((x) => !inRack(x)) && !mayMove())) break;
          focusNext.current = selection[0];
          if (selection.length === 1) toSlot(selection[0], { r: at.r, c: at.c });
          else blockToSlot(selection, { r: at.r, c: at.c });
        }
        break;
      }
      case 'n':
      case 'N':
        if (selection.length === 0) announce(t('say.selectFirst'));
        else if (mayMove()) {
          focusNext.current = selection[0];
          moveBlock(selection, { zone: 'new' });
        }
        break;
      case 'Backspace':
      case 'Delete': {
        const picked = selection.length ? selection : id ? [id] : [];
        const back = picked.filter((x) => !inRack(x));
        if (back.length === 0) announce(t(picked.length ? 'say.toRack' : 'say.selectFirst'));
        else if (mayMove()) {
          focusNext.current = back[0];
          if (back.length === 1) move(back[0], { zone: 'rack' });
          else {
            edits.current++;
            lastMoved.current = back;
            dispatch({ type: 'moveMany', tiles: back, to: { zone: 'rack' } });
            clearSelection();
          }
        }
        break;
      }
      case 'm':
      case 'M': {
        if (zone !== 'table' || !id) return;
        const set = tableLayout.table.findIndex((x) => x.includes(id));
        if (set < 0 || !canMoveWhole(set)) {
          announce(t(watching ? 'say.readOnly' : 'say.cantMove'));
          break;
        }
        setLift({ set, at: { ...tableLayout.pos[set] } });
        announce(t('say.lifted', { set: setName(tableLayout.table[set], view.rules, t) }));
        break;
      }
      default:
        return;
    }
    e.preventDefault();
  };

  /*
   * Keyboard focus is never lost to the page: a tile that moved is focused where it landed, and when the focused control
   * goes away or turns off (Draw, End turn), focus goes back to it if it can, else to the rack or the table.
   */
  const keyed = useRef(false);
  const lastFocus = useRef<string | null>(null);
  const hadFocus = useRef(false);
  const rescue = useRef(() => {});
  rescue.current = () => {
    const root = gameRef.current;
    const active = document.activeElement;
    if (!root || !keyed.current || !hadFocus.current || (active && active !== document.body) || document.querySelector('.keys-dialog')) return;
    const usable = (el: HTMLElement | null | undefined): el is HTMLElement => !!el && el.getClientRects().length > 0 && !(el as HTMLButtonElement).disabled && !el.closest('[hidden]');
    const byTestid = lastFocus.current ? root.querySelector<HTMLElement>(`[data-testid="${lastFocus.current}"]`) : null;
    const stop = (zone: string, id: TileId | null) => (id ? root.querySelector<HTMLElement>(`[data-band="${zone}"] [data-tile="${id}"]`) : root.querySelector<HTMLElement>(`[data-band="${zone}"][tabindex="0"]`));
    const target = [byTestid, stop('rack', rackStop), stop('table', tableStop)].find(usable);
    target?.focus();
  };
  useEffect(() => {
    const root = gameRef.current!;
    const onKey = () => (keyed.current = true);
    const onPointer = () => (keyed.current = false);
    const onFocusIn = (e: FocusEvent) => {
      const inside = root.contains(e.target as Node);
      hadFocus.current = inside;
      if (inside) lastFocus.current = (e.target as HTMLElement).dataset?.testid ?? null;
    };
    const onFocusOut = (e: FocusEvent) => {
      if (!e.relatedTarget) window.setTimeout(() => rescue.current(), 0);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
    };
  }, []);
  useLayoutEffect(() => {
    const id = focusNext.current;
    if (id) {
      focusNext.current = null;
      const el = gameRef.current?.querySelector<HTMLElement>(`[data-band] [data-tile="${id}"]`);
      if (el) {
        if (el.closest('[data-band="rack"]')) setKbRack(id);
        else setKbTable(id);
        el.focus();
        return;
      }
    }
    if (keyed.current && hadFocus.current && (!document.activeElement || document.activeElement === document.body)) {
      rescue.current();
      // A control the browser blurs because it was just disabled only lets go of focus after this render.
      const raf = requestAnimationFrame(() => rescue.current());
      return () => cancelAnimationFrame(raf);
    }
  });

  /* ---------------- screen reader: turns, plays, where your tiles went ---------------- */
  const turnSaid = useRef(`${props.round}:${view.turn}`);
  /** The last log entry already read (the log is capped, so not its length). */
  const entryKey = (e: LogEntry) => `${e.turn}:${e.seat}:${e.kind}`;
  const logSeen = useRef(view.log.length ? entryKey(view.log[view.log.length - 1]) : '');
  useEffect(() => {
    if (props.quiet) return;
    // What others did (your own plays you know; your timeout you may not). Not found: a new round, all of it is new.
    const fresh = view.log.slice(logSeen.current ? view.log.map(entryKey).lastIndexOf(logSeen.current) + 1 : 0);
    if (view.log.length) logSeen.current = entryKey(view.log[view.log.length - 1]);
    for (const e of fresh) if (e.seat !== mySeat || e.kind === 'timeout') announce(logText(e, view, t));
    const key = `${props.round}:${view.turn}`;
    if (key === turnSaid.current || view.phase !== 'playing') return;
    turnSaid.current = key;
    announce(view.current === mySeat ? t('game.yourTurn') : t('say.turnOf', { name: view.players[view.current]?.name ?? '?' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.log, view.turn, props.round, view.phase]);
  const editsSaid = useRef(edits.current);
  const workingSig = working ? layoutKey({ table: working.table, pos: working.pos }) + working.rack.join() : '';
  useEffect(() => {
    if (edits.current === editsSaid.current) return;
    editsSaid.current = edits.current;
    // A refused move: the toast says why.
    if (error || props.quiet || !working) return;
    const sets = [...new Set(lastMoved.current.map((id) => working.table.findIndex((x) => x.includes(id))))];
    if (sets.every((i) => i < 0)) announce(t('say.toRack'));
    else announce(sets.flatMap((i) => (i >= 0 ? [setName(working.table[i], view.rules, t)] : [])).join('. '));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workingSig, error]);

  /* ---------------- "your turn" cue ---------------- */
  // Banner + haptic buzz + rack/card shake once per turn start (see turnCue.ts for when it fires).
  const [banner, setBanner] = useState(0);
  const [shake, setShake] = useState(false);
  const turnNow = myTurnKey(view, props.round);
  const turnNowRef = useRef(turnNow);
  turnNowRef.current = turnNow;
  const lastCue = useRef<string | null | undefined>(undefined);
  if (lastCue.current === undefined) lastCue.current = cueMemory.load(props.cueKey ?? null);
  const awaitingFocus = useRef(false);
  /** The page title before "● Your turn" was put in front of it. */
  const baseTitle = useRef(typeof document === 'undefined' ? 'Tilewise' : document.title);
  const showCue = () => {
    setBanner((b) => (b > 0 ? b + 1 : Date.now()));
    setShake(true);
    buzz(150);
  };
  // The banner and the shake end by themselves.
  useEffect(() => {
    if (!banner) return;
    // The banner is hidden by its own CSS animation at 1.45 s (compositor-driven, so on time even when the main thread
    // is busy); this timer only removes the finished element afterwards.
    const id = window.setTimeout(() => setBanner(0), 1500);
    return () => window.clearTimeout(id);
  }, [banner]);
  useEffect(() => {
    if (!shake) return;
    const id = window.setTimeout(() => setShake(false), 700);
    return () => window.clearTimeout(id);
  }, [shake]);
  useEffect(() => {
    if (props.quiet) return;
    const r = nextCue(lastCue.current ?? null, turnNow);
    if (!r.fire) return;
    lastCue.current = r.last;
    cueMemory.save(props.cueKey ?? null, r.last);
    // The one sound that also plays in a background tab.
    yourTurnSound();
    if (document.hidden) {
      // Background tab: flag it in the title, show the banner when the player comes back.
      awaitingFocus.current = true;
      if (!document.title.startsWith('● ')) {
        baseTitle.current = document.title;
        document.title = `● ${t('game.yourTurn')} - ${document.title}`;
      }
      return;
    }
    showCue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnNow]);
  useEffect(() => {
    const back = () => {
      if (document.hidden) return;
      if (document.title.startsWith('● ')) document.title = baseTitle.current;
      if (!awaitingFocus.current) return;
      awaitingFocus.current = false;
      if (turnNowRef.current !== null && turnNowRef.current === lastCue.current) showCue();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
      if (document.title.startsWith('● ')) document.title = baseTitle.current;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- sound cues (tile placed, refused move, 10 s warning, round end) ---------------- */
  const soundNow: SoundSnapshot = {
    turnKey: turnNow,
    remaining: myTurn ? remaining : null,
    error: error ? errorText(error, t) : null,
    phase: view.phase,
    winner: view.result?.winner ?? null,
    mySeat,
    edits: edits.current,
    workingKey: working ? `${working.table.map((x) => x.join(',')).join('|')}/${working.pos.map((p) => `${p.r}.${p.c}`).join(',')}/${working.rack.join(',')}` : '',
    validSets: working ? validSetKeys(working.table, view.rules) : [],
    rackLeft: myTurn ? working!.rack.length : null,
    rackMoves: rackMoves.current,
  };
  const soundPrev = useRef<SoundSnapshot | null>(null);
  /** Motion that rides along with the landing cues: tiles settle, a set snaps, the last tile gets its moment. */
  const [fx, setFx] = useState<{ n: number; tiles: Set<TileId>; sets: Set<string>; last: boolean } | null>(null);
  useEffect(() => {
    // A spectator hears and feels none of the play cues (the emote cue is played where reactions arrive).
    if (!props.quiet && !watching) {
      const prev = soundPrev.current;
      const cues = emitSoundCues(prev, soundNow);
      const landed = cues.find((c) => c === 'place' || c === 'snap' || c === 'lastTile');
      if (cues.includes('invalid')) haptic('invalid');
      else if (landed) haptic('drop');
      if (landed) setFx((f) => ({ n: (f?.n ?? 0) + 1, tiles: new Set(lastMoved.current), sets: new Set(newlyValid(prev?.validSets, soundNow.validSets)), last: landed === 'lastTile' }));
    }
    soundPrev.current = soundNow;
  });
  useEffect(() => {
    if (!fx) return;
    const id = window.setTimeout(() => setFx(null), FX_MS);
    return () => window.clearTimeout(id);
  }, [fx]);
  /** Class + test marker for a tile wrapper that just landed (two animation names alternate, so back-to-back landings restart). */
  const fxFor = (id: TileId) => (fx?.tiles.has(id) ? (fx.last ? 'last' : 'settle') : null);
  const fxClass = (id: TileId) => {
    const k = fxFor(id);
    return k ? `fx-${k} ${fx!.n % 2 ? 'fx-alt' : ''}` : '';
  };

  useEffect(() => {
    if (!error) return;
    const id = window.setTimeout(() => dispatch({ type: 'clearError' }), 3500);
    return () => window.clearTimeout(id);
  }, [error, dispatch]);

  /* ---------------- derived view data ---------------- */
  const table = tableLayout.table;
  const committedKey = layoutKey({ table: view.table, pos: view.tablePos });
  const changed = myTurn && (working!.rack.length !== view.myRack.length || layoutKey(tableLayout) !== committedKey);
  const meldPoints = useMemo(() => {
    if (!myTurn || me.hasMelded) return 0;
    return working!.table.filter((s) => !s.some((t) => startTable.has(t))).reduce((sum, s) => sum + analyzeSet(s, view.rules).points, 0);
  }, [myTurn, me.hasMelded, working, startTable, view.rules]);

  /* ---------------- grid geometry ---------------- */
  const { cw, ch } = cellSize(tileSize);
  const [boardSize, setBoardSize] = useState({ w: 800, h: 400 });
  useLayoutEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    // Same size: keep the same object, so React skips the re-render (no resize feedback loop).
    const measure = () => setBoardSize((b) => (b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const bounds = layoutBounds(tableLayout);
  // The grid fills the visible table; on your turn it also reaches one cell past the last set, so there is room to drop beyond it.
  const spare = editable ? 1 : 0;
  const gridCols = Math.min(GRID_COLS, Math.max(Math.floor(boardSize.w / cw), (bounds?.c1 ?? 0) + spare));
  const gridRows = Math.min(GRID_ROWS, Math.max(Math.floor(boardSize.h / ch), (bounds?.r1 ?? 0) + spare));

  /*
   * Auto: when the committed table changes (a turn was committed, compacted by
   * the engine) or the window resizes, pick the tile size at which the whole
   * table fits: shrink when it does not, grow back toward the default when there
   * is room again. During a turn nothing resizes on its own.
   */
  const defTw = defaultTileSize(n, compact, tileScale);
  // The tile size setting changed: back to the default size for it (Auto then fits the table again from there).
  const scaleSeen = useRef(tileScale);
  useEffect(() => {
    if (scaleSeen.current === tileScale) return;
    scaleSeen.current = tileScale;
    if (!autoFit) setTileSize(defTw);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tileScale]);
  const committedBounds = layoutBounds({ table: view.table, pos: view.tablePos });
  const cb = committedBounds ? `${committedBounds.c1}x${committedBounds.r1}` : '';
  useLayoutEffect(() => {
    if (!autoFit) return;
    const el = boardRef.current;
    if (!el) return;
    setTileSize(autoTileSize(committedBounds, el.clientWidth, el.clientHeight, defTw));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFit, cb, boardSize.w, boardSize.h, defTw]);

  // Glide sets to their new spots for a moment when the committed table or the tile size changes.
  const [glide, setGlide] = useState(false);
  const glideFrom = useRef({ key: committedKey, tw: tileSize });
  useLayoutEffect(() => {
    if (glideFrom.current.key === committedKey && glideFrom.current.tw === tileSize) return;
    glideFrom.current = { key: committedKey, tw: tileSize };
    if (reducedMotion) return;
    setGlide(true);
    const id = window.setTimeout(() => setGlide(false), GLIDE_MS);
    return () => window.clearTimeout(id);
  }, [committedKey, tileSize, reducedMotion]);

  // Fit: zoom so the box around every placed set fills the table, then scroll it into view.
  const pendingScroll = useRef<{ r: number; c: number } | null>(null);
  const fit = () => {
    const el = boardRef.current;
    if (!el || !bounds) return;
    // Frame the sets plus the spare row/column the grid keeps on your turn, so Fit never leaves a scrollbar.
    const cols = bounds.c1 - bounds.c0 + spare;
    const rows = bounds.r1 - bounds.r0 + spare;
    // Fit may shrink a little below the zoom buttons' minimum so a full 160-tile table frames on a phone.
    let tw = MAX_TW;
    while (tw > FIT_MIN_TW) {
      const c = cellSize(tw);
      if (cols * c.cw + (spare ? 0 : 8) <= el.clientWidth && rows * c.ch + (spare ? 0 : c.ch / 3) <= el.clientHeight) break;
      tw -= 1;
    }
    pendingScroll.current = { r: bounds.r0, c: bounds.c0 };
    setTileSize(tw);
  };
  useLayoutEffect(() => {
    const el = boardRef.current;
    const p = pendingScroll.current;
    if (!el || !p) return;
    pendingScroll.current = null;
    el.scrollTo({ left: Math.max(0, p.c * cw - 4), top: Math.max(0, p.r * ch - ch / 6) });
  });

  const timerFor = (seat: number) => (playing && view.current === seat && remaining !== null ? remaining : null);
  const othersLive = playing && view.current !== mySeat;
  const liveChanged = othersLive && layoutKey({ table: view.liveTable, pos: view.livePos }) !== committedKey;

  /*
   * Set notes: why a set is invalid, or what its jokers stand for (full text, and a short form for tight spots).
   * Shown on your turn and while watching someone rearrange.
   */
  const showIssues = myTurn || liveChanged;
  const setNotes = useMemo(
    () =>
      table.map((set) => {
        const analysis = showIssues ? analyzeSet(set, view.rules) : null;
        const invalid = !!analysis && !analysis.valid;
        const reading = showIssues && !invalid ? jokerReading(set, view.rules) : null;
        const jv = reading && { value: reading.jokers.map(jokerValue).join(', ') };
        const reason = invalid && analysis!.code ? t(`set.${analysis!.code}` as MessageKey, analysis!.params) : null;
        const label = reason ? { full: reason, short: null } : jv ? { full: t(reading!.ambiguous ? 'set.joker-ambiguous' : 'set.joker', jv), short: t('set.joker', jv) } : null;
        return { analysis, invalid, label };
      }),
    [table, showIssues, view.rules, t],
  );

  /*
   * Where the notes go (labelPlace.ts): inside the visible part of the table, off every set's tiles, grip and flag,
   * off each other and off whatever floats over the table. Runs before paint when anything it depends on changes,
   * and again when the table scrolls or a note or the board changes size (text size setting, a late font).
   */
  const geom = setGeometry(tileSize, ch);
  const geomVars = {
    '--tray-top': `${geom.trayTop}px`,
    '--grip-top': `${geom.gripTop}px`,
    '--grip-h': `${geom.gripH}px`,
    '--flag-top': `${geom.flagTop}px`,
    '--flag-size': `${geom.flagSize}px`,
    '--flag-out': `${geom.flagOut}px`,
  };
  const hasCoach = !!(props.coach || canPractice || practice);
  const coachRef = useRef<HTMLDivElement>(null);
  const placeRef = useRef({ tableLayout, cw, ch, tileSize });
  placeRef.current = { tableLayout, cw, ch, tileSize };
  const placeNotes = useCallback(() => {
    const board = boardRef.current;
    const grid = board?.querySelector<HTMLElement>('[data-testid="table-grid"]');
    if (!board || !grid) return;
    // Tooltips this sets for notes not shown in full: cleared, then set again below for the notes that need one.
    for (const el of grid.querySelectorAll<HTMLElement>('[data-set][title]')) el.removeAttribute('title');
    const labels = [...grid.querySelectorAll<HTMLElement>('.set-label')];
    if (!labels.length) return;
    const { tableLayout: L, cw, ch, tileSize: tw } = placeRef.current;
    // Measure both texts of every note first (one layout pass), then move them.
    for (const el of labels) el.dataset.form = 'measure';
    const cs = getComputedStyle(labels[0]);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const asks: (LabelAsk & { el: HTMLElement; i: number })[] = labels.map((el) => {
      const i = Number(el.closest<HTMLElement>('[data-set]')?.dataset.set);
      const p = L.pos[i];
      // A note without a short form (an invalid set's reason) measures its one text for both.
      const f = el.querySelector<HTMLElement>('.lf')!;
      const sh = el.querySelector<HTMLElement>('.ls') ?? f;
      return {
        el,
        i,
        set: p && L.table[i] ? setBox(p.r, p.c, L.table[i].length, cw, ch, tw) : { x: -1e6, y: -1e6, w: 0, h: 0 },
        sizes: [
          { w: f.offsetWidth + padX, h: f.offsetHeight + padY },
          { w: sh.offsetWidth + padX, h: sh.offsetHeight + padY },
        ],
      };
    });
    const sets = L.table.map((set, i) => (L.pos[i] ? setBox(L.pos[i].r, L.pos[i].c, set.length, cw, ch, tw) : null)).filter((b): b is Box => !!b);
    // The visible part of the table, in table coordinates.
    const gx = grid.offsetLeft;
    const gy = grid.offsetTop;
    const vx = Math.max(0, board.scrollLeft - gx);
    const vy = Math.max(0, board.scrollTop - gy);
    const view = { x: vx, y: vy, w: Math.min(grid.clientWidth, board.scrollLeft - gx + board.clientWidth) - vx, h: Math.min(grid.clientHeight, board.scrollTop - gy + board.clientHeight) - vy };
    // Anything drawn over the table: the "is rearranging" tag, and the pieces of the coach slot (practice button,
    // hint card). The slot itself is a click-through box as wide as the table; its pieces turn pointer events back on.
    const gr = grid.getBoundingClientRect();
    const pe = (e: Element | null) => (e ? getComputedStyle(e).pointerEvents : 'auto');
    const floating = [...document.querySelectorAll<HTMLElement>('.coach-slot *')].filter((e) => pe(e) !== 'none' && pe(e.parentElement) === 'none');
    const blocked = [...board.querySelectorAll<HTMLElement>('.live-tag'), ...floating]
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width && r.height)
      .map((r) => ({ x: r.left - gr.left, y: r.top - gr.top, w: r.width, h: r.height }));
    const spots = placeLabels(asks, sets, blocked, view);
    asks.forEach(({ el, i }, k) => {
      const spot = spots[k];
      const setEl = el.closest<HTMLElement>('[data-set]');
      const p = L.pos[i];
      if (!spot || !p) {
        el.dataset.form = 'none';
        delete el.dataset.side;
      } else {
        el.dataset.form = spot.form && el.querySelector('.ls') ? 'short' : 'full';
        el.dataset.side = spot.side;
        el.style.left = `${spot.x - p.c * cw}px`;
        el.style.top = `${spot.y - p.r * ch}px`;
      }
      // Not shown in full: the whole note as the set's tooltip.
      if (setEl && el.dataset.form !== 'full') setEl.title = el.querySelector('.lf')!.textContent ?? '';
    });
  }, []);
  const noteKey = [layoutKey(tableLayout), cw, ch, tileSize, gridCols, gridRows, boardSize.w, boardSize.h, liveChanged, practice, hasCoach, ...setNotes.map((n, i) => (n.label ? `${i}:${n.label.full}` : ''))].join('|');
  useLayoutEffect(placeNotes, [noteKey, placeNotes]);
  useEffect(() => {
    const board = boardRef.current;
    if (!board || !setNotes.some((n) => n.label)) return;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(placeNotes);
    };
    board.addEventListener('scroll', later, { passive: true });
    const ro = new ResizeObserver(later);
    ro.observe(board);
    for (const el of board.querySelectorAll('.set-label > span, .live-tag')) ro.observe(el);
    // The coach slot's pieces (practice bar, hint card) float over the table and notes keep off them: place again
    // when one appears, closes or changes size, even with the table unchanged.
    const slot = coachRef.current;
    const mo = new MutationObserver(later);
    if (slot) {
      ro.observe(slot);
      mo.observe(slot, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    }
    return () => {
      cancelAnimationFrame(frame);
      board.removeEventListener('scroll', later);
      ro.disconnect();
      mo.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteKey, placeNotes]);

  // Opponents in play order after the viewer, top to bottom; the viewer's own card closes the column.
  const opponents = watching ? Array.from({ length: n }, (_, i) => i) : Array.from({ length: n - 1 }, (_, i) => (mySeat + i + 1) % n);
  const card = (seat: number) => {
    const p = view.players[seat];
    const mine = seat === mySeat;
    return (
      <PlayerCard
        key={seat}
        seat={seat}
        name={p.name}
        mine={mine}
        tiles={mine ? rack.length : p.rackCount}
        playing={playing}
        melded={p.hasMelded}
        active={playing && view.current === seat}
        remaining={timerFor(seat)}
        limit={props.turnLimit ?? view.turnTimeLimit}
        bank={view.clock ? (playing && view.current === seat && remaining !== null ? remaining * 1000 : view.clock.bankMs[seat]) : null}
        extra={mine ? null : props.seatExtra?.(seat)}
        bubble={props.bubbles?.[seat]}
        cue={mine && shake}
      />
    );
  };

  const lastLogs = view.log.slice(-3).reverse();
  const cols = layout.cells[0].length;
  const poolEmpty = view.poolCount === 0;
  const need = view.rules.initialMeldPoints;
  const showMeld = playing && myTurn && !autopilot && !me.hasMelded;
  const meldMet = meldPoints >= need;
  const status =
    props.statusText ??
    (view.phase !== 'playing'
      ? t('game.roundOver')
      : view.current !== mySeat
        ? props.waitingText(view.players[view.current].name)
        : autopilot
          ? t('game.autoPlaying')
          : !me.hasMelded
            ? `${t('game.yourTurn')}, ${t('game.meld').toLowerCase()} ${meldPoints}/${need}`
            : t('game.yourTurn'));
  /** Why End turn is disabled, once the player has changed something. */
  const blockedReason = canAct && changed && check && !check.ok && check.code ? t(`turn.${check.code}` as MessageKey, { ...check.params, count: check.code === 'invalid-set' ? check.sets.length : undefined }) : null;
  const endReady = !!(canAct && check?.ok) && !practice;

  const blockGhost = ghost && !setDrag && ghost.tiles.length > 1 ? ghost : null;
  /** Each set's accessible name ("Run of 3, valid"), worked out when the table changes, not on every drag frame. */
  const setLabels = useMemo(() => table.map((set) => setName(set, view.rules, t)), [table, view.rules, t]);
  /** A panel in the coach slot (a hint step) points at things itself; otherwise the page's guide (tutorial, review). */
  const activeGuide = coachGuide ?? props.guide ?? null;
  const guided = useMemo(() => new Set(activeGuide?.tiles ?? []), [activeGuide]);
  const guidedSets = useMemo(() => new Set(activeGuide?.sets ?? []), [activeGuide]);
  const picks = useMemo(() => new Set(activeGuide?.pick ?? []), [activeGuide]);
  const drops = useMemo(() => new Set(activeGuide?.drop ?? []), [activeGuide]);
  const guideKey = activeGuide && (picks.size || drops.size || activeGuide.dropCells?.length || activeGuide.dropRack) ? `${[...picks].join()}>${[...drops].join()}|${(activeGuide.dropCells ?? []).map((x) => `${x.r}.${x.c}`).join()}|${activeGuide.dropRack ? 'rack' : ''}` : '';
  // A hint or a tutorial step points at rack tiles: the rack's keyboard stop moves to the first of them.
  useEffect(() => {
    const first = rackOrder.find((id) => picks.has(id)) ?? rackOrder.find((id) => guided.has(id));
    if (first) setKbRack(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guided, picks]);
  // A hint step's tiles and target are scrolled into view on the table (GuideLayer then keeps the coach panel off them).
  useEffect(() => {
    if (!guideKey) return;
    const els = [...(boardRef.current?.querySelectorAll<HTMLElement>('[data-guide="pick"], [data-guide="drop"]') ?? [])];
    for (const el of els.reverse()) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guideKey]);

  /** The Practice switch, and while practising its bar (Reset, Keep this); at the table's bottom edge, above any coach panel. */
  const practiceBar = (
    <div className={`practice-slot ${practice ? 'on' : ''}`} data-testid="practice-bar">
      {practice && (
        <>
          <span className="practice-tag" data-testid="sketch-tag">
            <span className="lbl-long">{t('practice.tag')}</span>
            <span className="lbl-short">{t('practice.tagShort')}</span>
          </span>
          <button onClick={resetPractice} disabled={!sketchChanged(sketch)} data-testid="practice-reset" title={t('practice.resetTitle')}>
            {t('practice.reset')}
          </button>
          <button
            className="primary"
            onClick={keepPractice}
            disabled={!!keepBlock || !sketchChanged(sketch)}
            data-testid="practice-keep"
            data-block={keepBlock?.code}
            aria-describedby={keepWhy ? 'practice-why' : undefined}
            title={keepWhy ?? t('practice.keepTitle')}
          >
            {t('practice.keep')}
          </button>
          {keepWhy && (
            <span className="practice-why" id="practice-why" data-testid="practice-why" role="status">
              {keepWhy}
            </span>
          )}
        </>
      )}
      <button
        className={`practice-toggle ${practice ? 'on' : ''}`}
        aria-pressed={practice}
        onClick={practice ? leavePractice : startPractice}
        data-testid="practice-toggle"
        title={t(practice ? 'practice.offTitle' : 'practice.onTitle')}
      >
        <Icon name="pencil" /> {t('practice.button')}
      </button>
    </div>
  );

  /* ---------------- moves made for the viewer (a hint step) ---------------- */
  const tileEl = (id: TileId) => gameRef.current?.querySelector<HTMLElement>(`.board [data-tile="${id}"], .rack [data-tile="${id}"]`) ?? null;
  const performRef = useRef<BoardApi['perform']>(() => {});
  performRef.current = (a, tiles) => {
    if (!canAct || !myTurn) return;
    if (!reducedMotion) {
      const from = new Map<TileId, DOMRect>();
      for (const id of tiles) {
        const el = tileEl(id);
        if (el) from.set(id, el.getBoundingClientRect());
      }
      flyFrom.current = from;
    }
    edits.current++;
    lastMoved.current = [...tiles];
    dispatch(a);
    clearSelection();
  };
  // The tiles glide from where they were to where they landed, like a hand moving them.
  useLayoutEffect(() => {
    const from = flyFrom.current;
    if (!from) return;
    flyFrom.current = null;
    for (const [id, r0] of from) {
      const el = tileEl(id);
      if (!el || typeof el.animate !== 'function') continue;
      const r1 = el.getBoundingClientRect();
      const dx = r0.left - r1.left;
      const dy = r0.top - r1.top;
      if (Math.abs(dx) + Math.abs(dy) < 1) continue;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)`, zIndex: 30 }, { transform: 'translate(0, 0)', zIndex: 30 }], { duration: 560, easing: 'cubic-bezier(.2,.75,.25,1)' });
    }
  });
  const boardApi = useMemo<BoardApi>(
    () => ({ working: myTurn ? working : null, canAct: canAct && myTurn, practice, perform: (a, tiles) => performRef.current(a, tiles), setGuide: setCoachGuide }),
    [working, canAct, myTurn, practice],
  );

  return (
    <BoardContext.Provider value={boardApi}>
    <div
      className={`game ${compact ? 'compact' : ''} ${myTurn ? 'my-turn' : ''} ${watching ? 'watching' : ''}`}
      style={{ '--tw': `${tileSize}px`, '--players': n, '--opps': n - 1 } as React.CSSProperties}
      data-testid="game"
      data-players={n}
      data-turn={view.turn}
      data-phase={view.phase}
      data-seat={mySeat}
      data-fx={fx?.last ? 'last' : undefined}
      ref={gameRef}
      onPointerDown={(e) => {
        onPointerDown(e);
        onBandDown(e);
      }}
      onContextMenu={(e) => {
        // A long-press on a tile or a set's grip is a game gesture, not a request for the browser's menu.
        if ((e.target as HTMLElement).closest('[data-tile],[data-set-handle]')) e.preventDefault();
      }}
    >
      <header className="topbar">
        <div className="brand-mini">Tilewise</div>
        {props.topExtra}
        <button className="log" onClick={() => setLogOpen(true)} title={t('log.title')} data-testid="log-strip">
          {lastLogs.map((e, i) => (
            <span key={`${e.turn}-${i}`} className={i === 0 ? 'latest' : ''}>
              <LogText e={e} view={view} t={t} />
            </span>
          ))}
        </button>
        <button className="ghost-btn log-btn" onClick={() => setLogOpen((o) => !o)} data-testid="log-open" aria-expanded={logOpen}>
          <Icon name="list" /> <span className="lbl">{t('log.open')}</span>
        </button>
        <div className="top-actions">
          <div className="zoom" role="group" aria-label={t('game.zoomLabel')}>
            <button onClick={() => setTileSize((x) => Math.max(MIN_TW, x - 4))} aria-label={t('game.zoomOut')} data-testid="zoom-out">
              −
            </button>
            <button onClick={fit} title={t('game.fitTitle')} data-testid="fit">
              {t('game.fit')}
            </button>
            <button onClick={() => setTileSize((x) => Math.min(MAX_TW, x + 4))} aria-label={t('game.zoomIn')} data-testid="zoom-in">
              +
            </button>
          </div>
          <label className="toggle" title={t('game.autoTitle')}>
            <input type="checkbox" data-testid="auto-fit" checked={autoFit} onChange={(e) => props.onAutoFit(e.target.checked)} />
            <span>{t('game.auto')}</span>
          </label>
          {!props.noAutopilot && (
            <label className="toggle" title={t('game.botTitle')}>
              <input type="checkbox" data-testid="autopilot" checked={autopilot} onChange={(e) => props.onAutopilot(e.target.checked)} />
              <span>{t('game.bot')}</span>
            </label>
          )}
          <SoundToggle />
          {(
            <Popover
              label={
                <>
                  <Icon name="more" /> <span className="lbl">{t('menu.button')}</span>
                </>
              }
              title={t('menu.button')}
              testid="menu"
              className="menu-wrap"
            >
              {(close) => (
                <div className="menu-items">
                  <div className="menu-row">
                    <span>{t('menu.language')}</span>
                    <LanguageSwitch compact />
                  </div>
                  <div className="menu-theme">
                    <span>{t('theme.label')}</span>
                    <ThemeChoices />
                  </div>
                  <A11ySection close={close} />
                  {props.menu?.(close)}
                </div>
              )}
            </Popover>
          )}
          <button className="ghost-btn" onClick={props.onQuit} data-testid="quit">
            {t('game.quit')}
          </button>
        </div>
      </header>

      {compact ? (
        <div className="opp-strip" data-testid="players">
          {opponents.map(card)}
          {!watching && card(mySeat)}
        </div>
      ) : (
        <>
          <aside className="players" data-testid="players" aria-label={t('game.players')}>
            {opponents.map(card)}
            <SideScene />
          </aside>
          {!watching && <div className="me-slot">{card(mySeat)}</div>}
        </>
      )}

      {/* Over the table, but outside its scroll area so it never changes the table's size. */}
      {props.notice && <div className="seat-notice">{props.notice}</div>}
      {myTurn && guideKey && <GuideLayer gameRef={gameRef} boardRef={boardRef} coachRef={coachRef} guideKey={guideKey} layout={`${layoutKey(tableLayout)}#${rackOrder.join()}`} />}
      {hasCoach && (
        <div className="coach-slot" ref={coachRef}>
          {(canPractice || practice) && practiceBar}
          {props.coach}
        </div>
      )}
      <section
        className={`board ${liveChanged ? 'live' : ''} ${practice ? 'sketch' : ''}`}
        ref={boardRef}
        data-testid="board"
        data-sketch={practice ? 'true' : undefined}
        data-autoscroll
        aria-label={practice ? `${t('game.table')}, ${t('practice.tag')}` : t('game.table')}
      >
        <Snowfall where="table" />
        {liveChanged && <LiveTag name={view.players[view.current].name} t={t} />}
        <div
          className={`table-grid ${editable ? 'editing' : ''} ${ghost ? 'dragging' : ''} ${glide && !ghost ? 'glide' : ''}`}
          data-drop="table"
          data-band="table"
          data-testid="table-grid"
          data-cw={cw}
          data-ch={ch}
          data-cols={gridCols}
          data-rows={gridRows}
          style={{ width: gridCols * cw, height: gridRows * ch, '--cw': `${cw}px`, '--ch': `${ch}px`, ...geomVars } as React.CSSProperties}
          role="listbox"
          aria-multiselectable="true"
          aria-label={table.length ? t('a11y.tableTiles') : t('a11y.tableEmpty')}
          aria-describedby="kb-nav-hint"
          tabIndex={tableStop ? undefined : 0}
          onKeyDown={onTileKey('table')}
          onClick={(e) => {
            if (Date.now() - bandEnded.current < 300) return;
            // Tap-to-move: with tiles selected, tap any cell (empty = place there, a tile = insert before it).
            if (selection.length === 0 || !canAct) return;
            // Taps on draggable tiles are handled by the drag hook's onTap; others (e.g. locked table tiles) insert here.
            const tileEl = (e.target as HTMLElement).closest<HTMLElement>('[data-tile]');
            if (tileEl && (isSelected(tileEl.dataset.tile!) || dragAllowed(tileEl.dataset.tile!))) return;
            const box = e.currentTarget.getBoundingClientRect();
            const fx = (e.clientX - box.left) / cw;
            const cell = { r: Math.floor((e.clientY - box.top) / ch), c: Math.floor(fx) };
            if (inGrid(cell)) dropOn({ zone: 'cell', ...cell, side: fx - cell.c < 0.5 ? 'left' : 'right' });
          }}
        >
          {table.length === 0 && (
            <div className="empty-table" data-testid="empty-hint">
              {myTurn ? t('game.emptyMine') : t('game.emptyOther', { points: view.rules.initialMeldPoints })}
            </div>
          )}
          {lift && tableLayout.table[lift.set] && (
            <div
              className={`drop-hint set-hint kb-hint ${canMoveSet(tableLayout, lift.set, lift.at) ? 'ok' : 'bad'}`}
              data-testid="kb-lift"
              data-cell={`${lift.at.r}-${lift.at.c}`}
              style={{ left: lift.at.c * cw, top: lift.at.r * ch, width: tableLayout.table[lift.set].length * cw, height: ch }}
            />
          )}
          {hover?.cell && <DropHint hover={hover.cell} side={hover.target.zone === 'cell' ? hover.target.side : undefined} setDrag={setDrag} block={blockGhost ? { len: blockGhost.tiles.length, grab: blockGhost.grab } : null} layout={tableLayout} cw={cw} ch={ch} />}
          {myTurn &&
            cellSpans(activeGuide?.dropCells ?? []).map((sp) => (
              <div key={`${sp.r}-${sp.c}`} className="guide-cell" data-guide="drop" data-testid="guide-cell" data-cell={`${sp.r}-${sp.c}`} style={{ left: sp.c * cw, top: sp.r * ch, width: sp.len * cw, height: ch }} aria-hidden />
            ))}
          {table.map((set, i) => {
            const { analysis, invalid, label } = setNotes[i];
            const p = tableLayout.pos[i];
            if (!p) return null;
            const lifted = setDrag?.set === i;
            const snapped = !invalid && !!fx?.sets.size && fx.sets.has([...set].sort().join(','));
            return (
              <div
                key={set[0]}
                className={`set ${invalid ? 'invalid' : ''} ${lifted ? 'lifted' : ''} ${lift?.set === i ? 'kb-lifted' : ''} ${snapped ? `fx-snap ${fx!.n % 2 ? 'fx-alt' : ''}` : ''}`}
                role="group"
                aria-label={setLabels[i]}
                data-set={i}
                data-fx={snapped ? 'snap' : undefined}
                data-pos={`${p.r}-${p.c}`}
                data-testid="set"
                data-invalid={invalid ? 'true' : undefined}
                style={{ left: p.c * cw, top: p.r * ch, width: set.length * cw }}
              >
                {canMoveWhole(i) && <div className="set-handle" data-set-handle={i} data-testid={`set-handle-${i}`} title={t('game.moveSetTitle')} aria-label={t('game.moveSet')} />}
                {set.map((id) => {
                  const fresh = (myTurn || othersLive) && !startTable.has(id);
                  const glowing = !!glow?.tiles.has(id);
                  const guide = picks.has(id) ? 'pick' : drops.has(id) ? 'drop' : guided.has(id) ? 'guided' : guidedSets.has(id) ? 'guided-set' : '';
                  // The "put here" tag sits on the last tile of the target set.
                  const dropTag = guide === 'drop' && !set.slice(set.indexOf(id) + 1).some((x) => drops.has(x));
                  return (
                    <div
                      key={id}
                      className={`slot ${recent.has(id) && !myTurn ? 'recent' : ''} ${fresh ? 'fresh' : ''} ${glowing ? 'glow' : ''} ${guide === 'pick' || guide === 'drop' ? `guide-${guide}` : guide} ${dropTag ? 'guide-tag' : ''} ${fxClass(id)}`}
                      data-guide={guide || undefined}
                      data-fx={fxFor(id) ?? undefined}
                      data-fresh={fresh ? 'true' : undefined}
                      data-glow={glowing ? 'true' : undefined}
                    >
                      <Tile id={id} selected={isSelected(id)} tabIndex={id === tableStop ? 0 : -1} />
                    </div>
                  );
                })}
                {label && (
                  // An invalid set's name already says why (screen readers); the joker reading is read out.
                  <div
                    className={`set-label ${invalid ? 'set-reason' : 'set-note'}`}
                    data-testid={invalid ? 'set-reason' : 'joker-note'}
                    data-code={invalid ? analysis!.code : undefined}
                    aria-hidden={invalid ? 'true' : undefined}
                  >
                    <span className="lf">{label.full}</span>
                    {label.short && (
                      <span className="ls" aria-hidden>
                        {label.short}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <span className="sr-only" id="kb-nav-hint">
          {t('a11y.navHint')}
        </span>
      </section>

      <footer className={`dock ${myTurn ? 'active' : ''}`}>
        <div className="dock-status">
          <span className="status" data-testid="status">
            {status}
          </span>
          {showMeld && (
            <span className={`meld-meter ${meldMet ? 'met' : ''}`} data-testid="meld-meter" data-points={meldPoints} data-met={meldMet ? 'true' : 'false'} title={`${t('game.meld')} ${meldPoints}/${need}`}>
              <span className="meld-fill" style={{ transform: `scaleX(${Math.min(1, meldPoints / need)})` }} />
              <span className="meld-mark" aria-hidden />
            </span>
          )}
          {showMeld && meldMet && check?.ok && <span className="meld-ready">{t('game.meldReady')}</span>}
          {selection.length > 0 && canAct ? (
            <span className="sel-line" data-testid="selection-line" data-mode={selectMode ? 'select' : undefined}>
              {t(selectMode ? 'game.selecting' : 'game.selected', { count: selection.length })}
              <button className="link-btn" onClick={clearSelection} data-testid="clear-selection">
                {t('game.clearSelection')}
              </button>
            </span>
          ) : practice ? (
            <span className="hint-line" data-testid="practice-line" data-block={keepBlock?.code}>
              {keepWhy ?? t('practice.line')}
            </span>
          ) : (
            blockedReason && (
              <span className="hint-line" data-testid="blocked-reason">
                {blockedReason}
              </span>
            )
          )}
        </div>
        <div className="rack-wrap" hidden={watching}>
          <div
            className={`rack ${hoverKey === 'rack' ? 'hover' : ''} ${shake ? 'cue' : ''} ${fx?.last ? 'fx-out' : ''} ${activeGuide?.dropRack ? 'guide-drop-rack' : ''}`}
            data-guide={activeGuide?.dropRack ? 'drop' : undefined}
            data-drop="rack"
            data-band="rack"
            data-testid="rack"
            data-cols={cols}
            style={{ '--cols': cols } as React.CSSProperties}
            role="listbox"
            aria-multiselectable="true"
            aria-label={t('a11y.rack')}
            aria-describedby="kb-nav-hint"
            tabIndex={rackStop ? undefined : 0}
            onKeyDown={onTileKey('rack')}
          >
            {/* Two shelves; the slots on them are invisible drop positions (only a drag shows where a tile will land). */}
            <div className="rack-grid">
              {layout.cells.map((row, r) => (
                <div key={r} className={`rack-row ${hover?.slot?.r === r ? 'hover' : ''}`} data-testid={`rack-row-${r}`}>
                  {row.map((id, c) => {
                    const key = `slot:${r}-${c}`;
                    const target = hoverKey === key && (!id || !ghost?.tiles.includes(id));
                    return (
                      <div
                        key={key}
                        className={`rack-slot ${id ? '' : 'empty'} ${target ? (id ? 'insert' : 'target') : ''} ${id && picks.has(id) ? 'guide-pick' : id && guided.has(id) ? 'guided' : ''} ${id ? fxClass(id) : ''}`}
                        data-guide={id && picks.has(id) ? 'pick' : id && guided.has(id) ? 'guided' : undefined}
                        data-fx={(id && fxFor(id)) || undefined}
                        data-slot={`${r}-${c}`}
                        data-testid={`slot-${r}-${c}`}
                        onClick={(e) => {
                          if (Date.now() - bandEnded.current < 300) return;
                          // Tap-to-move into an empty slot (taps on a tile select it instead).
                          if (selection.length > 0 && e.target === e.currentTarget && !id) {
                            if (selection.length === 1) toSlot(selection[0], { r, c });
                            else blockToSlot(selection, { r, c });
                          }
                        }}
                      >
                        {id && <Tile id={id} selected={isSelected(id)} tabIndex={id === rackStop ? 0 : -1} />}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
        {props.controls ?? (
          <>
            <div className="turn-btns">
              <button
                className={`primary end-btn ${endReady ? 'ready' : ''} ${activeGuide?.end ? 'guided' : ''}`}
                disabled={!endReady}
                onClick={() => dispatch({ type: 'endTurn', compact: autoFit })}
                data-testid="end-turn"
                title={blockedReason ?? undefined}
              >
                {t('game.endTurn')}
              </button>
              <div className="btn-pair">
                <button disabled={!canAct || !canUndoStep} onClick={() => dispatch({ type: 'undoStep' })} data-testid="undo-move" title={t('game.undoMoveTitle')} aria-label={t('game.undoMove')}>
                  <Icon name="undo" />
                  <span className="lbl-long">{t('game.undoMove')}</span>
                  <span className="lbl-short">{t('game.undoMoveShort')}</span>
                </button>
                <button disabled={!canAct || !changed} onClick={() => dispatch({ type: 'undoTurn' })} data-testid="undo" aria-label={t('game.undoTurn')}>
                  <Icon name="undo" />
                  <span className="lbl-long">{t('game.undoTurn')}</span>
                  <span className="lbl-short">{t('game.undoTurnShort')}</span>
                </button>
              </div>
              {poolEmpty && playing && (
                <button className={activeGuide?.draw ? 'guided' : ''} disabled={!canAct || practice} onClick={() => dispatch({ type: 'draw' })} data-testid="pass" title={t('game.passTitle')}>
                  {t('game.pass')}
                </button>
              )}
              {props.turnExtra}
            </div>
            <div className="draw-col">
              <div className="sort-stack" role="group" aria-label={t('game.sortLabel')}>
                <button className="sort-btn" onClick={() => sort('color')} data-testid="sort-runs" title={t('game.sortRuns')} aria-label={t('game.sortRuns')}>
                  789
                </button>
                <button className="sort-btn" onClick={() => sort('number')} data-testid="sort-groups" title={t('game.sortGroups')} aria-label={t('game.sortGroups')}>
                  777
                </button>
              </div>
              <button
                className={`draw-btn ${activeGuide?.draw ? 'guided' : ''}`}
                disabled={!canAct || poolEmpty || practice}
                onClick={() => dispatch({ type: 'draw' })}
                data-testid="draw"
                aria-label={t('game.draw', { count: view.poolCount })}
                title={t('game.drawTitle', { count: view.poolCount })}
              >
                <span className="plus" aria-hidden>
                  +
                </span>
                <span className="draw-count" data-testid="pool">
                  {view.poolCount}
                </span>
              </button>
            </div>
          </>
        )}
      </footer>

      {banner > 0 && (
        <div key={banner} className="turn-banner" data-testid="turn-banner" aria-hidden>
          {t('game.yourTurn')}
        </div>
      )}

      {error && (
        <div className="toast" role="alert" data-testid="toast">
          {errorText(error, t)}
        </div>
      )}

      {band && (
        <div
          className="band"
          data-testid="band"
          style={{ left: Math.min(band.x0, band.x1), top: Math.min(band.y0, band.y1), width: Math.abs(band.x1 - band.x0), height: Math.abs(band.y1 - band.y0) }}
        />
      )}

      {ghost && (
        <div className={`drag-ghost ${ghost.tiles.length > 1 ? 'set-ghost' : ''}`} style={{ left: ghost.x, top: ghost.y, '--grab': ghost.grab } as React.CSSProperties}>
          {ghost.tiles.map((id) => (
            <Tile key={id} id={id} />
          ))}
        </div>
      )}

      {logOpen && <LogPanel view={view} onClose={() => setLogOpen(false)} />}

      {view.phase === 'finished' && view.result && showResults && props.results && props.results(() => setShowResults(false))}
      {view.phase === 'finished' && !showResults && (
        <button className="primary floating" onClick={() => setShowResults(true)}>
          {t('game.showResults')}
        </button>
      )}
    </div>
    </BoardContext.Provider>
  );
}

/* ---------------- game log ---------------- */

/** The whole round's history, newest first. */
function LogPanel({ view, onClose }: { view: PublicGame; onClose: () => void }) {
  const { t } = useI18n();
  // A stable listener: Board's own Escape handling can re-render mid-dispatch, which must not swap this one out.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const entries = [...view.log].reverse();
  const ref = useRef<HTMLElement>(null);
  useFocusTrap(ref);
  return (
    <aside className="log-panel" data-testid="log-panel" aria-label={t('log.title')} ref={ref}>
      <header>
        <h2>{t('log.title')}</h2>
        <button className="ghost-btn tiny" onClick={onClose} data-testid="log-close">
          {t('log.close')}
        </button>
      </header>
      {entries.length === 0 ? (
        <p className="log-empty">{t('log.empty')}</p>
      ) : (
        <ol>
          {entries.map((e, i) => (
            <li key={`${e.turn}-${entries.length - i}`} data-testid="log-entry" className={`k-${e.kind}`}>
              <span className="log-turn">{t('log.turn', { turn: e.turn })}</span>
              <span className="avatar-dot" style={{ '--hue': AVATAR_HUES[e.seat % AVATAR_HUES.length] } as React.CSSProperties} aria-hidden />
              <span className="log-text">
                <LogText e={e} view={view} t={t} />
              </span>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

/* ---------------- hint step: arrow and coach placement ---------------- */

/** Cells grouped into runs along a row: one outline per new set's footprint. */
function cellSpans(cells: readonly Cell[]): { r: number; c: number; len: number }[] {
  const sorted = [...cells].sort((a, b) => a.r - b.r || a.c - b.c);
  const out: { r: number; c: number; len: number }[] = [];
  for (const x of sorted) {
    const last = out[out.length - 1];
    if (last && last.r === x.r && last.c + last.len === x.c) last.len++;
    else out.push({ r: x.r, c: x.c, len: 1 });
  }
  return out;
}

type GBox = { l: number; t: number; r: number; b: number };

/**
 * For a hint step: keeps the coach panel off the step's marks and draws an
 * arrow from the tiles to pick up to the place they go when both can be seen.
 * The panel goes to the bottom of the table, else the top; if both would cover
 * a mark it shrinks to a compact bar (bottom, else top); if even that covers
 * one, the table scrolls the marks clear of it. A mark under the panel counts
 * as hidden: no arrow is drawn to it. Measured when something moves (resize,
 * scroll, a new step or table) for a few frames, not continuously.
 */
function GuideLayer({ gameRef, boardRef, coachRef, guideKey, layout }: { gameRef: React.RefObject<HTMLDivElement | null>; boardRef: React.RefObject<HTMLElement | null>; coachRef: React.RefObject<HTMLDivElement | null>; guideKey: string; layout: string }) {
  const [arrow, setArrow] = useState<{ a: GBox; b: GBox } | null>(null);
  const kickRef = useRef<() => void>(() => {});
  /** Heights of the panel in full and as a bar, as last measured (the decision must not depend on its own outcome). */
  const heights = useRef({ full: 0, bar: 0 });
  useEffect(() => {
    let raf = 0;
    let framesLeft = 0;
    let last = '';
    const rectsOf = (root: HTMLElement, sel: string) => [...root.querySelectorAll(sel)].filter((el) => !el.closest('.coach-slot')).map((el) => ({ el, r: el.getBoundingClientRect() }));
    const measure = () => {
      const root = gameRef.current;
      const board = boardRef.current;
      const slot = coachRef.current;
      if (!root || !board) return;
      const br = board.getBoundingClientRect();
      const picks = rectsOf(root, '[data-guide="pick"]');
      const drops = rectsOf(root, '[data-guide="drop"]');
      const onTable = [...picks, ...drops].filter(({ el, r }) => el.closest('.board') && r.width > 0);
      let card: DOMRect | null = null;
      if (slot) {
        const sr = slot.getBoundingClientRect();
        const size = slot.dataset.size ?? 'full';
        if (sr.height > 0) heights.current[size === 'bar' ? 'bar' : 'full'] = sr.height;
        const full = heights.current.full || sr.height;
        const bar = heights.current.bar || Math.min(full, 96);
        const hits = (top: number, bottom: number) => onTable.filter(({ r }) => r.bottom > top && r.top < bottom && r.right > sr.left && r.left < sr.right);
        const zone = (h: number, where: 'top' | 'bottom') => (where === 'bottom' ? [br.bottom - h - 12, br.bottom] : [br.top, br.top + h + 12]) as [number, number];
        const options: { size: 'full' | 'bar'; place: 'bottom' | 'top' }[] = [
          { size: 'full', place: 'bottom' },
          { size: 'full', place: 'top' },
          { size: 'bar', place: 'bottom' },
          { size: 'bar', place: 'top' },
        ];
        let pick = options.find((o) => hits(...zone(o.size === 'bar' ? bar : full, o.place)).length === 0);
        if (!pick) {
          // Still in the way: scroll the table so the marks clear a bar at the bottom (or the top).
          pick = { size: 'bar', place: 'bottom' };
          const [zt] = zone(bar, 'bottom');
          const lowest = Math.max(...onTable.map(({ r }) => r.bottom));
          const highest = Math.min(...onTable.map(({ r }) => r.top));
          const down = lowest - zt + 4;
          const roomBelow = board.scrollHeight - board.clientHeight - board.scrollTop;
          if (down > 0 && highest - down >= br.top && roomBelow >= down) board.scrollTop += down;
          else {
            const [, zb] = zone(bar, 'top');
            const up = zb - highest + 4;
            if (up > 0 && board.scrollTop >= up && lowest + up <= br.bottom) {
              board.scrollTop -= up;
              pick = { size: 'bar', place: 'top' };
            }
          }
        }
        if (slot.dataset.place !== pick.place) slot.dataset.place = pick.place;
        if (slot.dataset.size !== pick.size) slot.dataset.size = pick.size;
        card = slot.querySelector('.coach')?.getBoundingClientRect() ?? null;
      }
      const visible = (el: Element, r: DOMRect) => {
        if (r.width === 0 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false;
        // Under the panel, or scrolled out of the table's view: not visible.
        if (card && r.left < card.right && card.left < r.right && r.top < card.bottom && card.top < r.bottom) return false;
        return !el.closest('.board') || (r.bottom > br.top + 2 && r.top < br.bottom - 2 && r.right > br.left + 2 && r.left < br.right - 2);
      };
      const union = (list: { el: Element; r: DOMRect }[]): GBox | null => {
        let box: GBox | null = null;
        for (const { el, r } of list) {
          if (!visible(el, r)) continue;
          box = box ? { l: Math.min(box.l, r.left), t: Math.min(box.t, r.top), r: Math.max(box.r, r.right), b: Math.max(box.b, r.bottom) } : { l: r.left, t: r.top, r: r.right, b: r.bottom };
        }
        return box;
      };
      const a = union(picks);
      const b = union(drops);
      const key = a && b ? [a.l, a.t, a.r, a.b, b.l, b.t, b.r, b.b].map(Math.round).join() : '';
      if (key !== last) {
        last = key;
        setArrow(a && b ? { a, b } : null);
      }
    };
    const tick = () => {
      measure();
      raf = --framesLeft > 0 ? requestAnimationFrame(tick) : 0;
    };
    // A few frames each time: long enough for a glide, a scroll or the panel's move to settle.
    const kick = () => {
      framesLeft = 40;
      if (!raf) raf = requestAnimationFrame(tick);
    };
    kickRef.current = kick;
    kick();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(kick);
    for (const el of [boardRef.current, coachRef.current, gameRef.current]) if (el && ro) ro.observe(el);
    window.addEventListener('resize', kick);
    document.addEventListener('scroll', kick, true);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', kick);
      document.removeEventListener('scroll', kick, true);
      if (coachRef.current) {
        delete coachRef.current.dataset.place;
        delete coachRef.current.dataset.size;
      }
    };
  }, [gameRef, boardRef, coachRef, guideKey]);
  // The table or rack changed under the same step (a drag, a glide): measure again.
  useEffect(() => kickRef.current(), [layout]);
  if (!arrow) return null;
  const { a, b } = arrow;
  const ca = { x: (a.l + a.r) / 2, y: (a.t + a.b) / 2 };
  const cb = { x: (b.l + b.r) / 2, y: (b.t + b.b) / 2 };
  // From the edge of the picked tiles to the edge of the target, bowed a little so it never runs along a row of tiles.
  const edge = (box: GBox, from: { x: number; y: number }, to: { x: number; y: number }) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const hw = (box.r - box.l) / 2 + 6;
    const hh = (box.b - box.t) / 2 + 6;
    const k = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity, 1);
    return { x: from.x + dx * k, y: from.y + dy * k };
  };
  const p0 = edge(a, ca, cb);
  const p1 = edge(b, cb, ca);
  const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (len < 12) return null;
  // Bowed to the side that goes up the screen (over a row of tiles rather than through it).
  const bow = Math.min(70, len * 0.3);
  let nx = -(p1.y - p0.y) / len;
  let ny = (p1.x - p0.x) / len;
  if (ny > 0) [nx, ny] = [-nx, -ny];
  const mx = (p0.x + p1.x) / 2 + nx * bow;
  const my = Math.max(4, (p0.y + p1.y) / 2 + ny * bow);
  const d = `M${p0.x.toFixed(1)},${p0.y.toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${p1.x.toFixed(1)},${p1.y.toFixed(1)}`;
  return (
    <svg className="guide-arrow" data-testid="guide-arrow" aria-hidden width="100%" height="100%">
      <defs>
        <marker id="guide-head" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" className="guide-arrow-head" />
        </marker>
      </defs>
      <path d={d} className="guide-arrow-under" />
      <path d={d} className="guide-arrow-line" markerEnd="url(#guide-head)" />
    </svg>
  );
}

/* ---------------- drop highlight ---------------- */

/** Highlight where a drag would land: one cell for a tile (with an insert marker over a tile), a set's footprint for a set. */
function DropHint({
  hover,
  side,
  setDrag,
  block,
  layout,
  cw,
  ch,
}: {
  hover: Cell;
  side?: 'left' | 'right';
  setDrag: { set: number; tiles: TileId[] } | null;
  block: { len: number; grab: number } | null;
  layout: TableLayout;
  cw: number;
  ch: number;
}) {
  if (block) {
    const c = Math.max(0, hover.c - block.grab);
    return <div className="drop-hint block-hint" data-testid="drop-hint" data-cell={`${hover.r}-${c}`} style={{ left: c * cw, top: hover.r * ch, width: block.len * cw, height: ch }} />;
  }
  if (setDrag) {
    const ok = canMoveSet(layout, setDrag.set, hover);
    return (
      <div
        className={`drop-hint set-hint ${ok ? 'ok' : 'bad'}`}
        data-testid="drop-hint"
        data-cell={`${hover.r}-${hover.c}`}
        style={{ left: hover.c * cw, top: hover.r * ch, width: setDrag.tiles.length * cw, height: ch }}
      />
    );
  }
  if (!inGrid(hover)) return null;
  const occupied = tileAt(layout, hover) !== null;
  // In the one-cell gap between two sets the tile joins one of them: mark that side.
  const join = isGapCell(layout, hover) ? (side ?? 'left') : undefined;
  return (
    <div
      className={`drop-hint ${occupied ? 'insert' : ''}`}
      data-testid="drop-hint"
      data-cell={`${hover.r}-${hover.c}`}
      data-join={join}
      style={{ left: hover.c * cw, top: hover.r * ch, width: cw, height: ch }}
    />
  );
}

/* ---------------- player cards ---------------- */

/** m:ss for a chess-clock bank. */
export const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const RING_R = 21;
const RING_C = 2 * Math.PI * RING_R;

/** An original generated avatar: the initial on a colour picked from the seat. */
const AVATAR_HUES = [205, 160, 20, 280, 45, 330];

function PlayerCard(p: {
  seat: number;
  name: string;
  mine: boolean;
  tiles: number;
  playing: boolean;
  melded: boolean;
  active: boolean;
  remaining: number | null;
  limit: number;
  extra?: ReactNode;
  bubble?: { text: string; n: number; icon?: ReactNode };
  /** Chess clock: this player's remaining bank (ms), counting down on their turn. */
  bank?: number | null;
  cue?: boolean;
}) {
  const { t } = useI18n();
  const timed = p.active && p.remaining !== null && p.limit > 0;
  const frac = timed ? Math.max(0, Math.min(1, p.remaining! / p.limit)) : 1;
  const low = timed && p.remaining! <= 10;
  // Close to going out: 3 or fewer tiles, a stronger state at the last tile.
  const few = p.playing && p.tiles > 0 && p.tiles <= 3 ? (p.tiles === 1 ? 'last' : 'low') : null;
  return (
    <div
      className={`pcard ${p.mine ? 'mine' : ''} ${p.active ? 'active' : ''} ${p.cue ? 'cue' : ''} ${few ? `few-${few}` : ''}`}
      data-testid={p.mine ? 'me-card' : `opp-${p.seat}`}
      data-few={few ?? undefined}
      aria-current={p.active ? 'true' : undefined}
    >
      {p.bubble && (
        <span key={p.bubble.n} className="bubble" data-testid={`bubble-${p.seat}`} role="status">
          {p.bubble.icon}
          <span className="bubble-text">{p.bubble.text}</span>
        </span>
      )}
      <span className={`ring ${p.active ? 'on' : ''} ${low ? 'low' : ''}`} aria-hidden={!timed}>
        <svg viewBox="0 0 48 48" aria-hidden>
          <circle className="ring-track" cx="24" cy="24" r={RING_R} />
          {p.active && <circle className="ring-prog" cx="24" cy="24" r={RING_R} strokeDasharray={RING_C} strokeDashoffset={RING_C * (1 - frac)} />}
        </svg>
        <span className="avatar" style={p.mine ? undefined : ({ '--hue': AVATAR_HUES[p.seat % AVATAR_HUES.length] } as React.CSSProperties)}>
          {p.mine && timed && (p.bank === null || p.bank === undefined) ? (
            <span className="ring-num" data-testid="my-countdown">
              {p.remaining}
            </span>
          ) : (
            // The initial only repeats the name beside it.
            <span aria-hidden>{initial(p.name)}</span>
          )}
        </span>
      </span>
      <span className="pcard-body">
        <span className="pcard-name">
          <bdi>{p.name}</bdi>
          {p.mine && !isDefaultName(p.name) && <span className="you-tag"> {t('card.you')}</span>}
        </span>
        <span className="pcard-meta">
          <span className="count" title={t('card.tiles')}>
            <span className="mini-tile" aria-hidden /> {p.tiles}
          </span>
          {p.bank !== null && p.bank !== undefined ? (
            <span className={`timer bank ${p.active ? 'running' : ''} ${low ? 'low' : ''}`} data-testid={`bank-${p.seat}`} title={t('card.bank')}>
              {fmtClock(p.bank)}
            </span>
          ) : (
            timed && !p.mine && <span className={`timer ${low ? 'low' : ''}`}>{p.remaining}s</span>
          )}
          {few && (
            <span className={`badge few ${few}`} data-testid={`few-${p.seat}`}>
              {few === 'last' ? t('card.last') : t('card.low', { count: p.tiles })}
            </span>
          )}
          <span className={`badge ${p.melded ? 'in' : ''}`}>{p.melded ? t('card.inPlay') : t('card.notOpened')}</span>
          {p.extra}
        </span>
      </span>
    </div>
  );
}
