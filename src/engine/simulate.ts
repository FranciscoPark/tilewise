import { UNSET_LEVEL, botActions } from './levels.ts';
import { type BotLevel, type GameState, createGame, isTableValid, reducer, tilesInPlay } from './game.ts';
import { type RuleSet, STANDARD_RULES } from './rules.ts';
import { tileSetSize } from './rules.ts';

/** Bot-vs-bot simulation used by tests and the balance report (`npm run simulate`). */

export interface GameStats {
  players: number;
  reason: 'out' | 'blocked' | 'aborted';
  winner: number;
  /** Global turns divided by player count. */
  turnsPerPlayer: number;
  /** Own-turn index of each player's initial meld (null = never melded). */
  meldTurns: (number | null)[];
  poolLeft: number;
  maxRack: number;
  maxTableTiles: number;
  /** Slowest single computer turn (ms) and the total time spent planning. */
  maxBotMs: number;
  botMs: number;
  botTurns: number;
  /** Turns on which the player drew (or passed with the pool empty) instead of playing. */
  draws: number;
  /** Longest run of consecutive turns, across all seats, on which nobody played. */
  longestDrawStreak: number;
  levels: BotLevel[];
}

export interface PlayOptions {
  players: number;
  seed: number | string;
  rules?: RuleSet;
  /** Validate table + tile conservation after every turn (throws on violation). */
  checkEveryTurn?: boolean;
  maxTurns?: number;
  /** Bot level per seat (default: `level` for everyone, 'normal' if absent). */
  levels?: BotLevel[];
  level?: BotLevel;
}

export function playBotGame(opts: PlayOptions): { stats: GameStats; final: GameState } {
  const rules = opts.rules ?? STANDARD_RULES;
  const total = tileSetSize(rules, opts.players);
  let state = createGame({
    rules,
    seed: opts.seed,
    firstSeat: 0,
    players: Array.from({ length: opts.players }, (_, i) => ({ name: `Bot ${i + 1}`, isBot: true, level: opts.levels?.[i] ?? opts.level ?? UNSET_LEVEL })),
  });
  let maxBotMs = 0;
  let botMs = 0;
  let botTurns = 0;
  const maxTurns = opts.maxTurns ?? 5000;
  let maxRack = 0;
  let maxTableTiles = 0;
  let draws = 0;
  let streak = 0;
  let longestDrawStreak = 0;
  while (state.phase === 'playing' && state.turn <= maxTurns) {
    const turn = state.turn;
    const t0 = Date.now();
    const actions = botActions(state);
    const ms = Date.now() - t0;
    maxBotMs = Math.max(maxBotMs, ms);
    botMs += ms;
    botTurns++;
    if (actions[0].type === 'draw') {
      draws++;
      longestDrawStreak = Math.max(longestDrawStreak, ++streak);
    } else streak = 0;
    for (const action of actions) state = reducer(state, action);
    if (state.phase === 'playing' && state.turn === turn) {
      throw new Error(`Bot turn did not advance (seat ${state.current}): ${state.error}`);
    }
    if (opts.checkEveryTurn) {
      if (!isTableValid(state.table, rules)) throw new Error(`Invalid table after turn ${turn}`);
      if (tilesInPlay(state) !== total) throw new Error(`Tile count changed after turn ${turn}`);
    }
    maxRack = Math.max(maxRack, ...state.players.map((p) => p.rack.length));
    maxTableTiles = Math.max(maxTableTiles, state.table.flat().length);
  }
  const reason = state.result ? state.result.reason : 'aborted';
  return {
    final: state,
    stats: {
      players: opts.players,
      reason,
      winner: state.result ? state.result.winner : -1,
      turnsPerPlayer: state.turn / opts.players,
      meldTurns: state.players.map((p) => p.meldTurn),
      poolLeft: state.pool.length,
      maxRack,
      maxTableTiles,
      maxBotMs,
      botMs,
      botTurns,
      draws,
      longestDrawStreak,
      levels: state.players.map((p) => p.level ?? UNSET_LEVEL),
    },
  };
}

export interface HeadToHead {
  games: number;
  /** Share of games won by a Hard (`strong`) seat. */
  hardWinRate: number;
  /** Games that ended in a stalemate (pool empty, nobody could play). */
  stalemateShare: number;
  avgTurnsPerPlayer: number;
  hardAvgScore: number;
  easyAvgScore: number;
  hardAvgMs: number;
  hardMaxMs: number;
}

