/**
 * Balance report (seeded bot-vs-bot games):
 *   1. every player count with the standard rules (Normal bots), plus the 106-tile control at 5-6 players;
 *   2. Hard vs Normal: win rate of Hard bots against Normal bots, seats rotated so neither side gets the first move more often;
 *   3. deal size at 5 and 6 players: 14 vs 16 starting tiles, with all-Normal and all-Hard tables;
 *   4. computer levels: one seat at each level against Normal bots at 4 and 6 players (at least 300 games per cell);
 *   5. pace: every seat at one level, at 2, 4 and 6 players: how often nobody plays (draw share, longest all-draw stretch) and how often games end blocked;
 *   6. the level ladder at 2 players: each level against each weaker one, seats alternating.
 *   npm run simulate              (default game counts)
 *   npm run simulate -- 600       (games per row for the standard table; the slower Hard rows use a third of it)
 *   npm run simulate -- 300 pace,ladder   (only some sections: counts, hard, deal, levels, pace, ladder)
 */
import { BOT_LEVELS, type BotLevel, type SimSummary, STANDARD_RULES, deal16Rules, headToHead, levelVsField, simulate, smallSetRules } from '../src/engine/index.ts';

const games = Number(process.argv[2] ?? 300);
const hardGames = Math.max(30, Math.round(games / 3));
const only = process.argv[3]?.split(',');
const want = (section: string) => !only || only.includes(section);
const t0 = Date.now();
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const f1 = (x: number) => x.toFixed(1);

function table(rows: SimSummary[]) {
  const header = ['setup', 'games', 'went out', 'stalemate', 'turns/player avg', 'turns/player p90', 'meld turn avg', 'never melded', 'pool left avg', 'max rack', 'max table tiles', 'bot ms/turn avg (max)', 'win rate by seat (1st..last)'];
  return [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => '---').join('|')}|`,
    ...rows.map((r) =>
      `| ${[r.label, r.games, pct(r.outShare), pct(r.stalemateShare), f1(r.avgTurnsPerPlayer), f1(r.p90TurnsPerPlayer), f1(r.avgMeldTurn), pct(r.neverMeldedShare), f1(r.avgPoolLeft), r.maxRack, r.maxTableTiles, `${r.avgBotMs.toFixed(1)} (${r.maxBotMs})`, r.winRateBySeat.map(pct).join(' / ')].join(' | ')} |`,
    ),
  ].join('\n');
}

if (want('counts')) {
  console.log(`## 1. Standard rules, Normal bots (${games} games per row)\n`);
  const std: SimSummary[] = [];
  for (const p of [2, 3, 4, 5, 6]) std.push(simulate({ players: p, games, seedBase: 'balance' }));
  for (const p of [5, 6]) std.push(simulate({ players: p, games, seedBase: 'balance', rules: smallSetRules(), label: `${p}p/106 (control)` }));
  console.log(table(std));
}

if (want('hard')) {
  console.log(`\n## 2. Hard vs Normal (${hardGames} games per row, seats rotated)\n`);
  console.log('| table | games | Hard seats | Hard win rate | expected if equal | Hard avg score/round | Normal avg score/round | Hard ms/turn avg (max) |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const [players, hard] of [
    [2, 1],
    [4, 2],
    [4, 1],
    [6, 3],
  ] as const) {
    const h = headToHead({ players, hardSeats: hard, games: hardGames, seedBase: 'h2h' });
    console.log(`| ${players}p | ${h.games} | ${hard} | **${pct(h.hardWinRate)}** | ${pct(hard / players)} | ${f1(h.hardAvgScore)} | ${f1(h.easyAvgScore)} | ${h.hardAvgMs.toFixed(1)} (${h.hardMaxMs}) |`);
  }
}

