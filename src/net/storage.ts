/** localStorage helpers that never throw (private windows, blocked storage). */

import type { BotLevel } from '../engine/game.ts';
import { isBotLevel, migrateLegacyLevel } from '../engine/levels.ts';

const seatKey = (code: string) => `tilewise.seat.${code.toUpperCase()}`;

function get(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function set(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

/** Per-room seat token: lets the same browser rejoin the same seat after a refresh or a dropped connection. */
export const seatToken = {
  load: (code: string) => get(seatKey(code)),
  save: (code: string, token: string) => set(seatKey(code), token),
  clear: (code: string) => set(seatKey(code), null),
};

export const savedName = {
  load: () => get('tilewise.name'),
  save: (name: string) => set('tilewise.name', name),
};

/** WebSocket URL on the page's own origin: ws:// on http, wss:// behind an HTTPS tunnel. */
export function socketUrl(loc: Location = location): string {
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws`;
}

export function roomLink(code: string, loc: Location = location): string {
  return `${loc.origin}/?room=${code}`;
}

/** Per-room, per-seat rack arrangement (slot positions only; the server owns which tiles are held). */
const rackKey = (code: string, seat: number) => `tilewise.rack.${code.toUpperCase()}.${seat}`;
export const rackArrangement = {
  key: rackKey,
  load: (key: string) => get(key),
  save: (key: string, value: string) => set(key, value),
};

/**
 * The solo computer level, saved as "v2:<level>". An unversioned value comes
 * from before the four levels, when 'easy' was the original bot: it is read as
 * 'normal' (migrateLegacyLevel) and saved back in the v2 format, once.
 */
const LEVEL_KEY = 'tilewise.botLevel';
export const LEVEL_FORMAT = 'v2';
export const savedLevel = {
  load(): BotLevel | null {
    const raw = get(LEVEL_KEY);
    if (raw === null) return null;
    const m = /^v2:(\w+)$/.exec(raw);
    if (m) return isBotLevel(m[1]) ? m[1] : null;
    if (raw !== 'easy' && raw !== 'hard') return null;
    const level = migrateLegacyLevel(raw);
    set(LEVEL_KEY, `${LEVEL_FORMAT}:${level}`);
    return level;
  },
  save: (level: BotLevel) => set(LEVEL_KEY, `${LEVEL_FORMAT}:${level}`),
};
