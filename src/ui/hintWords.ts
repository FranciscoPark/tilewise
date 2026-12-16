import { type HintStep, type RuleSet, type StepPlanPlay, type TileId, analyzeSet, tileInfo } from '../engine/index.ts';
import type { Lang, MessageKey, Params, T } from './i18n.ts';

/*
 * Hint steps in words. The engine says which tiles go where; this turns that
 * into sentences a person would say ("Split the teal 3-4-5-6-7 run after the 5:
 * move the teal 6-7 to an empty spot"), in the player's language. Tiles are
 * named by colour and number, sets by what they are ("the three 9s"), never by
 * position or id.
 */

/* ---------------- Korean particles ---------------- */

/** Whether the Korean reading of a number ends in a consonant: 1 일, 2 이, 3 삼, 4 사, 5 오, 6 육, 7 칠, 8 팔, 9 구, 10 십. */
const DIGIT_BATCHIM = [true, true, false, true, false, false, true, true, true, false];

/** Does the last syllable of `word` end in a consonant (batchim)? `rieul`: that consonant is ㄹ. Null when unknown (Latin, symbols). */
export function batchim(word: string): { has: boolean; rieul: boolean } | null {
  const w = word.trim();
  const ch = w.slice(-1);
  if (/[0-9]/.test(ch)) {
    // 10, 20, ... end in 십; 1, 7, 8 end in ㄹ (일, 칠, 팔).
    const d = Number(ch);
    if (d === 0) return { has: true, rieul: false };
    return { has: DIGIT_BATCHIM[d], rieul: d === 1 || d === 7 || d === 8 };
  }
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const final = (code - 0xac00) % 28;
    return { has: final !== 0, rieul: final === 8 };
  }
  return null;
}

/** The particle that fits after `word`: 을/를, 이/가, 은/는, 과/와, 으로/로, and the ending 이에요/예요. */
export function josa(word: string, pair: '을' | '이' | '은' | '과' | '으로' | '이에요'): string {
  const b = batchim(word);
  const has = b?.has ?? false;
  switch (pair) {
    case '을':
      return has ? '을' : '를';
    case '이':
      return has ? '이' : '가';
    case '은':
      return has ? '은' : '는';
    case '과':
      return has ? '과' : '와';
    case '으로':
      return has && !b!.rieul ? '으로' : '로';
    case '이에요':
      return has ? '이에요' : '예요';
  }
}

/**
 * Every name parameter also comes with its Korean particles attached
 * (`{tiles_을}`, `{set_이}`...), so Korean sentences read naturally whatever
 * tile ends the name. English ignores them.
 */
export function withParticles(params: Record<string, string | number>): Params {
  const out: Params = { ...params };
  for (const [k, v] of Object.entries(params)) {
    if (typeof v !== 'string') continue;
    for (const p of ['을', '이', '은', '과', '으로', '이에요'] as const) out[`${k}_${p}`] = v + josa(v, p);
  }
  return out;
}

/* ---------------- naming tiles and sets ---------------- */

const colorName = (color: string, n: string, t: T) => t(`tile.${color}` as MessageKey, { n });

/** "teal 7", "Joker". */
export function tileName(id: TileId, t: T): string {
  const info = tileInfo(id);
  return info.joker ? t('tile.joker') : colorName(info.color, String(info.number), t);
}

