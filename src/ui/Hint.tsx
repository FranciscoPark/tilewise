import { type ReactNode, useEffect, useId } from 'react';
import { type Hint, type HintMove, type TileId, tileInfo } from '../engine/index.ts';
import { announce } from './announce.ts';
import { type MessageKey, type T, useI18n } from './i18n.ts';
import { Icon } from './Icon.tsx';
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
export function CoachPanel({ title, children, actions, testid, tone = 'info' }: { title: ReactNode; children?: ReactNode; actions?: ReactNode; testid: string; tone?: 'info' | 'miss' | 'good' }) {
  // A labelled region; its news is read through the page's live region (announce), so it is not one itself.
  const id = useId();
  return (
    <section className={`coach ${tone}`} data-testid={testid} aria-labelledby={id}>
      <h2 className="coach-title" id={id}>
        {title}
      </h2>
      {children}
      {actions && <div className="coach-actions">{actions}</div>}
    </section>
  );
}

/** A hint in words, for the live region: what to do and, for a play, the tiles of each set to make. */
export function hintSpeech(hint: Hint, t: T): string {
  if (hint.kind !== 'play') return t(hint.kind === 'draw' ? 'hint.draw' : 'hint.pass');
  const text = hint.move.from.length ? t('hint.playTable', { count: hint.move.tiles.length }) : t('hint.play', { count: hint.move.tiles.length });
  const sets = hint.move.sets.map((s) => s.map((id) => tileName(id, t)).join(', '));
  return `${text} ${sets.join('. ')}.`;
}

/** "teal 7" / "Joker". */
export function tileName(id: TileId, t: T): string {
  const info = tileInfo(id);
  return info.joker ? t('tile.joker') : t(`tile.${info.color}` as MessageKey, { n: info.number });
}

/** The hint itself: the sets to make, or "draw". */
export function HintCard({ hint, onClose }: { hint: Hint; onClose: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    announce(t('say.hint', { text: hintSpeech(hint, t) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hint]);
  return (
    <CoachPanel
      testid="hint-card"
      title={
        <>
          <Icon name="bulb" /> {t('hint.title')}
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
