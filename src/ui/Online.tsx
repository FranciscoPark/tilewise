import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Action, type BotLevel, type TileId, type UndoHistory, type Working, BOT_LEVELS, DEFAULT_BOT_LEVEL, STANDARD_RULES, SUBSTITUTE_LEVEL, checkTurn, handSizeFor, placeWorking, planTurn, randomHex, reducer, thinkTimeMs, tileSetSize, tileSetSpec } from '../engine/index.ts';
import { LEVEL_HINT_KEY, LEVEL_KEY, TimerFields, rulesFor } from './Setup.tsx';
import { type ClientMsg, type PongMsg, type PublicGame, type RoomView, type ServerMsg, localState } from '../net/protocol.ts';
import { rackArrangement, roomLink, seatToken, socketUrl } from '../net/storage.ts';
import { Board, type UiError, engineErrorKey } from './Board.tsx';
import { HintButton, HintSteps } from './Hint.tsx';
import { type MessageKey, hasKey, tr, useI18n } from './i18n.ts';
import { announce } from './announce.ts';
import { initial, isolate, nameText } from './Name.tsx';
import { Icon } from './Icon.tsx';
import { Popover, ReactionIcon, ReactionPicker, reactionLabel } from './Menu.tsx';
import { AUTO_FIT_KEY, MUTE_KEY, usePref } from './usePref.ts';
import { Results } from './Results.tsx';
import { Review } from './Review.tsx';
import { play } from './sound.ts';
import { browserRandom } from './random.ts';

/** `watch`: join as a spectator (no seat). */
export type OnlineIntent = { kind: 'create'; name: string } | { kind: 'join'; code: string; name: string; pin?: string; watch?: boolean };

/** A server error in the viewer's language (its code), falling back to the server's English text. */
export function serverErrorText(msg: { message: string; code?: string; params?: Record<string, string | number> }): string {
  const key = msg.code === 'illegal' && msg.params?.code ? null : `err.${msg.code}`;
  if (msg.code === 'illegal' && typeof msg.params?.code === 'string') {
    const k = engineErrorKey(msg.params.code);
    if (k && hasKey(k)) return tr(k as MessageKey, msg.params);
  }
  return key && hasKey(key) ? tr(key as MessageKey, msg.params) : msg.message;
}

/** The translation key serverErrorText used, so a toast can follow a later language switch (undefined: the server's text). */
function serverErrorKey(msg: { code?: string; params?: Record<string, string | number> }): string | undefined {
  if (msg.code === 'illegal' && typeof msg.params?.code === 'string') {
    const k = engineErrorKey(msg.params.code);
    return k && hasKey(k) ? k : undefined;
  }
  const key = `err.${msg.code}`;
  return msg.code && msg.code !== 'illegal' && hasKey(key) ? key : undefined;
}

/* ================================================================== connection */

interface Connection {
  room: RoomView | null;
  /** When `room` arrived (for turn clocks). */
  receivedAt: number;
  live: Extract<ServerMsg, { t: 'live' }> | null;
  /** The latest reaction received. */
  reaction: Extract<ServerMsg, { t: 'react' }> | null;
  /** The latest reaction from a spectator. */
  watchReaction: Extract<ServerMsg, { t: 'watchReact' }> | null;
  /** The finished round's review, once asked for (with the round it belongs to). */
  review: { review: Extract<ServerMsg, { t: 'review' }>['review']; round: number } | null;
  /** 'lost': reconnecting by itself; 'failed': gave up after a while (Retry and Leave are offered). */
  status: 'connecting' | 'open' | 'lost' | 'failed';
  /** Bumped by the first room update after every (re)join: the table then takes the server's state as it is. */
  session: number;
  fatal: string | null;
  fatalCode: string | null;
  error: { message: string; key?: string; params?: Record<string, string | number>; at: number } | null;
  send: (msg: ClientMsg) => void;
  stop: () => void;
  /** Try to reconnect now (after giving up, or to skip the wait). */
  retry: () => void;
}

/**
 * Reconnect timing (ms). Browser checks shrink it through window.__TILEWISE_NET__;
 * players always get these values.
 */
/** Key for this browser's Auto (autoplay) choices, made on first use; the server's computer-player key never reaches a client. */
let autoKey = '';
const getAutoKey = () => (autoKey ||= randomHex(browserRandom));

const NET = { pingEvery: 10000, pongWithin: 5000, connectWithin: 8000, maxBackoff: 5000, giveUpAfter: 45000 };
function netTiming(): typeof NET {
  const o = (globalThis as { __TILEWISE_NET__?: Partial<typeof NET> }).__TILEWISE_NET__;
  return { ...NET, ...(o && typeof o === 'object' ? o : {}) };
}

