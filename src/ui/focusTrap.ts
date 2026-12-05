import { type RefObject, useEffect, useRef } from 'react';

/*
 * Keyboard focus for popovers and dialogs: on open, focus moves inside (unless it already is); Tab and Shift+Tab
 * cycle within; on close, focus goes back to where it was (the opener), if that is still on the page and focusable.
 */

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** The visible, enabled controls inside `root`, in tab order. */
export function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => e.getClientRects().length > 0 && !e.closest('[hidden], [inert]'));
}

/**
 * While mounted, keep Tab inside `ref` and give focus back on unmount. `initial`: 'first' focuses the first control,
 * 'self' the container itself (a dialog whose title should be read first; it needs tabIndex -1).
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, { initial = 'first' }: { initial?: 'first' | 'self' } = {}) {
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    if (!root.contains(document.activeElement)) (initial === 'self' ? root : (focusables(root)[0] ?? root)).focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const list = focusables(root);
      if (list.length === 0) return e.preventDefault();
      const i = list.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? list[list.length - 1] : list[i - 1]) : i < 0 || i === list.length - 1 ? list[0] : list[i + 1];
      e.preventDefault();
      next.focus();
    };
    root.addEventListener('keydown', onKey);
    return () => {
      root.removeEventListener('keydown', onKey);
      // Only when focus was inside (a click elsewhere that closed it keeps its own focus).
      const inside = !document.activeElement || document.activeElement === document.body || root.contains(document.activeElement);
      const back = opener.current;
      if (inside && back?.isConnected && !(back as HTMLButtonElement).disabled) back.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
