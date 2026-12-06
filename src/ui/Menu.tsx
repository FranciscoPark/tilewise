import { type ReactNode, useEffect, useRef, useState } from 'react';
import { REACTIONS, isReaction } from '../net/protocol.ts';
import { useFocusTrap } from './focusTrap.ts';
import { Icon } from './Icon.tsx';
import { type MessageKey, useI18n } from './i18n.ts';

/**
 * A small popover anchored to a top-bar button; closes on outside click or Escape. While open, Tab stays inside it;
 * closing gives focus back to its button.
 */
export function Popover({
  label,
  title,
  testid,
  children,
  className = '',
  disabled,
  role = 'dialog',
}: {
  label: ReactNode;
  title: string;
  testid: string;
  children: (close: () => void) => ReactNode;
  className?: string;
  disabled?: boolean;
  /** 'menu' for a list of actions (reactions); a panel of settings is a non-modal dialog. */
  role?: 'menu' | 'dialog';
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div className={`popover-wrap ${className}`} ref={ref}>
      <button className="ghost-btn pop-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup={role} title={title} data-testid={testid} disabled={disabled}>
        {label}
      </button>
      {open && !disabled && (
        <PopoverPanel role={role} label={title} testid={testid}>
          {children(() => setOpen(false))}
        </PopoverPanel>
      )}
    </div>
  );
}

function PopoverPanel({ role, label, testid, children }: { role: 'menu' | 'dialog'; label: string; testid: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  return (
    <div className="popover" role={role} aria-label={label} data-testid={`${testid}-panel`} ref={ref}>
      {children}
    </div>
  );
}

/** Emotes only (a fixed set, no free text): an icon and a short label each. Arrow keys move between them. */
export function ReactionPicker({ onPick, disabled }: { onPick: (id: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <Popover label={<Icon name="smile" />} title={disabled ? t('react.off') : t('react.title')} testid="react" className="react-wrap" disabled={disabled} role="menu">
      {(close) => <ReactionGrid onPick={onPick} close={close} />}
    </Popover>
  );
}

function ReactionGrid({ onPick, close }: { onPick: (id: string) => void; close: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const items = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
  /** Back to the smiley button, so the keyboard keeps its place. */
  const done = () => {
    const opener = ref.current?.closest('.popover-wrap')?.querySelector<HTMLButtonElement>('.pop-btn');
    close();
    opener?.focus();
  };
  useEffect(() => items()[0]?.focus(), []);
  return (
    <div
      className="react-grid"
      ref={ref}
      aria-label={t('react.title')}
      onKeyDown={(e) => {
        const list = items();
        const i = list.indexOf(document.activeElement as HTMLButtonElement);
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (e.key === 'Escape') return done();
        if (!step || i < 0) return;
        e.preventDefault();
        list[(i + step + list.length) % list.length].focus();
      }}
    >
      {REACTIONS.map((id) => (
        <button
          key={id}
          role="menuitem"
          className="react-item"
          data-testid={`react-${id}`}
          onClick={() => {
            onPick(id);
            done();
          }}
        >
          <Icon name={id} />
          <span>{t(`react.${id}`)}</span>
        </button>
      ))}
    </div>
  );
}

export function reactionLabel(id: string, t: (k: MessageKey) => string): string {
  return isReaction(id) ? t(`react.${id}`) : '';
}

/** The emote's icon, or nothing for an id this client does not know. */
export function ReactionIcon({ id }: { id: string }) {
  return isReaction(id) ? <Icon name={id} /> : null;
}
