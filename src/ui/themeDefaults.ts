/*
 * The theme a visitor gets before choosing one: picked at random from this list, once per browser tab session.
 * Seasonal: First Snow and Holly for Christmas. After the season, set it back to ['classic'].
 * The first-paint script in index.html reads this list too (vite.config.ts writes it in), so this is the only place to
 * change. Every id here must be one of THEMES in theme.ts (a unit test checks).
 */
export const DEFAULT_THEMES = ['snow', 'holly'] as const;
