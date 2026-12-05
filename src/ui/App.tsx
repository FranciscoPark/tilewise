import { useState } from 'react';
import { DEFAULT_BOT_LEVEL, STANDARD_RULES, isBotLevel } from '../engine/index.ts';
import { savedLevel, savedName, seatToken } from '../net/storage.ts';
import { A11yLayer } from './Accessibility.tsx';
import { isDefaultName, tr } from './i18n.ts';
import { Game } from './Game.tsx';
import { Friends } from './Friends.tsx';
import { Home } from './Home.tsx';
import { Online, type OnlineIntent } from './Online.tsx';
import { Setup, type Settings } from './Setup.tsx';
import { Tutorial } from './Tutorial.tsx';

function initialSettings(): Settings {
  const q = new URLSearchParams(location.search);
  const players = Number(q.get('players'));
  const level = q.get('level');
  return {
    name: savedName.load() ?? tr('common.you'),
    players: players >= 2 && players <= 6 ? players : STANDARD_RULES.defaultPlayers,
    timeLimit: Number(q.get('timer') ?? 0) || 0,
    clock: q.get('bank') ? { bankSec: Number(q.get('bank')), incrementSec: Number(q.get('inc') ?? 0) } : null,
    speed: (q.get('speed') as Settings['speed']) ?? 'normal',
    level: isBotLevel(level) ? level : (savedLevel.load() ?? DEFAULT_BOT_LEVEL),
    deal16: q.get('deal16') === '1',
    seed: q.get('seed') ?? undefined,
  };
}

const roomParam = () => new URLSearchParams(location.search).get('room')?.trim().toUpperCase() || '';

/** `pinFor`: the room turned the player away because its game has started; the join form asks for the seat PIN. */
type Screen = { kind: 'home' } | { kind: 'solo' } | { kind: 'friends'; pinFor?: string } | { kind: 'game' } | { kind: 'online'; intent: OnlineIntent } | { kind: 'tutorial' };

/**
 * A /?room=CODE link from a browser that already holds that room's seat token rejoins straight away;
 * any other invite link opens the friends screen with the code filled in.
 */
function initialScreen(): Screen {
  const code = roomParam();
  if (code && seatToken.load(code)) return { kind: 'online', intent: { kind: 'join', code, name: savedName.load() ?? 'Player' } };
  if (code) return { kind: 'friends' };
  return { kind: 'home' };
}

/** Drop ?room=CODE so a later refresh does not reopen an invite the player walked away from. */
const clearRoomParam = () => {
  if (!roomParam()) return;
  const q = new URLSearchParams(location.search);
  q.delete('room');
  const rest = q.toString();
  history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}`);
};

export function App() {
  return (
    <>
      <Screens />
      <A11yLayer />
    </>
  );
}

function Screens() {
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [gameKey, setGameKey] = useState(0);
  const home = () => {
    clearRoomParam();
    setScreen({ kind: 'home' });
  };
  const rememberName = (name: string) => {
    savedName.save(name);
    setSettings((s) => ({ ...s, name }));
  };

  switch (screen.kind) {
    case 'home':
      return <Home onSolo={() => setScreen({ kind: 'solo' })} onFriends={() => setScreen({ kind: 'friends' })} onTutorial={() => setScreen({ kind: 'tutorial' })} />;
    case 'solo':
      return (
        <Setup
          initial={settings}
          onBack={home}
          onStart={(s) => {
            const name = s.name.trim() || tr('common.you');
            if (s.name.trim()) savedName.save(name);
            savedLevel.save(s.level);
            setSettings({ ...s, name });
            setGameKey((k) => k + 1);
            setScreen({ kind: 'game' });
          }}
        />
      );
    case 'friends': {
      const goOnline = (intent: OnlineIntent) => {
        rememberName(intent.name);
        setGameKey((k) => k + 1);
        setScreen({ kind: 'online', intent });
      };
      return (
        <Friends
          initialName={isDefaultName(settings.name) ? '' : settings.name}
          initialCode={roomParam()}
          pinFor={screen.pinFor}
          onBack={home}
          onCreateRoom={(name) => goOnline({ kind: 'create', name })}
          onJoinRoom={(code, name, pin) => goOnline({ kind: 'join', code, name, pin })}
          onWatchRoom={(code, name) => goOnline({ kind: 'join', code, name, watch: true })}
        />
      );
    }
    case 'online':
      return (
        <Online
          key={gameKey}
          intent={screen.intent}
          onExit={home}
          onNeedPin={(code) => {
            history.replaceState(null, '', `/?room=${code}`);
            setScreen({ kind: 'friends', pinFor: code });
          }}
          onWatch={(code, name) => {
            setGameKey((k) => k + 1);
            setScreen({ kind: 'online', intent: { kind: 'join', code, name, watch: true } });
          }}
        />
      );
    case 'game':
      return <Game key={gameKey} settings={settings} onQuit={home} />;
    case 'tutorial':
      return <Tutorial name={settings.name} onExit={home} onPlay={() => setScreen({ kind: 'solo' })} />;
  }
}
