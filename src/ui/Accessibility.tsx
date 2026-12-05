import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { RuleSet, TileId } from '../engine/index.ts';
import { TEXT_SIZES, TILE_SIZES, setA11y, useA11y, useSystemReducedMotion } from './a11y.ts';
import { setMoreText, useSpoken } from './announce.ts';
import { useFocusTrap } from './focusTrap.ts';
import { type MessageKey, type T, useI18n } from './i18n.ts';
import { Icon } from './Icon.tsx';
import { setKind } from './keyNav.ts';
import { Popover } from './Menu.tsx';

/*
 * The Accessibility section (home screen and in-game menu), the keyboard shortcuts dialog, and the page's polite live
 * region. App renders A11yLayer once, so every screen shares the region and the ? key.
 */

/** A set's accessible name: "Run of 3, valid" / "Group of 2, invalid: fewer than 3 tiles". */
export function setName(tiles: readonly TileId[], rules: RuleSet, t: T): string {
  const k = setKind(tiles, rules);
  const name = t(`set.name.${k.kind}` as MessageKey, { count: tiles.length });
  if (k.valid) return t('set.name.valid', { name });
  const reason = k.code ? t(`set.${k.code}` as MessageKey, k.params) : '';
  return t('set.name.invalid', { name, reason: reason.charAt(0).toLowerCase() + reason.slice(1) });
}

/* ---------------- the settings ---------------- */

