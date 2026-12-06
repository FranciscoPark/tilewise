import { useState } from 'react';
import { BackButton } from './Home.tsx';
import { Icon } from './Icon.tsx';
import { type MessageKey, isDefaultName, useI18n } from './i18n.ts';

/** "Play with friends": a name, then create a room or join one by code (plus a seat PIN to come back from another device). */
export function Friends({
  initialName,
  initialCode = '',
  pinFor,
  onCreateRoom,
  onJoinRoom,
  onWatchRoom,
  onBack,
}: {
  initialName: string;
  initialCode?: string;
  /** The room's game has started: ask for the seat PIN to take a seat back. */
  pinFor?: string;
  onCreateRoom: (name: string) => void;
  onJoinRoom: (code: string, name: string, pin?: string) => void;
  /** Watch the room without a seat. */
  onWatchRoom?: (code: string, name: string) => void;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initialName);
  const [code, setCode] = useState(initialCode);
  const [pin, setPin] = useState('');
  const [netError, setNetError] = useState<MessageKey | null>(null);
  const invited = !!initialCode;
  const onlineName = () => {
    const n = name.trim();
    if (!n || isDefaultName(n)) {
      setNetError('friends.errName');
      return null;
    }
    return n;
  };

  return (
    <main className="setup" data-testid="friends">
      <div className="setup-card">
        <div className="screen-head">
          <BackButton onBack={onBack} />
          <h1 className="small-title">{t('home.friends')}</h1>
        </div>
        {pinFor && (
          <p className="notice invite" data-testid="pin-needed">
            {t('friends.pinNeeded', { code: pinFor })}
          </p>
        )}
        {invited && !pinFor && (
          <p className="notice invite" data-testid="invite">
            {t('friends.invited', { code: initialCode.toUpperCase() })}
          </p>
        )}

        <label className="field">
          <span>{t('setup.name')}</span>
          <input value={name} maxLength={16} placeholder={t('friends.namePh')} data-testid="name" onChange={(e) => (setName(e.target.value), setNetError(null))} />
        </label>

        <div className="field">
          <span>{t('friends.create')}</span>
          <button
            className={invited ? 'big' : 'primary big'}
            data-testid="create-room"
            onClick={() => {
              const n = onlineName();
              if (n) onCreateRoom(n);
            }}
          >
            {t('friends.createBtn')}
          </button>
          <small className="hint">{t('friends.createHint')}</small>
        </div>

        <div className="or-line" aria-hidden>
          <span>{t('friends.or')}</span>
        </div>

        <form
          className="field"
          onSubmit={(e) => {
            e.preventDefault();
            const n = onlineName();
            const c = code.trim().toUpperCase();
            if (!n) return;
            if (!/^[A-Z0-9]{4,8}$/.test(c)) return setNetError('friends.errCode');
            const p = pin.trim();
            if (p && !/^\d{4}$/.test(p)) return setNetError('friends.errPin');
            onJoinRoom(c, n, p || undefined);
          }}
        >
          <span>{t('friends.join')}</span>
          <div className="join-row">
            <input
              aria-label={t('friends.code')}
              placeholder={t('friends.code')}
              value={code}
              maxLength={8}
              autoCapitalize="characters"
              data-testid="room-code"
              onChange={(e) => (setCode(e.target.value.toUpperCase()), setNetError(null))}
            />
            <button className={invited ? 'primary' : ''} type="submit" data-testid="join-room">
              {t('friends.joinBtn')}
            </button>
          </div>
          <input
            className="pin-input"
            aria-label={t('friends.pin')}
            placeholder={t('friends.pinPh')}
            value={pin}
            inputMode="numeric"
            maxLength={4}
            autoFocus={!!pinFor}
            data-testid="room-pin"
            onChange={(e) => (setPin(e.target.value.replace(/\D/g, '')), setNetError(null))}
          />
          <small className="hint" data-testid="pin-hint">
            {t('friends.pinHint')}
          </small>
          {onWatchRoom && (
            <>
              <button
                type="button"
                className="ghost-btn watch-btn"
                data-testid="watch-room"
                onClick={() => {
                  const n = onlineName();
                  const c = code.trim().toUpperCase();
                  if (!n) return;
                  if (!/^[A-Z0-9]{4,8}$/.test(c)) return setNetError('friends.errCode');
                  onWatchRoom(c, n);
                }}
              >
                <Icon name="eye" /> {t('friends.watch')}
              </button>
              <small className="hint">{t('friends.watchHint')}</small>
            </>
          )}
        </form>

        {netError && (
          <small className="hint bad" data-testid="net-error">
            {t(netError)}
          </small>
        )}
      </div>
    </main>
  );
}
