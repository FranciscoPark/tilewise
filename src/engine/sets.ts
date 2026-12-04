import { type RuleSet, maxGroupSize } from './rules.ts';
import { type TileId, tileInfo } from './tiles.ts';

export interface SetAnalysis {
  valid: boolean;
  kind?: 'group' | 'run';
  /** Tiles in display order (runs ascending, jokers in the slot they stand for). */
  ordered?: TileId[];
  /** Value each tile in `ordered` stands for. */
  values?: number[];
  /** Sum of represented values (a joker counts as the tile it stands for). */
  points: number;
  /** English explanation when invalid (tests, logs); UIs translate `code`. */
  reason?: string;
  /** Why the set is invalid, as a stable code the UI turns into text. */
  code?: SetIssueCode;
  /** Numbers for the message (e.g. the size limit). */
  params?: Record<string, number>;
}

/**
 * Stable reason codes for an invalid set. The engine never produces display
 * text for players; the UI maps each code to a localized sentence.
 */
export type SetIssueCode =
  | 'too-few'
  | 'only-jokers'
  | 'group-too-big'
  | 'group-number'
  | 'group-color'
  | 'run-color'
  | 'run-repeat'
  | 'run-gap'
  | 'run-range'
  | 'run-too-long';

const INVALID = (reason: string, code: SetIssueCode, params?: Record<string, number>): SetAnalysis => ({ valid: false, points: 0, reason, code, params });

function analyzeGroup(ids: readonly TileId[], rules: RuleSet): SetAnalysis {
  const real = ids.filter((id) => !tileInfo(id).joker);
  const jokers = ids.filter((id) => tileInfo(id).joker);
  if (ids.length > maxGroupSize(rules)) return INVALID(`A group has at most ${maxGroupSize(rules)} tiles`, 'group-too-big', { max: maxGroupSize(rules) });
  const first = tileInfo(real[0]);
  if (first.joker) return INVALID('unreachable', 'only-jokers');
  const colors = new Set<string>();
  for (const id of real) {
    const t = tileInfo(id);
    if (t.joker) continue;
    if (t.number !== first.number) return INVALID('Group tiles must share a number', 'group-number');
    if (colors.has(t.color)) return INVALID('Group colours must all differ', 'group-color');
    colors.add(t.color);
  }
  const colorIdx = (id: TileId) => {
    const t = tileInfo(id);
    return t.joker ? 99 : rules.colors.indexOf(t.color);
  };
  const ordered = [...real].sort((a, b) => colorIdx(a) - colorIdx(b)).concat(jokers);
  return {
    valid: true,
    kind: 'group',
    ordered,
    values: ordered.map(() => first.number),
    points: first.number * ids.length,
  };
}

function analyzeRun(ids: readonly TileId[], rules: RuleSet): SetAnalysis {
  const real = ids.filter((id) => !tileInfo(id).joker);
  const jokers = ids.filter((id) => tileInfo(id).joker);
  const span = rules.maxNumber - rules.minNumber + 1;
  if (ids.length > span) return INVALID('Run is too long', 'run-too-long', { max: span });
  const first = tileInfo(real[0]);
  if (first.joker) return INVALID('unreachable', 'only-jokers');
  const byNumber = new Map<number, TileId>();
  for (const id of real) {
    const t = tileInfo(id);
    if (t.joker) continue;
    if (t.color !== first.color) return INVALID('Run tiles must share a colour', 'run-color');
    if (byNumber.has(t.number)) return INVALID('Run numbers must not repeat', 'run-repeat');
    byNumber.set(t.number, id);
  }
  const nums = [...byNumber.keys()];
  const lo0 = Math.min(...nums);
  const hi0 = Math.max(...nums);
  const gaps = hi0 - lo0 + 1 - real.length;
  if (gaps > jokers.length) return INVALID('Run has gaps', 'run-gap', { missing: gaps - jokers.length });
  // Spare jokers extend the run: upward first (highest value), then downward.
  let extra = jokers.length - gaps;
  const hi = Math.min(rules.maxNumber, hi0 + extra);
  extra -= hi - hi0;
  const lo = lo0 - extra;
  if (lo < rules.minNumber) return INVALID('Run does not fit between 1 and 13', 'run-range', { min: rules.minNumber, max: rules.maxNumber });
  const ordered: TileId[] = [];
  const values: number[] = [];
  let j = 0;
  for (let v = lo; v <= hi; v++) {
    ordered.push(byNumber.get(v) ?? jokers[j++]);
    values.push(v);
  }
  return { valid: true, kind: 'run', ordered, values, points: values.reduce((a, b) => a + b, 0) };
}

/**
 * Validate a set regardless of the order its tiles are given in. When tiles
 * could form both a group and a run (only possible with jokers), the
 * interpretation worth more points wins.
 */
export function analyzeSet(ids: readonly TileId[], rules: RuleSet): SetAnalysis {
  if (ids.length < rules.minSetSize) return INVALID(`A set needs at least ${rules.minSetSize} tiles`, 'too-few', { min: rules.minSetSize });
  if (ids.every((id) => tileInfo(id).joker)) return INVALID('A set needs at least one numbered tile', 'only-jokers');
  const g = analyzeGroup(ids, rules);
  const r = analyzeRun(ids, rules);
  if (g.valid && r.valid) return r.points > g.points ? r : g;
  if (g.valid) return g;
  if (r.valid) return r;
  // Report the more relevant reason: if all real tiles share a number, explain the group failure.
  const real = ids.filter((id) => !tileInfo(id).joker).map((id) => tileInfo(id));
  const sameNumber = real.every((t) => !t.joker && !real[0].joker && t.number === real[0].number);
  return sameNumber ? g : r;
}

export function isValidSet(ids: readonly TileId[], rules: RuleSet): boolean {
  return analyzeSet(ids, rules).valid;
}

export function setPoints(ids: readonly TileId[], rules: RuleSet): number {
  return analyzeSet(ids, rules).points;
}

/**
 * What the jokers of a valid set stand for, and whether the set could be read
 * another way (a joker that could sit at either end of a run, or tiles that
 * form both a group and a run). The engine always picks the reading worth more
 * points; UIs show this so the choice is never a surprise.
 */
export interface JokerReading {
  kind: 'group' | 'run';
  /** Value (and colour, for runs) each joker stands for, in set order. */
  jokers: { id: TileId; number: number; color?: string }[];
  ambiguous: boolean;
}

export function jokerReading(ids: readonly TileId[], rules: RuleSet): JokerReading | null {
  if (!ids.some((id) => tileInfo(id).joker)) return null;
  const a = analyzeSet(ids, rules);
  if (!a.valid || !a.ordered || !a.values) return null;
  const real = ids.map((id) => tileInfo(id)).filter((t) => !t.joker);
  const first = real[0];
  if (!first || first.joker) return null;
  const jokers = a.ordered
    .map((id, i) => ({ id, i }))
    .filter(({ id }) => tileInfo(id).joker)
    .map(({ id, i }) => ({ id, number: a.values![i], color: a.kind === 'run' ? first.color : undefined }));
  const both = analyzeGroup(ids, rules).valid && analyzeRun(ids, rules).valid;
  let ends = false;
  if (a.kind === 'run') {
    const nums = real.map((t) => (t.joker ? 0 : t.number));
    const span = Math.max(...nums) - Math.min(...nums) + 1;
    const spare = ids.length - span;
    // Spare jokers could go below or above the numbered tiles.
    ends = spare > 0 && Math.min(...nums) > rules.minNumber && Math.max(...nums) < rules.maxNumber;
  }
  return { kind: a.kind!, jokers, ambiguous: both || ends };
}