/**
 * Hard vs Normal (or any `strong` vs `weak` level): `hardSeats` of `players`
 * seats play `strong`; which seats rotates game by game so neither side moves
 * first more often.
 */
export function headToHead(opts: { players: number; hardSeats: number; games: number; seedBase?: string; rules?: RuleSet; strong?: BotLevel; weak?: BotLevel }): HeadToHead {
  const strong = opts.strong ?? 'hard';
  const weak = opts.weak ?? 'normal';
  let hardWins = 0;
  let hardScore = 0;
  let easyScore = 0;
  let hardMs = 0;
  let hardTurns = 0;
  let hardMax = 0;
  let blocked = 0;
  let tpp = 0;
  for (let g = 0; g < opts.games; g++) {
    const levels = Array.from({ length: opts.players }, (_, i) => (((i - g) % opts.players) + opts.players) % opts.players < opts.hardSeats ? strong : weak) as BotLevel[];
    const { stats, final } = playBotGame({ players: opts.players, seed: `${opts.seedBase ?? 'h2h'}-${opts.players}-${opts.hardSeats}-${g}`, rules: opts.rules, levels });
    if (stats.winner >= 0 && levels[stats.winner] === strong) hardWins++;
    for (const s of final.result?.standings ?? []) {
      if (levels[s.seat] === strong) hardScore += s.roundScore;
      else easyScore += s.roundScore;
    }
    if (stats.reason === 'blocked') blocked++;
    tpp += stats.turnsPerPlayer;
    hardMax = Math.max(hardMax, stats.maxBotMs);
    hardMs += stats.botMs;
    hardTurns += stats.botTurns;
  }
  const hardSeatsTotal = opts.games * opts.hardSeats;
  const easySeatsTotal = opts.games * (opts.players - opts.hardSeats);
  return {
    games: opts.games,
    hardWinRate: hardWins / opts.games,
    stalemateShare: blocked / opts.games,
    avgTurnsPerPlayer: tpp / opts.games,
    hardAvgScore: hardScore / hardSeatsTotal,
    easyAvgScore: easyScore / easySeatsTotal,
    hardAvgMs: hardMs / Math.max(1, hardTurns),
    hardMaxMs: hardMax,
  };
}

export interface SimSummary {
  label: string;
  players: number;
  tiles: number;
  games: number;
  outShare: number;
  stalemateShare: number;
  abortedShare: number;
  avgTurnsPerPlayer: number;
  p90TurnsPerPlayer: number;
  avgMeldTurn: number;
  neverMeldedShare: number;
  avgPoolLeft: number;
  winRateBySeat: number[];
  maxRack: number;
  maxTableTiles: number;
  avgBotMs: number;
  maxBotMs: number;
  /** Share of all turns on which the player drew or passed instead of playing. */
  drawShare: number;
  /** Longest stretch of turns with nobody playing: average per game and the longest seen. */
  avgLongestDrawStreak: number;
  maxDrawStreak: number;
  /** Games with a stretch of at least two full rounds (2 x players turns) in which nobody played. */
  twoRoundDroughtShare: number;
}

function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
}