function useRoomConnection(intent: OnlineIntent): Connection {
  const [room, setRoom] = useState<{ room: RoomView; at: number } | null>(null);
  const [live, setLive] = useState<Connection['live']>(null);
  const [reaction, setReaction] = useState<Connection['reaction']>(null);
  const [watchReaction, setWatchReaction] = useState<Connection['watchReaction']>(null);
  const [review, setReview] = useState<Connection['review']>(null);
  const roundRef = useRef(0);
  const [status, setStatus] = useState<Connection['status']>('connecting');
  const [session, setSession] = useState(0);
  const [fatal, setFatal] = useState<{ text: string; code: string | null } | null>(null);
  const [error, setError] = useState<Connection['error']>(null);
  const ws = useRef<WebSocket | null>(null);
  const code = useRef<string | null>(intent.kind === 'join' ? intent.code.toUpperCase() : null);
  const stopped = useRef(false);
  const joinedOnce = useRef(false);
  /** The last join made this connection a spectator. */
  const watchingRef = useRef(false);
  const retryRef = useRef<() => void>(() => {});

  useEffect(() => {
    stopped.current = false;
    const net = netTiming();
    let attempt = 0;
    let timer = 0;
    /** Next keep-alive ping. */
    let pingTimer = 0;
    /** Deadline for the socket to open, or for any answer to a ping. */
    let deadTimer = 0;
    let pingSeq = 0;
    /** When the connection was lost (the give-up clock), or null while connected. */
    let lostSince: number | null = null;
    /** Waiting for the first room update after a join (then the table resyncs). */
    let resync = false;
    const clearTimers = () => {
      window.clearTimeout(timer);
      window.clearTimeout(pingTimer);
      window.clearTimeout(deadTimer);
    };
    // The socket is gone: closed, or silent past a deadline (a phone that slept or changed networks often
    // never delivers "close"). Drop it and try again with backoff; after giveUpAfter, stop and offer Retry.
    const lost = (sock: WebSocket) => {
      if (ws.current !== sock || stopped.current) return;
      ws.current = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onclose = null;
      sock.close();
      clearTimers();
      lostSince ??= Date.now();
      if (Date.now() - lostSince >= net.giveUpAfter) return setStatus('failed');
      setStatus('lost');
      attempt += 1;
      const wait = Math.min(net.maxBackoff, 500 * 2 ** (attempt - 1));
      timer = window.setTimeout(connect, wait * (0.8 + Math.random() * 0.4));
    };
    // A deadline that fires late (a busy or just-unfrozen page) may have the answer queued behind it:
    // give queued messages one more moment before calling the line dead.
    const deadline = (sock: WebSocket, ms: number) => {
      window.clearTimeout(deadTimer);
      deadTimer = window.setTimeout(() => (deadTimer = window.setTimeout(() => lost(sock), 300)), ms);
    };
    const probe = (within = net.pongWithin) => {
      const sock = ws.current;
      if (!sock || sock.readyState !== WebSocket.OPEN) return;
      sock.send(JSON.stringify({ t: 'ping', n: ++pingSeq }));
      deadline(sock, within);
    };
    // Anything from the server proves the connection works: push the next ping out.
    const heard = () => {
      window.clearTimeout(deadTimer);
      window.clearTimeout(pingTimer);
      pingTimer = window.setTimeout(() => probe(), net.pingEvery);
    };
    const connect = () => {
      if (stopped.current) return;
      clearTimers();
      const sock = new WebSocket(socketUrl());
      ws.current = sock;
      deadline(sock, net.connectWithin);
      sock.onopen = () => {
        heard();
        // A PIN (rejoining from another device) is only needed until this browser holds the seat token
        // (a spectator's token is not a seat, so a PIN entered on purpose is sent with it the first time).
        const token = code.current ? seatToken.load(code.current) : null;
        const pin = intent.kind === 'join' && (!token || !joinedOnce.current) ? intent.pin : undefined;
        if (code.current && !token && !pin && intent.kind === 'join' && intent.watch) sock.send(JSON.stringify({ t: 'watch', room: code.current, name: intent.name }));
        else if (code.current) sock.send(JSON.stringify({ t: 'join', room: code.current, name: intent.name, token: token ?? undefined, pin }));
        else sock.send(JSON.stringify({ t: 'create', name: intent.name }));
      };
      sock.onmessage = (ev) => {
        heard();
        const msg = JSON.parse(ev.data) as ServerMsg | PongMsg;
        if (msg.t === 'pong') return;
        if (msg.t === 'joined') {
          joinedOnce.current = true;
          watchingRef.current = msg.seat < 0;
          resync = true;
          code.current = msg.room;
          seatToken.save(msg.room, msg.token);
          const url = `/?room=${msg.room}`;
          if (location.pathname + location.search !== url) history.replaceState(null, '', url);
        } else if (msg.t === 'room') {
          roundRef.current = msg.room.round;
          attempt = 0;
          lostSince = null;
          setStatus('open');
          if (resync) {
            resync = false;
            setSession((n) => n + 1);
          }
          setRoom({ room: msg.room, at: Date.now() });
        } else if (msg.t === 'review') {
          setReview({ review: msg.review, round: roundRef.current });
        } else if (msg.t === 'live') {
          setLive(msg);
        } else if (msg.t === 'react') {
          setReaction(msg);
        } else if (msg.t === 'watchReact') {
          setWatchReaction(msg);
        } else if (msg.t === 'error') {
          // Errors that mean "you have no seat here" end the session; the rest are toasts.
          // A spectator who was away too long has no place kept either ('started' / 'full' then end the session too).
          const beforeJoin = (!joinedOnce.current || watchingRef.current) && (msg.code === 'started' || msg.code === 'pin' || msg.code === 'rate-pin' || msg.code === 'rate-create');
          const seatless = msg.code === 'no-room' || msg.code === 'replaced' || msg.code === 'removed' || msg.code === 'full' || msg.code === 'watch-full' || msg.code === 'watch-off' || beforeJoin;
          if (seatless) {
            if (code.current && msg.code === 'no-room') seatToken.clear(code.current);
            stopped.current = true;
            clearTimers();
            setFatal({ text: serverErrorText(msg), code: msg.code ?? null });
            sock.close();
          } else setError({ message: serverErrorText(msg), key: serverErrorKey(msg), params: msg.params, at: Date.now() });
        }
      };
      sock.onclose = () => lost(sock);
    };
    const retry = () => {
      if (stopped.current) return;
      if (ws.current) {
        const sock = ws.current;
        ws.current = null;
        sock.onclose = null;
        sock.close();
      }
      attempt = 0;
      lostSince = Date.now();
      setStatus('lost');
      connect();
    };
    retryRef.current = retry;
    // The page woke up (unlocked phone, tab back in front) or the network came back: check the
    // connection at once instead of waiting for the next ping or backoff step.
    const wake = () => {
      if (stopped.current || document.visibilityState === 'hidden') return;
      const sock = ws.current;
      if (sock?.readyState === WebSocket.OPEN) return probe(Math.min(3000, net.pongWithin));
      if (sock?.readyState === WebSocket.CONNECTING) return;
      retry();
    };
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    document.addEventListener('visibilitychange', wake);
    connect();
    return () => {
      stopped.current = true;
      clearTimers();
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
      document.removeEventListener('visibilitychange', wake);
      ws.current?.close();
    };
    // The intent is fixed for the lifetime of this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = useCallback((msg: ClientMsg) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(msg));
  }, []);
  const stop = useCallback(() => {
    stopped.current = true;
    ws.current?.close();
  }, []);
  const retry = useCallback(() => retryRef.current(), []);

  return { room: room?.room ?? null, receivedAt: room?.at ?? 0, live, reaction, watchReaction, review, status, session, fatal: fatal?.text ?? null, fatalCode: fatal?.code ?? null, error, send, stop, retry };
}

