import type { ReactNode } from 'react';
import type { MessageKey, Params, T } from './i18n.ts';

/*
 * Player names are typed by players, in any script. Every rendered name sits in
 * its own <bdi>, so a right-to-left name (or a stray direction mark from an
 * older server) never reorders the sentence around it.
 */

const MARK = '\u0001';

/** A translated sentence with its {name} isolated (the rest of the sentence stays plain text). */
export function nameText(t: T, key: MessageKey, params: Params & { name: string }, className?: string): ReactNode {
  const text = t(key, { ...params, name: MARK });
  // A sentence without the name ("You drew a tile") stays as it is.
  if (!text.includes(MARK)) return text;
  const [before, after = ''] = text.split(MARK);
  return (
    <>
      {before}
      <bdi className={className}>{params.name}</bdi>
      {after}
    </>
  );
}

/** The letter on a name's avatar: its first visible character (letter, digit or symbol such as an emoji), never a mark or a space. */
export function initial(name: string): string {
  return [...name].find((ch) => /[\p{L}\p{N}\p{S}]/u.test(ch))?.toUpperCase() ?? '?';
}

/** A name inside text that cannot hold markup (a tooltip): wrapped in first-strong isolate marks, the plain-text <bdi>. */
export const isolate = (name: string) => `\u2068${name}\u2069`;
