import { useCallback, useState } from 'react';

/** A boolean preference remembered in localStorage (falls back to memory when storage is blocked). */
export function usePref(key: string, initial: boolean): [boolean, (on: boolean) => void] {
  const [value, setValue] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? initial : v === '1';
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (on: boolean) => {
      setValue(on);
      try {
        localStorage.setItem(key, on ? '1' : '0');
      } catch {
        /* blocked storage */
      }
    },
    [key],
  );
  return [value, set];
}

/** Auto: compact the table at the end of your turns and size tiles so the whole table is visible. */
export const AUTO_FIT_KEY = 'tilewise.autoFit';
/** Hide other players' reactions on this device. */
export const MUTE_KEY = 'tilewise.muteReactions';
