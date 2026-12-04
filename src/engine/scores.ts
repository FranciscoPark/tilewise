import type { GameResult } from './game.ts';

/*
 * Running scoreboard across rounds played by the same seats ("Play again").
 * One record per finished round; totals are the sum of the round deltas, so
 * the board can always be rebuilt from the records alone.
 */

export interface RoundRecord {
  round: number;
  reason: GameResult['reason'];
  winner: number;
  /** Round score per seat (winner positive, everyone else minus their rack). */
  deltas: number[];
}

export function roundRecord(result: GameResult, round: number, seats: number): RoundRecord {
  const deltas = Array.from({ length: seats }, () => 0);
  for (const s of result.standings) deltas[s.seat] = s.roundScore;
  return { round, reason: result.reason, winner: result.winner, deltas };
}

/** Append a round's record unless that round is already on the board. */
export function addRound(history: readonly RoundRecord[], rec: RoundRecord): RoundRecord[] {
  return history.some((h) => h.round === rec.round) ? [...history] : [...history, rec];
}

export function scoreTotals(history: readonly RoundRecord[], seats: number): number[] {
  const totals = Array.from({ length: seats }, () => 0);
  for (const h of history) h.deltas.forEach((d, i) => (totals[i] = (totals[i] ?? 0) + d));
  return totals;
}

/** Rounds won per seat. */
export function roundWins(history: readonly RoundRecord[], seats: number): number[] {
  const wins = Array.from({ length: seats }, () => 0);
  for (const h of history) wins[h.winner] = (wins[h.winner] ?? 0) + 1;
  return wins;
}