/* ================================================================== shell */

export function Online({ intent, onExit, onNeedPin, onWatch }: { intent: OnlineIntent; onExit: () => void; onNeedPin?: (code: string) => void; onWatch?: (code: string, name: string) => void }) {
  const { t } = useI18n();
  const c = useRoomConnection(intent);
  const leave = () => {
    if (c.room) {
      c.send({ t: 'leave' });
      // Leaving the lobby frees the seat; mid-game the seat stays and this link still rejoins it.
      if (c.room.phase === 'lobby') seatToken.clear(c.room.code);
    }
    c.stop();
    history.replaceState(null, '', '/');
    onExit();
  };
  // Losing the line, giving up and being back are read out too (the banner shows the same).
  const statusSeen = useRef(c.status);
  useEffect(() => {
    const before = statusSeen.current;
    statusSeen.current = c.status;
    if (!c.room || before === c.status) return;
    if (c.status === 'lost') announce(t('online.lost'));
    else if (c.status === 'failed') announce(`${t('online.failed')} ${t('online.failedHint')}`);
    else if (c.status === 'open' && (before === 'lost' || before === 'failed')) announce(t('say.back'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.status]);

  if (c.fatal) {
    // No seat for this person (the game has started, or every seat is taken): watching is the other way in.
    const canWatch = !!onWatch && intent.kind === 'join' && (c.fatalCode === 'started' || c.fatalCode === 'full');
    return (
      <main className="setup">
        <div className="setup-card">
          <h1 className="small-title">{canWatch ? t(c.fatalCode === 'full' ? 'watch.fullTitle' : 'watch.startedTitle') : t('online.cantJoin')}</h1>
          <p className="notice" data-testid="fatal">
            {c.fatal}
          </p>
          {canWatch && (
            <>
              <small className="hint">{t(c.fatalCode === 'full' ? 'watch.fullHint' : 'watch.choiceHint')}</small>
              <button className="primary big" onClick={() => onWatch(intent.code.toUpperCase(), intent.name)} data-testid="watch-instead">
                <Icon name="eye" /> {t('watch.instead')}
              </button>
            </>
          )}
          {c.fatalCode === 'replaced' && (
            <>
              <small className="hint">{t('online.replacedHint')}</small>
              <button className="big" onClick={() => location.reload()} data-testid="take-seat-here">
                {t('online.takeSeatHere')}
              </button>
            </>
          )}
          {onNeedPin && intent.kind === 'join' && (c.fatalCode === 'started' || c.fatalCode === 'pin') && (
            <button className="big" onClick={() => onNeedPin(intent.code.toUpperCase())} data-testid="pin-retry">
              {t('online.enterPin')}
            </button>
          )}
          <button className={canWatch ? 'big' : 'primary big'} onClick={leave}>
            {t('results.home')}
          </button>
        </div>
      </main>
    );
  }
  const banner =
    c.status !== 'open' &&
    c.room &&
    (c.status === 'failed' ? (
      <div className="net-banner net-failed" role="alert" data-testid="net-banner">
        <span data-testid="reconnect-failed">
          <b>{t('online.failed')}</b> {t('online.failedHint')}
        </span>
        <span className="net-actions">
          <button className="primary tiny" onClick={c.retry} data-testid="reconnect-retry">
            {t('online.retry')}
          </button>
          <button className="ghost-btn tiny" onClick={leave} data-testid="reconnect-leave">
            {t('online.leave')}
          </button>
        </span>
      </div>
    ) : (
      <div className="net-banner net-calm" role="status" data-testid="net-banner">
        <span className="net-pulse" aria-hidden />
        <span data-testid="reconnecting">
          <b>{t('online.lost')}</b> {t('online.lostHint')}
        </span>
      </div>
    ));
  if (!c.room) {
    return (
      <main className="setup">
        <div className="setup-card">
          <p className="notice" data-testid={c.status === 'failed' ? 'reconnect-failed' : undefined}>
            {c.status === 'failed' ? t('online.cannotReachFailed') : c.status === 'lost' ? t('online.cannotReach') : t('online.connecting')}
          </p>
          {c.status === 'failed' && (
            <button className="primary big" onClick={c.retry} data-testid="reconnect-retry">
              {t('online.retry')}
            </button>
          )}
          <button className="ghost-btn" onClick={leave}>
            {t('online.cancel')}
          </button>
        </div>
      </main>
    );
  }
  if (c.room.phase === 'lobby' || !c.room.game) {
    return (
      <>
        {banner}
        <Lobby room={c.room} send={c.send} onLeave={leave} error={c.error} />
      </>
    );
  }
  return (
    <>
      {banner}
      <OnlineTable key={c.room.code} conn={c} room={c.room} onLeave={leave} onNeedPin={onNeedPin} />
    </>
  );
}

/* ================================================================== lobby */

function copyText(text: string, input?: HTMLInputElement | null) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(() => true, () => false);
  // Plain-http LAN pages are not a secure context, so fall back to selecting the field.
  if (input) {
    input.select();
    try {
      return Promise.resolve(document.execCommand('copy'));
    } catch {
      return Promise.resolve(false);
    }
  }
  return Promise.resolve(false);
}

function Lobby({ room, send, onLeave, error }: { room: RoomView; send: (m: ClientMsg) => void; onLeave: () => void; error: Connection['error'] }) {
  const { t } = useI18n();
  const rules = STANDARD_RULES;
  /** A spectator has no seat (room.you is -1) and is never the host. */
  const watching = room.you < 0;
  const isHost = !watching && room.hostSeat === room.you;
  const link = roomLink(room.code);
  const linkRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  // Opened as localhost: that link is useless to friends, so also offer the LAN address the server found.
  const [lanLink, setLanLink] = useState<string | null>(null);
  useEffect(() => {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return;
    fetch('/info')
      .then((r) => r.json())
      .then((info: { lan?: string[] }) => info.lan?.[0] && setLanLink(`${info.lan[0]}/?room=${room.code}`))
      .catch(() => {});
  }, [room.code]);
  const humans = room.seats.filter((s) => s.kind === 'human').length;
  const n = room.startingPlayers;
  const dealRules = rulesFor(room.config);
  const spec = tileSetSpec(dealRules, Math.max(2, n));
  const host = room.seats[room.hostSeat];
  const counts = Array.from({ length: rules.maxPlayers - rules.minPlayers + 1 }, (_, i) => rules.minPlayers + i);

  return (
    <main className="setup">
      <div className="setup-card lobby" data-testid="lobby">
        <header className="lobby-head">
          <span className="room-label">{t('lobby.room')}</span>
          <h1 className="room-code" data-testid="room-code-display">
            {room.code}
          </h1>
        </header>

        <div className="field">
          <span>{t('lobby.invite')}</span>
          <div className="link-row">
            <input ref={linkRef} readOnly value={link} data-testid="room-link" onFocus={(e) => e.target.select()} />
            <button onClick={() => copyText(link, linkRef.current).then((ok) => (setCopied(ok), window.setTimeout(() => setCopied(false), 1800)))}>
              {copied ? t('lobby.copied') : t('lobby.copy')}
            </button>
          </div>
          <small className="hint">{t('lobby.inviteHint', { code: room.code })}</small>
          {lanLink && (
            <small className="hint" data-testid="lan-link">
              {t('lobby.lan', { link: lanLink })}
            </small>
          )}
        </div>

        {!watching && (
          <div className="pin-box">
            <span>{t('menu.pin')}</span>
            <b className="pin selectable" data-testid="my-pin">
              {room.myPin}
            </b>
            <small className="hint">{t('menu.pinHelp')}</small>
          </div>
        )}

        <ol className="seat-list" data-testid="seats">
          {room.seats.map((s) => (
            <li key={s.seat} className={`seat-row ${s.kind}`} data-testid={`seat-${s.seat}`}>
              <span className="avatar" aria-hidden>
                {s.kind === 'open' ? '·' : initial(s.name)}
              </span>
              <span className="seat-name">{s.kind === 'open' ? t('lobby.openSeat') : <bdi>{s.name}</bdi>}</span>
              <span className="seat-tags">
                {s.seat === room.you && <span className="chip you">{t('lobby.you')}</span>}
                {s.seat === room.hostSeat && <span className="chip host">{t('lobby.host')}</span>}
                {s.kind === 'bot' && <span className="chip">{t('lobby.computer')}</span>}
                {s.kind === 'bot' && (
                  <select
                    className="level-select"
                    aria-label={t('lobby.level')}
                    disabled={!isHost}
                    value={room.config.botLevels[s.seat] ?? DEFAULT_BOT_LEVEL}
                    title={t(LEVEL_HINT_KEY[room.config.botLevels[s.seat] ?? DEFAULT_BOT_LEVEL])}
                    data-testid={`bot-level-${s.seat}`}
                    onChange={(e) => send({ t: 'config', config: { botLevels: room.config.botLevels.map((l, i) => (i === s.seat ? (e.target.value as BotLevel) : l)) } })}
                  >
                    {BOT_LEVELS.map((l) => (
                      <option key={l} value={l}>
                        {t(LEVEL_KEY[l])}
                      </option>
                    ))}
                  </select>
                )}
                {s.kind === 'human' && !s.connected && <span className="chip warn">{t('lobby.away')}</span>}
              </span>
              {isHost && s.kind === 'human' && s.seat !== room.you && (
                <button className="ghost-btn tiny" onClick={() => send({ t: 'removeSeat', seat: s.seat })} title={t('lobby.removeTitle', { name: isolate(s.name) })}>
                  {t('lobby.remove')}
                </button>
              )}
            </li>
          ))}
        </ol>
        <small className="hint" data-testid="substitute-note">
          {t('level.substitute')}
        </small>
        <WatcherList room={room} send={send} isHost={isHost} />

        <fieldset className="field" disabled={!isHost}>
          <legend>{t('setup.players')}</legend>
          <div className="seg" role="radiogroup">
            {counts.map((c) => (
              <button
                key={c}
                role="radio"
                aria-checked={room.config.players === c}
                data-testid={`lobby-count-${c}`}
                className={room.config.players === c ? 'on' : ''}
                disabled={!isHost || c < humans}
                onClick={() => send({ t: 'config', config: { players: c } })}
              >
                {c}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="field-row">
          <TimerFields disabled={!isHost} timer={room.config.timer} clock={room.config.clock} testid="lobby-timer" onChange={(timer, clock) => send({ t: 'config', config: { timer, clock } })} />
          <label className="field check">
            <span>{t('lobby.emptySeats')}</span>
            <span className="check-row">
              <input type="checkbox" disabled={!isHost} checked={room.config.fillBots} data-testid="lobby-bots" onChange={(e) => send({ t: 'config', config: { fillBots: e.target.checked } })} />
              {t('lobby.fillBots')}
            </span>
          </label>
        </div>
        <label className="check-row deal-row">
          <input type="checkbox" disabled={!isHost} checked={room.config.deal16} data-testid="lobby-deal16" onChange={(e) => send({ t: 'config', config: { deal16: e.target.checked } })} />
          {t('setup.deal16')}
        </label>
        <fieldset className="field watch-settings" disabled={!isHost}>
          <legend>{t('lobby.watchers')}</legend>
          <label className="check-row">
            <input type="checkbox" disabled={!isHost} checked={room.config.spectators !== false} data-testid="lobby-spectators" onChange={(e) => send({ t: 'config', config: { spectators: e.target.checked } })} />
            {t('lobby.spectators')}
          </label>
          <label className="check-row">
            <input type="checkbox" disabled={!isHost} checked={room.config.emotes !== false} data-testid="lobby-emotes" onChange={(e) => send({ t: 'config', config: { emotes: e.target.checked } })} />
            {t('lobby.emotes')}
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              disabled={!isHost || room.config.emotes === false || room.config.spectators === false}
              checked={room.config.spectatorEmotes !== false}
              data-testid="lobby-watch-emotes"
              onChange={(e) => send({ t: 'config', config: { spectatorEmotes: e.target.checked } })}
            />
            {t('lobby.watchEmotes')}
          </label>
        </fieldset>
        <small className="hint" data-testid="lobby-summary">
          {t('lobby.summary', { players: n, tiles: tileSetSize(dealRules, Math.max(2, n)), copies: spec.copies, jokers: spec.jokers, hand: handSizeFor(dealRules, Math.max(2, n)) })}
        </small>

        {watching ? (
          <>
            <p className="notice" data-testid="lobby-watching">
              {t('watch.lobbyNote')}
            </p>
            <button className="primary big" data-testid="lobby-sit" disabled={!room.freeSeats} onClick={() => send({ t: 'sit' })}>
              {t('watch.sit')}
            </button>
          </>
        ) : isHost ? (
          <button className="primary big" data-testid="lobby-start" disabled={n < 2} onClick={() => send({ t: 'start' })}>
            {n < 2 ? t('lobby.waitingPlayers') : t('lobby.start', { players: n })}
          </button>
        ) : (
          <p className="notice" data-testid="lobby-wait">
            {host ? nameText(t, 'lobby.waitHost', { name: host.name }) : t('lobby.waitHost', { name: t('lobby.theHost') })}
          </p>
        )}
        {error && <p className="notice bad">{error.message}</p>}
        <button className="ghost-btn" onClick={onLeave} data-testid="lobby-leave">
          {t('lobby.leave')}
        </button>
      </div>
    </main>
  );
}

/** Who is watching (lobby), with Remove for the host. Nothing when nobody is. */
function WatcherList({ room, send, isHost }: { room: RoomView; send: (m: ClientMsg) => void; isHost: boolean }) {
  const { t } = useI18n();
  const list = room.watchers ?? [];
  if (list.length === 0) return null;
  return (
    <div className="watch-list" data-testid="lobby-watchers">
      <span className="watch-head">
        <Icon name="eye" /> {t('watch.count', { count: list.length })}
      </span>
      <ul>
        {list.map((w) => (
          <li key={w.id} data-testid={`watcher-${w.id}`}>
            <bdi className="watch-name">{w.name}</bdi>
            {w.me && <span className="chip you">{t('watch.you')}</span>}
            {isHost && (
              <button className="ghost-btn tiny" onClick={() => send({ t: 'removeWatcher', id: w.id })} title={t('watch.removeTitle', { name: isolate(w.name) })} data-testid={`remove-watcher-${w.id}`}>
                {t('watch.remove')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The "N watching" indicator in the top bar: opens the list (Remove for the host). A spectator's
 * reaction shows on it for a moment, over the bar only, never over the table.
 */
function WatchChip({ room, send, isHost, bubble }: { room: RoomView; send: (m: ClientMsg) => void; isHost: boolean; bubble: { name: string; id: string; n: number } | null }) {
  const { t } = useI18n();
  const list = room.watchers ?? [];
  if (list.length === 0 && !bubble) return null;
  const label = t('watch.count', { count: list.length });
  return (
    <div className="watch-chip" data-testid="watching" data-count={list.length}>
      <Popover
        label={
          <>
            <Icon name="eye" /> <span className="watch-n">{list.length}</span>
            <span className="lbl">{label}</span>
          </>
        }
        title={label}
        testid="watch-open"
        className="watch-wrap"
      >
        {() => (
          <div className="watch-pop">
            <strong>{t('watch.title')}</strong>
            <ul>
              {list.map((w) => (
                <li key={w.id} data-testid={`watcher-${w.id}`}>
                  <bdi className="watch-name">{w.name}</bdi>
                  {w.me && <span className="chip you">{t('watch.you')}</span>}
                  {isHost && (
                    <button className="ghost-btn tiny" onClick={() => send({ t: 'removeWatcher', id: w.id })} title={t('watch.removeTitle', { name: isolate(w.name) })} data-testid={`remove-watcher-${w.id}`}>
                      {t('watch.remove')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Popover>
      {bubble && (
        <span key={bubble.n} className="bubble watch-bubble" data-testid="watch-bubble" role="status">
          <ReactionIcon id={bubble.id} />
          {nameText(t, 'react.from', { name: bubble.name, text: reactionLabel(bubble.id, t) })}
        </span>
      )}
    </div>
  );
}

/* ================================================================== game */

/**
 * Scale of the Auto switch's think time (1 = the human-like 1-3 s). Browser
 * checks inject a small one through window.__TILEWISE_THINK_SCALE__ to keep
 * their games short; players always get 1.
 */
function clientThinkScale(): number {
  const v = (globalThis as { __TILEWISE_THINK_SCALE__?: unknown }).__TILEWISE_THINK_SCALE__;
  return typeof v === 'number' && v >= 0 ? v : 1;
}

const cloneTable = (t: TileId[][]) => t.map((s) => [...s]);
/**
 * The viewer's turn as the server holds it: the live table (what the player staged so far, which the server keeps
 * across reloads, reconnects and restarts) and the committed rack minus the tiles staged from it. A fresh turn is
 * just the committed table and rack.
 */
const serverWorking = (view: PublicGame): Working => {
  const committed = new Set(view.table.flat());
  const staged = new Set(view.liveTable.flat().filter((t) => !committed.has(t)));
  return { table: cloneTable(view.liveTable), rack: view.myRack.filter((t) => !staged.has(t)), pos: view.livePos.map((p) => ({ ...p })) };
};

function OnlineTable({ conn, room, onLeave, onNeedPin }: { conn: Connection; room: RoomView; onLeave: () => void; onNeedPin?: (code: string) => void }) {
  const base = room.game!;
  const { send } = conn;
  // Splice in the active player's live table between full updates.
  const view = useMemo(
    () => (conn.live && conn.live.turn === base.turn && base.current !== base.mySeat && base.phase === 'playing' ? { ...base, liveTable: conn.live.table, livePos: conn.live.pos } : base),
    [base, conn.live],
  );
  const myTurn = view.phase === 'playing' && view.current === view.mySeat;
  /** Reconnecting: the table is shown as it was, but nothing can be moved until the server is back. */
  const offline = conn.status !== 'open';
  /** A spectator: the public view only, no rack, no turn controls. */
  const watching = room.you < 0;
  const isHost = !watching && room.hostSeat === room.you;
  /** Reactions are on in this room (and for spectators, when the host allows theirs). */
  const canReact = room.config.emotes !== false && (!watching || room.config.spectatorEmotes !== false);
  const mySeatView = room.seats[room.you];
  /** The computer is playing my seat (the host handed it over while I was away). */
  const botHasMySeat = !!mySeatView?.botControl;

  const { t } = useI18n();
  const [working, setWorking] = useState<Working | null>(null);
  const [undo, setUndo] = useState<UndoHistory | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [autopilot, setAutopilot] = useState(false);
  const [autoFit, setAutoFit] = usePref(AUTO_FIT_KEY, true);
  const [error, setError] = useState<UiError | null>(null);
  const [muted, setMuted] = usePref(MUTE_KEY, false);
  const [bubbles, setBubbles] = useState<Record<number, { text: string; n: number }>>({});
  // A reaction shows on the sender's card for a moment (unless this player muted them).
  useEffect(() => {
    const r = conn.reaction;
    if (!r || muted) return;
    if (r.seat !== room.you) play('emote');
    setBubbles((b) => ({ ...b, [r.seat]: { text: reactionLabel(r.id, t), n: r.n, icon: <ReactionIcon id={r.id} /> } }));
    const id = window.setTimeout(() => setBubbles((b) => (b[r.seat]?.n === r.n ? Object.fromEntries(Object.entries(b).filter(([k]) => Number(k) !== r.seat)) : b)), 2600);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.reaction]);
  // A spectator's reaction shows on the "watching" indicator.
  const [watchBubble, setWatchBubble] = useState<{ name: string; id: string; n: number } | null>(null);
  useEffect(() => {
    const r = conn.watchReaction;
    if (!r || muted) return;
    if (!room.watchers?.some((w) => w.me && w.id === r.watcher)) play('emote');
    setWatchBubble({ name: r.name, id: r.id, n: r.n });
    const id = window.setTimeout(() => setWatchBubble((b) => (b?.n === r.n ? null : b)), 2600);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.watchReaction]);
  useEffect(() => {
    if (!muted) return;
    setBubbles({});
    setWatchBubble(null);
  }, [muted]);
  const dirty = useRef(false);

  // A new turn (or round), and every reconnect, resets the local working copy to the server's state of the turn.
  const turnKey = `${room.round}:${view.turn}:${myTurn}:${conn.session}`;
  useEffect(() => {
    setWorking(myTurn ? serverWorking(view) : null);
    setUndo(undefined);
    setPending(false);
    // A hint asked for just before the line dropped may never be answered; the room view after a rejoin carries it if it was.
    setHintAsked(null);
    dirty.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnKey]);

  // Server errors (illegal turn, not your turn, ...) become toasts and unlock the buttons.
  useEffect(() => {
    if (!conn.error) return;
    setError({ text: conn.error.message, key: conn.error.key, params: conn.error.params });
    setPending(false);
    setHintAsked(null);
  }, [conn.error]);

  // Hints are counted by the server: it sends the hint for this turn (and the number left) with the room.
  const serverHint = myTurn ? room.hints.hint : null;
  const [hintAsked, setHintAsked] = useState<number | null>(null);
  const [hintHidden, setHintHidden] = useState<number | null>(null);
  const shownHint = serverHint && hintHidden !== view.turn ? serverHint : null;
  // Steps are worked out on this client from what the player can see (their rack, the table at the turn start).
  const hintBase = useMemo(() => localState(view), [view.turn, view.table, view.myRack]); // eslint-disable-line react-hooks/exhaustive-deps
  const askHint = () => {
    setHintHidden(null);
    if (serverHint) return;
    setHintAsked(view.turn);
    send({ t: 'hint', turn: view.turn });
  };

  // Stream the rearrangement to the other players while it happens.
  useEffect(() => {
    if (!myTurn || !working || !dirty.current) return;
    const id = window.setTimeout(() => send({ t: 'working', turn: view.turn, working }), 120);
    return () => window.clearTimeout(id);
  }, [working, myTurn, view.turn, send]);

  // Auto: plan with the built-in computer player on what this client can see, then submit like a human.
  // It always plays at the substitute level (Easy) and pauses like the server's computer players do.
  useEffect(() => {
    if (!myTurn || !autopilot || pending || botHasMySeat || offline) return;
    // The client never has the server's key; Auto's own choices use a key made in this browser.
    const state = { ...localState(view), botKey: getAutoKey() };
    const plan = planTurn(state, SUBSTITUTE_LEVEL, { poolCount: view.poolCount });
    const actions: Action[] = plan ? [{ type: 'setWorking', working: plan }, { type: 'endTurn' }] : [{ type: 'draw' }];
    // No timer: no limit. With a turn timer or a chess clock, an empty bank still caps the pause (0 would mean no limit).
    const think = thinkTimeMs(state, actions, room.turnMsLeft === null ? 0 : Math.max(1, room.turnMsLeft)) * clientThinkScale();
    const id = window.setTimeout(() => {
      setPending(true);
      // The planner thinks in sets; place them around the current table before submitting.
      if (plan) send({ t: 'endTurn', turn: view.turn, working: placeWorking(plan, { table: view.table, pos: view.tablePos }), compact: autoFit });
      else send({ t: 'draw', turn: view.turn });
    }, think);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myTurn, autopilot, pending, view, send, autoFit, offline]);

  // Turn clock (runs on the server; this is only the display).
  const [now, setNow] = useState(() => Date.now());
  const deadline = room.turnMsLeft === null ? null : conn.receivedAt + room.turnMsLeft;
  useEffect(() => {
    if (deadline === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [deadline]);
  // `now` only advances on the interval, so it can be older than the message that set the deadline: never count from
  // before that message (it would show one second more than the server sent, then jump back).
  const remaining = deadline === null ? null : Math.max(0, Math.ceil((deadline - Math.max(now, conn.receivedAt)) / 1000));

  const dispatch = useCallback(
    (a: Action) => {
      switch (a.type) {
        case 'move':
        case 'moveMany':
        case 'moveSet':
        case 'undoStep':
        case 'redoStep':
        case 'undoTurn':
        // "Keep this" from practice: checked by the same reducer, then streamed like any other edit.
        case 'applyWorking': {
          if (!working) return;
          const next = reducer(localState(view, working, undo), a);
          if (next.error) setError({ text: next.error, key: engineErrorKey(next.errorCode), params: next.errorParams });
          else {
            dirty.current = true;
            setWorking(next.working);
            setUndo(next.undo);
          }
          return;
        }
        case 'sortRack':
          // Rack order is purely local now (slot layout in the Board); nothing to send.
          return;
        case 'draw':
          setPending(true);
          send({ t: 'draw', turn: view.turn });
          return;
        case 'endTurn':
          if (!working) return;
          setPending(true);
          send({ t: 'endTurn', turn: view.turn, working, compact: a.compact !== false });
          return;
        case 'clearError':
          setError(null);
          return;
        default:
          return;
      }
    },
    [working, undo, view, send],
  );

  const check = myTurn && working ? checkTurn(localState(view, working)) : null;
  const hostName = room.seats[room.hostSeat]?.name ?? 'the host';

  // Post-game review: asked for when opened (the server only answers once the round is over), shown until closed or the next deal.
  const [reviewRound, setReviewRound] = useState<number | null>(null);
  const reviewReady = conn.review?.round === room.round ? conn.review.review : null;
  const openReview = () => {
    setReviewRound(room.round);
    if (!reviewReady) send({ t: 'review' });
  };
  // A review asked for just before the line dropped is asked for again once the room is back.
  useEffect(() => {
    if (reviewRound === room.round && !reviewReady && view.phase === 'finished') send({ t: 'review' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.session]);

  // A seat that comes back online says so for a moment.
  const [backSeats, setBackSeats] = useState<number[]>([]);
  const wasOnline = useRef<boolean[] | null>(null);
  useEffect(() => {
    const online = room.seats.map((s) => s.kind !== 'human' || s.connected);
    const before = wasOnline.current;
    wasOnline.current = online;
    const back = before ? online.flatMap((on, i) => (on && before[i] === false ? [i] : [])) : [];
    if (!back.length) return;
    setBackSeats((b) => [...b.filter((x) => !back.includes(x)), ...back]);
    window.setTimeout(() => setBackSeats((b) => b.filter((x) => !back.includes(x))), 4000);
  }, [room.seats]);

  const seatExtra = (seat: number) => {
    const s = room.seats[seat];
    if (!s || s.kind !== 'human') return null;
    if (s.botControl)
      return (
        <span className="badge warn" title={t('seat.computerTitle')} data-testid={`botctl-${seat}`} data-level={s.level}>
          {t('seat.computer')}
          {s.level ? `, ${t(LEVEL_KEY[s.level])}` : ''}
        </span>
      );
    // Connected but idle on an untimed turn for a minute: the host may hand the seat to the computer.
    if (s.connected && s.stalled)
      return (
        <span className="seat-offline" data-testid={`seat-idle-${seat}`}>
          <span className="badge warn" title={t('seat.idleTitle')}>
            {t('seat.idle')}
          </span>
          {isHost && (
            <button className="ghost-btn tiny" onClick={() => send({ t: 'botSeat', seat, on: true })} title={t('seat.idleTitle')} data-testid={`bot-seat-${seat}`}>
              {t('seat.botBtn')}
            </button>
          )}
        </span>
      );
    if (s.connected)
      return backSeats.includes(seat) ? (
        <span className="badge in back" data-testid={`seat-back-${seat}`}>
          {t('seat.back')}
        </span>
      ) : null;
    return (
      <span className="seat-offline" data-testid={`seat-offline-${seat}`}>
        <span className="badge warn" data-testid={`away-${seat}`} title={t('seat.awayTitle')}>
          {t('seat.away')}
        </span>
        {/* Without a turn timer the card shows no clock: show when the away player's turn passes. */}
        {view.current === seat && remaining !== null && !view.turnTimeLimit && !view.clock && (
          <span className="timer" data-testid={`away-countdown-${seat}`} title={t('seat.awayTitle')}>
            {remaining}s
          </span>
        )}
        {isHost && (
          <button className="ghost-btn tiny" onClick={() => send({ t: 'botSeat', seat, on: true })} title={t('seat.botBtnTitle')} data-testid={`bot-seat-${seat}`}>
            {t('seat.botBtn')}
          </button>
        )}
      </span>
    );
  };
  const notice = botHasMySeat ? (
    <span className="reclaim-bar">
      {t('seat.botPlaying')}{' '}
      {mySeatView.reclaim ? (
        <b data-testid="reclaim-pending">{t('seat.reclaimPending')}</b>
      ) : (
        <button className="primary tiny" onClick={() => send({ t: 'reclaim' })} data-testid="reclaim">
          {t('seat.reclaim')}
        </button>
      )}
    </span>
  ) : null;

  if (reviewRound === room.round && reviewReady && view.phase === 'finished') return <Review review={reviewReady} onClose={() => setReviewRound(null)} />;

  /** Spectator: leave the room and go to the PIN form (someone who does own a seat here). */
  const toPin = onNeedPin
    ? () => {
        send({ t: 'leave' });
        conn.stop();
        onNeedPin(room.code);
      }
    : undefined;
  const sitBtn = (testid: string) =>
    watching && view.phase === 'finished' && !!room.freeSeats ? (
      <button className="primary" onClick={() => send({ t: 'sit' })} data-testid={testid}>
        {t('watch.sit')}
      </button>
    ) : null;
  const hostSwitch = (key: 'spectators' | 'emotes' | 'spectatorEmotes', label: MessageKey, testid: string) => (
    <label className="menu-row check-row">
      <input
        type="checkbox"
        checked={room.config[key] !== false}
        disabled={key === 'spectatorEmotes' && (room.config.emotes === false || room.config.spectators === false)}
        onChange={(e) => send({ t: 'config', config: { [key]: e.target.checked } })}
        data-testid={testid}
      />
      {t(label)}
    </label>
  );

  return (
    <Board
      key={`${room.round}:${view.mySeat}`}
      view={view}
      working={myTurn ? working : null}
      idleRack={view.myRack}
      rackKey={rackArrangement.key(room.code, view.mySeat)}
      canAct={myTurn && !!working && !pending && !autopilot && !botHasMySeat && !offline}
      autopilot={autopilot}
      onAutopilot={setAutopilot}
      autoFit={autoFit}
      onAutoFit={setAutoFit}
      round={room.round}
      cueKey={`tilewise.cue.${room.code}.${view.mySeat}`}
      practiceKey={turnKey}
      offline={offline}
      remaining={remaining}
      turnLimit={view.clock ? Math.max(1, Math.round(view.clock.bankMs[view.current] / 1000)) : undefined}
      error={error}
      check={check}
      canUndoStep={!!working && (undo?.past.length ?? 0) > 0}
      canRedoStep={!!working && (undo?.future.length ?? 0) > 0}
      dispatch={dispatch}
      onQuit={onLeave}
      waitingText={(name) => nameText(t, watching ? 'watch.playing' : 'game.othersTurn', { name })}
      noAutopilot={watching}
      controls={
        watching ? (
          <div className="watch-dock" data-testid="watch-dock">
            <span className="watch-you">
              <Icon name="eye" /> {t('watch.youWatch')}
            </span>
            <small className="watch-na" data-testid="watch-na">
              {t('watch.playersOnly')}
            </small>
            <span className="watch-actions">
              {sitBtn('watch-sit')}
              {toPin && (
                <button className="ghost-btn" onClick={toPin} data-testid="watch-pin">
                  {t('watch.pin')}
                </button>
              )}
            </span>
          </div>
        ) : undefined
      }
      seatExtra={seatExtra}
      bubbles={bubbles}
      notice={notice}
      turnExtra={
        !watching && (
          <HintButton
            left={room.hints.left}
            disabled={!myTurn || autopilot || botHasMySeat || offline || (!!serverHint && hintHidden !== view.turn)}
            busy={hintAsked === view.turn && !serverHint}
            reshow={!!serverHint}
            onClick={askHint}
          />
        )
      }
      coach={shownHint && <HintSteps key={`${room.round}:${view.turn}`} hint={shownHint} base={hintBase} onClose={() => setHintHidden(view.turn)} />}
      menu={() => (
        <>
          {!watching && (
            <>
              <div className="menu-row">
                <span>{t('menu.pin')}</span>
                <b className="pin selectable" data-testid="menu-pin">
                  {room.myPin}
                </b>
              </div>
              <small className="hint">{t('menu.pinHelp')}</small>
            </>
          )}
          <label className="menu-row check-row">
            <input type="checkbox" checked={muted} onChange={(e) => setMuted(e.target.checked)} data-testid="mute-reactions" />
            {t('menu.mute')}
          </label>
          {isHost && (
            <div className="menu-host" data-testid="menu-host">
              <small className="hint">{t('menu.hostRoom')}</small>
              {hostSwitch('spectators', 'menu.allowWatch', 'host-spectators')}
              {hostSwitch('emotes', 'menu.emotes', 'host-emotes')}
              {hostSwitch('spectatorEmotes', 'menu.watchEmotes', 'host-watch-emotes')}
            </div>
          )}
        </>
      )}
      topExtra={
        <>
          <button className="room-chip" title={t('menu.copyLink')} data-testid="room-chip" onClick={() => copyText(roomLink(room.code))}>
            {t('menu.room', { code: room.code })}
          </button>
          <ReactionPicker onPick={(id) => send({ t: 'react', id })} disabled={!canReact} />
          {/* Last before the log line: a spectator's reaction pops up over the chip and the log, never over a control. */}
          <WatchChip room={room} send={send} isHost={isHost} bubble={watchBubble} />
        </>
      }
      results={(close) => (
        <Results
          view={view}
          history={room.history}
          ready={room.seats.map((s) => s.ready)}
          onReady={isHost || watching ? undefined : (on) => send({ t: 'ready', on })}
          onAgain={isHost ? () => send({ t: 'nextRound' }) : undefined}
          waitingText={nameText(t, 'results.waitHost', { name: hostName })}
          onClose={close}
          onQuit={onLeave}
          quitLabel={t('results.leave')}
          onReview={watching ? undefined : openReview}
          extra={
            watching && (
              <>
                {sitBtn('results-sit')}
                <small className="watch-na" data-testid="results-watch-na">
                  {t('watch.reviewPlayersOnly')}
                </small>
              </>
            )
          }
          reviewBusy={reviewRound === room.round && !reviewReady}
          reviewOff={offline}
        />
      )}
    />
  );
}