export function simulate(opts: { players: number; games: number; seedBase?: string; rules?: RuleSet; label?: string; level?: BotLevel }): SimSummary {
  const rules = opts.rules ?? STANDARD_RULES;
  const all: GameStats[] = [];
  for (let g = 0; g < opts.games; g++) {
    all.push(playBotGame({ players: opts.players, rules, level: opts.level, seed: `${opts.seedBase ?? 'sim'}-${opts.players}-${g}` }).stats);
  }
  const n = all.length;
  const melds = all.flatMap((s) => s.meldTurns.filter((m): m is number => m !== null));
  const totalPlayers = n * opts.players;
  const wins = Array.from({ length: opts.players }, () => 0);
  for (const s of all) if (s.winner >= 0) wins[s.winner]++;
  const tpp = all.map((s) => s.turnsPerPlayer);
  return {
    label: opts.label ?? `${opts.players}p/${tileSetSize(rules, opts.players)}`,
    players: opts.players,
    tiles: tileSetSize(rules, opts.players),
    games: n,
    outShare: all.filter((s) => s.reason === 'out').length / n,
    stalemateShare: all.filter((s) => s.reason === 'blocked').length / n,
    abortedShare: all.filter((s) => s.reason === 'aborted').length / n,
    avgTurnsPerPlayer: tpp.reduce((a, b) => a + b, 0) / n,
    p90TurnsPerPlayer: percentile(tpp, 0.9),
    avgMeldTurn: melds.reduce((a, b) => a + b, 0) / Math.max(1, melds.length),
    neverMeldedShare: (totalPlayers - melds.length) / totalPlayers,
    avgPoolLeft: all.reduce((a, s) => a + s.poolLeft, 0) / n,
    winRateBySeat: wins.map((w) => w / n),
    maxRack: Math.max(...all.map((s) => s.maxRack)),
    maxTableTiles: Math.max(...all.map((s) => s.maxTableTiles)),
    avgBotMs: all.reduce((a, s) => a + s.botMs, 0) / Math.max(1, all.reduce((a, s) => a + s.botTurns, 0)),
    maxBotMs: Math.max(...all.map((s) => s.maxBotMs)),
    drawShare: all.reduce((a, s) => a + s.draws, 0) / Math.max(1, all.reduce((a, s) => a + s.botTurns, 0)),
    avgLongestDrawStreak: all.reduce((a, s) => a + s.longestDrawStreak, 0) / n,
    maxDrawStreak: Math.max(...all.map((s) => s.longestDrawStreak)),
    twoRoundDroughtShare: all.filter((s) => s.longestDrawStreak >= 2 * opts.players).length / n,
  };
}

/** Rule set that forces the small (106-tile) set at every player count: the control group. */
export function smallSetRules(base: RuleSet = STANDARD_RULES): RuleSet {
  const small = base.tileSets.find((t) => t.minPlayers <= 2)!;
  return { ...base, id: `${base.id}-106-control`, tileSets: [{ ...small, minPlayers: base.minPlayers, maxPlayers: base.maxPlayers }] };
}

export interface LevelVsField {
  level: BotLevel;
  field: BotLevel;
  players: number;
  games: number;
  /** Share of games the one `level` seat won (a fair share is 1/players). */
  winRate: number;
  stalemateShare: number;
  abortedShare: number;
  avgTurnsPerPlayer: number;
  p90TurnsPerPlayer: number;
  /** The `level` seat: own turn of its initial meld (avg) and share of games it never melded. */
  avgMeldTurn: number;
  neverMeldedShare: number;
  /** Tiles the `level` seat still held when the round ended (avg). */
  avgTilesLeft: number;
}

/**
 * One seat plays `level`, every other seat plays `field`. The `level` seat
 * rotates game by game (seat g mod players), so it moves first in 1/players
 * of the games. Seeds depend only on (seedBase, players, game), so every level
 * is measured on the same deals.
 */
export function levelVsField(opts: { players: number; level: BotLevel; field: BotLevel; games: number; seedBase?: string; rules?: RuleSet }): LevelVsField {
  let wins = 0;
  let blocked = 0;
  let aborted = 0;
  let melds = 0;
  let meldSum = 0;
  let tilesLeft = 0;
  const tpp: number[] = [];
  for (let g = 0; g < opts.games; g++) {
    const seat = g % opts.players;
    const levels = Array.from({ length: opts.players }, (_, i) => (i === seat ? opts.level : opts.field));
    const { stats, final } = playBotGame({ players: opts.players, seed: `${opts.seedBase ?? 'lvf'}-${opts.players}-${g}`, rules: opts.rules, levels });
    if (stats.winner === seat) wins++;
    if (stats.reason === 'blocked') blocked++;
    if (stats.reason === 'aborted') aborted++;
    tpp.push(stats.turnsPerPlayer);
    const m = stats.meldTurns[seat];
    if (m !== null) {
      melds++;
      meldSum += m;
    }
    tilesLeft += final.players[seat].rack.length;
  }
  const n = opts.games;
  return {
    level: opts.level,
    field: opts.field,
    players: opts.players,
    games: n,
    winRate: wins / n,
    stalemateShare: blocked / n,
    abortedShare: aborted / n,
    avgTurnsPerPlayer: tpp.reduce((a, b) => a + b, 0) / n,
    p90TurnsPerPlayer: percentile(tpp, 0.9),
    avgMeldTurn: meldSum / Math.max(1, melds),
    neverMeldedShare: (n - melds) / n,
    avgTilesLeft: tilesLeft / n,
  };
}
