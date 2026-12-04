/**
 * The single, table-driven rule set. Everything the engine needs to know about
 * tile counts, deal size, meld thresholds and scoring lives here, so a variant
 * is just another object of this shape.
 */

export interface TileSetSpec {
  /** Inclusive player-count range this tile set is used for. */
  minPlayers: number;
  maxPlayers: number;
  /** Copies of each colour/number tile. */
  copies: number;
  /** Total number of jokers in the set (stored, never derived from copies). */
  jokers: number;
  /** Tiles dealt to each player at these counts; RuleSet.handSize when absent. */
  handSize?: number;
}

export interface RuleSet {
  id: string;
  /** Colour identifiers. A group may hold at most one tile per colour. */
  colors: readonly string[];
  minNumber: number;
  maxNumber: number;
  tileSets: readonly TileSetSpec[];
  /** Tiles dealt to each player. */
  handSize: number;
  /** Minimum tiles in a group or run. */
  minSetSize: number;
  /** Points the first play must reach, using only rack tiles. */
  initialMeldPoints: number;
  /** Penalty value of a joker left on a rack at the end of the round. */
  jokerPenalty: number;
  minPlayers: number;
  maxPlayers: number;
  defaultPlayers: number;
  /** Turn time-limit choices in seconds; 0 means off. */
  turnTimeOptions: readonly number[];
  /** Chess-clock choices: each player's total time bank (seconds) and the increment added after every turn. */
  clockBankOptions: readonly number[];
  clockIncrementOptions: readonly number[];
  /** Tiles drawn when a player does not play. */
  drawPerPass: number;
}

export const STANDARD_RULES: RuleSet = {
  id: 'standard',
  colors: ['teal', 'coral', 'amber', 'plum'],
  minNumber: 1,
  maxNumber: 13,
  tileSets: [
    { minPlayers: 2, maxPlayers: 4, copies: 2, jokers: 2 },
    { minPlayers: 5, maxPlayers: 6, copies: 3, jokers: 4 },
  ],
  handSize: 14,
  minSetSize: 3,
  initialMeldPoints: 30,
  jokerPenalty: 30,
  minPlayers: 2,
  maxPlayers: 6,
  defaultPlayers: 4,
  turnTimeOptions: [0, 30, 45, 60, 90, 120],
  clockBankOptions: [180, 300, 600],
  clockIncrementOptions: [0, 5, 10],
  drawPerPass: 1,
};

export function tileSetSpec(rules: RuleSet, players: number): TileSetSpec {
  const spec = rules.tileSets.find((s) => players >= s.minPlayers && players <= s.maxPlayers);
  if (!spec) throw new Error(`No tile set defined for ${players} players`);
  return spec;
}

/** Tiles each player is dealt at this player count. */
export function handSizeFor(rules: RuleSet, players: number): number {
  return tileSetSpec(rules, players).handSize ?? rules.handSize;
}

/**
 * Rule-set option: deal 16 tiles instead of 14 at 5-6 players (the 160-tile
 * set). Smaller tables keep the standard deal. See the simulation in README.
 */
export function deal16Rules(base: RuleSet): RuleSet {
  if (base.id.endsWith('+deal16')) return base;
  return { ...base, id: `${base.id}+deal16`, tileSets: base.tileSets.map((t) => (t.minPlayers >= 5 ? { ...t, handSize: 16 } : { ...t })) };
}

export const isDeal16 = (rules: RuleSet) => rules.id.endsWith('+deal16');

export function tileSetSize(rules: RuleSet, players: number): number {
  const spec = tileSetSpec(rules, players);
  const numbers = rules.maxNumber - rules.minNumber + 1;
  return rules.colors.length * numbers * spec.copies + spec.jokers;
}

/** Largest legal group: one tile per colour. */
export function maxGroupSize(rules: RuleSet): number {
  return rules.colors.length;
}
