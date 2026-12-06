import { memo } from 'react';
import { tileInfo, type TileId } from '../engine/index.ts';
import { type MessageKey, useI18n } from './i18n.ts';

/** Each colour also has a shape so tiles stay distinguishable without colour vision. */
function Glyph({ color }: { color: string }) {
  switch (color) {
    case 'teal':
      return <circle cx="6" cy="6" r="4.5" />;
    case 'coral':
      return <polygon points="6,1 11,10.5 1,10.5" />;
    case 'amber':
      return <rect x="1.8" y="1.8" width="8.4" height="8.4" rx="1" />;
    default:
      return <polygon points="6,0.8 11.2,6 6,11.2 0.8,6" />;
  }
}

export const Tile = memo(function Tile({
  id,
  selected,
  invalid,
  small,
  tabIndex,
}: {
  id: TileId;
  selected?: boolean;
  invalid?: boolean;
  small?: boolean;
  /** A keyboard stop on the rack or the table (roving: 0 for the one stop of its region, -1 for the rest); it is then an option. */
  tabIndex?: number;
}) {
  const { t: tr } = useI18n();
  const t = tileInfo(id);
  const cls = ['tile', t.joker ? 'joker' : `c-${t.color}`, selected && 'selected', invalid && 'invalid', small && 'small']
    .filter(Boolean)
    .join(' ');
  return (
    <div
      className={cls}
      data-tile={id}
      aria-label={t.joker ? tr('tile.joker') : tr(`tile.${t.color}` as MessageKey, { n: t.number })}
      role={tabIndex === undefined ? undefined : 'option'}
      aria-selected={tabIndex === undefined ? undefined : !!selected}
      tabIndex={tabIndex}
    >
      {t.joker ? (
        <svg className="joker-mark" viewBox="0 0 24 24" aria-hidden>
          <path d="M12 1.5l2.6 6.6 7 .5-5.4 4.5 1.7 6.9L12 16.3 6.1 20l1.7-6.9L2.4 8.6l7-.5z" />
        </svg>
      ) : (
        <>
          <span className="num">{t.number}</span>
          <svg className="glyph" viewBox="0 0 12 12" aria-hidden>
            <Glyph color={t.color} />
          </svg>
          {/* With bigger shape marks on: the shape again, small, beside the number (hidden otherwise, see styles.css). */}
          <svg className="glyph-mark" viewBox="0 0 12 12" aria-hidden>
            <Glyph color={t.color} />
          </svg>
        </>
      )}
    </div>
  );
});
