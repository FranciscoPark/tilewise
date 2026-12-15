import { type ReactNode, useEffect, useRef } from 'react';
import type { RoundRecord } from '../engine/index.ts';
import type { PublicGame } from '../net/protocol.ts';
import { type MessageKey, isDefaultName, useI18n } from './i18n.ts';
import { announce } from './announce.ts';
import { nameText } from './Name.tsx';
import { useFocusTrap } from './focusTrap.ts';
import { Scoreboard } from './Scoreboard.tsx';
import { Tile } from './Tile.tsx';

export function Results({
  view,
  onAgain,
  waitingText,
  history = [],
  ready,
  onReady,
  onClose,
  onQuit,
  quitLabel,
  onReview,
  reviewBusy,
  reviewOff,
  extra,
}: {
  view: PublicGame;
  /** Start the next round with the same seats; when absent (online, not the host) `waitingText` is shown instead. */
  onAgain?: () => void;
  waitingText?: ReactNode;
  /** Finished rounds so far (running scoreboard). */
  history?: RoundRecord[];
  /** Online: which seats are ready for the next round, and the viewer's toggle. */
  ready?: boolean[];
  onReady?: (on: boolean) => void;
  onClose: () => void;
  onQuit: () => void;
  quitLabel?: string;
  /** Step through the finished round (post-game review); `reviewBusy` while it loads, `reviewOff` while reconnecting (online). */
  onReview?: () => void;
  reviewBusy?: boolean;
  reviewOff?: boolean;
  /** One more action at the end of the buttons (online: a spectator takes a free seat). */
  extra?: ReactNode;
}) {
  const { t } = useI18n();
  const r = view.result!;
  const winner = view.players[r.winner];
  const me = view.mySeat;
  const readyNames = ready ? view.players.filter((p) => ready[p.seat]) : [];
  const iAmReady = !!ready?.[me];
  // A dialog: focus starts on it (its title is read), Tab stays inside, Escape goes back to the table.
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, { initial: 'self' });
  const won = r.winner === me;
  const meta = t('results.meta', { players: view.players.length, turns: view.turn });
  const how = r.reason !== 'out' ? t('results.blocked') : won ? t('results.outYou') : t('results.out', { name: winner.name });
  const title = won ? t('results.youWin') : t('results.wins', { name: winner.name });
  useEffect(() => {
    // One full stop between the title and the rest, unless the title already ends a sentence ("You win the round!").
    announce(`${title}${/[.!?。…]$/.test(title) ? '' : '.'} ${how} ${meta}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal
      aria-labelledby="results-title"
      tabIndex={-1}
      ref={ref}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="results" data-testid="results">
        <h2 id="results-title">{won ? title : nameText(t, 'results.wins', { name: winner.name })}</h2>
        <p className="sub">
          {r.reason === 'out' && !won ? nameText(t, 'results.out', { name: winner.name }) : how} {meta}
        </p>
        <ol className="standings">
          {r.standings.map((s) => (
            <li key={s.seat} className={`${s.rank === 1 ? 'first' : ''} ${s.seat === me ? 'you' : ''}`} data-testid="standing">
              <span className="place">{t(`results.place${s.rank}` as MessageKey)}</span>
              <span className="who">
                <strong>
                  <bdi>{s.name}</bdi>
                  {s.seat === me && !isDefaultName(s.name) && <span className="you-tag"> {t('card.you')}</span>}
                  {ready?.[s.seat] && (
                    <span className="chip ready" data-testid={`ready-${s.seat}`}>
                      ✓
                    </span>
                  )}
                </strong>
                <small>
                  {t('results.left', { count: s.tilesLeft, total: s.rackTotal })}
                  {!s.hasMelded && t('results.never')}
                </small>
              </span>
              <span className="left-tiles" aria-hidden>
                {s.rack.slice(0, 12).map((id) => (
                  <Tile key={id} id={id} small />
                ))}
                {s.rack.length > 12 && <span className="more">+{s.rack.length - 12}</span>}
              </span>
              <span className={`score ${s.roundScore >= 0 ? 'pos' : 'neg'}`}>
                {s.roundScore > 0 ? '+' : ''}
                {s.roundScore}
              </span>
              <span className="total" title={t('results.totalTitle')}>
                {s.totalScore}
              </span>
            </li>
          ))}
        </ol>
        <Scoreboard names={view.players.map((p) => p.name)} history={history} mySeat={me} />
        {readyNames.length > 0 && (
          <p className="ready-line" data-testid="ready-line">
            {t('results.readyList')}{' '}
            {readyNames.map((p, i) => (
              <span key={p.seat}>
                {i > 0 && ', '}
                <bdi>{p.name}</bdi>
              </span>
            ))}
          </p>
        )}
        <div className="results-actions">
          <button className="ghost-btn" onClick={onClose}>
            {t('results.viewTable')}
          </button>
          {onReview && (
            <button className="ghost-btn guide-btn" onClick={onReview} disabled={reviewBusy || reviewOff} aria-busy={reviewBusy || undefined} data-testid="review">
              {t('results.review')}
            </button>
          )}
          <button className="ghost-btn" onClick={onQuit} data-testid="new-setup">
            {quitLabel ?? t('results.home')}
          </button>
          {onAgain ? (
            <button className="primary" onClick={onAgain} data-testid="again">
              {t('results.again')}
            </button>
          ) : (
            <>
              {onReady && (
                <button className={iAmReady ? '' : 'primary'} onClick={() => onReady(!iAmReady)} data-testid="ready" aria-pressed={iAmReady}>
                  {iAmReady ? t('results.notReady') : t('results.ready')}
                </button>
              )}
              <span className="waiting" data-testid="waiting-host">
                {waitingText}
              </span>
            </>
          )}
          {extra}
        </div>
      </div>
    </div>
  );
}