export function A11ySettings({ onKeys }: { onKeys?: () => void }) {
  const { t } = useI18n();
  const prefs = useA11y();
  const systemReduces = useSystemReducedMotion();
  const seg = <V extends string>(label: string, testid: string, values: V[], on: V, pick: (v: V) => void, key: (v: V) => MessageKey) => (
    <div className="menu-row">
      <span id={`${testid}-label`}>{label}</span>
      <div className="seg small" role="radiogroup" aria-labelledby={`${testid}-label`} data-testid={testid}>
        {values.map((v) => (
          <button key={v} role="radio" aria-checked={on === v} className={on === v ? 'on' : ''} data-testid={`${testid}-${v}`} onClick={() => pick(v)}>
            {t(key(v))}
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <div className="a11y-settings" data-testid="a11y-settings">
      <label className="menu-row check-row">
        <input type="checkbox" checked={prefs.shapes} onChange={(e) => setA11y({ shapes: e.target.checked })} data-testid="a11y-shapes" aria-describedby="a11y-shapes-hint" />
        {t('a11y.shapes')}
      </label>
      <small className="a11y-note" id="a11y-shapes-hint">
        {t('a11y.shapesHint')}
      </small>
      {seg(t('a11y.text'), 'a11y-text', TEXT_SIZES, prefs.text, (text) => setA11y({ text }), (v) => `a11y.text.${v}` as MessageKey)}
      {seg(t('a11y.tiles'), 'a11y-tiles', TILE_SIZES, prefs.tiles, (tiles) => setA11y({ tiles }), (v) => `a11y.tiles.${v}` as MessageKey)}
      <label className="menu-row check-row">
        <input
          type="checkbox"
          checked={prefs.motion === 'reduce'}
          onChange={(e) => setA11y({ motion: e.target.checked ? 'reduce' : 'system' })}
          data-testid="a11y-motion"
          aria-describedby="a11y-motion-hint"
        />
        {t('a11y.motion')}
      </label>
      <small className="a11y-note" id="a11y-motion-hint">
        {systemReduces ? t('a11y.motionSystem') : t('a11y.motionHint')}
      </small>
      <button
        className="ghost-btn a11y-keys"
        data-testid="a11y-keys"
        onClick={() => {
          onKeys?.();
          openKeyboardHelp();
        }}
      >
        <Icon name="keyboard" /> {t('a11y.keys')}
      </button>
    </div>
  );
}

/** Home screen: an Accessibility button beside the language, sound and theme controls. */
export function A11yMenu() {
  const { t } = useI18n();
  return (
    <Popover
      // Icon only, so the home controls keep one line; its title is its name for screen readers.
      label={<Icon name="access" />}
      title={t('a11y.label')}
      testid="a11y"
      className="a11y-wrap"
    >
      {(close) => <A11ySettings onKeys={close} />}
    </Popover>
  );
}

/** The in-game menu's section: one row that opens the settings (so the menu still fits a phone). */
export function A11ySection({ close }: { close: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="menu-theme menu-a11y">
      <button className="ghost-btn a11y-toggle" aria-expanded={open} aria-controls="menu-a11y-settings" onClick={() => setOpen((o) => !o)} data-testid="menu-a11y">
        <span>
          <Icon name="access" /> {t('a11y.label')}
        </span>
        <span className="chev">
          <Icon name="next" />
        </span>
      </button>
      {open && (
        <div id="menu-a11y-settings">
          <A11ySettings onKeys={close} />
        </div>
      )}
    </div>
  );
}

/* ---------------- keyboard shortcuts dialog ---------------- */

let helpOpen = false;
const helpListeners = new Set<() => void>();
const setHelp = (on: boolean) => {
  helpOpen = on;
  for (const l of helpListeners) l();
};
export const openKeyboardHelp = () => setHelp(true);
const useHelpOpen = () =>
  useSyncExternalStore(
    (cb) => {
      helpListeners.add(cb);
      return () => helpListeners.delete(cb);
    },
    () => helpOpen,
    () => helpOpen,
  );

const Keys = ({ keys }: { keys: string[] }) => (
  <>
    {keys.map((k) => (
      <kbd key={k}>{k}</kbd>
    ))}
  </>
);

function KeyboardHelp({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, { initial: 'self' });
  const row = (keys: string[], text: MessageKey): ReactNode => (
    <div key={text} style={{ display: 'contents' }}>
      <dt>
        <Keys keys={keys} />
      </dt>
      <dd>{t(text)}</dd>
    </div>
  );
  return (
    <div
      className="overlay"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        e.nativeEvent.stopImmediatePropagation();
        onClose();
      }}
    >
      <div className="keys-dialog" role="dialog" aria-modal="true" aria-labelledby="keys-title" aria-describedby="keys-sub" tabIndex={-1} ref={ref} data-testid="keys-dialog">
        <h2 id="keys-title">{t('keys.title')}</h2>
        <p className="sub" id="keys-sub">
          {t('keys.sub')}
        </p>
        <h3>{t('keys.moving')}</h3>
        <dl className="keys-list">
          {row(['Tab', 'Shift+Tab'], 'keys.tab')}
          {row([t('keys.k.arrows')], 'keys.arrows')}
          {row(['Home', 'End'], 'keys.homeEnd')}
        </dl>
        <h3>{t('keys.tiles')}</h3>
        <dl className="keys-list">
          {row(['Space'], 'keys.space')}
          {row([t('keys.k.shiftArrows')], 'keys.shiftArrows')}
          {row(['Enter'], 'keys.enter')}
          {row(['Shift+Enter'], 'keys.shiftEnter')}
          {row(['N'], 'keys.new')}
          {row(['Backspace', 'Delete'], 'keys.back')}
          {row(['M'], 'keys.pick')}
          {row(['Esc'], 'keys.escape')}
        </dl>
        <h3>{t('keys.turn')}</h3>
        <dl className="keys-list">
          {row(['Ctrl+Z', 'Cmd+Z'], 'keys.undo')}
          {row(['Tab', 'Enter'], 'keys.buttons')}
          {row(['?'], 'keys.help')}
        </dl>
        <div className="keys-actions">
          <button className="primary" onClick={onClose} data-testid="keys-close">
            {t('keys.close')}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- one layer for every screen ---------------- */

/** The live region, the shortcuts dialog and the ? key. */
export function A11yLayer() {
  const { t } = useI18n();
  const open = useHelpOpen();
  const spoken = useSpoken();
  setMoreText((count) => t('say.more', { count }));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      setHelp(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      {/* Alternating a trailing space makes a repeated message count as new. */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="live-region" data-n={spoken.n}>
        {spoken.text}
        {spoken.n % 2 ? ' ' : ''}
      </div>
      {open && <KeyboardHelp onClose={() => setHelp(false)} />}
    </>
  );
}
