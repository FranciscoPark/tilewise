import { useState } from 'react';
import { BOT_LEVELS, type BotLevel, STANDARD_RULES, deal16Rules, handSizeFor, tileSetSize, tileSetSpec } from '../engine/index.ts';
import { BackButton } from './Home.tsx';
import { type MessageKey, useI18n } from './i18n.ts';

export interface ClockSetting {
  bankSec: number;
  incrementSec: number;
}

export interface Settings {
  name: string;
  players: number;
  /** Per-turn limit in seconds (0 = off); ignored when `clock` is set. */
  timeLimit: number;
  /** Chess clock: a time bank per player plus an increment per turn. */
  clock: ClockSetting | null;
  speed: 'relaxed' | 'normal' | 'fast';
  level: BotLevel;
  /** Deal 16 tiles at 5-6 players. */
  deal16: boolean;
  seed?: string;
}

/** Name and one-line description of each computer level (solo setup, online lobby). */
export const LEVEL_KEY: Record<BotLevel, MessageKey> = { beginner: 'level.beginner', easy: 'level.easy', normal: 'level.normal', hard: 'level.hard' };
export const LEVEL_HINT_KEY: Record<BotLevel, MessageKey> = { beginner: 'level.beginnerHint', easy: 'level.easyHint', normal: 'level.normalHint', hard: 'level.hardHint' };

/**
 * Pause multiplier for computer moves: the speed setting scales the human-like
 * think time (about 1-3 s at Normal, see thinkTimeMs).
 */
export const SPEED_THINK: Record<Settings['speed'], number> = { relaxed: 1.4, normal: 1, fast: 0.12 };

/** The rule set for these settings. */
export const rulesFor = (s: Pick<Settings, 'deal16'>) => (s.deal16 ? deal16Rules(STANDARD_RULES) : STANDARD_RULES);

/** Turn timer select: per-turn limits, then chess clock presets. Value "bank" = chess clock. */
export function TimerFields({ timer, clock, onChange, disabled, testid = 'timer' }: { timer: number; clock: ClockSetting | null; onChange: (timer: number, clock: ClockSetting | null) => void; disabled?: boolean; testid?: string }) {
  const { t } = useI18n();
  const rules = STANDARD_RULES;
  return (
    <>
      <label className="field">
        <span>{t('setup.timer')}</span>
        <select
          disabled={disabled}
          value={clock ? 'bank' : String(timer)}
          data-testid={testid}
          onChange={(e) => (e.target.value === 'bank' ? onChange(0, clock ?? { bankSec: 300, incrementSec: 5 }) : onChange(Number(e.target.value), null))}
        >
          {rules.turnTimeOptions.map((x) => (
            <option key={x} value={x}>
              {x === 0 ? t('setup.off') : t('setup.perTurn', { s: x })}
            </option>
          ))}
          <option value="bank">{t('setup.chessClock')}</option>
        </select>
      </label>
      {clock && (
        <>
          <label className="field">
            <span>{t('setup.bank')}</span>
            <select disabled={disabled} value={clock.bankSec} data-testid={`${testid}-bank`} onChange={(e) => onChange(0, { ...clock, bankSec: Number(e.target.value) })}>
              {rules.clockBankOptions.map((x) => (
                <option key={x} value={x}>
                  {t('setup.minutes', { m: x / 60 })}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('setup.increment')}</span>
            <select disabled={disabled} value={clock.incrementSec} data-testid={`${testid}-inc`} onChange={(e) => onChange(0, { ...clock, incrementSec: Number(e.target.value) })}>
              {rules.clockIncrementOptions.map((x) => (
                <option key={x} value={x}>
                  {x === 0 ? t('setup.none') : t('setup.plusSec', { s: x })}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
    </>
  );
}

export function Setup({ initial, onStart, onBack }: { initial: Settings; onStart: (s: Settings) => void; onBack: () => void }) {
  const { t } = useI18n();
  const [s, setS] = useState<Settings>(initial);
  const rules = rulesFor(s);
  const spec = tileSetSpec(rules, s.players);
  const counts = Array.from({ length: rules.maxPlayers - rules.minPlayers + 1 }, (_, i) => rules.minPlayers + i);

  return (
    <main className="setup" data-testid="solo-setup">
      <div className="setup-card">
        <div className="screen-head">
          <BackButton onBack={onBack} />
          <h1 className="small-title">{t('home.solo')}</h1>
        </div>

        <label className="field">
          <span>{t('setup.name')}</span>
          <input value={s.name} maxLength={16} data-testid="name" onChange={(e) => setS({ ...s, name: e.target.value })} />
        </label>

        <fieldset className="field">
          <legend>{t('setup.players')}</legend>
          <div className="seg" role="radiogroup">
            {counts.map((n) => (
              <button key={n} role="radio" aria-checked={s.players === n} data-testid={`count-${n}`} className={s.players === n ? 'on' : ''} onClick={() => setS({ ...s, players: n })}>
                {n}
              </button>
            ))}
          </div>
          <small className="hint" data-testid="setup-summary">
            {t('setup.summary', { count: s.players - 1, opponents: s.players - 1, tiles: tileSetSize(rules, s.players), copies: spec.copies, jokers: spec.jokers, hand: handSizeFor(rules, s.players) })}
          </small>
          {s.players >= 5 && (
            <label className="check-row deal-row">
              <input type="checkbox" checked={s.deal16} data-testid="deal16" onChange={(e) => setS({ ...s, deal16: e.target.checked })} />
              {t('setup.deal16')}
            </label>
          )}
        </fieldset>

        <fieldset className="field">
          <legend>{t('setup.level')}</legend>
          <div className="level-list" role="radiogroup" data-testid="level-list">
            {BOT_LEVELS.map((l) => (
              <button key={l} role="radio" aria-checked={s.level === l} data-testid={`level-${l}`} className={s.level === l ? 'on' : ''} onClick={() => setS({ ...s, level: l })}>
                <b>{t(LEVEL_KEY[l])}</b>
                <small>{t(LEVEL_HINT_KEY[l])}</small>
              </button>
            ))}
          </div>
        </fieldset>

        <div className="field-row">
          <TimerFields timer={s.timeLimit} clock={s.clock} onChange={(timeLimit, clock) => setS({ ...s, timeLimit, clock })} />
          <label className="field">
            <span>{t('setup.speed')}</span>
            <select value={s.speed} onChange={(e) => setS({ ...s, speed: e.target.value as Settings['speed'] })}>
              <option value="relaxed">{t('setup.relaxed')}</option>
              <option value="normal">{t('setup.normal')}</option>
              <option value="fast">{t('setup.fast')}</option>
            </select>
          </label>
        </div>

        <button className="primary big" data-testid="start" onClick={() => onStart({ ...s, name: s.name.trim() || t('common.you') })}>
          {t('setup.deal')}
        </button>

        <details className="rules">
          <summary>{t('rules.title')}</summary>
          <ul>
            <li>{t('rules.sets')}</li>
            <li>{t('rules.meld', { points: rules.initialMeldPoints })}</li>
            <li>{t('rules.rework')}</li>
            <li>{t('rules.joker')}</li>
            <li>{t('rules.draw', { penalty: rules.jokerPenalty })}</li>
            <li>{t('rules.controls')}</li>
          </ul>
        </details>
      </div>
    </main>
  );
}
