# Tilewise

[한국어](README.md) | English

Tilewise is an original tile-rummy game for 2 to 6 players that runs in the browser. You can play alone against computer players, or run a small server on your own computer and play online with friends. Players build runs and groups from numbered tiles, rearrange the sets already on the table, and try to empty their rack first. There is no account and no central service: the game runs entirely on your machine.

![A six-player game in progress](docs/screenshots/game-en.png)

## Quick start

You need [Node.js](https://nodejs.org/) 22.18 or newer (Node 24 LTS works well). The server runs its TypeScript source directly with Node's built-in type stripping, which older versions do not have.

```sh
git clone https://github.com/FranciscoPark/tilewise.git
cd tilewise
npm install
```

To play alone against the computer, start the development server and open http://localhost:5173:

```sh
npm run dev
```

To host games for friends (solo play works there too), build the app and start the host:

```sh
npm run host
```

`npm run host` serves the game and the multiplayer server on port 5173. Use `PORT=8080 npm run host` for another port. Online play needs `npm run host`; the development server only serves the page.

## Playing with friends

### Create and join a room

1. Run `npm run host` on your computer. It prints the addresses others can use:

   ```
   This Mac:        http://localhost:5173
   Same Wi-Fi:      http://192.168.0.10:5173
   ```

2. Open the address in your browser, choose **Play with friends**, enter your name and press **Create room**. You get a five-letter room code and an invite link.
3. Friends open the link, enter a name and join. They can also choose **Play with friends** on the home screen and type the code.
4. In the lobby the host picks the number of players (2 to 6), the timer, whether empty seats get computer players and at which level, and whether to deal 16 tiles at 5 to 6 players. Then press **Start game**.

The invite link uses the address you opened the page with. If you opened `localhost`, the lobby also shows the same-Wi-Fi link.

### On the same Wi-Fi

Friends use the `Same Wi-Fi` address. The first time, macOS may ask whether node may accept incoming network connections; choose **Allow**. If you denied it, allow it again under System Settings, Network, Firewall, Options. Guest and office networks often block traffic between devices; use a tunnel there.

### Over the internet

You need a tunnel. Both options below need a one-time install that you do yourself; this project installs nothing.

- **Cloudflare quick tunnel** (no account needed). Install `cloudflared` (for example `brew install cloudflared`), keep `npm run host` running, and in a second terminal run:

  ```sh
  cloudflared tunnel --url http://localhost:5173
  ```

  It prints an `https://<random-words>.trycloudflare.com` address. Open that address yourself, create the room there and send the invite link. The address changes every time you start the tunnel.

- **Tailscale**. Install Tailscale on your computer and on each friend's device, and invite them to your tailnet. Friends then open `http://<your machine's Tailscale name or 100.x.y.z address>:5173`. If your tailnet allows Funnel, `tailscale funnel 5173` publishes the port on a public https address instead.

The page opens its WebSocket on its own address (`ws://` on http, `wss://` on https), so it works the same behind an https tunnel.

### Rejoining, disconnects and restarts

- **Same browser.** Each browser keeps a seat token. Reopening the link or refreshing the page puts you back in your seat. When the connection drops (Wi-Fi changes, a phone locks), the page shows **Reconnecting** and gets back in by itself, without a reload; a move you were in the middle of comes back exactly as the server has it. If the host stays out of reach for about 45 seconds, the page says so and offers **Try again** and **Leave**.
- **Two windows, one seat.** A seat is open in one place at a time: the newest window or device takes it, and the older one says so and stops (with a button to take the seat back there).
- **Another device.** Every player gets a 4-digit seat PIN, shown in the lobby and in the in-game menu. On any browser, choose **Play with friends** and enter your name, the room code and the PIN to take your seat back (joining a started game without the PIN leads straight back to the form, asking for it). Wrong PINs are limited to 5 per address and 15 per room every 10 minutes.
- **When someone drops out.** The others see **away** on their card, a countdown when it is their turn, and **back** when they return. Their turn is skipped with a draw after 20 seconds (sooner if the turn timer runs out first); a shorter drop costs nothing. While nobody else is connected nobody is waiting, so no turn is skipped. The host can press **Bot** on their card to let the computer play their seat. When they return they see **Take my seat back** and get the seat at the start of its next turn. If the host leaves, the next player becomes host and the game goes on.
- **Watching.** Someone without a seat can watch: **Just watch** on the join form, or **Watch the game** when the game has started or every seat is taken (the seat PIN is still there for people who own a seat). Spectators see the table, whose turn it is, tile counts, the log and the results live, but no rack: the server sends them a view built without any seat. They cannot move, and can only react (if the host allows it), leave, or take a free seat (in the lobby, or a computer seat between rounds). Everyone sees **N watching** in the top bar. The host can remove a spectator and turn watching off in the lobby or the menu. A room takes 8 spectators. A spectator who drops reconnects as one, after a host restart too. Hints, practice and the round review are for the players (the spectator's bar says so); a spectator hears only the reaction sound and feels no vibrations.
- **When the host restarts.** The server saves every room to disk. After a restart the rooms are loaded again, browsers reconnect on their own, and the player on turn keeps the time they had left (at least 15 seconds). The host keeps the host role for 30 seconds while everyone reconnects. Rooms nobody has touched for 24 hours are deleted.

The server owns the game. It deals, keeps the draw pool and every rack, and checks each turn with the same rules engine as solo play before accepting it. A browser only receives its own rack; the others appear as tile counts. While a player rearranges the table, everyone else sees the table change live, but not that player's rack.

## Rules

These are the rules as the game implements them.

**Tiles.** Numbers 1 to 13 in four colours (teal, coral, amber and plum; each colour also has its own shape, for colour-blind players), plus jokers.

| players | tiles | copies of each tile | jokers | dealt each | pool at the start |
|---|---|---|---|---|---|
| 2-4 | 106 | 2 | 2 | 14 | 78 / 64 / 50 |
| 5-6 | 160 | 3 | 4 | 14 (16 optional) | 90 / 76 (80 / 64 with 16) |

**Sets.** A set has at least 3 tiles.

- A **group** is one number in different colours, at most 4 tiles.
- A **run** is one colour with consecutive numbers. 1 is only low: 12-13-1 is not a run.

**Opening meld.** Your first play must be worth at least 30 points, using only tiles from your own rack. Tiles count their number and a joker counts as the tile it stands for. Before your opening meld you may not touch the sets on the table.

**Rearranging.** After your opening meld you may change any set on the table: split it, add to it, move tiles from one set to another. When you end the turn, every set on the table must be valid and you must have played at least one tile from your rack. Tiles that were on the table at the start of the turn cannot go back to your rack.

**Jokers.** A joker stands for any tile. You may take a joker off the table only if you use it again in the same turn.

**Drawing.** If you cannot play or do not want to, draw one tile; that ends your turn.

**Timers.** Three choices: no timer; a turn timer of 30, 45, 60, 90 or 120 seconds; or a chess clock with a bank of 3, 5 or 10 minutes per player and an optional 5 or 10 seconds added after each turn. When the turn timer runs out, the table goes back to how it was at the start of the turn and you draw. When your chess-clock bank is empty, your turn draws and passes. Online, the server keeps the time.

**End of a round and scoring.** The round ends when a player empties their rack. If the pool is empty and every player passes in a row, the player with the lowest rack total wins. Each other player scores minus their rack total (a joker counts 30), and the winner scores the sum of those totals.

## Features

- **Tutorial.** **Tutorial** on the home screen starts a guided first game whenever you like (nothing forces it on you). It runs on the real table against a scripted opponent with a fixed deal, and walks through runs, groups, the opening meld, adding to and reworking table sets, the joker, drawing, ending a turn and going out. Each step says what to do, points at the tiles, and moves on once you have done it on the table. **Restart** deals the same hand again; **Quit** leaves at any time.
- **Free-placement table.** The table is a grid of tile-sized cells. Drop a tile on an empty cell to start a set, next to a set to extend it, or on a tile to insert it there. Tiles that touch form one set, and an empty cell separates sets. A tile dropped into the one-cell gap between two sets joins them if that makes one valid set; otherwise it joins the set on the side of the cell you dropped it on. Drag the bar above a set to move the whole set.
- **Auto-fit that only changes spacing.** With **Auto** on (the default), ending a turn tidies a table that has outgrown the shared 20 x 6 area, but only by changing spacing: every set keeps its row, its place in the row and its tiles. Gaps shrink and empty rows go away. If that is still not enough, the tiles get smaller on your screen. Everyone sees the same arrangement.
- **Two-row rack.** Place tiles in any slot and leave gaps to plan your sets. The arrangement stays for the whole round. **789** sorts by colour and number (runs), **777** by number and colour (groups).
- **Multi-select.** Click or tap tiles, Shift-click a range, Ctrl/Cmd-click to add, or drag a box around tiles. Dragging one selected tile moves the whole block.
- **Touch controls.** On a phone, long-press a rack tile to start a selection, tap more tiles, then drag them or tap a spot to move them together. Long-press a table set to pick up the whole set (where the rules let you move it: after your opening meld, or a set you placed this turn). A tile dropped by mistake goes back to its rack slot with a quick downward flick, or drag it back. Select, drop and refused moves give a short vibration where the phone supports it (off with sound off or reduced motion).
- **Practice.** On your turn, **Practice** lets you try ideas on a private sketch of the table and rack. Nothing is sent to other players and **End turn** is off; **Reset** or turning Practice off puts back your real turn exactly. **Keep this** makes the sketch your real moves so far once it is a legal turn in progress: every set on it valid and the same checks as any turn (the opening meld may still be short). Until then it is off and the bar says why, as End turn does. Online the turn timer keeps running, and a reconnect or a host restart returns you to your real turn.
- **Hints.** On your turn, **Hint** shows a move you can make now, broken into small steps. Each step is one physical move of one tile (or one block of tiles) from one place to another, for example "Split the teal 3-4-5-6-7 run after the 5: move the teal 6-7 to an empty spot." The panel shows "Step 2 of 5" with Back and Next and a list of all steps, and names the idea behind a step (split a run, borrow from a group of four, free a joker by replacing it). The tiles to pick up get a solid ring and a ↑ tag, the place they go a dashed outline and a ↓ tag, right on the rack and table, with an arrow between them. Doing the step yourself moves on to the next; doing something else offers to start the steps again from the table as it is. **Do this step for me** plays just the current step, with the move animation. The last line says what the table looks like when done and, before the opening meld, how many points it makes toward 30. When there is no move it says so and points at Draw. Screen readers hear each step as it comes up. The move comes from the Hard computer player's search, sees only your own rack and the table, and is checked like any turn. Solo hints are unlimited; online each player gets 2 per round, counted by the server, so a reload or reconnect does not reset them.

  ![A hint in steps: the split-a-run step, with the tile to pick up and the empty spot joined by an arrow](docs/screenshots/hint-steps-en.png)

- **Step undo.** **Undo move** (Ctrl/Cmd+Z) takes back one action at a time, and Ctrl/Cmd+Shift+Z redoes it. **Undo turn** resets the whole turn.
- **Clear feedback.** A meter shows the opening meld filling up to 30. Each invalid set gets a short reason under it, and the game tells you why **End turn** is not available yet.
- **Turn cues and sounds.** When your turn starts, a "Your turn" banner shows for a moment, your rack and card shake briefly and the rack keeps a glowing border. A background tab changes its title. Short sounds play for your turn, a placed tile, a refused move, the last 10 seconds of the timer, and a win or loss. The speaker button mutes them.
- **Tile feel.** A tile you place settles into its spot with a soft click, a set that becomes valid snaps into line with its own sound, and playing your last tile gets one bigger moment. The effects run alongside the move, never before it, and turn off with reduced motion; the sounds follow the speaker button.
- **Player cards.** The player on turn has a yellow highlight. A player with 3 or fewer tiles turns violet, and stronger still at the last tile.
- **Following other players.** Tiles another player placed or moved glow for about 3 seconds. The game log in the top bar keeps the whole round.
- **Reactions.** Online, the smiley in the top bar sends one of seven preset reactions, each an icon with a short label (no free text). They show for a moment on the sender's card (a spectator's on the **N watching** chip), with a soft sound when sound is on. The server takes at most 3 within about 9 seconds from one person. Anyone can hide them on their own device from the menu; the host can turn them off for the room (and for spectators only).
- **Play again.** After a round the results show a scoreboard for the room: each round's score, rounds won and totals. Guests press **I'm ready** and the host deals the next round with the same seats.
- **Post-game review.** The results offer **Review game** (it never opens by itself). It steps through the finished round turn by turn on the real table, with the tiles each turn put down glowing. On your own turns it points out missed plays: turns where you drew, or played fewer tiles, while a legal move with more of your tiles was available. It only claims a miss when the engine finds that concrete move on that turn's position, and **Show the better move** puts it on the table. Online the review works too: the server records every turn with the mover's rack, but sends each player only the tables and their own racks, and only after the round is over.
- **Korean and English.** Switch on the home screen or in the in-game menu. The default follows the browser language. Online, every player sees messages in their own language.
- **Colour themes.** Classic, Daylight (paper and light oak, ink-printed tiles), Midnight (near-black, bright numbers on dark tiles), Sorbet (pastel, tinted candy tiles), and two Christmas themes: First Snow (snow-white, a pale blue-grey table, a light snowfall, a snowman and a red-nosed reindeer) and Holly (evergreen and holly red with cream tiles, a decorated tree, Santa and the reindeer). Pick one with **Theme** on the home screen or in the in-game menu; each choice shows a small live preview. It is remembered in this browser and applies at once to every screen. Online, each player sees their own theme; nothing about it is sent to the room.
- **The seasonal default.** Until you pick a theme yourself, each visit opens in First Snow or Holly at random (kept for the browser tab, so a reload does not switch it); once you pick one, Classic included, that is what you get. A theme picked before the season is set aside once: those browsers get the seasonal default too, until they pick a theme again during the season (that pick is saved with the season id, `tilewise.themeSeason`). The defaults and the season id are two lines in `src/ui/themeDefaults.ts`; after the season set them back to `['classic']` and `null`, and every browser that did not choose during the season gets its earlier pick back.
- **Snowfall.** First Snow's snow can be switched off under **Theme**. It never falls with reduced motion on (the system's setting or the game's own), pauses in a hidden tab, and never covers the rack, the buttons or any text. The characters only appear where the screen is empty.

![An invalid set with its reason, and the opening meld meter at 33/30](docs/screenshots/set-reasons.png)

On a phone the other players become a strip along the top, and the buttons sit under the rack.

<img src="docs/screenshots/phone.png" alt="A six-player game on a phone" width="320">

![Round results with the room scoreboard](docs/screenshots/results.png)

## Computer players

There are four levels, from weakest to strongest.

| level | how it plays |
|---|---|
| Beginner | Lays one set from its own rack per turn, often misses a move it could make, and opens late. |
| Easy | Lays up to three sets per turn and adds one tile to a table set when one fits. Sometimes misses a move, and opens a little late. This is the default. |
| Normal | Plays everything it can and adds tiles to table sets, but never rearranges the table. |
| Hard | Rearranges the table, up to three sets at a time: splits and recombines sets, frees jokers from the table and reuses them, and saves its own jokers. On some turns it does not look for a rearrangement. |

- **Think time.** Every computer player pauses for about 1 to 3 seconds before it moves, a little longer for bigger moves, and never past the turn timer or the chess-clock bank. Strength does not depend on the pause. In solo play the speed setting scales it.
- **Stand-ins play at Easy.** When the computer plays for a human (the host's **Bot** button on an absent player's card, or the **Bot** switch in the top bar that plays your own turns), it always plays at Easy, whatever level the lobby uses.
- **Where you choose.** Solo: in the setup screen (remembered). Online: the host picks a level for each computer seat in the lobby.
- Beginner and Easy draw their randomness from a secret key made fresh for every round (see [Randomness and fairness](#randomness-and-fairness)). In a seeded game the key comes from the seed too, so the game plays out the same way every time. Every plan still goes through the same turn check, so a computer player never leaves an invalid table. When the pool is empty (for Easy, once 12 tiles or fewer are left), the weak levels stop missing moves, so they cannot stall a game.

![Choosing the computer level](docs/screenshots/setup-levels-en.png)

## Balance

With 106 tiles, 5 or 6 players leave very little in the pool: 6 players get 84 of the 106 tiles at the start. That is why 5 and 6 players use a larger set of 160 tiles (three copies of each tile and 4 jokers). The tables below come from `npm run simulate`, where computer players play every seat. Seat 1 always moves first. The numbers measure the built-in computer players, not people. Human games will run differently, so read them as evidence that the tile counts work, not as a prediction.

**Player counts** (Normal level at every seat, 300 games per row):

| setup | went out | stalemate | turns per player (avg) | opening turn (avg) | never opened | pool left (avg) |
|---|---|---|---|---|---|---|
| 2 players, 106 tiles | 85.7% | 14.3% | 59.1 | 3.6 | 0.0% | 9.8 |
| 3 players, 106 tiles | 86.7% | 13.3% | 32.4 | 3.6 | 0.0% | 11.2 |
| 4 players, 106 tiles | 85.3% | 14.7% | 18.4 | 3.5 | 0.3% | 12.2 |
| 5 players, 160 tiles | 99.7% | 0.3% | 18.2 | 3.5 | 0.5% | 42.5 |
| 6 players, 160 tiles | 100.0% | 0.0% | 12.6 | 3.3 | 2.3% | 38.1 |
| 5 players, 106 tiles (comparison) | 79.0% | 21.0% | 12.0 | 3.2 | 2.5% | 7.4 |
| 6 players, 106 tiles (comparison) | 47.3% | 52.7% | 8.4 | 2.3 | 14.9% | 1.8 |

- 5 players with 160 tiles play much like 4 players with 106: about 18 turns each, opening on the third or fourth turn.
- With 160 tiles, stalemates (the pool runs out and nobody can play) drop below 1%. With 106 tiles, 6 players stalemate in 53% of games.
- No seat has a clear advantage: win rates per seat stay within a few points of an even share.

**Each level against a Normal field** (one seat at the level, every other seat Normal, the level's seat rotates; 300 games per cell):

| level | 4 players: win rate (even share 25%) | 6 players: win rate (even share 16.7%) |
|---|---|---|
| Beginner | 5.7% | 1.7% |
| Easy | 20.0% | 3.3% |
| Normal | 23.0% | 18.0% |
| Hard | 49.3% | 41.7% |

At 6 players the weak levels win much less often. The 160-tile pool rarely runs out, so Beginner and Easy rarely reach the end phase where they play at full strength, and on a big table Normal gains more from rearranging tricks they do not use. A weak seat also makes games a little longer: at 4 players, stalemates rise from 12.3% to 18.3% (Easy) and 28.7% (Beginner).

**Pace at each level** (every seat at that level; 1,000 games per row, 200 for Hard). A draw here is a turn on which the player drew a tile (or passed with the pool empty) instead of playing; a dry spell is the longest stretch of turns in a game on which nobody played.

| level | players | turns that are draws | longest dry spell (avg) | blocked ending | turns per player (avg) | first seat wins (even share) |
|---|---|---|---|---|---|---|
| Beginner | 2 | 74.6% | 12.3 | 66.5% | 53.3 | 53.2% (50%) |
| Beginner | 4 | 69.1% | 13.0 | 54.4% | 19.6 | 28.0% (25%) |
| Easy | 2 | 59.5% | 9.3 | 14.9% | 60.9 | 54.0% (50%) |
| Easy | 4 | 51.7% | 8.9 | 14.5% | 21.2 | 26.4% (25%) |
| Easy | 6 | 49.9% | 9.2 | 1.7% | 21.5 | 16.8% (16.7%) |
| Normal | 2 | 57.8% | 8.2 | 14.4% | 59.0 | 54.5% (50%) |
| Normal | 4 | 52.1% | 7.9 | 12.8% | 18.7 | 27.4% (25%) |
| Normal | 6 | 50.4% | 7.7 | 0.6% | 12.7 | 15.9% (16.7%) |
| Hard | 2 | 58.3% | 7.8 | 2.5% | 47.7 | 51.0% (50%) |
| Hard | 4 | 51.2% | 7.1 | 1.0% | 12.9 | 26.5% (25%) |
| Hard | 6 | 49.8% | 5.9 | 0.0% | 8.4 | 15.5% (16.7%) |

Easy now plays about as often as Normal, so a game against it moves along. Its games run a few turns longer, because it often plays a single tile where Normal would play several.

**The ladder at 2 players** (how often the row level beats the column level; seats alternate; 1,000 games per pair, 600 for Hard):

| | Beginner | Easy | Normal |
|---|---|---|---|
| Easy | 68.3% | | |
| Normal | 71.3% | 57.3% | |
| Hard | 81.0% | 82.5% | 78.0% |

Between two players with the simple levels, the deal decides much of the game, so Easy and Normal stay close head to head. Against three Normal players the gap is clearer (20.0% against 23.0%, table above).

**14 or 16 tiles at 5 to 6 players** (Normal level, 100 games per row):

| setup | went out | turns per player (avg) | opening turn (avg) | never opened | pool left (avg) |
|---|---|---|---|---|---|
| 5 players, 14 tiles | 98.0% | 17.7 | 3.3 | 0.8% | 44.3 |
| 5 players, 16 tiles | 100.0% | 16.6 | 2.6 | 0.2% | 40.4 |
| 6 players, 14 tiles | 99.0% | 12.9 | 3.2 | 1.7% | 37.3 |
| 6 players, 16 tiles | 100.0% | 10.2 | 2.4 | 2.0% | 36.9 |

Two more tiles each bring the opening meld almost a turn earlier and shorten the game by 6 to 21%. Stalemates stay rare either way, so 14 remains the default and 16 is an option for groups that want a faster start. With 100 games per row, differences of a few points are within noise.

The full report (also Hard against Normal, and the same deal comparison with Hard players) takes a few minutes: `npm run simulate`. `npm run simulate -- 300 pace,ladder` runs only some sections (`counts`, `hard`, `deal`, `levels`, `pace`, `ladder`).

## Randomness and fairness

**The shuffle.** Games without a seed (every online room, and solo play without `?seed=`) are shuffled straight from the operating system's cryptographic random number generator: `node:crypto` on the host, `crypto.getRandomValues` in the browser. The shuffle is Fisher-Yates, and every index is drawn with rejection sampling (values that would bias a plain modulo are thrown away and drawn again), so every order of the tiles is equally likely. There is no seed, so there is nothing to recover later. The first seat is drawn from the same generator.

**Computer players.** When Beginner and Easy miss a move or hold back their opening meld, and how long any computer player thinks, comes from a 256-bit secret key made fresh for every round. The key stays on the host. It says nothing about the pool order, and without it nobody can tell in advance when a computer player will miss a move.

**What is never sent.** Each player receives their own rack, everyone's tile counts and the table. The pool, other players' racks before the round ends, and the computer key are never in any message: not in the spectator view, the lobby, hints, results, the review, a reconnect, or the view after a host restart. A test (`server/__tests__/leakage.test.ts`) checks every message and log line the server produces against the server's state at that moment.

**Seeded games.** `?seed=`, `TILEWISE_SEED`, the unit tests and `npm run simulate` replay exactly from a seed. The seed text is hashed with SHA-256 into a 256-bit key for a ChaCha20 keystream. Unlike before, the seed is no longer squeezed into 32 bits, so different seeds practically never deal the same game. On the other hand, anyone who knows the seed knows the whole deal: use seeds for testing and replays only. This change means a given seed now deals a different game than it did in earlier versions.

**Limits.**

- **Solo play keeps everything in your browser.** The pool and the computer players' racks are in the page's memory, and anyone who opens the developer tools can read them. Solo play is only as fair as your own restraint.
- **The host can see everything.** The server process and the saved files in `data/rooms/` hold every rack, the pool and the computer key. Players have to trust whoever runs the host. Nothing lets players verify afterwards that the host did not stack the deck (there is no commit-and-reveal shuffle).
- **Rooms saved by an earlier version** load and play on. On load, the old 32-bit seed is dropped and the computer players get a fresh key. The pool that was already dealt keeps its order, so a round that was in progress finishes with the old shuffle; the next round is dealt the new way.

## Development

### Project layout

```
src/engine/    rules engine: pure TypeScript, no DOM, shared by the browser and the server
  rules.ts       the rule set (tile sets per player count, deal size, opening points)
  rng.ts         shuffling and randomness: unbiased Fisher-Yates, SHA-256 + ChaCha20 for seeds (the random source is injected)
  sets.ts        group and run checks, jokers, points
  game.ts        game state, createGame(), reducer(state, action), checkTurn()
  layout.ts      table grid positions, drops, spacing-only compaction
  bot.ts         Normal computer player
  hardBot.ts     Hard computer player
  hint.ts        hints: the best legal move from what the player can see
  review.ts      post-game review: the round turn by turn, missed plays
  levels.ts      the four levels, the Beginner/Easy/Hard handicaps, think time
  simulate.ts    computer-vs-computer games for the balance report
src/net/       wire protocol and the per-player view that hides other racks and the pool
src/ui/        React interface (home, setup, table, lobby, results, tutorial, review, i18n)
server/        Node host: rooms, clocks, computer players, PINs, saving rooms to disk
scripts/       simulate.ts, e2e.mjs (solo browser check), e2e-online.mjs (online browser check)
```

All game state is plain JSON and every change goes through `reducer(state, action)`. The engine returns codes rather than text, and each browser turns them into its own language. Online, the browser sends only intents (the table it proposes, a draw), and the server replays them through the same reducer.

### Scripts

| command | what it does |
|---|---|
| `npm run dev` | development server with hot reload at http://localhost:5173 (solo play only) |
| `npm run build` | type-checks the engine, the app and the server, then bundles the app into `dist/` |
| `npm test` | unit and integration tests (Vitest): rules, computer players, table layout, server rooms, i18n |
| `npm run simulate` | balance report from computer-vs-computer games (a few minutes) |
| `npm run e2e` | drives the solo game in Google Chrome and saves screenshots to `screenshots/` |
| `npm run e2e:online` | after `npm run build`: several browser players and computer players play an online game, including a host restart, a PIN rejoin and dropped connections (`E2E_ONLY=reconnect` runs only those), and a spectator with reactions (`E2E_ONLY=spectate`) |
| `npm run host` | builds, then serves the game and the multiplayer server |

The two browser checks need Google Chrome installed; they run it headless through `playwright-core`. `E2E_PORT` picks their port and `E2E_ONLY=core,levels` runs only some sections of `npm run e2e`. On an Apple Silicon Mac whose Node is the Intel build, `npm run e2e` starts Chrome natively (`arch -arm64`) instead of under Rosetta, where every page runs several times slower; `E2E_ROSETTA=1` keeps the emulated browser, a handy stand-in for a slow machine. Their screenshots go to `screenshots/`, which git ignores; the images in this README are in `docs/screenshots/`.

For reproducible solo games, the page takes URL parameters such as `?seed=abc&players=6&level=hard&speed=fast&timer=30` (also `deal16=1`, `bank=300&inc=5` for a chess clock, and `lang=ko`).

### Saved rooms

The host saves each room to `data/rooms/<CODE>.json` in the project folder (git ignores `data/`). `TILEWISE_DATA_DIR=/some/path` moves it, and `TILEWISE_DATA_DIR=off` keeps rooms in memory only. Each write goes to a temporary file that then replaces the old one, so a crash never leaves half a file. Ctrl+C writes pending changes before the server stops. The saved state includes every rack, the pool and the computer players' secret key, so treat the folder as private.

### Known limits

- One host process keeps its rooms in memory and on its own disk; there is no clustering.
- One address may create 10 rooms per hour.
- While a player rearranges the table, others see the tiles they put down before the turn ends, even if they then take them back.
- The computer players are tuned against each other. Beginner and Easy are much weaker at 6 players than at 4.
- The browser checks are written for Google Chrome on a desktop machine and take several minutes each, so CI runs only the build and the unit tests.

## Contributing

Changes go through pull requests; the `main` branch is protected. Before opening a pull request, run `npm run build` and `npm test` (CI runs both on Node 22 and 24, plus a quick slice of `npm run e2e` in Chrome). If you change the interface, also run `npm run e2e` and, for online play, `npm run build && npm run e2e:online`. Keep new player-facing text in both `src/ui/i18n/en.ts` and `src/ui/i18n/ko.ts`; a test checks that the two match.

Tilewise uses only generic tile-rummy mechanics. Its name, colours, tile artwork and all text are original to this project. Please keep contributions that way.

## License

[MIT](LICENSE)
