import { type ReactNode, useEffect, useRef, useState } from 'react';
import { REACTIONS, REACTION_EMOJI } from '../net/protocol.ts';
import { Icon } from './Icon.tsx';
import { type MessageKey, useI18n } from './i18n.ts';

/** A small popover anchored to a top-bar button; closes on outside click or Escape. */
export function Popover({ label, title, testid, children, className = '' }: { label: ReactNode; title: string; testid: string; children: (close: () => void) => ReactNode; className?: string }) {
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
      <button className="ghost-btn pop-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={title} data-testid={testid}>
        {label}
      </button>
      {open && (
        <div className="popover" role="menu" data-testid={`${testid}-panel`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** Preset reactions only (no free text): emojis and a few short phrases. */
export function ReactionPicker({ onPick, disabled }: { onPick: (id: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <Popover label={<Icon name="smile" />} title={t('react.title')} testid="react" className="react-wrap">
      {(close) => (
        <div className="react-grid">
          {REACTIONS.map((id) => (
            <button
              key={id}
              className={REACTION_EMOJI.includes(id) ? 'react-emoji' : 'react-phrase'}
              disabled={disabled}
              data-testid={`react-${id}`}
              onClick={() => {
                onPick(id);
                close();
              }}
            >
              {reactionLabel(id, t)}
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}

export function reactionLabel(id: string, t: (k: MessageKey) => string): string {
  return REACTION_EMOJI.includes(id) ? id : t(`react.${id}` as MessageKey);
}
