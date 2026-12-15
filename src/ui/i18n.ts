import { useCallback, useSyncExternalStore } from 'react';
import { en } from './i18n/en.ts';
import { ko } from './i18n/ko.ts';

/*
 * A small i18n layer: one flat dictionary per language, `{name}` placeholders,
 * and an optional `_one` variant picked when params.count === 1. The engine
 * and the server never produce player-facing text, only codes; every sentence
 * a player reads is looked up here, on their own client, in their own language.
 */

export type Lang = 'en' | 'ko';
export type MessageKey = keyof typeof en;
export type Params = Record<string, string | number | null | undefined>;

export const LANGS: { id: Lang; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'ko', label: '한국어' },
];

const DICTS: Record<Lang, Record<string, string | undefined>> = { en, ko };
const LANG_KEY = 'tilewise.lang';

function detect(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'en' || saved === 'ko') return saved;
  } catch {
    /* blocked storage */
  }
  const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('lang') : null;
  if (q === 'en' || q === 'ko') return q;
  const nav = typeof navigator !== 'undefined' ? (navigator.languages?.[0] ?? navigator.language ?? '') : '';
  return nav.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

let current: Lang = typeof window === 'undefined' ? 'en' : detect();
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang) {
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    /* blocked storage */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
  for (const l of listeners) l();
}

/** Look a key up in `lang` (English as the fallback), fill in `{params}`. */
export function translate(lang: Lang, key: string, params?: Params): string {
  const dict = DICTS[lang];
  const one = params && params.count === 1 ? `${key}_one` : null;
  let text = (one && (dict[one] ?? en[one as MessageKey])) || dict[key] || (en as Record<string, string>)[key];
  if (text === undefined) return key;
  if (params) text = text.replace(/\{([^{}\s]+)\}/g, (m, name) => (params[name] === undefined || params[name] === null ? m : String(params[name])));
  return text;
}

/** True when a key exists (codes from the server/engine that may be new). */
export function hasKey(key: string): boolean {
  return key in en;
}

export type T = (key: MessageKey, params?: Params) => string;

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** The current language and a translate function bound to it; re-renders when the language changes. */
export function useI18n(): { lang: Lang; t: T; setLang: (l: Lang) => void } {
  const lang = useSyncExternalStore(subscribe, getLang, getLang);
  const t = useCallback<T>((key, params) => translate(lang, key, params), [lang]);
  return { lang, t, setLang };
}

/** True for the default player name in any language ("You", "나"): such a name gets no "(you)" tag and is not used online. */
export function isDefaultName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return n === 'you' || Object.keys(DICTS).some((l) => n === translate(l as Lang, 'common.you').toLowerCase());
}

/** Translate outside React (current language). */
export const tr: T = (key, params) => translate(current, key, params);

if (typeof document !== 'undefined') document.documentElement.lang = current;