function listOf(items: string[], lang: Lang): string {
  if (items.length <= 1) return items[0] ?? '';
  try {
    return new Intl.ListFormat(lang, { type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

/** Tiles of one colour as "teal 6-7" (a joker in its place as "joker"), or null when they are not one colour. */
function sameColor(tiles: readonly TileId[], t: T, rules: RuleSet): string | null {
  const real = tiles.map(tileInfo).filter((x) => !x.joker);
  if (real.length === 0) return null;
  const first = real[0];
  if (first.joker || real.some((x) => x.joker || x.color !== first.color)) return null;
  const nums = real.map((x) => (x.joker ? 0 : x.number));
  if (new Set(nums).size !== nums.length) return null;
  const a = analyzeSet(tiles, rules);
  const joker = t('tile.joker').toLowerCase();
  const seq =
    a.valid && a.kind === 'run' && a.ordered
      ? a.ordered.map((id) => (tileInfo(id).joker ? joker : String((tileInfo(id) as { number: number }).number)))
      : [...nums.sort((x, y) => x - y).map(String), ...tiles.filter((x) => tileInfo(x).joker).map(() => joker)];
  return colorName(first.color, seq.join('-'), t);
}

/** Some tiles, as a person would say them: "teal 7", "teal 6-7", "teal 9, coral 9 and the joker". */
export function tilesName(tiles: readonly TileId[], t: T, rules: RuleSet, lang: Lang): string {
  if (tiles.length === 1) return tileName(tiles[0], t);
  return sameColor(tiles, t, rules) ?? listOf(tiles.map((x) => tileName(x, t)), lang);
}

/** A set on the table: "the teal 4-5-6 run", "the three 9s", or its tiles while it is not a set yet. */
export function setName(set: readonly TileId[], t: T, rules: RuleSet, lang: Lang): string {
  const a = analyzeSet(set, rules);
  if (a.valid && a.kind === 'run') return t('hint.set.run', { tiles: sameColor(set, t, rules) ?? tilesName(set, t, rules, lang) });
  if (a.valid && a.kind === 'group') return t(set.length >= 4 ? 'hint.set.four' : 'hint.set.three', { n: a.values![0] });
  return t('hint.set.loose', { tiles: tilesName(set, t, rules, lang) });
}

/* ---------------- steps ---------------- */

/** Short name of the idea behind a step ("Split a run"), or null when there is none to name (rack tiles added to a set still being built). */
export function techniqueName(step: HintStep, t: T, rules: RuleSet): string | null {
  switch (step.technique) {
    case 'add':
      return null;
    case 'extend': {
      const dest = step.to.kind === 'set' ? analyzeSet(step.result, rules) : null;
      return t(dest?.kind === 'group' ? 'hint.tech.addGroup' : 'hint.tech.extend');
    }
    case 'borrow': {
      const src = step.from.kind === 'set' ? analyzeSet(step.from.set, rules) : null;
      return t(src?.kind === 'group' ? 'hint.tech.borrowGroup' : 'hint.tech.borrowRun');
    }
    default:
      return t(`hint.tech.${step.technique}` as MessageKey);
  }
}

/** Where a split cuts the source run: after the last tile that stays in front, before the first that stays behind, or out of the middle. */
function splitPoint(step: HintStep, rules: RuleSet): { where: 'after' | 'before' | 'middle'; n: number } {
  const from = step.from.kind === 'set' ? step.from.set : [];
  const a = analyzeSet(from, rules);
  const order = a.ordered ?? from;
  const values = a.values ?? order.map((id) => (tileInfo(id).joker ? 0 : (tileInfo(id) as { number: number }).number));
  const moved = new Set(step.tiles);
  const idx = order.map((id, i) => (moved.has(id) ? i : -1)).filter((i) => i >= 0);
  const lo = Math.min(...idx);
  const hi = Math.max(...idx);
  if (hi === order.length - 1 && lo > 0) return { where: 'after', n: values[lo - 1] };
  if (lo === 0 && hi < order.length - 1) return { where: 'before', n: values[hi + 1] };
  return { where: 'middle', n: 0 };
}

/** One step as a sentence (what to pick up, where to put it), and a second line on what it makes. */
export function stepText(step: HintStep, t: T, rules: RuleSet, lang: Lang): { text: string; result: string | null; leaves: string | null } {
  const tiles = tilesName(step.tiles, t, rules, lang);
  const from = step.from.kind === 'set' ? setName(step.from.set, t, rules, lang) : '';
  const to = step.to.kind === 'set' ? setName(step.to.set, t, rules, lang) : '';
  const dest = step.to.kind === 'new' ? 'new' : 'set';
  const count = step.tiles.length;
  const p = (extra: Record<string, string | number> = {}) => withParticles({ tiles, from, to, set: to, count, ...extra });
  let text: string;
  switch (step.technique) {
    case 'new-set':
    case 'extend':
    case 'fill-gap':
    case 'replace-joker':
      text = t(`hint.step.${step.technique}` as MessageKey, p());
      break;
    case 'add':
      text = t('hint.step.extend', p());
      break;
    case 'free-joker':
      text = t(`hint.step.free-joker.${dest}` as MessageKey, p());
      break;
    case 'split': {
      const cut = splitPoint(step, rules);
      text = t(`hint.step.split.${cut.where}.${dest}` as MessageKey, p({ n: cut.n }));
      break;
    }
    case 'borrow': {
      const rest = step.rest.length === 1 ? setName(step.rest[0], t, rules, lang) : from;
      text = t(`hint.step.borrow.${dest}` as MessageKey, p({ rest }));
      break;
    }
    case 'back-to-rack':
      text = t('hint.step.back-to-rack', p());
      break;
    default:
      if (step.from.kind === 'rack') text = t(dest === 'new' ? 'hint.step.new-set' : 'hint.step.extend', p());
      // A whole loose piece (what is left of a split set) joins another: no "from" to name.
      else if (step.from.set.length === step.tiles.length) text = t(`hint.step.join.${dest}` as MessageKey, p());
      else text = t(`hint.step.move.${dest}` as MessageKey, p());
  }
  // After a split, say what stays behind (the two runs it leaves).
  const leaves = step.technique === 'split' && step.rest.length ? t('hint.leaves', { rest: listOf(step.rest.map((r) => setName(r, t, rules, lang)), lang) }) : null;
  if (step.to.kind === 'rack') return { text, result: null, leaves };
  const made = analyzeSet(step.result, rules).valid;
  const result = made ? t('hint.makes', withParticles({ result: setName(step.result, t, rules, lang) })) : t('hint.partial', withParticles({ result: setName(step.result, t, rules, lang) }));
  return { text, result, leaves };
}

/** The last line: what the table has when every step is done, and the opening-meld points before the meld. */
export function finalText(plan: StepPlanPlay, t: T, rules: RuleSet, lang: Lang): string {
  const sets = listOf(
    plan.changed.map((s) => setName(s, t, rules, lang)),
    lang,
  );
  if (plan.meld) return t('hint.finalMeld', withParticles({ sets, points: plan.meld.points, need: plan.meld.need }));
  return t('hint.final', withParticles({ sets }));
}
