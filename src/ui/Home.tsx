import { A11yMenu } from './Accessibility.tsx';
import { LANGS, useI18n } from './i18n.ts';
import { Icon } from './Icon.tsx';
import { HomeScenes, Snowfall } from './Seasonal.tsx';
import { SoundToggle } from './SoundToggle.tsx';
import { ThemeMenu } from './ThemePicker.tsx';
import { Tile } from './Tile.tsx';

export function Brand() {
  const { t } = useI18n();
  return (
    <header className="brand">
      <div className="brand-tiles" aria-hidden>
        <Tile id="teal.7.1" />
        <Tile id="coral.7.1" />
        <Tile id="J.1" />
      </div>
      <h1>Tilewise</h1>
      <p className="tagline">{t('home.tagline')}</p>
    </header>
  );
}

/** Language buttons (home screen and in-game menu); the choice is remembered. */
export function LanguageSwitch({ compact = false }: { compact?: boolean }) {
  const { lang, setLang, t } = useI18n();
  return (
    <div className={`seg lang-switch ${compact ? 'small' : ''}`} role="radiogroup" aria-label={t('home.language')}>
      {LANGS.map((l) => (
        <button key={l.id} role="radio" aria-checked={lang === l.id} className={lang === l.id ? 'on' : ''} data-testid={`lang-${l.id}`} onClick={() => setLang(l.id)}>
          {l.label}
        </button>
      ))}
    </div>
  );
}

/** First screen: pick how to play. */
export function Home({ onSolo, onFriends, onTutorial }: { onSolo: () => void; onFriends: () => void; onTutorial: () => void }) {
  const { t } = useI18n();
  return (
    <main className="setup" data-testid="home">
      <Snowfall where="page" />
      <div className="home-panel">
        <div className="home-prefs">
          <LanguageSwitch compact />
          <SoundToggle />
          <ThemeMenu />
          <A11yMenu />
        </div>
        <Brand />
        <div className="mode-grid">
          <button className="mode-card" data-testid="mode-solo" onClick={onSolo}>
            <span className="mode-icon" aria-hidden>
              <Icon name="pawn" />
            </span>
            <span className="mode-title">{t('home.solo')}</span>
            <span className="mode-desc">{t('home.soloDesc')}</span>
          </button>
          <button className="mode-card" data-testid="mode-friends" onClick={onFriends}>
            <span className="mode-icon" aria-hidden>
              <Icon name="smile" />
            </span>
            <span className="mode-title">{t('home.friends')}</span>
            <span className="mode-desc">{t('home.friendsDesc')}</span>
          </button>
        </div>
        <button className="tutorial-entry guide-btn" data-testid="tutorial" onClick={onTutorial}>
          <Icon name="cap" />
          <span className="tutorial-entry-title">{t('home.tutorial')}</span>
          <span className="tutorial-entry-desc">{t('home.tutorialDesc')}</span>
        </button>
        <HomeScenes />
      </div>
    </main>
  );
}

export function BackButton({ onBack }: { onBack: () => void }) {
  const { t } = useI18n();
  return (
    <button className="ghost-btn back-btn" data-testid="back" onClick={onBack}>
      <Icon name="back" />
      {t('common.back')}
    </button>
  );
}
