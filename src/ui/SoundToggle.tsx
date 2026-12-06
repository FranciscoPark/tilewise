import { useSyncExternalStore } from 'react';
import { Icon } from './Icon.tsx';
import { useI18n } from './i18n.ts';
import { isMuted, setMuted, subscribeMuted } from './sound.ts';

/** Sound on / off, remembered on this device (home screen and in-game top bar). */
export function SoundToggle({ className = '' }: { className?: string }) {
  const muted = useSyncExternalStore(subscribeMuted, isMuted, isMuted);
  const { t } = useI18n();
  const label = muted ? t('sound.unmute') : t('sound.mute');
  return (
    <button
      type="button"
      className={`ghost-btn sound-toggle ${muted ? 'muted' : ''} ${className}`}
      data-testid="sound-toggle"
      data-muted={muted}
      aria-pressed={muted}
      aria-label={label}
      title={label}
      onClick={() => setMuted(!muted)}
    >
      <Icon name={muted ? 'soundOff' : 'soundOn'} />
    </button>
  );
}
