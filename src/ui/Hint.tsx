import type { ReactNode } from 'react';
import type { Hint, HintMove, TileId } from '../engine/index.ts';
import { useI18n } from './i18n.ts';
import { Tile } from './Tile.tsx';

/*
 * Hint and coach panels. The panels sit over the table (Board's `coach` slot);
 * the tiles a move uses glow on the rack and the table (Board's `guide`).
 */

/** What the Board should point at for a hint: rack tiles to play, table sets they use, or the Draw button. */
export function hintGuide(hint: Hint | null, table: TileId[][]): { tiles: TileId[]; sets: TileId[]; draw?: boolean } | null {
  if (!hint) return null;
  if (hint.kind !== 'play') return { tiles: [], sets: [], draw: true };
  return { tiles: hint.move.tiles, sets: hint.move.from.flatMap((i) => table[i] ?? []) };
}

export function BulbIcon() {
  return (
    <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden>
      <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" />
    </svg>
  );
}

/** A mortarboard: the tutorial's icon. */
export function CapIcon() {
  return (
    <svg className="btn-icon" viewBox="0 0 24 24" aria-hidden>
      <path d="M2 9l10-5 10 5-10 5z" />
      <path d="M6 11v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5M22 9v6" />
    </svg>
  );
}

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
      <BulbIcon />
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
export function CoachPanel({ title, children, actions, testid, tone = 'info' }: { title: ReactNode; children?: ReactNode; actions?: ReactNode; testid: string; tone?: 'info' | 'miss' | 'good' }) {
  return (
    <section className={`coach ${tone}`} data-testid={testid} role="status" aria-live="polite">
      <h2 className="coach-title">{title}</h2>
      {children}
      {actions && <div className="coach-actions">{actions}</div>}
    </section>
  );
}

/** The hint itself: the sets to make, or "draw". */
export function HintCard({ hint, onClose }: { hint: Hint; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <CoachPanel
      testid="hint-card"
      title={
        <>
          <BulbIcon /> {t('hint.title')}
        </>
      }
      actions={
        <button className="ghost-btn tiny" onClick={onClose} data-testid="hint-close">
          {t('hint.hide')}
        </button>
      }
    >
      {hint.kind === 'play' ? (
        <>
          <p className="coach-text" data-testid="hint-text" data-kind="play">
            {hint.move.from.length ? t('hint.playTable', { count: hint.move.tiles.length }) : t('hint.play', { count: hint.move.tiles.length })}
          </p>
          <MoveSets move={hint.move} />
          <p className="coach-note">{t('hint.note')}</p>
        </>
      ) : (
        <p className="coach-text" data-testid="hint-text" data-kind={hint.kind}>
          {hint.kind === 'draw' ? t('hint.draw') : t('hint.pass')}
        </p>
      )}
    </CoachPanel>
  );
}
