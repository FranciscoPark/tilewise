/*
 * The theme a visitor gets before choosing one: picked at random from DEFAULT_THEMES, once per browser tab session.
 *
 * THEME_SEASON names the season these defaults belong to. While it is set, a theme picked before this season is set
 * aside (kept in storage, not used) and the visitor gets the seasonal default like a new visitor, until they pick a
 * theme again during the season; that pick is saved with the season id and used from then on. So every browser sees
 * the season's themes at most once per season, and never after choosing again.
 *
 * After the season, set these two lines back to:
 *   export const DEFAULT_THEMES = ['classic'] as const;
 *   export const THEME_SEASON: string | null = null;
 * Every saved pick then counts again: a browser that chose during the season keeps that choice, one that did not gets
 * its pre-season pick back. For a later season, use a new id (for example '2027-xmas') so it is shown once again.
 *
 * The first-paint script in index.html reads both too (vite.config.ts writes them in), so this is the only place to
 * change. Every id in DEFAULT_THEMES must be one of THEMES in theme.ts (a unit test checks).
 */
export const DEFAULT_THEMES = ['snow', 'holly'] as const;
export const THEME_SEASON: string | null = '2026-xmas';
