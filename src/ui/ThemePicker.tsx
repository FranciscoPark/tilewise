import { Icon } from './Icon.tsx';
import { type MessageKey, useI18n } from './i18n.ts';
import { Popover } from './Menu.tsx';
import { THEMES, setTheme, useTheme } from './theme.ts';
import { Tile } from './Tile.tsx';

/** One tile of each colour, as the preview row. */
const PREVIEW = ['teal.7.1', 'coral.8.1', 'amber.9.1', 'plum.10.1'];

/** The four themes, each with a live preview: a mini tile row on its own table colour. Switches at once. */
export function ThemeChoices() {
  const { t } = useI18n();
  const theme = useTheme();
  return (
    <div className="theme-choices" role="radiogroup" aria-label={t('theme.label')}>
      {THEMES.map((id) => (
        <button key={id} role="radio" aria-checked={theme === id} className={`theme-opt ${theme === id ? 'on' : ''}`} data-testid={`theme-opt-${id}`} onClick={() => setTheme(id)}>
          <span className="theme-swatch" data-theme={id} aria-hidden>
            {PREVIEW.map((tile) => (
              <Tile key={tile} id={tile} small />
            ))}
          </span>
          <span className="theme-name">{t(`theme.${id}` as MessageKey)}</span>
        </button>
      ))}
    </div>
  );
}

/** Home screen: a Theme button beside the language and sound controls. */
export function ThemeMenu() {
  const { t } = useI18n();
  return (
    <Popover
      label={
        <>
          <Icon name="palette" /> <span className="lbl">{t('theme.label')}</span>
        </>
      }
      title={t('theme.label')}
      testid="theme"
      className="theme-wrap"
    >
      {() => <ThemeChoices />}
    </Popover>
  );
}