if (want('deal')) {
  console.log(`\n## 3. Deal size at 5-6 players: 14 vs 16 starting tiles (${hardGames} games per row)\n`);
  const deal: SimSummary[] = [];
  for (const level of ['normal', 'hard'] as BotLevel[]) {
    for (const p of [5, 6]) {
      deal.push(simulate({ players: p, games: hardGames, seedBase: 'deal', level, label: `${p}p · 14 tiles · ${level}` }));
      deal.push(simulate({ players: p, games: hardGames, seedBase: 'deal', level, rules: deal16Rules(STANDARD_RULES), label: `${p}p · 16 tiles · ${level}` }));
    }
  }
  console.log(table(deal));
}

if (want('levels')) {
  const levelGames = Math.max(300, games);
  console.log(`\n## 4. Computer levels: one seat at each level, every other seat Normal (${levelGames} games per cell, the level's seat rotates)\n`);
  console.log('| level | 4p win rate (fair 25%) | 4p stalemate | 4p turns/player avg (p90) | 6p win rate (fair 16.7%) | 6p stalemate | 6p turns/player avg (p90) |');
  console.log('|---|---|---|---|---|---|---|');
  for (const level of BOT_LEVELS) {
    const [a, b] = [4, 6].map((players) => levelVsField({ players, level, field: 'normal', games: levelGames, seedBase: 'levels' }));
    console.log(`| ${level} | **${pct(a.winRate)}** | ${pct(a.stalemateShare)} | ${f1(a.avgTurnsPerPlayer)} (${f1(a.p90TurnsPerPlayer)}) | **${pct(b.winRate)}** | ${pct(b.stalemateShare)} | ${f1(b.avgTurnsPerPlayer)} (${f1(b.p90TurnsPerPlayer)}) |`);
  }
}

if (want('pace')) {
  // The first-seat rate needs many games to be read to a few points.
  const paceGames = Math.max(1000, games);
  const paceHard = Math.max(200, hardGames);
  console.log(`\n## 5. Pace: every seat at one level (${paceGames} games per row, ${paceHard} for Hard)\n`);
  console.log("A 'draw' is a turn on which the player drew a tile (or passed, with the pool empty) instead of playing. The drought is the longest run of turns, across all seats, on which nobody played.\n");
  console.log('| level | players | games | draw share of turns | longest drought avg (max) | games with a drought of 2+ full rounds | blocked ending | turns/player avg | 1st seat win rate (fair) |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const level of BOT_LEVELS) {
    for (const players of [2, 4, 6]) {
      const r = simulate({ players, games: level === 'hard' ? paceHard : paceGames, seedBase: 'pace', level });
      console.log(`| ${level} | ${players} | ${r.games} | **${pct(r.drawShare)}** | ${f1(r.avgLongestDrawStreak)} (${r.maxDrawStreak}) | ${pct(r.twoRoundDroughtShare)} | **${pct(r.stalemateShare)}** | ${f1(r.avgTurnsPerPlayer)} | ${pct(r.winRateBySeat[0])} (${pct(1 / players)}) |`);
    }
  }
}

if (want('ladder')) {
  // Neighbouring levels are close at 2 players: 1000 games read a win rate to about 3 points either way.
  const ladderGames = Math.max(1000, games);
  const ladderHard = Math.max(600, games);
  console.log(`\n## 6. Level ladder, 2 players (${ladderGames} games per pair, ${ladderHard} for Hard; the stronger level moves first in every other game)\n`);
  console.log('| row beats column | ' + BOT_LEVELS.slice(0, -1).join(' | ') + ' |');
  console.log('|---|' + BOT_LEVELS.slice(0, -1).map(() => '---').join('|') + '|');
  for (const [i, strong] of BOT_LEVELS.entries()) {
    if (i === 0) continue;
    const cells = BOT_LEVELS.slice(0, -1).map((weak, j) => (j < i ? `**${pct(headToHead({ players: 2, hardSeats: 1, games: strong === 'hard' ? ladderHard : ladderGames, seedBase: 'ladder', strong, weak }).hardWinRate)}**` : ''));
    console.log(`| ${strong} | ${cells.join(' | ')} |`);
  }
}

console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(1)} s. Seat 1 always moves first; 'meld turn' counts the player's own turns.`);
