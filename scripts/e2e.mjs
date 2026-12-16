/**
 * Browser check: drives the real game in Google Chrome (via playwright-core),
 * plays 5- and 6-player matches to the end and saves screenshots.
 *   npm run e2e            (expects Google Chrome installed; starts its own dev server)
 * Screenshots go to ./screenshots.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { THEME_SEASON } from '../src/ui/themeDefaults.ts';

const PORT = Number(process.env.E2E_PORT) || 5179;
const BASE = `http://localhost:${PORT}`;
const OUT = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
// Never leave the dev server behind, even when a step throws.
process.on('exit', () => server.kill());
process.on('uncaughtException', (e) => {
  console.error(e);
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  console.error(e);
  process.exit(1);
});
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('dev server did not start')), 30000);
  server.stdout.on('data', (d) => d.toString().includes('Local') && (clearTimeout(t), resolve()));
  server.stderr.on('data', (d) => process.stderr.write(d));
});

/** E2E_ONLY=core,clarity,... runs a subset of sections (for quick iteration); the default runs everything. */
const ONLY = process.env.E2E_ONLY;
const want = (name) => !ONLY || ONLY.split(',').includes(name);

/*
 * On an Apple Silicon Mac, an Intel build of Node runs under Rosetta, and the Chrome it starts inherits that: the
 * universal binary runs in its Intel slice and every page is several times slower. Start Chrome natively instead
 * (through `arch -arm64`); E2E_ROSETTA=1 keeps the emulated browser on purpose (a stand-in for a slow machine).
 */
const translated = (() => {
  if (process.platform !== 'darwin') return false;
  try {
    return execFileSync('/usr/sbin/sysctl', ['-n', 'sysctl.proc_translated'], { encoding: 'utf8' }).trim() === '1';
  } catch {
    return false; // An Intel Mac has no such key.
  }
})();
const forceRosetta = /^(1|true|yes)$/i.test(process.env.E2E_ROSETTA ?? '');
const CHROME_APP = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const nativeChrome = (() => {
  if (!translated || forceRosetta || !existsSync(CHROME_APP)) return null;
  // One fixed launcher per user (rewritten each run, so it always matches this script); nothing piles up in tmp.
  const file = path.join(os.tmpdir(), 'tilewise-e2e-chrome-arm64.sh');
  writeFileSync(file, `#!/bin/sh\nexec /usr/bin/arch -arm64 "${CHROME_APP}" "$@"\n`, { mode: 0o755 });
  return file;
})();
console.log(nativeChrome ? 'Chrome: native arm64 (this Node runs under Rosetta)' : translated ? 'Chrome: under Rosetta (E2E_ROSETTA set, or Chrome not in /Applications)' : 'Chrome: default launch');
const browser = await chromium.launch(nativeChrome ? { executablePath: nativeChrome, headless: true } : { channel: 'chrome', headless: true });
// The UI follows the browser language; pin the test browsers to English unless a check asks for another locale.
// A browser with no stored theme gets a random seasonal one, and many colour checks expect Classic: every test browser
// starts with Classic stored unless it asks for a fresh one ({ freshTheme: true }). The pin only fills an empty slot, so
// a theme picked during a check still sticks across reloads.
// While a season is on (src/ui/themeDefaults.ts) a pick counts only with the season id beside it, so the pin stores
// that too, also for a theme a check put in storage itself.
const pinClassic = (season) => {
  try {
    if (!localStorage.getItem('tilewise.theme')) localStorage.setItem('tilewise.theme', 'classic');
    if (season !== null && !localStorage.getItem('tilewise.themeSeason')) localStorage.setItem('tilewise.themeSeason', season);
  } catch {
    /* about:blank has no storage */
  }
};
{
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newContext = async ({ freshTheme = false, ...o } = {}) => {
    const ctx = await newContext({ locale: 'en-US', ...o });
    if (!freshTheme) await ctx.addInitScript(pinClassic, THEME_SEASON);
    return ctx;
  };
  browser.newPage = async ({ freshTheme = false, ...o } = {}) => {
    const page = await newPage({ locale: 'en-US', ...o });
    if (!freshTheme) await page.addInitScript(pinClassic, THEME_SEASON);
    return page;
  };
}
const results = [];
const check = (cond, msg) => {
  results.push(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
};

/** Wait for `n` painted frames: for "nothing else happened" checks, counted in frames rather than milliseconds. */
const frames = (page, n = 2) => page.evaluate((n) => new Promise((done) => { let k = 0; const f = () => (++k >= n ? done() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
/** Wait (up to `ms`) for the page to reach a state; the check that follows reads it once it has, or reports what it saw. */
const until = (page, fn, arg, ms = 3000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
/** In the page: the set holding tile `id` starts at table cell `pos` ("r-c"). */
const setAt = ([id, pos]) => [...document.querySelectorAll('[data-testid="board"] [data-testid="set"]')].some((e) => e.dataset.pos === pos && e.querySelector(`[data-tile="${id}"]`));

function overlaps(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

async function oppBoxes(page) {
  return page.$$eval('[data-testid^="opp-"]', (els) => els.map((e) => e.getBoundingClientRect().toJSON()));
}

/** Every main element of the table screen: none may overlap another or leave the viewport. */
const LAYOUT_PARTS = ['[data-testid^="opp-"]', '[data-testid="me-card"]', '[data-testid="board"]', '[data-testid="rack"]', '[data-testid="draw"]', '[data-testid="sort-runs"]', '[data-testid="sort-groups"]', '[data-testid="end-turn"]', '[data-testid="undo"]', '[data-testid="pass"]', '[data-testid="hint"]'];

async function checkLayout(page, label, n, vw, vh) {
  const boxes = await oppBoxes(page);
  check(boxes.length === n - 1, `${label}: ${n - 1} opponent cards shown`);
  const parts = await page.evaluate((sels) => sels.flatMap((sel) => [...document.querySelectorAll(sel)].map((e) => ({ sel: e.dataset.testid, ...e.getBoundingClientRect().toJSON() }))), LAYOUT_PARTS);
  const clashes = [];
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) if (overlaps(parts[i], parts[j])) clashes.push(`${parts[i].sel}/${parts[j].sel}`);
  const expected = n - 1 + 9 + parts.filter((p) => p.sel === 'pass').length;
  check(parts.length === expected && clashes.length === 0, `${label}: player cards, table, rack and buttons do not overlap (${parts.length} parts${clashes.length ? `; ${clashes.join(', ')}` : ''})`);
  const outside = parts.filter((b) => !(b.x >= 0 && b.y >= 0 && b.x + b.width <= vw + 0.5 && b.y + b.height <= vh + 0.5)).map((b) => b.sel);
  check(outside.length === 0, `${label}: everything inside the ${vw}x${vh} viewport ${outside.join(', ')}`);
  const docW = await page.evaluate(() => document.documentElement.scrollWidth);
  check(docW <= vw, `${label}: no horizontal page scroll (${docW}px)`);
  const board = await page.$eval('[data-testid="board"]', (e) => e.getBoundingClientRect().toJSON());
  check(board.height >= 300 && board.width >= vw * 0.6 - 1, `${label}: table is one large area (${Math.round(board.width)}x${Math.round(board.height)})`);
  if (vw > 760) {
    const me = parts.find((p) => p.sel === 'me-card');
    const rack = parts.find((p) => p.sel === 'rack');
    const left = boxes.every((b) => b.x < 20 && b.x + b.width <= board.x);
    check(left && me.x < 20 && me.x + me.width <= rack.x && me.y > board.y, `${label}: opponents in a left column, your card bottom-left beside the rack`);
  } else {
    const strip = boxes.every((b) => b.y + b.height <= board.y);
    check(strip, `${label}: phone width puts the players in a strip above the table`);
  }
}

/** Rack tiles in slot order: [{ id, r, c }]. */
const rackSlots = (page) =>
  page.$$eval('[data-testid="rack"] [data-slot]', (els) =>
    els.map((e) => {
      const [r, c] = e.dataset.slot.split('-').map(Number);
      return { id: e.querySelector('[data-tile]')?.dataset.tile ?? null, r, c };
    }),
  );
const slotOf = async (page, id) => page.$eval(`[data-testid="rack"] [data-tile="${id}"]`, (e) => e.closest('[data-slot]').dataset.slot).catch(() => null);

/** A dealt hand: two rows, filled top row first (10) then the second. */
async function checkDeal(page, label) {
  const slots = await rackSlots(page);
  const rows = new Set(slots.map((s) => s.r));
  const filled = slots.filter((s) => s.id);
  const topFirst = filled.filter((s) => s.r === 0).length === 10 && filled.filter((s) => s.r === 1).every((s) => s.c < 4);
  check(rows.size === 2 && slots.length >= 28 && topFirst, `${label}: two-row rack of ${slots.length / 2} columns, hand fills the top row first (${filled.filter((s) => s.r === 0).length} + ${filled.filter((s) => s.r === 1).length})`);
}

async function dragTo(page, fromSel, toSel) {
  const from = await page.locator(fromSel).boundingBox();
  const to = await page.locator(toSel).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y - 10, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
}

/** Free placement: park a tile in an empty slot of the other row; it stays there after a draw. */
async function rackSlotDemo(page, label) {
  await myTurn(page);
  const id = await page.getAttribute('[data-testid="slot-0-0"] [data-tile]', 'data-tile');
  const free = (await rackSlots(page)).filter((s) => s.r === 1 && !s.id).pop();
  await dragTo(page, `[data-testid="slot-0-0"] [data-tile]`, `[data-testid="slot-1-${free.c}"]`);
  check((await slotOf(page, id)) === `1-${free.c}`, `${label}: dragged ${id} to empty slot 1-${free.c} in the other row`);
  const before = Object.fromEntries((await rackSlots(page)).filter((s) => s.id).map((s) => [s.id, `${s.r}-${s.c}`]));
  const turn = await page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));
  await page.click('[data-testid="draw"]');
  await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, turn);
  const after = await rackSlots(page);
  const drawn = after.filter((s) => s.id && !before[s.id]);
  const kept = Object.entries(before).every(([t, pos]) => after.some((s) => s.id === t && `${s.r}-${s.c}` === pos));
  check((await slotOf(page, id)) === `1-${free.c}` && kept, `${label}: after drawing, ${id} is still in slot 1-${free.c} and no other tile moved`);
  check(drawn.length === 1 && drawn[0].r === 0 && drawn[0].c === 0, `${label}: the drawn tile took the first free slot (${drawn.map((d) => `${d.id}@${d.r}-${d.c}`).join()})`);
}

const COLORS = ['teal', 'coral', 'amber', 'plum'];
const info = (id) => (id.startsWith('J.') ? { joker: true } : { color: COLORS.indexOf(id.split('.')[0]), number: Number(id.split('.')[1]) });
async function sortDemo(page, label) {
  for (const [btn, by] of [
    ['sort-runs', 'color'],
    ['sort-groups', 'number'],
  ]) {
    await page.click(`[data-testid="${btn}"]`);
    const slots = await rackSlots(page);
    const ids = slots.filter((s) => s.id).map((s) => s.id);
    const key = (id) => {
      const t = info(id);
      if (t.joker) return [99, 99];
      return by === 'color' ? [t.color, t.number] : [t.number, t.color];
    };
    let ordered = true;
    for (let i = 1; i < ids.length; i++) {
      const a = key(ids[i - 1]);
      const b = key(ids[i]);
      if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) ordered = false;
    }
    const jokersLast = ids.findIndex((x) => x.startsWith('J.')) === -1 || ids.slice(ids.findIndex((x) => x.startsWith('J.'))).every((x) => x.startsWith('J.'));
    const rows = new Set(slots.filter((s) => s.id).map((s) => s.r));
    const firstGap = slots.findIndex((s) => !s.id);
    const lastTile = slots.map((s) => !!s.id).lastIndexOf(true);
    check(ordered && jokersLast && rows.size === 2 && firstGap < lastTile, `${label}: "${await page.textContent(`[data-testid="${btn}"]`)}" sorts by ${by === 'color' ? 'colour then number' : 'number then colour'} into both rows with gaps between blocks`);
  }
}

const myTurn = (page) => page.waitForFunction(() => document.querySelector('[data-testid="status"]')?.textContent?.startsWith('Your turn'), null, { timeout: 60000 });

/** Home -> "Play solo" -> solo setup. */
async function openSolo(page, url) {
  await page.goto(url);
  await page.click('[data-testid="mode-solo"]');
  await page.waitForSelector('[data-testid="solo-setup"]');
}

async function startGame(page, n, seed) {
  await openSolo(page, `${BASE}/?seed=${seed}&speed=fast`);
  await page.click(`[data-testid="count-${n}"]`);
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  check((await page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length)) === 14, `${n}p: human dealt 14 tiles`);
  const pool = await page.$eval('[data-testid="pool"]', (e) => parseInt(e.textContent.trim(), 10));
  const expectedPool = (n <= 4 ? 106 : 160) - 14 * n;
  check(pool === expectedPool || pool === expectedPool - 1 || pool < expectedPool, `${n}p: pool starts at ${expectedPool} (now ${pool})`);
}

/** Screen point at the centre of table cell (r, c) (scrolls it into view first). */
async function cellPoint(page, r, c) {
  return page.evaluate(
    ([r, c]) => {
      const g = document.querySelector('[data-testid="table-grid"]');
      const cw = Number(g.dataset.cw);
      const ch = Number(g.dataset.ch);
      const board = document.querySelector('[data-testid="board"]');
      const bb = board.getBoundingClientRect();
      let gb = g.getBoundingClientRect();
      const x = gb.left + (c + 0.5) * cw;
      const y = gb.top + (r + 0.6) * ch;
      // Keep clear of the edges, where a drag auto-scrolls the table.
      const m = Math.max(cw, 60);
      if (x < bb.left + m || x > bb.right - m) board.scrollLeft += x - (bb.left + bb.width / 2);
      if (y < bb.top + Math.max(ch / 2, 50) || y > bb.bottom - Math.max(ch / 2, 50)) board.scrollTop += y - (bb.top + bb.height / 2);
      gb = g.getBoundingClientRect();
      return { x: gb.left + (c + 0.5) * cw, y: gb.top + (r + 0.6) * ch };
    },
    [r, c],
  );
}

/** Mouse drag from an element's centre to a table cell (scrolled into view mid-drag); optionally reads the drop highlight before release. */
async function dragToCell(page, fromSel, r, c, { hint } = {}) {
  // A drop re-renders the rack, which can replace a tile's element while Playwright scrolls to it (on a slow browser
  // the window is wide): look the tile up again rather than fail on the element that went away.
  for (let i = 0; ; i++) {
    try {
      await page.locator(fromSel).scrollIntoViewIfNeeded();
      break;
    } catch (e) {
      if (i >= 4 || !/not attached/.test(e.message)) throw e;
    }
  }
  const from = await page.locator(fromSel).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y - 10, { steps: 4 });
  const to = await cellPoint(page, r, c);
  await page.mouse.move(to.x, to.y, { steps: 10 });
  const shown = hint ? await page.$eval('[data-testid="drop-hint"]', (e) => ({ cell: e.dataset.cell, cls: e.className })).catch(() => null) : null;
  await page.mouse.up();
  return shown;
}

/** Drag set `idx` by the middle of its grip so that the set starts at cell (r, c). */
async function dragSet(page, idx, r, c) {
  const grab = await page.$eval(`[data-testid="set-handle-${idx}"]`, (h) => {
    const set = h.closest('[data-set]').getBoundingClientRect();
    const hb = h.getBoundingClientRect();
    const cw = Number(document.querySelector('[data-testid="table-grid"]').dataset.cw);
    return Math.floor((hb.left + hb.width / 2 - set.left) / cw);
  });
  return dragToCell(page, `[data-testid="set-handle-${idx}"]`, r, c + grab);
}

/** Sets on the table: [{ pos: "r-c", tiles: [...], invalid }]. */
const tableSets = (page) =>
  page.$$eval('[data-testid="board"] [data-testid="set"]', (els) => els.map((e) => ({ pos: e.dataset.pos, tiles: [...e.querySelectorAll('[data-tile]')].map((t) => t.dataset.tile), invalid: e.dataset.invalid === 'true' })));

/** Mouse drag of the first rack tile into the middle of the table, then undo. */
async function dragDemo(page, label) {
  await myTurn(page);
  const tile = page.locator('[data-testid="rack"] [data-tile]').first();
  const id = await tile.getAttribute('data-tile');
  const slot = await slotOf(page, id);
  // An empty cell in the middle of the visible table, clear of any sets the bots already placed.
  const cell = await freeCell(page);
  const hint = await dragToCell(page, `[data-testid="rack"] [data-tile="${id}"]`, cell.r, cell.c, { hint: true });
  const sets = await tableSets(page);
  const mine = sets.find((s) => s.tiles.includes(id));
  check(!!mine && mine.pos === `${cell.r}-${cell.c}`, `${label}: mouse drag dropped ${id} on the table at cell ${cell.r}-${cell.c} (${mine?.pos})`);
  check(hint?.cell === `${cell.r}-${cell.c}`, `${label}: the hovered cell is highlighted while dragging (${hint?.cell})`);
  await page.click('[data-testid="undo"]');
  check((await slotOf(page, id)) === slot, `${label}: undo returned ${id} to its rack slot ${slot}`);
}

/** Touch drag via CDP touch events (pointerType "touch"). */
async function touchDragDemo(page, label) {
  await myTurn(page);
  const tile = page.locator('[data-testid="rack"] [data-tile]').first();
  const id = await tile.getAttribute('data-tile');
  const cell = await freeCell(page);
  const p = await cellPoint(page, cell.r, cell.c);
  const from = await tile.boundingBox();
  const to = { x: p.x - 1, y: p.y - 1, width: 2, height: 2 };
  const cdp = await page.context().newCDPSession(page);
  const pt = (x, y) => [{ x, y, id: 1 }];
  const fx = from.x + from.width / 2;
  const fy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(fx, fy) });
  for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(fx + ((tx - fx) * i) / 10, fy + ((ty - fy) * i) / 10) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const onTable = await page.$(`[data-testid="board"] [data-tile="${id}"]`);
  const at = (await tableSets(page)).find((s) => s.tiles.includes(id));
  check(!!onTable && at?.pos === `${cell.r}-${cell.c}`, `${label}: touch drag moved ${id} to table cell ${cell.r}-${cell.c} (${at?.pos})`);
  await page.click('[data-testid="undo"]');
}

/** A visible empty cell with no neighbours, near the middle of the table. */
async function freeCell(page) {
  return page.evaluate(() => {
    const g = document.querySelector('[data-testid="table-grid"]');
    const board = document.querySelector('[data-testid="board"]');
    const cw = Number(g.dataset.cw);
    const ch = Number(g.dataset.ch);
    const taken = new Set();
    for (const s of document.querySelectorAll('[data-testid="board"] [data-testid="set"]')) {
      const [r, c] = s.dataset.pos.split('-').map(Number);
      const n = s.querySelectorAll('[data-tile]').length;
      for (let k = -1; k <= n; k++) taken.add(`${r},${c + k}`);
    }
    const cols = Math.floor(board.clientWidth / cw);
    const rows = Math.floor(board.clientHeight / ch);
    const r0 = Math.floor(board.scrollTop / ch);
    const c0 = Math.floor(board.scrollLeft / cw);
    const cells = [];
    for (let r = r0; r < r0 + rows; r++) for (let c = c0; c < c0 + cols; c++) if (!taken.has(`${r},${c}`)) cells.push({ r, c, d: Math.abs(r - r0 - rows / 2) + Math.abs(c - c0 - cols / 2) / 2 });
    cells.sort((a, b) => a.d - b.d);
    return cells[0];
  });
}

/**
 * Free placement on a staged 2-player table: build a set in the middle of the
 * empty table, a second set elsewhere, split and join sets by position, insert
 * into a set, move a whole set by its grip, end the turn and undo a set move.
 */
async function placementDemo(page, vw, vh) {
  const label = `placement ${vw}x${vh}`;
  await openSolo(page, `${BASE}/?seed=place&speed=fast`);
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  const rack = ['teal.9.1', 'teal.10.1', 'teal.11.1', 'coral.5.1', 'amber.5.1', 'plum.5.1', 'teal.5.1', 'coral.13.1', 'amber.1.1'];
  await page.evaluate((rack) => {
    const T = window.__tilewise;
    const s = T.getState();
    const all = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !rack.includes(t));
    const other = all.slice(0, 14);
    const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? rack : other, hasMelded: false }));
    T.replace({ ...s, players, pool: all.slice(14), current: 0, table: [], tablePos: [], working: { table: [], rack: [...rack], pos: [] } });
  }, rack);
  await myTurn(page);
  check((await page.textContent('[data-testid="empty-hint"]')).includes('anywhere'), `${label}: empty table invites dropping tiles anywhere (no "+ new set" box: ${!(await page.$('[data-testid="new-set"]'))})`);
  const R = 3;
  const C = vw > 760 ? 8 : 4;
  const tile = (id) => `[data-testid="rack"] [data-tile="${id}"]`;
  const boardTile = (id) => `[data-testid="board"] [data-tile="${id}"]`;

  // 1. A tile in the middle of the empty table starts a set there; neighbours join at either end.
  const hint = await dragToCell(page, tile('teal.10.1'), R, C, { hint: true });
  check(hint?.cell === `${R}-${C}`, `${label}: drop highlight follows the hovered cell (${hint?.cell})`);
  await dragToCell(page, tile('teal.11.1'), R, C + 1);
  await dragToCell(page, tile('teal.9.1'), R, C - 1);
  let sets = await tableSets(page);
  check(sets.length === 1 && sets[0].pos === `${R}-${C - 1}` && sets[0].tiles.join() === 'teal.9.1,teal.10.1,teal.11.1' && !sets[0].invalid, `${label}: built 9-10-11 at ${sets[0]?.pos} by dropping beside the set at both ends`);

  // 2. A second set elsewhere.
  for (const [k, id] of ['coral.5.1', 'amber.5.1', 'plum.5.1'].entries()) await dragToCell(page, tile(id), 0, 1 + k);
  sets = await tableSets(page);
  check(sets.length === 2 && sets.some((s) => s.pos === '0-1' && s.tiles.length === 3), `${label}: a second set built at 0-1 (${sets.map((s) => s.pos).join(' ')})`);

  // 3. Split by position: pull the middle tile out to its own cell; both halves are marked invalid.
  await dragToCell(page, boardTile('amber.5.1'), R + 2, 0);
  sets = await tableSets(page);
  const invalid = sets.filter((s) => s.invalid).length;
  check(sets.length === 4 && invalid === 3, `${label}: removing the middle tile split the set (${sets.length} sets, ${invalid} marked invalid)`);
  await page.screenshot({ path: `${OUT}placement-split-${vw}x${vh}.png` });

  // 4. Join by position: dropping it back into the gap merges the halves.
  await dragToCell(page, boardTile('amber.5.1'), 0, 2);
  sets = await tableSets(page);
  check(sets.length === 2 && sets.find((s) => s.pos === '0-1')?.tiles.length === 3, `${label}: dropping into the gap joined the halves again`);

  // 5. Insert: dropping onto a tile inserts there and shifts the rest of the set right.
  await dragToCell(page, tile('teal.5.1'), 0, 2);
  sets = await tableSets(page);
  const group = sets.find((s) => s.pos === '0-1');
  check(group?.tiles.join() === 'coral.5.1,teal.5.1,amber.5.1,plum.5.1', `${label}: dropping on a tile inserted it in place (${group?.tiles.join(' ')})`);

  // 6. Move a whole set by its grip bar to another free spot.
  const runIdx = sets.findIndex((s) => s.tiles.includes('teal.10.1'));
  await dragSet(page, runIdx, R + 1, 1);
  sets = await tableSets(page);
  check(sets.some((s) => s.pos === `${R + 1}-1` && s.tiles.includes('teal.10.1')), `${label}: dragged the run by its grip to ${R + 1}-1 (${sets.map((s) => s.pos).join(' ')})`);
  // A set cannot land on (or touch) another one.
  const before = JSON.stringify(sets);
  const gi = sets.findIndex((s) => s.pos === '0-1');
  await dragSet(page, gi, R + 1, 2);
  check(JSON.stringify(await tableSets(page)) === before, `${label}: a set dropped onto another set is refused`);
  await page.screenshot({ path: `${OUT}placement-built-${vw}x${vh}.png` });

  // 7. End the turn: the positions are committed and survive the other player's turn.
  const turn = await page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));
  await page.click('[data-testid="end-turn"]');
  await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) >= t + 2, turn, { timeout: 20000 });
  await myTurn(page);
  sets = await tableSets(page);
  const kept = sets.some((s) => s.pos === '0-1' && s.tiles.includes('teal.5.1')) && sets.some((s) => s.pos.startsWith(`${R + 1}-`) && s.tiles.includes('teal.10.1'));
  check(kept, `${label}: after the turn both sets stay where they were placed (${sets.map((s) => s.pos).join(' ')})`);
  const st = await page.evaluate(() => window.__tilewise.getState());
  check(st.tablePos.length === st.table.length && st.tablePos.length >= 2, `${label}: positions are part of the game state (${JSON.stringify(st.tablePos)})`);

  // 8. Undo turn restores turn-start positions.
  const start = JSON.stringify(sets.map((s) => s.pos));
  const i0 = sets.findIndex((s) => s.pos === '0-1');
  // The spare row the grid keeps below the last set on your turn.
  const farRow = Math.max(...sets.map((s) => Number(s.pos.split('-')[0]))) + 1;
  await dragSet(page, i0, farRow, 0);
  const moved = JSON.stringify((await tableSets(page)).map((s) => s.pos));
  await page.click('[data-testid="undo"]');
  const restored = JSON.stringify((await tableSets(page)).map((s) => s.pos));
  check(moved !== start && restored === start, `${label}: undo turn restores turn-start positions (${moved} -> ${restored})`);
  await page.screenshot({ path: `${OUT}placement-committed-${vw}x${vh}.png` });

  // 9. Tap-to-move also inserts: tap a rack tile, then tap a tile on the table.
  const spare = await page.getAttribute('[data-testid="rack"] [data-tile]', 'data-tile');
  await page.click(tile(spare));
  await page.click(boardTile('teal.10.1'));
  const withSpare = (await tableSets(page)).find((s) => s.tiles.includes('teal.10.1'));
  check(withSpare?.tiles[withSpare.tiles.indexOf('teal.10.1') - 1] === spare, `${label}: tap a tile, then tap a table tile, inserts it before that tile (${withSpare?.tiles.join(' ')})`);
  await page.click('[data-testid="undo"]');
}

async function playToEnd(page, n, label) {
  await page.check('[data-testid="autopilot"]');
  await page.waitForSelector('[data-testid="results"]', { timeout: 240000 });
  const rows = await page.$$eval('[data-testid="standing"]', (els) => els.map((e) => e.textContent));
  check(rows.length === n, `${label}: results list all ${n} players in rank order`);
  const scores = await page.$$eval('[data-testid="standing"] .score', (els) => els.map((e) => Number(e.textContent.replace('+', ''))));
  check(scores.reduce((a, b) => a + b, 0) === 0, `${label}: round scores sum to zero (${scores.join(', ')})`);
}

async function waitTurns(page, minTurn) {
  await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) >= t, minTurn, { timeout: 120000 });
}

// ---------------------------------------------------------------- 6 players, 1280x720
if (want('core')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await startGame(page, 6, 'e2e6');
  await checkLayout(page, '6p 1280x720', 6, 1280, 720);
  await checkDeal(page, '6p 1280x720');
  await myTurn(page);
  await page.screenshot({ path: `${OUT}6p-start-1280x720.png` });
  await dragDemo(page, '6p 1280x720');
  await rackSlotDemo(page, '6p 1280x720');
  await sortDemo(page, '6p 1280x720');
  // Watch a stretch of real play (human draws on its turns) to reach mid-game.
  await page.check('[data-testid="autopilot"]');
  await waitTurns(page, 30);
  await page.uncheck('[data-testid="autopilot"]');
  await myTurn(page);
  await page.screenshot({ path: `${OUT}6p-midgame-1280x720.png` });
  await playToEnd(page, 6, '6p 1280x720');
  await page.screenshot({ path: `${OUT}6p-results-1280x720.png` });
  check(errors.length === 0, `6p: no page errors ${errors.join(' | ')}`);
  await page.close();
}

// ---------------------------------------------------------------- 4 players, 1280x720 (start of game)
if (want('core')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await startGame(page, 4, 'e2e4');
  await checkLayout(page, '4p 1280x720', 4, 1280, 720);
  await checkDeal(page, '4p 1280x720');
  await myTurn(page);
  await page.screenshot({ path: `${OUT}4p-start-1280x720.png` });
  await rackSlotDemo(page, '4p 1280x720');
  check(errors.length === 0, `4p: no page errors ${errors.join(' | ')}`);
  await page.close();
}

// ---------------------------------------------------------------- 5 players, 1280x720
if (want('core')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await startGame(page, 5, 'e2e5');
  await checkLayout(page, '5p 1280x720', 5, 1280, 720);
  await dragDemo(page, '5p 1280x720');
  await page.check('[data-testid="autopilot"]');
  await waitTurns(page, 20);
  await page.screenshot({ path: `${OUT}5p-midgame-1280x720.png` });
  await playToEnd(page, 5, '5p 1280x720');
  await page.screenshot({ path: `${OUT}5p-results-1280x720.png` });
  check(errors.length === 0, `5p: no page errors ${errors.join(' | ')}`);
  await page.close();
}

// ---------------------------------------------------------------- 6 players, phone width (touch)
if (want('core')) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await startGame(page, 6, 'e2e6phone');
  await checkLayout(page, '6p 390x844', 6, 390, 844);
  await checkDeal(page, '6p 390x844');
  await myTurn(page);
  await page.screenshot({ path: `${OUT}6p-start-390x844.png` });
  await touchDragDemo(page, '6p 390x844');
  await sortDemo(page, '6p 390x844');
  await page.check('[data-testid="autopilot"]');
  await waitTurns(page, 30);
  await page.uncheck('[data-testid="autopilot"]');
  await myTurn(page);
  await page.screenshot({ path: `${OUT}6p-midgame-390x844.png` });
  await playToEnd(page, 6, '6p 390x844');
  await page.screenshot({ path: `${OUT}6p-results-390x844.png` });
  await ctx.close();
}

// ---------------------------------------------------------------- narrow phones: every top-bar control stays on screen
if (want('topbar')) {
  for (const [vw, vh] of [
    [320, 700],
    [360, 740],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await openSolo(page, `${BASE}/?seed=e2enarrow&speed=fast`);
    await page.click('[data-testid="count-4"]');
    await page.click('[data-testid="start"]');
    await page.waitForSelector('[data-testid="game"]');
    const bar = await page.evaluate(() =>
      [...document.querySelectorAll('.topbar button, .topbar input, .topbar label')]
        .filter((e) => e.getClientRects().length)
        .map((e) => {
          const b = e.getBoundingClientRect();
          // Reachable: inside the viewport, and the control itself is what a tap at its centre hits.
          const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
          return { id: e.dataset.testid || e.className, inside: b.left >= 0 && b.top >= 0 && b.right <= innerWidth + 0.5 && b.bottom <= innerHeight + 0.5, hit: !!hit && (hit === e || e.contains(hit) || hit.contains(e)) };
        }),
    );
    const bad = bar.filter((c) => !c.inside || !c.hit).map((c) => c.id);
    const docW = await page.evaluate(() => document.documentElement.scrollWidth);
    check(bar.length >= 8 && bad.length === 0 && docW <= vw, `top bar ${vw}x${vh}: all ${bar.length} controls inside the viewport and tappable, no sideways scroll (${docW}px${bad.length ? `; off: ${bad.join(', ')}` : ''})`);
    await page.screenshot({ path: `${OUT}topbar-${vw}x${vh}.png` });
    await ctx.close();
  }
}

// ---------------------------------------------------------------- home: mode choice, Back, invite link
async function homeChecks(page, vw, vh) {
  const label = `home ${vw}x${vh}`;
  await page.goto(BASE);
  await page.waitForSelector('[data-testid="home"]');
  const cards = await page.$$eval('[data-testid^="mode-"]', (els) => els.map((e) => ({ id: e.dataset.testid, text: e.textContent, ...e.getBoundingClientRect().toJSON() })));
  const [solo, friends] = ['mode-solo', 'mode-friends'].map((id) => cards.find((c) => c.id === id));
  check(cards.length === 2 && /Play solo/.test(solo?.text) && /Play with friends/.test(friends?.text), `${label}: shows exactly the two choices "Play solo" and "Play with friends"`);
  const inside = cards.every((b) => b.x >= 0 && b.y >= 0 && b.x + b.width <= vw + 0.5 && b.y + b.height <= vh + 0.5);
  const sameSize = Math.abs(solo.width - friends.width) < 1 && Math.abs(solo.height - friends.height) < 1;
  const arranged = vw > 560 ? Math.abs(solo.y - friends.y) < 1 && solo.x < friends.x : Math.abs(solo.x - friends.x) < 1 && solo.y < friends.y;
  check(inside && sameSize && arranged && solo.height >= 120, `${label}: both choices equal (${Math.round(solo.width)}x${Math.round(solo.height)}), ${vw > 560 ? 'side by side' : 'stacked'}, inside the viewport`);
  const others = await page.$$eval('[data-testid="home"] button, [data-testid="home"] input, [data-testid="home"] select, [data-testid="home"] a', (els) => els.filter((e) => !e.dataset.testid?.startsWith('mode-') && !e.dataset.testid?.startsWith('lang-') && e.dataset.testid !== 'sound-toggle' && e.dataset.testid !== 'theme' && e.dataset.testid !== 'a11y' && e.dataset.testid !== 'tutorial').length);
  check(others === 0, `${label}: nothing else on the home screen to click besides the tutorial, the language switch, the sound toggle, the theme button and the Accessibility button (${others} other controls)`);
  const tut = await page.$eval('[data-testid="tutorial"]', (e) => ({ text: e.textContent, lines: e.querySelector('.tutorial-entry-title').getClientRects().length, ...e.getBoundingClientRect().toJSON() }));
  check(/Tutorial/.test(tut.text) && tut.lines === 1 && tut.y >= solo.y + solo.height && tut.y + tut.height <= vh + 0.5 && tut.x + tut.width <= vw + 0.5, `${label}: a Tutorial entry sits under the two choices, inside the viewport`);
  const hscroll = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check(!hscroll, `${label}: no sideways scroll`);
  await page.screenshot({ path: `${OUT}home-${vw}x${vh}.png` });

  // Solo path, Back, friends path, Back.
  await page.click('[data-testid="mode-solo"]');
  await page.waitForSelector('[data-testid="solo-setup"]');
  check((await page.$('[data-testid="start"]')) !== null && (await page.$('[data-testid="create-room"]')) === null, `${label}: "Play solo" opens the solo setup, with no online section`);
  await page.click('[data-testid="back"]');
  await page.waitForSelector('[data-testid="home"]');
  await page.click('[data-testid="mode-friends"]');
  await page.waitForSelector('[data-testid="friends"]');
  const friendsUi = await Promise.all(['name', 'create-room', 'room-code', 'join-room'].map((t) => page.$(`[data-testid="${t}"]`)));
  check(friendsUi.every(Boolean) && (await page.$('[data-testid="start"]')) === null, `${label}: "Play with friends" opens name, Create room and Join room with a code field`);
  if (vw === 390) await page.screenshot({ path: `${OUT}friends-${vw}x${vh}.png` });
  // "Just watch": a spectator's way into a room, with its eye icon, on one line inside the screen; it needs a name and a code too.
  const watchBtn = await page.$eval('[data-testid="watch-room"]', (e) => ({ text: e.textContent.trim(), icon: !!e.querySelector('svg.icon'), ...e.getBoundingClientRect().toJSON() })).catch(() => null);
  check(!!watchBtn && watchBtn.text === 'Just watch' && watchBtn.icon && watchBtn.x >= 0 && watchBtn.x + watchBtn.width <= vw + 0.5 && watchBtn.height < 56, `${label}: the join form offers "Just watch" with an eye icon, on screen and on one line`);
  await page.click('[data-testid="watch-room"]');
  const askName = (await page.textContent('[data-testid="net-error"]').catch(() => '')) ?? '';
  await page.fill('[data-testid="name"]', 'Wes');
  await page.click('[data-testid="watch-room"]');
  const askCode = (await page.textContent('[data-testid="net-error"]').catch(() => '')) ?? '';
  check(/name/.test(askName) && /code/.test(askCode) && (await page.$('[data-testid="friends"]')) !== null, `${label}: "Just watch" without a name or a code asks for them ("${askName}" / "${askCode}")`);
  await page.fill('[data-testid="name"]', '');
  await page.click('[data-testid="join-room"]');
  check(/name/.test((await page.textContent('[data-testid="net-error"]').catch(() => '')) ?? ''), `${label}: joining without a name asks for one`);
  await page.click('[data-testid="back"]');
  check((await page.waitForSelector('[data-testid="home"]', { timeout: 2000 }).catch(() => null)) !== null, `${label}: Back returns to home from both screens`);
}
if (want('core')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await homeChecks(page, 1280, 720);
  await page.click('[data-testid="mode-friends"]');
  await page.screenshot({ path: `${OUT}friends-1280x720.png` });

  // Invite link: skips home, lands on the friends screen with the code filled in and the notice.
  await page.goto(`${BASE}/?room=AB2CD`);
  await page.waitForSelector('[data-testid="friends"]');
  const code = await page.inputValue('[data-testid="room-code"]');
  const notice = await page.textContent('[data-testid="invite"]').catch(() => '');
  check((await page.$('[data-testid="home"]')) === null && code === 'AB2CD' && notice.includes('You were invited to room AB2CD'), `invite link opens the join screen with code ${code} and "${notice}"`);
  await page.screenshot({ path: `${OUT}friends-invited-1280x720.png` });
  await page.click('[data-testid="back"]');
  await page.waitForSelector('[data-testid="home"]');
  check(!new URL(page.url()).searchParams.has('room'), 'Back from an invite drops ?room from the address');

  // The name is remembered across modes: typed in solo, offered again on the friends screen and vice versa.
  await page.click('[data-testid="mode-solo"]');
  await page.fill('[data-testid="name"]', 'Dana');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await page.click('[data-testid="quit"]');
  check((await page.waitForSelector('[data-testid="home"]', { timeout: 2000 }).catch(() => null)) !== null, 'quitting a solo game returns to home');
  await page.click('[data-testid="mode-friends"]');
  const remembered = await page.inputValue('[data-testid="name"]');
  await page.fill('[data-testid="name"]', 'Eli');
  await page.click('[data-testid="create-room"]'); // dev server has no room host: Cancel walks back home
  await page.click('text=Cancel');
  await page.waitForSelector('[data-testid="home"]');
  await page.reload();
  await page.click('[data-testid="mode-solo"]');
  const soloName = await page.inputValue('[data-testid="name"]');
  check(remembered === 'Dana' && soloName === 'Eli', `last name is remembered across modes (friends shows "${remembered}", solo after reload shows "${soloName}")`);
  check(errors.length === 0, `home: no page errors ${errors.join(' | ')}`);
  await page.close();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await homeChecks(await ctx.newPage(), 390, 844);
  await ctx.close();
}

// ---------------------------------------------------------------- turn timer (30 s): timeout draws and passes
if (want('core')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await openSolo(page, `${BASE}/?seed=timer&speed=fast&timer=30`);
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await myTurn(page);
  const before = await page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length);
  const turn = await page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));
  // Put a tile on the table, then let the clock run out: the table must roll back and a tile be drawn.
  await page.click('[data-testid="rack"] [data-tile]');
  const tap = await cellPoint(page, 2, 3);
  await page.mouse.click(tap.x, tap.y);
  check((await tableSets(page)).some((s) => s.pos === '2-3'), 'timer: tap a tile, then tap a table cell to place it there');
  const shown = await page.$eval('[data-testid="me-card"] [data-testid="my-countdown"]', (e) => e.textContent);
  await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, turn, { timeout: 40000 });
  const log = await page.$eval('.log .latest', (e) => e.textContent);
  await page.waitForTimeout(200);
  const after = await page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length);
  check(/^\d+$/.test(shown) && Number(shown) <= 30 && log.includes('ran out of time'), `timer: countdown shown (${shown}) and timeout logged ("${log}")`);
  check(after === before + 1, `timer: table rolled back and one tile drawn (${before} -> ${after})`);
  await page.close();
}

// ---------------------------------------------------------------- free placement on the table
if (want('core')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await placementDemo(page, 1280, 720);
  check(errors.length === 0, `placement 1280x720: no page errors ${errors.join(' | ')}`);
  await page.close();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const phone = await ctx.newPage();
  await placementDemo(phone, 390, 844);
  await ctx.close();
}

// ---------------------------------------------------------------- auto-compact after End turn + "your turn" cue
/**
 * Stage a turn in which the player has spread the (compact) committed table out
 * over the grid and laid down one more set far away: the working table overflows
 * the visible area. kind 'mid' = 35 tiles (4 players), 'crowded' = 107 tiles (6 players).
 */
async function stageOverflow(page, kind) {
  return page.evaluate((kind) => {
    const T = window.__tilewise;
    const s = T.getState();
    const COLORS = ['teal', 'coral', 'amber', 'plum'];
    const run = (c, a, b, copy) => Array.from({ length: b - a + 1 }, (_, k) => `${c}.${a + k}.${copy}`);
    const sets = [];
    const spans = kind === 'crowded' ? [[1, 4], [5, 8], [9, 12]] : [[1, 4], [6, 9]];
    for (const copy of kind === 'crowded' ? [1, 2] : [1]) for (const c of COLORS) for (const [a, b] of spans) sets.push(run(c, a, b, copy));
    if (kind === 'crowded') sets.push(run('teal', 1, 4, 3), run('coral', 1, 4, 3));
    const played = ['teal.13.1', 'coral.13.1', 'amber.13.1'];
    // Committed: packed 20 wide (as the engine leaves it). Working: the same rows, spread out to the right with
    // wide gaps and an empty row between every two rows (compaction may only change spacing, so rows are kept).
    const packed = [];
    let r = 0;
    let c = 0;
    for (const x of sets) {
      if (c > 0 && c + x.length > 20) (r += 1), (c = 0);
      packed.push({ r, c });
      c += x.length + 1;
    }
    const sprawl = packed.map((p) => ({ r: 2 * p.r + 1, c: 4 + Math.round((p.c * 8) / 5) }));
    r = 2 * r + 3;
    const used = new Set([...sets.flat(), ...played]);
    const rest = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !used.has(t));
    const extra = rest.splice(0, 4);
    const per = Math.min(14, Math.floor((rest.length - 6) / (s.players.length - 1)));
    const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? [...played, ...extra] : rest.splice(0, per), hasMelded: true }));
    const table = [...sets.map((x) => [...x]), [...played]];
    const pos = [...sprawl, { r, c: 30 }];
    T.replace({ ...s, players, pool: rest, current: 0, table: sets, tablePos: packed, working: { table, rack: [...extra], pos }, phase: 'playing', error: null, result: null });
    return { table, pos, tiles: table.flat().length };
  }, kind);
}

/** Scroll extents of the table and how many table tiles are outside it (or outside the window). */
const fitCheck = (page) =>
  page.evaluate(() => {
    const b = document.querySelector('[data-testid="board"]');
    const bb = b.getBoundingClientRect();
    const tiles = [...b.querySelectorAll('[data-tile]')].map((t) => t.getBoundingClientRect());
    const out = tiles.filter((r) => r.left < bb.left - 0.5 || r.right > bb.right + 0.5 || r.top < bb.top - 0.5 || r.bottom > bb.bottom + 0.5 || r.right > innerWidth || r.bottom > innerHeight).length;
    return { sw: b.scrollWidth, cw: b.clientWidth, sh: b.scrollHeight, ch: b.clientHeight, n: tiles.length, out, cell: Number(document.querySelector('[data-testid="table-grid"]').dataset.cw) };
  });
const fitText = (f) => `${f.sw}/${f.cw} x ${f.sh}/${f.ch}px, ${f.n} tiles, ${f.out} outside, cell ${f.cell}px`;
const fitsNoScroll = (f) => f.sw <= f.cw && f.sh <= f.ch && f.out === 0;
const turnNow = (page) => page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));

async function autoCompactDemo(page, vw, vh, kind) {
  const n = kind === 'crowded' ? 6 : 4;
  const label = `auto-compact ${kind} ${vw}x${vh}`;
  await openSolo(page, `${BASE}/?seed=compact-${kind}&speed=relaxed`);
  await page.click(`[data-testid="count-${n}"]`);
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  check(await page.isChecked('[data-testid="auto-fit"]'), `${label}: Auto (fit table) is on by default`);
  const staged = await stageOverflow(page, kind);
  await myTurn(page);
  await page.waitForTimeout(400);
  const before = await fitCheck(page);
  check(before.sw > before.cw || before.sh > before.ch, `${label}: the ${staged.tiles}-tile table the player built overflows before End turn (${fitText(before)})`);
  await page.screenshot({ path: `${OUT}compact-${kind}-before-${vw}x${vh}.png` });
  const turn = await turnNow(page);
  await page.click('[data-testid="end-turn"]');
  await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, turn);
  await page.waitForTimeout(450); // glide
  const st = await page.evaluate(() => window.__tilewise.getState());
  const inside = st.tablePos.every((p, i) => p.r < 6 || kind === 'crowded') && st.tablePos.every((p, i) => p.c + st.table[i].length <= 20);
  check(inside, `${label}: committed positions were compacted into the 20-column logical table (${st.table.length} sets, ${Math.max(...st.tablePos.map((p) => p.r)) + 1} rows)`);
  const after = await fitCheck(page);
  check(fitsNoScroll(after), `${label}: after End turn the table has no scrollbars and every tile is visible (${fitText(after)})`);
  await page.screenshot({ path: `${OUT}compact-${kind}-after-${vw}x${vh}.png` });
  // Back on our turn (spare row/column for dropping) it still fits. (On the crowded table a computer player with
  // a short rack may go out, so hand the turn straight back from the committed state instead of waiting for them.)
  if (kind === 'crowded')
    await page.evaluate(() => {
      const T = window.__tilewise;
      const s = T.getState();
      T.replace({ ...s, current: 0, working: { table: s.table.map((x) => [...x]), rack: [...s.players[0].rack], pos: s.tablePos.map((p) => ({ ...p })) } });
    });
  await page.waitForFunction(() => document.querySelector('[data-testid="status"]')?.textContent?.startsWith('Your turn'), null, { timeout: 30000 });
  await page.waitForTimeout(450);
  const mine = await fitCheck(page);
  check(fitsNoScroll(mine), `${label}: on the next own turn it still fits without scrolling (${fitText(mine)})`);
}

async function autoOffDemo(page, vw, vh) {
  const label = `auto off ${vw}x${vh}`;
  await openSolo(page, `${BASE}/?seed=compact-off&speed=relaxed`);
  await page.click('[data-testid="count-4"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await page.uncheck('[data-testid="auto-fit"]');
  const staged = await stageOverflow(page, 'mid');
  await myTurn(page);
  await page.waitForTimeout(300);
  const cell0 = (await fitCheck(page)).cell;
  const turn = await turnNow(page);
  await page.click('[data-testid="end-turn"]');
  // Read the committed state the moment the turn passes (computer players think for 1.4s here).
  const committed = await page.waitForFunction((t) => {
    const s = window.__tilewise.getState();
    return s.turn > t ? { table: s.table, pos: s.tablePos } : null;
  }, turn).then((h) => h.jsonValue());
  await page.waitForTimeout(400);
  const after = await fitCheck(page);
  const same = JSON.stringify(committed.pos) === JSON.stringify(staged.pos) && JSON.stringify(committed.table.map((x) => [...x].sort())) === JSON.stringify(staged.table.map((x) => [...x].sort()));
  check(same, `${label}: with Auto off End turn commits the sprawled layout untouched`);
  check(after.cell === cell0 && (after.sw > after.cw || after.sh > after.ch), `${label}: ...and nothing resizes: tile cell stays ${cell0}px and the table still scrolls (${fitText(after)})`);
  await page.check('[data-testid="auto-fit"]');
  await page.waitForTimeout(400);
  const back = await fitCheck(page);
  check(back.cell < cell0, `${label}: turning Auto back on shrinks the tiles to fit the committed table (${cell0} -> ${back.cell}px)`);
}

/** Pass the turn to the computer player and let it come back: the cue must fire when it arrives. */
async function turnComesBack(page) {
  await page.waitForFunction(() => !document.querySelector('[data-testid="turn-banner"]'), null, { timeout: 5000 });
  await page.evaluate(() => {
    const T = window.__tilewise;
    const s = T.getState();
    T.replace({ ...s, current: 1, turn: s.turn + 1, working: { table: [], rack: [...s.players[1].rack], pos: [] }, table: [], tablePos: [] });
  });
  await page.waitForSelector('[data-testid="turn-banner"]', { timeout: 15000 });
  return Date.now();
}

/**
 * Record the next turn banner inside the page (window.__banner): when it mounts and unmounts (page time), its animation,
 * and pointer moves of an active drag that pass over it. Page-side, so a short-lived banner is never missed by a
 * lookup that comes too late, whatever the test driver's speed.
 */
const watchBanner = (page, { afterTurn = -1 } = {}) =>
  page.evaluate((afterTurn) => {
    const rec = (window.__banner = { shown: 0, hidden: 0, anim: null, overDuringDrag: 0 });
    // With afterTurn, a banner that comes up while the game is still on that turn (or earlier) is not the one wanted.
    const turnNow = () => Number(document.querySelector('[data-testid="game"]')?.dataset.turn ?? -1);
    new MutationObserver(() => {
      const b = document.querySelector('[data-testid="turn-banner"]');
      if (b && !rec.shown && turnNow() > afterTurn) {
        rec.shown = performance.now();
        rec.anim = getComputedStyle(b).animationName;
      }
      if (!b && rec.shown && !rec.hidden) rec.hidden = performance.now();
    }).observe(document.body, { childList: true, subtree: true });
    // elementsFromPoint skips pointer-events: none, so hit-test the banner's box directly.
    window.addEventListener(
      'pointermove',
      (e) => {
        const r = document.querySelector('[data-testid="turn-banner"]')?.getBoundingClientRect();
        if (e.buttons && r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) rec.overDuringDrag++;
      },
      true,
    );
  }, afterTurn);

/** The "Your turn" banner: appears when the turn comes back, lets a drag through, and goes away by itself. */
async function turnCueDemo(page, vw, vh, { reduced = false } = {}) {
  const label = `your-turn cue ${vw}x${vh}${reduced ? ' (reduced motion)' : ''}`;
  await openSolo(page, `${BASE}/?seed=cue&speed=fast`);
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  // The first turn's own cue may still be on screen or yet to come: record only the banner of a later turn.
  await myTurn(page);
  const firstTurn = await page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));
  // Record, inside the page, when the banner mounts and unmounts and whether pointer moves of an active drag pass
  // over it. Judging by these page-side timestamps (not by Playwright round trips) keeps the check independent of how
  // slow the test driver is on a loaded machine.
  await watchBanner(page, { afterTurn: firstTurn });
  // A player is mid-drag (rearranging their rack) when the turn arrives: start the drag first.
  const id = await page.getAttribute('[data-testid="rack"] [data-tile]', 'data-tile');
  const from = await page.locator(`[data-testid="rack"] [data-tile="${id}"]`).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y - 10, { steps: 2 });
  await turnComesBack(page);
  const cue = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="turn-banner"]');
    const rack = document.querySelector('[data-testid="rack"]');
    const me = document.querySelector('[data-testid="me-card"]');
    const box = b.getBoundingClientRect();
    const board = document.querySelector('[data-testid="board"]').getBoundingClientRect();
    const timing = b.getAnimations()[0]?.effect.getComputedTiming();
    return {
      // How long the banner is visible: its animation's active time, ending hidden (fill forwards).
      visibleMs: timing ? timing.delay + timing.activeDuration : null,
      fill: timing?.fill,
      text: b.textContent.trim(),
      pe: getComputedStyle(b).pointerEvents,
      anim: getComputedStyle(b).animationName,
      rackAnim: rack.classList.contains('cue') ? getComputedStyle(rack).animationName : '(no cue class)',
      meAnim: me.classList.contains('cue') ? getComputedStyle(me).animationName : '(no cue class)',
      rackGlow: getComputedStyle(rack).boxShadow.includes('240, 184, 74'),
      off: [Math.round(box.left + box.width / 2 - (board.left + board.width / 2)), Math.round(box.top + box.height / 2 - (board.top + board.height / 2))],
      x: box.left + box.width / 2,
      y: box.top + box.height / 2,
    };
  });
  // Carry the drag over the banner onto the table cell under its centre, and drop there.
  await page.mouse.move(cue.x, cue.y, { steps: 3 });
  await page.mouse.up();
  const landed = (await tableSets(page)).some((x) => x.tiles.includes(id));
  check(cue.text === 'Your turn' && cue.pe === 'none' && Math.abs(cue.off[0]) <= 10 && Math.abs(cue.off[1]) <= 10, `${label}: a "Your turn" banner appears centred over the table when the turn arrives, with pointer-events none (offset ${cue.off})`);
  if (reduced) check(cue.anim === 'turn-banner-fade' && cue.rackAnim === 'none' && cue.meAnim === 'none', `${label}: reduced motion: banner only fades, no rack/card shake (${cue.anim}, rack ${cue.rackAnim}, card ${cue.meAnim})`);
  else check(cue.anim === 'turn-banner' && cue.rackAnim === 'turn-shake' && cue.meAnim === 'turn-shake', `${label}: banner pops in, rack and player card shake (${cue.anim}, rack ${cue.rackAnim}, card ${cue.meAnim})`);
  check(cue.rackGlow, `${label}: the rack border is highlighted for the turn`);
  // The banner hides itself with its CSS animation (compositor-driven, ends at opacity 0 / visibility hidden), so what
  // the player sees does not depend on main-thread timing; the element is then removed by a timer. Wait on that state.
  const ended = await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="turn-banner"]');
    return !b || (getComputedStyle(b).visibility === 'hidden' && getComputedStyle(b).opacity === '0');
  }, null, { timeout: 5000 }).then(() => true, () => false);
  const removed = await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached', timeout: 5000 }).then(() => true, () => false);
  const rec = await page.evaluate(() => window.__banner);
  check(rec.overDuringDrag > 0 && landed, `${label}: a drag in progress when the banner appears passes over it (${rec.overDuringDrag} pointer moves on the banner) and drops ${id} on the table`);
  check(cue.visibleMs !== null && cue.visibleMs <= 1500 && cue.fill === 'forwards' && ended && removed, `${label}: the banner is visible for ${cue.visibleMs} ms (its animation ends hidden), then removed by itself (element on the page ${Math.round(rec.hidden - rec.shown)} ms)`);
  // Undo does not re-fire it.
  await page.click('[data-testid="undo"]');
  // Once the undo has landed (the tile is back in the rack), a re-fired cue would be up within a frame or two.
  const back = await until(page, (id) => !!document.querySelector(`[data-testid="rack"] [data-tile="${id}"]`), id);
  await frames(page, 3);
  check(back && !(await page.$('[data-testid="turn-banner"]')), `${label}: Undo turn does not bring the banner back (undo applied: ${back})`);
  // Once more, for the screenshot.
  await turnComesBack(page);
  await page.screenshot({ path: `${OUT}turn-banner-${vw}x${vh}${reduced ? '-reduced' : ''}.png` });
}

if (want('core')) {
  for (const [vw, vh, phone] of [
    [1280, 720, false],
    [390, 844, true],
  ]) {
    const ctx = await browser.newContext(phone ? { viewport: { width: vw, height: vh }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: vw, height: vh } });
    const page = await ctx.newPage();
    await autoCompactDemo(page, vw, vh, 'mid');
    await autoCompactDemo(page, vw, vh, 'crowded');
    await autoOffDemo(page, vw, vh);
    await ctx.close();
  }
}
if (want('cue')) {
  for (const [vw, vh, phone] of [
    [1280, 720, false],
    [390, 844, true],
  ]) {
    const ctx = await browser.newContext(phone ? { viewport: { width: vw, height: vh }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: vw, height: vh } });
    await turnCueDemo(await ctx.newPage(), vw, vh);
    await ctx.close();
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  await turnCueDemo(await ctx.newPage(), 1280, 720, { reduced: true });
  await ctx.close();
}

// ---------------------------------------------------------------- crowded 160-tile table + 30-tile rack
async function crowded(page, label, file) {
  await startGame(page, 6, 'crowd');
  await page.evaluate(() => {
    const E = window.__engine;
    const T = window.__tilewise;
    // Play bots until most of the 160 tiles are on the table.
    let best = null;
    for (let g = 0; g < 40 && !best; g++) {
      let s = E.createGame({ seed: `crowd-${g}`, firstSeat: 0, players: T.getState().players.map((p) => ({ name: p.name, isBot: true })) });
      while (s.phase === 'playing') {
        const prev = s;
        for (const a of E.botActions(s)) s = E.reducer(s, a);
        if (s.table.flat().length >= 110 && s.phase === 'playing' && s.current === 0) {
          best = s;
          break;
        }
        if (s.phase !== 'playing') best = prev.table.flat().length >= 110 ? null : null;
      }
    }
    if (!best) throw new Error('no crowded state found');
    // Give the human a 30-tile hand (top up from the pool, then from other racks).
    const players = best.players.map((p) => ({ ...p, isBot: p.seat !== 0 }));
    let rack = [...players[0].rack];
    let pool = [...best.pool];
    while (rack.length < 30 && pool.length) rack.push(pool.pop());
    for (const p of players.slice(1)) while (rack.length < 30 && p.rack.length > 2) rack.push(p.rack.pop());
    players[0] = { ...players[0], rack, hasMelded: true, name: 'You' };
    T.replace({ ...best, players, pool, working: { table: best.table.map((x) => [...x]), rack: [...rack], pos: best.tablePos.map((p) => ({ ...p })) } });
  });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="board"] [data-tile]').length >= 110, null, { timeout: 5000 }).catch(() => {});
  const tableTiles = await page.$$eval('[data-testid="board"] [data-tile]', (e) => e.length);
  const rackTiles = await page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length);
  await page.screenshot({ path: `${OUT}${file}-scroll.png` });
  const scrollable = await page.$eval('[data-testid="board"]', (e) => e.scrollHeight > e.clientHeight);
  await page.click('[data-testid="fit"]');
  await page.waitForTimeout(200);
  await page.click('[data-testid="fit"]');
  await page.waitForTimeout(200);
  const fits = await page.$eval('[data-testid="board"]', (e) => ({ sh: e.scrollHeight, ch: e.clientHeight }));
  await page.screenshot({ path: `${OUT}${file}-fit.png` });
  const rackBox = await page.$eval('[data-testid="rack"]', (e) => ({ sw: e.scrollWidth, cw: e.clientWidth, cols: Number(e.dataset.cols), rows: new Set([...e.querySelectorAll('[data-slot]')].map((s) => s.dataset.slot.split('-')[0])).size }));
  const boardBox = await page.$eval('[data-testid="board"]', (e) => e.getBoundingClientRect().height);
  check(tableTiles >= 110, `${label}: ${tableTiles} tiles on the table`);
  check(rackTiles === 30 && rackBox.rows === 2 && rackBox.cols >= 15, `${label}: rack holds ${rackTiles} tiles in ${rackBox.rows} rows x ${rackBox.cols} columns (scrolls sideways: ${rackBox.sw > rackBox.cw})`);
  check(scrollable || fits.sh <= fits.ch + 2, `${label}: crowded board scrolls (${scrollable}) and Fit zooms it to ${fits.sh}/${fits.ch}px`);
  // The whole hand is reachable: scroll the tray to its end and the last column is visible.
  const lastVisible = await page.$eval('[data-testid="rack"]', (e) => {
    e.scrollLeft = e.scrollWidth;
    const last = [...e.querySelectorAll('[data-slot]')].pop().getBoundingClientRect();
    const box = e.getBoundingClientRect();
    return last.right <= box.right + 1 && last.left >= box.left - 1;
  });
  check(lastVisible, `${label}: the last rack column scrolls into view`);
  check(boardBox >= 150, `${label}: board keeps ${Math.round(boardBox)}px height next to a 30-tile rack`);
  // Fit frames every placed set: after Fit, all sets are inside the visible table.
  await page.click('[data-testid="fit"]');
  await page.waitForTimeout(200);
  const framed = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="board"]').getBoundingClientRect();
    const sets = [...document.querySelectorAll('[data-testid="board"] [data-testid="set"]')].map((e) => e.getBoundingClientRect());
    return { n: sets.length, out: sets.filter((r) => r.left < b.left - 1 || r.right > b.right + 1 || r.top < b.top - 1 || r.bottom > b.bottom + 1).length };
  });
  check(framed.out === 0 || framed.n === 0, `${label}: Fit frames all ${framed.n} sets (${framed.out} outside)`);
  // Still usable: drop a rack tile on a free cell below the sets, then take it back.
  // The first free cell with room on both sides, wherever the seeded deal left one (not a fixed row
  // under the lowest set: near the board's bottom edge the drag auto-scrolls and the drop moves a row).
  const spot = await freeSpot(page, 1);
  const id = await page.getAttribute('[data-testid="rack"] [data-tile]', 'data-tile');
  await dragToCell(page, `[data-testid="rack"] [data-tile="${id}"]`, spot.r, spot.c);
  const placed = (await tableSets(page)).find((s) => s.tiles.includes(id));
  check(placed?.pos === `${spot.r}-${spot.c}`, `${label}: a tile dropped on a free cell of the crowded table lands there (${placed?.pos})`);
  await page.click('[data-testid="undo"]');
  // Zoom still works.
  const tw0 = await page.$eval('[data-testid="table-grid"]', (e) => Number(e.dataset.cw));
  await page.click('[data-testid="zoom-in"]');
  const tw1 = await page.$eval('[data-testid="table-grid"]', (e) => Number(e.dataset.cw));
  check(tw1 > tw0, `${label}: zoom in enlarges the table cells (${tw0} -> ${tw1}px)`);
}
if (want('core') || want('crowded')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await crowded(page, 'crowded 1280x720', '6p-crowded-1280x720');
  await checkLayout(page, 'crowded 1280x720', 6, 1280, 720);
  await page.close();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const phone = await ctx.newPage();
  await crowded(phone, 'crowded 390x844', '6p-crowded-390x844');
  await checkLayout(phone, 'crowded 390x844', 6, 390, 844);
  await ctx.close();
}

// ---------------------------------------------------------------- clarity while playing (meld meter, reasons, multi-select, fresh marks, step undo)
/** Stage a turn for seat 0 of a fresh 2-player solo game: a chosen rack, a chosen committed table. */
async function stageTurn(page, { rack, table = [], melded = false, seed = 'clarity' }) {
  await openSolo(page, `${BASE}/?seed=${seed}&speed=relaxed`);
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await page.evaluate(
    ({ rack, table, melded }) => {
      const T = window.__tilewise;
      const E = window.__engine;
      const s = T.getState();
      const used = new Set([...rack, ...table.flat()]);
      const all = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !used.has(t));
      const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? rack : all.slice(0, 14), hasMelded: i === 0 ? melded : true }));
      const l = E.arrangeTable(table, { table: [], pos: [] });
      // A new turn number: a computer move already scheduled for the old turn is dropped instead of playing ours.
      T.replace({ ...s, players, pool: all.slice(14), current: 0, turn: s.turn + 1, table: l.table, tablePos: l.pos, working: { table: l.table.map((x) => [...x]), rack: [...rack], pos: l.pos.map((p) => ({ ...p })) }, undo: undefined, error: null });
    },
    { rack, table, melded },
  );
  await myTurn(page);
}
const rackTile = (id) => `[data-testid="rack"] [data-tile="${id}"]`;
const boardTileSel = (id) => `[data-testid="board"] [data-tile="${id}"]`;
const meter = (page) => page.$eval('[data-testid="meld-meter"]', (e) => ({ points: Number(e.dataset.points), met: e.dataset.met === 'true', color: getComputedStyle(e.querySelector('.meld-fill')).backgroundColor, width: e.querySelector('.meld-fill').style.width })).catch(() => null);

async function clarityDemo(page) {
  const L = 'clarity 1280x720';
  const rack = ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1', 'amber.6.1', 'plum.2.1', 'coral.9.1', 'amber.13.1'];
  await stageTurn(page, { rack, table: [['amber.1.1', 'amber.2.1', 'amber.3.1']] });

  // 1. Opening-meld meter: empty, amber, End turn disabled.
  let m = await meter(page);
  check(m && m.points === 0 && !m.met && (await page.isDisabled('[data-testid="end-turn"]')), `${L}: opening meld meter starts at 0/30 with End turn disabled (${JSON.stringify(m)})`);

  // 2. Multi-select: click one, Ctrl-click another, Shift-click extends a range; drag the block as one.
  await page.click(rackTile('teal.10.1'));
  await page.click(rackTile('teal.12.1'), { modifiers: ['Control'] });
  check((await page.$$eval('[data-testid="rack"] .tile.selected', (e) => e.length)) === 2, `${L}: click + Ctrl-click select two rack tiles`);
  await page.click(rackTile('teal.11.1'), { modifiers: ['Control'] });
  const selLine = await page.textContent('[data-testid="selection-line"]').catch(() => '');
  await page.screenshot({ path: `${OUT}feature-multiselect-1280x720.png` });
  // Drag the middle tile of the selection: the block lands with that tile under the pointer.
  await dragToCell(page, rackTile('teal.11.1'), 2, 6);
  let sets = await tableSets(page);
  const block = sets.find((x) => x.tiles.includes('teal.11.1'));
  check(block?.pos === '2-5' && block.tiles.join() === 'teal.10.1,teal.11.1,teal.12.1' && selLine.includes('3 tiles selected'), `${L}: dragging one of 3 selected tiles moves all three as a block, in order (${block?.pos}: ${block?.tiles.join(' ')}; "${selLine.trim()}")`);

  // 3. The meter fills and turns green at 30; End turn lights up.
  // Read it once the meter's colour transition has run out (not after a guessed delay).
  await page.waitForFunction(() => document.querySelector('[data-testid="meld-meter"] .meld-fill')?.getAnimations().length === 0, null, { timeout: 5000 }).catch(() => {});
  m = await meter(page);
  const endReady = await page.$eval('[data-testid="end-turn"]', (e) => !e.disabled && e.classList.contains('ready'));
  check(m.points === 33 && m.met && m.color === 'rgb(88, 201, 154)' && endReady, `${L}: meter shows 33 and turns green once the meld reaches 30, End turn enabled (${JSON.stringify(m)})`);
  await page.screenshot({ path: `${OUT}feature-meld-met-1280x720.png` });

  // 4. This turn's tiles are marked; turn-start table tiles are not.
  const fresh = await page.$$eval('[data-testid="board"] [data-fresh="true"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
  const dot = await page.$eval('[data-testid="board"] [data-fresh="true"]', (e) => getComputedStyle(e, '::after').backgroundColor);
  check(fresh.sort().join() === 'teal.10.1,teal.11.1,teal.12.1' && dot === 'rgb(88, 201, 154)', `${L}: tiles placed this turn carry a green mark, the turn-start set does not (${fresh.join(' ')})`);

  // 5. Why End turn is blocked: a lone tile gets its reason.
  await dragToCell(page, rackTile('coral.5.1'), 4, 1);
  const reason = await page.$$eval('[data-testid="set-reason"]', (e) => e.map((x) => `${x.dataset.code}:${x.textContent}`));
  const blocked = await page.textContent('[data-testid="blocked-reason"]').catch(() => '');
  check(reason.join() === 'too-few:Fewer than 3 tiles' && blocked.includes('Fix the invalid set') && (await page.isDisabled('[data-testid="end-turn"]')), `${L}: an invalid set shows its reason next to it (${reason}) and the dock says why End turn is off ("${blocked}")`);
  // A run with mixed colours: coral 5 + amber 6 + coral 7? use 9: mixed colours / not consecutive.
  await dragToCell(page, rackTile('amber.6.1'), 4, 2);
  const reason2 = await page.$$eval('[data-testid="set-reason"]', (e) => e.map((x) => x.textContent));
  check(reason2.join() === 'Fewer than 3 tiles', `${L}: the reason updates as the set changes (${reason2})`);
  await dragToCell(page, rackTile('coral.9.1'), 4, 3);
  const reason3 = await page.$$eval('[data-testid="set-reason"]', (e) => e.map((x) => `${x.dataset.code}:${x.textContent}`));
  check(reason3.join() === 'run-color:Mixed colours in a run', `${L}: 5-6-9 in two colours: "${reason3}"`);
  await page.screenshot({ path: `${OUT}feature-reasons-1280x720.png` });

  // 6. Step undo: Ctrl+Z takes back one move at a time, Ctrl+Shift+Z redoes, the button works too.
  await page.keyboard.press('Control+z');
  let onTable = await page.$$eval('[data-testid="board"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
  check(!onTable.includes('coral.9.1') && onTable.includes('amber.6.1'), `${L}: Ctrl+Z undoes only the last move (coral 9 back on the rack, amber 6 still out)`);
  await page.keyboard.press('Control+Shift+z');
  onTable = await page.$$eval('[data-testid="board"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
  check(onTable.includes('coral.9.1'), `${L}: Ctrl+Shift+Z redoes it`);
  for (let i = 0; i < 3; i++) await page.click('[data-testid="undo-move"]');
  onTable = await page.$$eval('[data-testid="board"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
  check(onTable.includes('teal.11.1') && !onTable.includes('coral.5.1'), `${L}: the Undo move button steps back three moves, the block stays (${onTable.length} tiles on the table)`);
  await page.click('[data-testid="undo-move"]');
  onTable = await page.$$eval('[data-testid="board"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
  check(!onTable.includes('teal.11.1') && (await page.isDisabled('[data-testid="undo-move"]')), `${L}: one more undoes the block move; nothing left to undo`);

  // 7. Rubber band on the rack: drag a box over the top row's tiles to select them, then drop them on the table.
  const box = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('[data-testid="rack"] [data-slot^="0-"] [data-tile]')].slice(0, 3).map((t) => t.getBoundingClientRect());
    const empty = [...document.querySelectorAll('[data-testid="rack"] [data-slot^="1-"]')].find((s) => !s.querySelector('[data-tile]')).getBoundingClientRect();
    return { x0: tiles[0].left - 3, y0: tiles[0].top - 3, x1: tiles[2].right - 4, y1: tiles[2].bottom - 4, ex: empty.left + empty.width / 2, ey: empty.top + empty.height / 2 };
  });
  // Start in the tray's padding just above-left of the first tile.
  await page.mouse.move(box.x0, box.y0);
  await page.mouse.down();
  await page.mouse.move(box.x1, box.y1, { steps: 8 });
  const bandShown = !!(await page.$('[data-testid="band"]'));
  await page.screenshot({ path: `${OUT}feature-rubberband-1280x720.png` });
  await page.mouse.up();
  const banded = await page.$$eval('[data-testid="rack"] .tile.selected', (e) => e.map((x) => x.dataset.tile));
  check(bandShown && banded.length === 3, `${L}: rubber band over the rack selects ${banded.length} tiles (${banded.join(' ')})`);
  await dragToCell(page, rackTile(banded[0]), 0, 8);
  sets = await tableSets(page);
  const placed = sets.find((x) => x.tiles.includes(banded[0]));
  check(placed?.pos === '0-8' && banded.every((x) => placed.tiles.includes(x)), `${L}: the band selection drags as one block to 0-8 (${placed?.tiles.join(' ')})`);
  // 8. And back: select them on the table (Ctrl-click) and drag to an empty rack slot.
  await page.click(boardTileSel(banded[0]));
  await page.click(boardTileSel(banded[1]), { modifiers: ['Control'] });
  await page.click(boardTileSel(banded[2]), { modifiers: ['Control'] });
  const slotSel = await page.evaluate(() => [...document.querySelectorAll('[data-testid="rack"] [data-slot^="1-"]')].reverse().find((s) => !s.querySelector('[data-tile]')).dataset.slot);
  {
    const from = await page.locator(boardTileSel(banded[1])).boundingBox();
    const to = await page.locator(`[data-slot="${slotSel}"]`).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 20, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
    await page.mouse.up();
  }
  const back = await page.$$eval('[data-testid="board"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
  check(banded.every((x) => !back.includes(x)), `${L}: three of this turn's tiles dragged together from the table back to the rack`);
}

/** Touch: tap to select two rack tiles, then drag one of them; both move. */
async function clarityTouch(page) {
  const L = 'clarity touch 1280x720';
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1'], seed: 'claritytouch' });
  await page.tap(rackTile('teal.10.1'));
  await page.tap(rackTile('teal.11.1'));
  const sel = await page.$$eval('[data-testid="rack"] .tile.selected', (e) => e.length);
  const from = await page.locator(rackTile('teal.11.1')).boundingBox();
  const p = await cellPoint(page, 2, 4);
  const cdp = await page.context().newCDPSession(page);
  const pt = (x, y) => [{ x, y, id: 1 }];
  const fx = from.x + from.width / 2;
  const fy = from.y + from.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(fx, fy) });
  for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(fx + ((p.x - fx) * i) / 10, fy + ((p.y - fy) * i) / 10) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const set = (await tableSets(page)).find((x) => x.tiles.includes('teal.11.1'));
  check(sel === 2 && set?.pos === '2-3' && set.tiles.join() === 'teal.10.1,teal.11.1', `${L}: two taps select two tiles, a touch drag moves both (${set?.pos}: ${set?.tiles.join(' ')})`);
}

if (want('clarity')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await clarityDemo(page);
  check(errors.length === 0, `clarity: no page errors ${errors.join(' | ')}`);
  await page.close();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, hasTouch: true });
  await clarityTouch(await ctx.newPage());
  await ctx.close();
}

// ---------------------------------------------------------------- following other players (glow after a commit, game log, low-tile warning)
async function followDemo(page) {
  const L = 'follow 1280x720';
  // The computer opponent holds a ready opening; give the human 1 tile less than nothing to do: draw and watch.
  await openSolo(page, `${BASE}/?seed=follow&speed=normal&level=normal`); // the seeded scenario was written for the original (Normal) bot
  await page.click('[data-testid="count-3"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await page.evaluate(() => {
    const T = window.__tilewise;
    const s = T.getState();
    const opp = ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.13.1', 'amber.13.1', 'plum.13.1', 'amber.4.1'];
    const all = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !opp.includes(t));
    const players = s.players.map((p, i) => ({ ...p, rack: i === 1 ? opp : i === 2 ? all.slice(14, 16) : all.slice(0, 14), hasMelded: false }));
    T.replace({ ...s, players, pool: all.slice(16), current: 0, table: [], tablePos: [], working: { table: [], rack: [...players[0].rack], pos: [] }, log: [], lastMove: null });
  });
  await myTurn(page);
  // Low-tile warning: Basil (seat 2) holds 2 tiles, Ada (seat 1) 7.
  // His card may have been on turn a moment ago: let its border transition finish before reading the colour.
  await page.waitForSelector('[data-testid="opp-2"][data-few="low"]');
  await page.$eval('[data-testid="opp-2"]', (e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  const few = await page.$eval('[data-testid="opp-2"]', (e) => ({ few: e.dataset.few, badge: e.querySelector('.badge.few')?.textContent, border: getComputedStyle(e).borderTopColor, bg: getComputedStyle(e.querySelector('.badge.few')).backgroundColor }));
  check(few.few === 'low' && few.badge === '2 left' && few.border.includes('180, 140, 255') && few.bg === 'rgb(180, 140, 255)' && !(await page.$('[data-testid="opp-1"][data-few]')), `${L}: a player with 3 or fewer tiles gets a violet card accent and a violet "2 left" badge (${JSON.stringify(few)})`);
  // Draw; Ada then opens with 6 tiles: they glow once the table has settled.
  await page.click('[data-testid="draw"]');
  const glow = await page
    .waitForFunction(() => {
      const g = [...document.querySelectorAll('[data-testid="board"] [data-glow="true"] [data-tile]')].map((e) => e.dataset.tile);
      return g.length ? g : null;
    }, null, { timeout: 15000 })
    .then((h) => h.jsonValue(), () => []);
  // Catch the glow while it is lit rather than at one fixed moment: the next computer move re-renders the
  // board after its think time, which depends on the game's computer-player key.
  const readGlow = () => page.$eval('[data-testid="board"] [data-glow="true"] .tile', (e) => ({ name: getComputedStyle(e).animationName, delay: getComputedStyle(e).animationDelay, shadow: getComputedStyle(e).boxShadow })).catch(() => null);
  const anim = await page
    .waitForFunction(() => {
      const e = document.querySelector('[data-testid="board"] [data-glow="true"] .tile');
      return e && getComputedStyle(e).boxShadow.includes('255, 214, 102');
    }, null, { timeout: 3000, polling: 50 })
    .then(readGlow, readGlow);
  await page.screenshot({ path: `${OUT}feature-glow-1280x720.png` });
  check(glow.length === 6 && anim?.name === 'settle-glow' && anim.delay === '0.34s' && anim.shadow.includes('255, 214, 102'), `${L}: Ada's 6 new tiles glow (after a 0.34 s settle delay) for everyone (${glow.join(' ')}; ${anim?.name} ${anim?.delay})`);
  const gone = await page.waitForFunction(() => !document.querySelector('[data-testid="board"] [data-glow="true"]'), null, { timeout: 6000 }).then(() => true, () => false);
  check(gone, `${L}: the glow ends by itself after a few seconds`);

  // Game log: the top bar keeps the last three, the panel has the whole history newest first.
  const strip = await page.$$eval('[data-testid="log-strip"] span', (e) => e.map((x) => x.textContent));
  await page.click('[data-testid="log-open"]');
  await page.waitForSelector('[data-testid="log-panel"]');
  const entries = await page.$$eval('[data-testid="log-entry"]', (e) => e.map((x) => x.textContent));
  await page.screenshot({ path: `${OUT}feature-log-1280x720.png` });
  check(entries.length >= 2 && entries[entries.length - 1].includes('You drew a tile') && entries.some((x) => x.includes('Ada opened with 6 tiles')) && strip.length <= 3, `${L}: the log panel lists the whole round newest first (${entries.length}: ${entries.slice(0, 3).join(' | ')}); top bar shows ${strip.length}`);
  await page.keyboard.press('Escape');
  check(await page.waitForSelector('[data-testid="log-panel"]', { state: 'detached', timeout: 2000 }).then(() => true, () => false), `${L}: Escape closes the log panel`);

  // One tile left: the strongest state. Wait for your turn first, so no computer move changes Basil's rack meanwhile.
  await myTurn(page);
  await page.evaluate(() => {
    const T = window.__tilewise;
    const s = T.getState();
    const players = s.players.map((p, i) => (i === 2 ? { ...p, rack: p.rack.slice(0, 1) } : p));
    T.replace({ ...s, players });
  });
  // The replaced state renders on React's next pass: wait for it rather than reading the card too early.
  await page.waitForSelector('[data-testid="opp-2"][data-few="last"]', { timeout: 5000 }).catch(() => {});
  const last = await page.$eval('[data-testid="opp-2"]', (e) => ({ few: e.dataset.few, badge: e.querySelector('.badge.few')?.textContent, anim: getComputedStyle(e).animationName, bg: getComputedStyle(e.querySelector('.badge.few')).backgroundColor }));
  await page.screenshot({ path: `${OUT}feature-low-tiles-1280x720.png` });
  check(last.few === 'last' && last.badge === 'last tile!' && last.anim === 'last-tile' && last.bg === 'rgb(165, 110, 255)', `${L}: at 1 tile the card turns a stronger violet and pulses ("${last.badge}", ${last.bg})`);
}

if (want('follow')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await followDemo(page);
  check(errors.length === 0, `follow: no page errors ${errors.join(' | ')}`);
  await page.close();
}

// ---------------------------------------------------------------- solo: play again with the same settings, running scoreboard
if (want('again')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await openSolo(page, `${BASE}/?seed=again&speed=fast`);
  await page.click('[data-testid="count-3"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await page.check('[data-testid="autopilot"]');
  await page.waitForSelector('[data-testid="results"]', { timeout: 240000 });
  const rows1 = await page.$$eval('[data-testid="score-row"]', (e) => e.length);
  const again = await page.textContent('[data-testid="again"]');
  await page.click('[data-testid="again"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="game"]')?.dataset.phase === 'playing');
  const n = await page.$$eval('[data-testid^="opp-"]', (e) => e.length);
  await page.waitForSelector('[data-testid="results"]', { timeout: 240000 });
  const rows2 = await page.$$eval('[data-testid="scoreboard"] thead th', (e) => e.map((x) => x.textContent));
  const totals = await page.$$eval('[data-testid="score-total"]', (e) => e.map((x) => Number(x.textContent)));
  await page.screenshot({ path: `${OUT}feature-play-again-solo-1280x720.png` });
  check(again === 'Play again' && rows1 === 3 && n === 2, `solo: "Play again" deals a new round with the same 3 players (${rows1}-row scoreboard after round 1)`);
  check(rows2.includes('R1') && rows2.includes('R2') && totals.reduce((a, b) => a + b, 0) === 0, `solo: after round 2 the scoreboard has both rounds and totals sum to 0 (${rows2.join(' ')}; ${totals.join(', ')})`);
  await page.close();
}

// ---------------------------------------------------------------- balance and settings: Hard bots, 16-tile deal, 45/90 s timers, chess clock
if (want('settings')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Setup screen: levels, timer choices (45/90 s and a chess clock), and the 16-tile deal at 5-6 players.
  await openSolo(page, `${BASE}/?seed=settings&speed=normal`);
  const timerOpts = await page.$$eval('[data-testid="timer"] option', (e) => e.map((x) => x.value));
  check(['0', '30', '45', '60', '90', '120', 'bank'].every((v) => timerOpts.includes(v)), `settings: turn timer offers 45 and 90 s and a chess clock (${timerOpts.join(', ')})`);
  await page.click('[data-testid="count-5"]');
  await page.check('[data-testid="deal16"]');
  await page.click('[data-testid="level-hard"]');
  const summary = await page.textContent('[data-testid="setup-summary"]');
  await page.screenshot({ path: `${OUT}feature-setup-hard-deal16-1280x720.png` });
  check(summary.includes('16 each'), `settings: with 5 players the 16-tile deal can be switched on ("${summary}")`);
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  const st = await page.evaluate(() => {
    const s = window.__tilewise.getState();
    return { hand: s.players[0].rack.length, levels: s.players.map((p) => p.level), rules: s.rules.id };
  });
  check(st.hand === 16 && st.levels.slice(1).every((l) => l === 'hard') && st.rules.endsWith('+deal16'), `settings: 5 players dealt 16 tiles each, computer players on Hard (${JSON.stringify(st)})`);
  // Let the Hard bots play a few turns: legal, and the game moves on.
  await page.check('[data-testid="autopilot"]');
  await waitTurns(page, 12);
  const mid = await page.evaluate(() => {
    const s = window.__tilewise.getState();
    return { valid: s.table.every((set) => window.__engine.analyzeSet(set, s.rules).valid), tiles: window.__engine.tilesInPlay(s) };
  });
  check(mid.valid && mid.tiles === 160, `settings: Hard bots keep the table valid and every tile accounted for (${JSON.stringify(mid)})`);
  await page.uncheck('[data-testid="autopilot"]');

  // Chess clock: banks on every card, the mover's counts down; an empty bank draws and passes.
  await openSolo(page, `${BASE}/?seed=clock&speed=relaxed`);
  await page.click('[data-testid="count-2"]');
  await page.selectOption('[data-testid="timer"]', 'bank');
  await page.selectOption('[data-testid="timer-bank"]', '300');
  await page.selectOption('[data-testid="timer-inc"]', '5');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await myTurn(page);
  const b0 = await page.textContent('[data-testid="bank-0"]');
  await page.waitForTimeout(2200);
  const b1 = await page.textContent('[data-testid="bank-0"]');
  const other = await page.textContent('[data-testid="bank-1"]');
  await page.screenshot({ path: `${OUT}feature-chess-clock-1280x720.png` });
  check(/^[45]:\d\d$/.test(b0) && b1 !== b0 && /^\d:\d\d$/.test(other), `chess clock: banks show on the cards and the mover's counts down (${b0} -> ${b1}; opponent ${other})`);
  // Empty bank: stage a turn with 2 s left; when it runs out the turn auto-draws.
  const before = await page.evaluate(() => {
    const T = window.__tilewise;
    const s = T.getState();
    T.replace({ ...s, current: 0, turn: s.turn + 1, clock: { ...s.clock, bankMs: [2000, s.clock.bankMs[1]] }, working: { table: s.table.map((x) => [...x]), rack: [...s.players[0].rack], pos: s.tablePos.map((p) => ({ ...p })) } });
    return { turn: s.turn + 1, rack: s.players[0].rack.length };
  });
  await page.waitForFunction((t) => window.__tilewise.getState().turn > t, before.turn, { timeout: 8000 });
  const after = await page.evaluate(() => {
    const s = window.__tilewise.getState();
    return { rack: s.players[0].rack.length, bank: s.clock.bankMs[0], last: s.log.filter((e) => e.seat === 0).pop()?.kind };
  });
  check(after.rack === before.rack + 1 && after.last === 'timeout' && after.bank === 5000, `chess clock: an empty bank draws a tile and passes, then the 5 s increment is added (${JSON.stringify(after)})`);
  check(errors.length === 0, `settings: no page errors ${errors.join(' | ')}`);
  await page.close();
}

// ---------------------------------------------------------------- presentation: Korean + English
if (want('lang')) {
  const L = 'i18n';
  // A Korean browser gets Korean by default.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'ko-KR' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.waitForSelector('[data-testid="home"]');
  const homeKo = { tagline: await page.textContent('.tagline'), solo: await page.textContent('[data-testid="mode-solo"] .mode-title'), pressed: await page.getAttribute('[data-testid="lang-ko"]', 'aria-checked') };
  await page.screenshot({ path: `${OUT}feature-home-ko-1280x720.png` });
  check(homeKo.solo === '혼자 하기' && /[가-힣]/.test(homeKo.tagline) && homeKo.pressed === 'true', `${L}: a Korean browser opens in Korean ("${homeKo.solo}", "${homeKo.tagline}")`);
  // Switch on the home screen; the choice is remembered over a reload.
  await page.click('[data-testid="lang-en"]');
  const en = await page.textContent('[data-testid="mode-solo"] .mode-title');
  await page.reload();
  await page.waitForSelector('[data-testid="home"]');
  const enAgain = await page.textContent('[data-testid="mode-solo"] .mode-title');
  check(en === 'Play solo' && enAgain === 'Play solo', `${L}: the home-screen switch changes the language and it is remembered (${en} / after reload ${enAgain})`);
  await page.click('[data-testid="lang-ko"]');
  // A game in Korean: status, validation reasons, log lines.
  await page.click('[data-testid="mode-solo"]');
  await page.waitForSelector('[data-testid="solo-setup"]');
  const setupTitle = await page.textContent('.small-title');
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await page.evaluate(() => {
    const T = window.__tilewise;
    const s = T.getState();
    const rack = ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1', 'amber.6.1', 'plum.2.1'];
    const all = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !rack.includes(t));
    const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? rack : all.slice(0, 14), hasMelded: false }));
    T.replace({ ...s, players, pool: all.slice(14), current: 0, turn: s.turn + 2, table: [], tablePos: [], working: { table: [], rack: [...rack], pos: [] }, log: [{ turn: s.turn, seat: 0, kind: 'draw', tiles: 1 }, { turn: s.turn + 1, seat: 1, kind: 'draw', tiles: 1 }] });
  });
  await page.waitForFunction(() => document.querySelector('[data-testid="status"]')?.textContent?.startsWith('내 차례'), null, { timeout: 15000 });
  await dragToCell(page, '[data-testid="rack"] [data-tile="coral.5.1"]', 2, 3);
  await dragToCell(page, '[data-testid="rack"] [data-tile="amber.6.1"]', 2, 4);
  const reasonKo = await page.textContent('[data-testid="set-reason"]');
  const blockedKo = await page.textContent('[data-testid="blocked-reason"]');
  const logKo = await page.textContent('[data-testid="log-strip"]');
  await page.screenshot({ path: `${OUT}feature-game-ko-1280x720.png` });
  check(setupTitle === '혼자 하기' && reasonKo === '3장보다 적어요' && blockedKo.includes('틀린 세트') && logKo.includes('Ada 님이 한 장 뽑음'), `${L}: in Korean the set reason ("${reasonKo}"), the End-turn reason ("${blockedKo}") and the log ("${logKo.trim()}") are localized`);
  // The player's own line is in the first person, with no 님 on 나.
  check(logKo.includes('내가 한 장 뽑음') && !logKo.includes('나 님'), `${L}: the player's own move reads "내가 한 장 뽑음", not "나 님이…" ("${logKo.trim()}")`);
  // A refused move: the toast is Korean too.
  await page.evaluate(() => {
    const T = window.__tilewise;
    const s = T.getState();
    T.replace({ ...s, table: [['amber.1.1', 'amber.2.1', 'amber.3.1']], tablePos: [{ r: 0, c: 0 }], working: { ...s.working, table: [...s.working.table, ['amber.1.1', 'amber.2.1', 'amber.3.1']], pos: [...s.working.pos, { r: 0, c: 0 }] } });
  });
  // Before the opening meld a rack tile cannot join a set that was on the table: the move is refused.
  await dragToCell(page, '[data-testid="rack"] [data-tile="plum.2.1"]', 0, 3);
  const toast = await page.waitForSelector('[data-testid="toast"]', { timeout: 3000 }).then((e) => e.textContent(), () => '');
  check(toast === '첫 등록을 마친 뒤에 테이블 세트에 붙일 수 있어요', `${L}: a refused move explains itself in Korean ("${toast}")`);
  // In-game menu: switch back to English mid-game.
  await page.click('[data-testid="menu"]');
  await page.click('[data-testid="lang-en"]');
  await page.keyboard.press('Escape');
  const statusEn = await page.textContent('[data-testid="status"]');
  const reasonEn = await page.textContent('[data-testid="set-reason"]');
  check(statusEn.startsWith('Your turn') && reasonEn === 'Fewer than 3 tiles', `${L}: the in-game menu switches the language on the spot ("${statusEn}", "${reasonEn}")`);

  check(errors.length === 0, `${L}: no page errors ${errors.join(' | ')}`);
  await ctx.close();
}

// ---------------------------------------------------------------- rack look: plain two-shelf tray, invisible slots, tiles sized from the tray
/** Give the human exactly `hand` (keeps earlier tiles where they are, like a draw). */
async function setHand(page, hand) {
  await page.evaluate((hand) => {
    const T = window.__tilewise;
    const s = T.getState();
    const all = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !hand.includes(t));
    const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? [...hand] : all.slice(0, 14), hasMelded: false }));
    T.replace({ ...s, players, pool: all.slice(14), current: 0, table: [], tablePos: [], working: { table: [], rack: [...hand], pos: [] } });
  }, hand);
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="rack"] [data-tile]').length === n, hand.length);
}

/** Geometry of the rack: tiles per row, overlap between neighbours, rows apart, scrolling, visible empty slots. */
const rackGeometry = (page) =>
  page.$eval('[data-testid="rack"]', (rack) => {
    const tiles = [...rack.querySelectorAll('[data-slot]')]
      .map((s) => ({ r: Number(s.dataset.slot.split('-')[0]), c: Number(s.dataset.slot.split('-')[1]), el: s.querySelector('[data-tile]') }))
      .filter((s) => s.el)
      .map((s) => ({ r: s.r, c: s.c, box: s.el.getBoundingClientRect() }));
    const rows = [0, 1].map((r) => tiles.filter((t) => t.r === r).sort((a, b) => a.c - b.c));
    let worstOverlap = 0;
    for (const row of rows) for (let i = 1; i < row.length; i++) worstOverlap = Math.max(worstOverlap, (row[i - 1].box.right - row[i].box.left) / row[i].box.width);
    const rowBottom0 = Math.max(...rows[0].map((t) => t.box.bottom));
    const rowTop1 = rows[1].length ? Math.min(...rows[1].map((t) => t.box.top)) : Infinity;
    const visibleEmpty = [...rack.querySelectorAll('[data-slot]')].filter((s) => !s.querySelector('[data-tile]')).filter((s) => {
      const cs = getComputedStyle(s);
      const before = getComputedStyle(s, '::before').content;
      return cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.boxShadow !== 'none' || cs.borderStyle !== 'none' || cs.outlineStyle !== 'none' || (before && before !== 'none');
    }).length;
    return {
      cols: Number(rack.dataset.cols),
      rowCount: rack.querySelectorAll('.rack-row').length,
      tilesPerRow: rows.map((r) => r.length),
      tw: Math.round(tiles[0]?.box.width ?? 0),
      worstOverlap: Math.round(worstOverlap * 100) / 100,
      rowsApart: rowBottom0 <= rowTop1 + 0.5,
      scrolls: rack.scrollWidth > rack.clientWidth + 1,
      rackW: Math.round(rack.getBoundingClientRect().width),
      rackH: Math.round(rack.getBoundingClientRect().height),
      visibleEmpty,
    };
  });

/** Press a tile, hover a slot and report what the rack shows there, then drop. */
async function dragToSlotWatching(page, fromSel, slot) {
  const from = await page.locator(fromSel).boundingBox();
  const to = await page.locator(`[data-testid="slot-${slot}"]`).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y - 10, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  const seen = await page.evaluate((slot) => {
    const el = document.querySelector(`[data-testid="slot-${slot}"]`);
    const row = el.closest('.rack-row');
    return { cls: el.className, marker: getComputedStyle(el, '::before').content !== 'none', rowHover: row.classList.contains('hover'), hoverRows: document.querySelectorAll('.rack-row.hover').length };
  }, slot);
  await page.mouse.up();
  return seen;
}

async function rackLookDemo(page) {
  const L = 'rack 1280x720';
  await openSolo(page, `${BASE}/?seed=racklook&speed=fast`);
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  const deck = await page.evaluate(() => {
    const s = window.__tilewise.getState();
    return [...s.players.flatMap((p) => p.rack), ...s.pool].filter((t) => !t.startsWith('J.'));
  });

  // 14 tiles: idle tray shows no placeholder cells; tiles fill the tray in two rows.
  await setHand(page, deck.slice(0, 14));
  await myTurn(page);
  let g = await rackGeometry(page);
  check(g.visibleEmpty === 0, `${L}: idle rack shows no empty placeholder cells (${g.visibleEmpty} visible of ${g.cols * 2 - 14} empty slots)`);
  check(g.rowCount === 2 && g.rowsApart && g.worstOverlap <= 0 && !g.scrolls, `${L}: 14 tiles in two rows, ${g.tilesPerRow.join(' + ')}, ${g.tw}px wide, no overlap, no scroll (tray ${g.rackW}x${g.rackH})`);
  check(g.tw >= 48, `${L}: tiles are large at 14 tiles (${g.tw}px, the old fixed cell was about 45px)`);
  const board = await page.$eval('[data-testid="board"]', (e) => e.getBoundingClientRect().height);
  check(board >= 300, `${L}: the table keeps ${Math.round(board)}px height under the bigger rack`);
  await page.screenshot({ path: `${OUT}rack-14-1280x720.png` });

  // Drop into a gap in either row: insertion ghost on an empty slot, row highlight, nothing left behind afterwards.
  const tile = (id) => `[data-testid="rack"] [data-tile="${id}"]`;
  const slots = await rackSlots(page);
  const gap0 = slots.filter((s) => s.r === 0 && !s.id)[1];
  const gap1 = slots.filter((s) => s.r === 1 && !s.id)[2];
  const a = slots.find((s) => s.r === 0 && s.c === 2).id;
  const b = slots.find((s) => s.r === 1 && s.c === 0).id;
  let seen = await dragToSlotWatching(page, tile(a), `0-${gap0.c}`);
  check((await slotOf(page, a)) === `0-${gap0.c}`, `${L}: tile dropped into gap 0-${gap0.c} of the top row`);
  check(seen.cls.includes('target') && seen.marker && seen.rowHover && seen.hoverRows === 1, `${L}: while dragging, the target gap shows a light ghost and only its row is highlighted (${JSON.stringify(seen)})`);
  seen = await dragToSlotWatching(page, tile(b), `1-${gap1.c}`);
  check((await slotOf(page, b)) === `1-${gap1.c}`, `${L}: tile dropped into gap 1-${gap1.c} of the bottom row`);
  await page.screenshot({ path: `${OUT}rack-gaps-1280x720.png` });
  // Insert onto an occupied slot: an insertion bar, then the occupant shifts right.
  const occupant = (await rackSlots(page)).find((s) => s.r === 0 && s.c === 4).id;
  const mover = (await rackSlots(page)).find((s) => s.r === 1 && s.c === 1).id;
  seen = await dragToSlotWatching(page, tile(mover), '0-4');
  check(seen.cls.includes('insert') && seen.marker, `${L}: hovering an occupied slot shows an insertion marker (${seen.cls})`);
  check((await slotOf(page, mover)) === '0-4' && (await slotOf(page, occupant)) === '0-5', `${L}: insert-and-shift still works (${mover} at 0-4, ${occupant} moved to 0-5)`);
  g = await rackGeometry(page);
  check(g.visibleEmpty === 0, `${L}: after the drops no marker or placeholder is left (${g.visibleEmpty})`);
  // Sort keeps working in the new look.
  await page.click('[data-testid="sort-runs"]');
  g = await rackGeometry(page);
  check(g.rowCount === 2 && g.worstOverlap <= 0 && g.visibleEmpty === 0, `${L}: sorted rack still two clean rows (${g.tilesPerRow.join(' + ')})`);

  // 22 and 30 tiles: still two rows, full size, no scrolling.
  for (const n of [22, 30]) {
    await setHand(page, deck.slice(0, n));
    g = await rackGeometry(page);
    check(g.rowCount === 2 && g.rowsApart && g.worstOverlap <= 0.25 && !g.scrolls && g.tilesPerRow[0] + g.tilesPerRow[1] === n, `${L}: ${n} tiles in two rows (${g.tilesPerRow.join(' + ')}, ${g.cols} columns, ${g.tw}px tiles, overlap ${g.worstOverlap}), no scroll`);
    if (n === 30) await page.screenshot({ path: `${OUT}rack-30-1280x720.png` });
  }
  // Grow the hand until the tray has to scroll: tiles first narrow, then overlap a little.
  let capacity = 0;
  let last = null;
  for (let n = 32; n <= Math.min(80, deck.length); n += 2) {
    await setHand(page, deck.slice(0, n));
    g = await rackGeometry(page);
    if (g.scrolls) break;
    capacity = n;
    last = g;
  }
  check(capacity >= 30 && last.worstOverlap <= 0.15 && last.rowCount === 2, `${L}: up to ${capacity} tiles fit without scrolling (${last.cols} columns, ${last.tw}px tiles, overlap ${last.worstOverlap}); beyond that the tray scrolls sideways`);
  await setHand(page, deck.slice(0, capacity));
  await page.screenshot({ path: `${OUT}rack-${capacity}-1280x720.png` });
  await setHand(page, deck.slice(0, capacity + 2));
  g = await rackGeometry(page);
  check(g.rowCount === 2 && g.scrolls && g.tw >= 30, `${L}: past capacity the tray scrolls and stays two rows of ${g.tw}px tiles`);
}

if (want('rack')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await rackLookDemo(page);
  check(errors.length === 0, `rack: no page errors ${errors.join(' | ')}`);
  await page.close();
}

// ---------------------------------------------------------------- sound cues + mute toggle
if (want('sound')) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  // Spy on the audio module: every play() call is recorded (no sound needed).
  await ctx.addInitScript(() => {
    window.__soundCalls = [];
    window.__tilewiseSoundSpy = (cue, info) => window.__soundCalls.push({ cue, ...info });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const muted = () => page.$eval('[data-testid="sound-toggle"]', (e) => e.dataset.muted === 'true');
  const calls = () => page.evaluate(() => window.__soundCalls);
  const waitCue = (cue, n = 1) => page.waitForFunction(([c, n]) => window.__soundCalls.filter((x) => x.cue === c).length >= n, [cue, n], { timeout: 15000 }).then(() => true, () => false);

  await page.goto(`${BASE}/?seed=sound&speed=fast`);
  await page.waitForSelector('[data-testid="home"] [data-testid="sound-toggle"]');
  check((await muted()) === false, 'sound: home screen has a sound toggle, on by default');
  await page.screenshot({ path: `${OUT}sound-toggle-home-1280x720.png` });
  await page.click('[data-testid="sound-toggle"]');
  check((await muted()) === true && (await page.evaluate(() => localStorage.getItem('tilewise.soundMuted'))) === '1', 'sound: clicking it mutes, saved to localStorage');
  await page.reload();
  await page.waitForSelector('[data-testid="sound-toggle"]');
  check((await muted()) === true, 'sound: mute persists across a reload');
  await page.click('[data-testid="sound-toggle"]');
  await page.reload();
  await page.waitForSelector('[data-testid="sound-toggle"]');
  check((await muted()) === false, 'sound: unmute persists across a reload');

  // In game: the toggle sits in the top bar; cues fire on your turn and when a tile is placed.
  await page.click('[data-testid="mode-solo"]');
  await page.waitForSelector('[data-testid="solo-setup"]');
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  check(!!(await page.$('.topbar [data-testid="sound-toggle"]')), 'sound: the in-game top bar has the sound toggle');
  await myTurn(page);
  check(await waitCue('yourTurn'), `sound: the "your turn" cue is played when the turn arrives (${JSON.stringify((await calls()).map((c) => c.cue))})`);
  await page.waitForTimeout(1700);
  const n0 = (await calls()).filter((c) => c.cue === 'yourTurn').length;
  await turnComesBack(page);
  check(await waitCue('yourTurn', n0 + 1), 'sound: and again when the turn comes back');
  const id = await page.getAttribute('[data-testid="rack"] [data-tile]', 'data-tile');
  let cell = await freeCell(page);
  await dragToCell(page, `[data-testid="rack"] [data-tile="${id}"]`, cell.r, cell.c);
  const placed = await waitCue('place');
  const pc = (await calls()).filter((c) => c.cue === 'place');
  check(placed && pc[0].played === true, `sound: placing a tile on the table plays the "placed" cue (${JSON.stringify(pc)})`);
  // An error toast (a refused move or End turn) plays the "invalid" cue.
  await page.evaluate(() => {
    const T = window.__tilewise;
    T.replace({ ...T.getState(), error: 'Staged refusal', errorCode: null });
  });
  check(await waitCue('invalid'), 'sound: a refused action plays the "invalid" cue');
  await page.screenshot({ path: `${OUT}sound-toggle-topbar-1280x720.png`, clip: { x: 640, y: 0, width: 640, height: 80 } });
  // Muted from the top bar: cues are still invoked but do not sound.
  await page.click('.topbar [data-testid="sound-toggle"]');
  check((await muted()) === true, 'sound: the top-bar toggle mutes');
  const id2 = (await page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.map((x) => x.dataset.tile)))[0];
  cell = await freeCell(page);
  await dragToCell(page, `[data-testid="rack"] [data-tile="${id2}"]`, cell.r, cell.c);
  await waitCue('place', 2);
  const last = (await calls()).filter((c) => c.cue === 'place').pop();
  check(last && last.played === false && last.muted === true, `sound: while muted the cue is silenced (${JSON.stringify(last)})`);
  await page.screenshot({ path: `${OUT}sound-toggle-muted-1280x720.png`, clip: { x: 640, y: 0, width: 640, height: 80 } });
  check(errors.length === 0, `sound: no page errors ${errors.join(' | ')}`);
  await ctx.close();
}

// ---------------------------------------------------------------- game feel: tiles settle, sets snap, the last tile's moment
/** The animation a landed tile / snapped set runs right now: { fx, anim } for the element marked data-fx (null when none). */
const fxOf = (page, sel) =>
  page
    .waitForSelector(sel, { timeout: 2000 })
    .then((el) => el.evaluate((e) => ({ fx: e.dataset.fx, anim: getComputedStyle(e).animationName })))
    .catch(() => null);
async function feelDemo(page, label, { reduced = false } = {}) {
  const calls = () => page.evaluate(() => window.__soundCalls.map((c) => c.cue));
  const lastCall = (cue) => page.evaluate((c) => window.__soundCalls.filter((x) => x.cue === c).pop() ?? null, cue);
  const waitCue = (cue, n = 1) => page.waitForFunction(([c, n]) => window.__soundCalls.filter((x) => x.cue === c).length >= n, [cue, n], { timeout: 5000 }).then(() => true, () => false);
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.8.1'], table: [['coral.5.1', 'coral.6.1', 'coral.7.1']], melded: true, seed: 'feel' });
  await page.evaluate(() => (window.__soundCalls.length = 0));
  // One tile on an empty cell: it settles (transform/opacity keyframes) and clicks.
  const t0 = Date.now();
  await dragToCell(page, rackTile('teal.10.1'), 3, 2);
  const settle = await fxOf(page, `[data-fx="settle"] [data-tile="teal.10.1"]`).then(() => fxOf(page, `[data-testid="board"] [data-fx="settle"]`));
  const onTable = !!(await page.$(boardTileSel('teal.10.1')));
  check(onTable && settle?.fx === 'settle' && (reduced ? settle.anim === 'none' : settle.anim.startsWith('fx-settle')), `${label}: a tile dropped on the table is there at once and ${reduced ? 'does not animate (reduced motion)' : 'settles'} (${JSON.stringify(settle)}, ${Date.now() - t0} ms for the whole drag)`);
  check((await waitCue('place')) && (await lastCall('place')).played === true, `${label}: and plays the soft "placed" click`);
  await dragToCell(page, rackTile('teal.11.1'), 3, 3);
  await waitCue('place', 2);
  // The third tile makes the run valid: one "snap" cue instead of the click, and the set snaps.
  const before = (await calls()).length;
  await dragToCell(page, rackTile('teal.12.1'), 3, 4);
  const snapFx = await fxOf(page, '[data-testid="set"][data-fx="snap"]');
  // Cues of one drop fire together, so once the snap is in, a click from the same drop would be too.
  await waitCue('snap');
  await frames(page);
  const after = (await calls()).slice(before);
  check(after.join() === 'snap' && snapFx?.fx === 'snap' && (reduced ? snapFx.anim === 'none' : snapFx.anim.startsWith('fx-snap')), `${label}: the tile that makes a set valid plays one "snap" (no extra click) and the set snaps into line (${after.join()}; ${JSON.stringify(snapFx)})`);
  // Rearranging the rack: the tile settles in its new slot.
  const free = (await rackSlots(page)).filter((x) => x.r === 1 && !x.id).pop();
  await dragTo(page, rackTile('coral.8.1'), `[data-testid="slot-1-${free.c}"]`);
  const rackFx = await fxOf(page, `[data-testid="slot-1-${free.c}"][data-fx="settle"]`);
  check(rackFx?.fx === 'settle' && (reduced ? rackFx.anim === 'none' : rackFx.anim.startsWith('fx-settle')), `${label}: a tile moved within the rack settles in its new slot (${JSON.stringify(rackFx)})`);
  await frames(page);
  // The last tile: one distinct moment (cue + bigger landing + a sweep over the empty tray), then End turn shows the results at once.
  const before2 = (await calls()).length;
  const coral = (await tableSets(page)).find((x) => x.tiles.includes('coral.5.1'));
  const [cr, cc] = coral.pos.split('-').map(Number);
  await dragToCell(page, rackTile('coral.8.1'), cr, cc + 3);
  const last = await fxOf(page, '[data-testid="board"] [data-fx="last"]');
  const game = await page.$eval('[data-testid="game"]', (e) => e.dataset.fx).catch(() => null);
  const sweep = await page.$eval('[data-testid="rack"]', (e) => getComputedStyle(e, '::after').animationName);
  await waitCue('lastTile');
  await frames(page);
  const after2 = (await calls()).slice(before2);
  check(after2.join() === 'lastTile' && last?.fx === 'last' && game === 'last' && (reduced ? last.anim === 'none' && sweep === 'none' : last.anim.startsWith('fx-last') && sweep === 'fx-sweep'), `${label}: playing the last tile plays one "lastTile" cue with a bigger landing and a sweep over the tray (${after2.join()}; ${JSON.stringify(last)}, sweep ${sweep})`);
  if (!reduced) await page.screenshot({ path: `${OUT}feel-last-tile-1280x720.png` });
  // "Straight away" is counted in frames, not milliseconds (a slow machine stretches both alike): from the click, count
  // the frames painted until the results are on screen. A few frames is instant to the eye; a timer before them is not.
  await page.evaluate(() => {
    window.__resultsFrames = null;
    document.querySelector('[data-testid="end-turn"]').addEventListener(
      'click',
      () => {
        let n = 0;
        const frame = () => {
          n++;
          if (document.querySelector('[data-testid="results"]') || n >= 30) window.__resultsFrames = document.querySelector('[data-testid="results"]') ? n : Infinity;
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      },
      { capture: true, once: true },
    );
  });
  await page.click('[data-testid="end-turn"]');
  const shownOn = await page.waitForFunction(() => window.__resultsFrames, null, { timeout: 10000 }).then((h) => h.jsonValue(), () => null);
  check(shownOn !== null && shownOn <= 3 && (await waitCue('win')), `${label}: End turn then shows the results straight away (on frame ${shownOn} after the click), with the win cue`);
}
if (want('feel')) {
  for (const reduced of [false, true]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...(reduced ? { reducedMotion: 'reduce' } : {}) });
    await ctx.addInitScript(() => {
      window.__soundCalls = [];
      window.__tilewiseSoundSpy = (cue, info) => window.__soundCalls.push({ cue, ...info });
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await feelDemo(page, `feel${reduced ? ' (reduced motion)' : ''} 1280x720`, { reduced });
    check(errors.length === 0, `feel${reduced ? ' (reduced motion)' : ''}: no page errors ${errors.join(' | ')}`);
    await ctx.close();
  }
  // Sound off: the new cues are still invoked but silenced.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript(() => {
    window.__soundCalls = [];
    window.__tilewiseSoundSpy = (cue, info) => window.__soundCalls.push({ cue, ...info });
    localStorage.setItem('tilewise.soundMuted', '1');
  });
  const page = await ctx.newPage();
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'amber.9.1'], table: [['coral.5.1', 'coral.6.1', 'coral.7.1']], melded: true, seed: 'feelmute' });
  for (const [id, c] of [['teal.10.1', 2], ['teal.11.1', 3], ['teal.12.1', 4], ['amber.9.1', 8]]) {
    await dragToCell(page, rackTile(id), 3, c);
    await page.waitForSelector(boardTileSel(id));
  }
  await page.waitForFunction(() => ['place', 'snap', 'lastTile'].every((k) => window.__soundCalls.some((c) => c.cue === k)), null, { timeout: 5000 }).catch(() => {});
  const heard = await page.evaluate(() => window.__soundCalls.filter((c) => ['place', 'snap', 'lastTile'].includes(c.cue)));
  check(['place', 'snap', 'lastTile'].every((k) => heard.some((c) => c.cue === k)) && heard.every((c) => c.played === false && c.muted === true), `feel: with sound off the click, snap and last-tile cues are all silenced (${heard.map((c) => `${c.cue}:${c.played}`).join(' ')})`);
  await ctx.close();
}

// ---------------------------------------------------------------- touch controls: long-press multi-select, long-press set move, flick back, haptics
/** Raw touch input over CDP (pointerType "touch"), with real pauses so a hold is a long-press. */
async function touchInput(page) {
  const cdp = await page.context().newCDPSession(page);
  const pt = (x, y) => [{ x, y, id: 1 }];
  /*
   * One clock per gesture, so every event of a touch carries a timestamp that never goes backwards. Untimed events take
   * the current time (or the gesture's clock if that is ahead); a timed move (`stepMs`) advances the clock by exactly
   * that much per event, and the touchEnd after it continues the same pace. A new touchStart restarts the clock.
   */
  let clock = 0;
  /** The step of the gesture's last move when it was timed, else 0. */
  let pace = 0;
  const tick = (stepMs = 0) => (clock = stepMs ? clock + stepMs : Math.max(Date.now(), clock));
  const send = (type, touchPoints, stepMs) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints, timestamp: tick(stepMs) / 1000 });
  const at = async (sel) => {
    const b = await page.locator(sel).boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const start = (p) => {
    clock = 0;
    pace = 0;
    return send('touchStart', pt(p.x, p.y));
  };
  return {
    start,
    /** Move in `steps`; with `stepMs` the events are that far apart in event time, whatever CDP's delivery speed. */
    moveTo: async (from, to, steps = 10, { stepMs = 0 } = {}) => {
      for (let i = 1; i <= steps; i++) await send('touchMove', pt(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps), stepMs);
      pace = stepMs;
    },
    end: () => send('touchEnd', [], pace),
    at,
    /**
     * Press and hold `sel` without moving: at least `ms` (past the 450 ms long-press), and with `until` (a page-side
     * check) on until the long-press has visibly happened, since its timer runs in the page and a busy page fires late.
     */
    hold: async (sel, { ms = 650, until: done } = {}) => {
      const p = await at(sel);
      await start(p);
      await page.waitForTimeout(ms);
      if (done) await until(page, done);
      return p;
    },
  };
}
const selectedTiles = (page) => page.$$eval('.tile.selected', (e) => e.map((x) => x.dataset.tile));
const vibes = (page) => page.evaluate(() => window.__vibes ?? []);
const VIBRATE_SPY = () => {
  window.__vibes = [];
  Object.defineProperty(Navigator.prototype, 'vibrate', { configurable: true, value: (p) => (window.__vibes.push(p), true) });
};
/** Nothing scrolled the page and no text got selected. */
const pageCalm = (page) => page.evaluate(() => ({ scroll: window.scrollY + document.scrollingElement.scrollTop, sel: String(getSelection()) }));

async function touchDemo(page, label, vw, vh, { shots = false } = {}) {
  const T = await touchInput(page);
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1', 'amber.9.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1']], melded: true, seed: 'touch' });
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  await page.evaluate(() => (window.__vibes.length = 0));

  // 1. Long-press a rack tile: it is selected and multi-select starts (with a short buzz); taps add more tiles.
  await T.hold(rackTile('teal.10.1'), { until: () => !!document.querySelector('[data-testid="selection-line"][data-mode="select"]') });
  await T.end();
  const mode = await page.$eval('[data-testid="selection-line"]', (e) => ({ mode: e.dataset.mode, text: e.textContent })).catch(() => null);
  check((await selectedTiles(page)).join() === 'teal.10.1' && mode?.mode === 'select' && (await vibes(page)).includes(12), `${label}: long-press on a rack tile selects it and starts multi-select with a buzz ("${mode?.text}")`);
  await page.tap(rackTile('teal.12.1'));
  await page.tap(rackTile('teal.11.1'));
  check((await selectedTiles(page)).length === 3, `${label}: then taps add tiles (${(await selectedTiles(page)).join(' ')})`);
  if (shots) await page.screenshot({ path: `${OUT}touch-multiselect-${vw}x${vh}.png` });
  // 2. Tap a spot on the table: all three move together, in run order.
  const cell = await freeCell(page);
  const p = await cellPoint(page, cell.r, cell.c);
  await page.touchscreen.tap(p.x, p.y);
  // The table acts on the click, which a tap produces after the touch events tap() waits for.
  await until(page, setAt, ['teal.10.1', `${cell.r}-${cell.c}`]);
  const run = (await tableSets(page)).find((x) => x.tiles.includes('teal.10.1'));
  check(run?.tiles.join() === 'teal.10.1,teal.11.1,teal.12.1' && run.pos === `${cell.r}-${cell.c}` && (await selectedTiles(page)).length === 0, `${label}: tapping a spot moves the selection there together (${run?.pos}: ${run?.tiles.join(' ')})`);

  // 3. Long-press a set and drag: the whole set moves (after the opening meld any set may move).
  await page.waitForTimeout(200);
  const amberBefore = (await tableSets(page)).find((x) => x.tiles.includes('amber.2.1'));
  const target = await freeCell(page);
  const hp = await T.hold(boardTileSel('amber.2.1'), { until: () => !!document.querySelector('[data-testid="set"].lifted') });
  const lifted = await page.$eval('[data-testid="set"].lifted', (e) => e.querySelectorAll('[data-tile]').length).catch(() => 0);
  const ghost = await page.$$eval('.drag-ghost [data-tile]', (e) => e.length);
  if (shots) await page.screenshot({ path: `${OUT}touch-set-lift-${vw}x${vh}.png` });
  const tp = await cellPoint(page, target.r, target.c + 1);
  await T.moveTo(hp, tp);
  await T.end();
  await until(page, setAt, ['amber.2.1', `${target.r}-${target.c}`]);
  const amberAfter = (await tableSets(page)).find((x) => x.tiles.includes('amber.2.1'));
  check(lifted === 3 && ghost === 3 && amberAfter?.pos === `${target.r}-${target.c}` && amberAfter.tiles.join() === amberBefore.tiles.join(), `${label}: long-press lifts the whole set (${lifted} tiles, ghost ${ghost}) and a drag moves it ${amberBefore.pos} -> ${amberAfter?.pos}`);
  // A long-press let go without moving leaves the set where it is.
  await page.waitForTimeout(200);
  await T.hold(boardTileSel('amber.2.1'), { until: () => !!document.querySelector('[data-testid="set"].lifted') });
  await T.end();
  await frames(page); // nothing should happen: give a move two frames to show up
  const stay = (await tableSets(page)).find((x) => x.tiles.includes('amber.2.1'));
  check(stay?.pos === amberAfter?.pos && !(await page.$('[data-testid="toast"]')), `${label}: a long-press released in place moves nothing (${stay?.pos})`);

  // 4. A misdrop: a lone tile on the table makes nothing valid. A quick downward flick sends it back to its rack slot.
  const slot = await slotOf(page, 'coral.5.1');
  const lone = await freeCell(page);
  await dragToCell(page, rackTile('coral.5.1'), lone.r, lone.c);
  const misdropped = (await tableSets(page)).find((x) => x.tiles.includes('coral.5.1'));
  await page.waitForTimeout(200);
  const fp = await T.at(boardTileSel('coral.5.1'));
  await T.start(fp);
  // 90 px down in 45 ms (2 px/ms): a clear flick, whatever the machine's speed.
  await T.moveTo(fp, { x: fp.x + 2, y: fp.y + 90 }, 3, { stepMs: 15 });
  const releasedOver = await page.evaluate(([x, y]) => (document.elementsFromPoint(x, y).some((e) => e.dataset?.drop === 'rack') ? 'rack' : 'table'), [fp.x + 2, fp.y + 90]);
  await T.end();
  await until(page, ([id, slot]) => document.querySelector(`[data-testid="rack"] [data-tile="${id}"]`)?.closest('[data-slot]')?.dataset.slot === slot, ['coral.5.1', slot]);
  check(misdropped?.invalid && (await slotOf(page, 'coral.5.1')) === slot && releasedOver === 'table', `${label}: a misdropped tile flicked down goes back to its rack slot ${slot} in one gesture (let go over the ${releasedOver})`);
  // The step undo is still there: Undo move, tapped straight after the flick, puts the tile back on the table.
  // (Chrome turns an unhandled fast swipe into a fling and swallows the next tap; the app marks tile swipes handled.)
  await page.tap('[data-testid="undo-move"]');
  const undone = await page.waitForSelector(boardTileSel('coral.5.1'), { timeout: 3000 }).then(() => true, () => false);
  check(undone, `${label}: Undo move still takes back the last step (the tile is on the table again)`);
  // Or drag it back onto the rack, in one gesture.
  const bp = await T.at(boardTileSel('coral.5.1'));
  const rp = await T.at('[data-testid="rack"]');
  await T.start(bp);
  await T.moveTo(bp, rp, 12);
  await T.end();
  check(await until(page, (id) => !!document.querySelector(`[data-testid="rack"] [data-tile="${id}"]`), 'coral.5.1'), `${label}: a misdropped tile dragged back onto the rack returns`);

  // 5. A refused move buzzes differently: a turn-start table tile cannot go to the rack.
  await page.evaluate(() => (window.__vibes.length = 0));
  const ap = await T.at(boardTileSel('amber.1.1'));
  await T.start(ap);
  await T.moveTo(ap, rp, 12);
  await T.end();
  await until(page, () => (window.__vibes ?? []).some((x) => Array.isArray(x) && x.length === 3));
  const v = await vibes(page);
  check(v.some((x) => Array.isArray(x) && x.length === 3), `${label}: a refused move gives the "invalid" buzz (${JSON.stringify(v)})`);
  const drops = await page.evaluate(() => window.__vibes.length);
  await dragToCell(page, rackTile('amber.9.1'), (await freeCell(page)).r, (await freeCell(page)).c);
  await until(page, (n) => window.__vibes.slice(n).includes(18), drops);
  check((await vibes(page)).slice(drops).includes(18), `${label}: a drop gives the short "drop" buzz`);

  const calm = await pageCalm(page);
  const docW = await page.evaluate(() => document.documentElement.scrollWidth);
  check(calm.scroll === 0 && calm.sel === '' && docW <= vw, `${label}: no page scroll, no text selected, nothing wider than the screen after all that dragging (${JSON.stringify(calm)}, ${docW}px)`);
}

/** Before the opening meld a turn-start set cannot be picked up, by long-press or otherwise. */
async function touchLockedDemo(page, label) {
  const T = await touchInput(page);
  await stageTurn(page, { rack: ['teal.10.1', 'coral.5.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1']], melded: false, seed: 'touchlock' });
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  const before = await tableSets(page);
  const hp = await T.hold(boardTileSel('amber.2.1'));
  const lifted = !!(await page.$('[data-testid="set"].lifted'));
  await T.moveTo(hp, { x: hp.x + 80, y: hp.y + 60 });
  await T.end();
  await frames(page); // nothing should happen: give a move two frames to show up
  const after = await tableSets(page);
  check(!lifted && JSON.stringify(after) === JSON.stringify(before) && (await selectedTiles(page)).length === 0 && !(await page.$('[data-testid="set-handle-0"]')), `${label}: before the opening meld, long-press on a turn-start set does nothing (no lift, no handle, no selection)`);
}

if (want('touch')) {
  for (const [vw, vh] of [
    [390, 844],
    [320, 700],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await ctx.addInitScript(VIBRATE_SPY);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await touchDemo(page, `touch ${vw}x${vh}`, vw, vh, { shots: true });
    if (vw === 390) await touchLockedDemo(page, `touch ${vw}x${vh}`);
    check(errors.length === 0, `touch ${vw}x${vh}: no page errors ${errors.join(' | ')}`);
    await ctx.close();
  }
  // Mouse play is unchanged: a press held still with the mouse is not a long-press (no selection, no set lift).
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await stageTurn(page, { rack: ['teal.10.1', 'coral.5.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1']], melded: true, seed: 'touchmouse' });
    const b = await page.locator(boardTileSel('amber.2.1')).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(700);
    const lifted = !!(await page.$('[data-testid="set"].lifted'));
    await page.mouse.up();
    check(!lifted && (await selectedTiles(page)).join() === 'amber.2.1', `touch: with a mouse, holding still is a plain click (selects the tile, lifts nothing)`);
    await page.close();
  }
  // Haptics stay off with sound off or reduced motion, and a browser without navigator.vibrate is fine.
  for (const [what, opts, init] of [
    ['sound off', {}, () => localStorage.setItem('tilewise.soundMuted', '1')],
    ['reduced motion', { reducedMotion: 'reduce' }, () => {}],
    ['no vibrate support', {}, null],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, ...opts });
    if (init) {
      await ctx.addInitScript(VIBRATE_SPY);
      await ctx.addInitScript(init);
    } else await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'vibrate', { configurable: true, value: undefined }));
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const T = await touchInput(page);
    await stageTurn(page, { rack: ['teal.10.1', 'coral.5.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1']], melded: true, seed: 'touchquiet' });
    await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
    await T.hold(rackTile('teal.10.1'), { until: () => document.querySelectorAll('.tile.selected').length > 0 });
    await T.end();
    const selected = (await selectedTiles(page)).length;
    const cell = await freeCell(page);
    await dragToCell(page, rackTile('coral.5.1'), cell.r, cell.c);
    const dropped = await until(page, (id) => !!document.querySelector(`[data-testid="board"] [data-tile="${id}"]`), 'coral.5.1');
    await frames(page); // a buzz would come with the drop's render
    // Only the new select / drop / invalid buzzes count (the existing "your turn" buzz has its own rules).
    const v = init ? (await vibes(page)).filter((x) => x === 12 || x === 18 || Array.isArray(x)) : [];
    check(selected === 1 && dropped && v.length === 0 && errors.length === 0, `touch, ${what}: long-press and drop still work, with no vibration and no errors (${JSON.stringify(v)} ${errors.join(' | ')})`);
    await ctx.close();
  }
}

// ---------------------------------------------------------------- practice: a private sketch of your own turn
const realWorking = (page) => page.evaluate(() => JSON.stringify(window.__tilewise.getState().working));
const sketching = (page) => page.$eval('[data-testid="board"]', (e) => e.dataset.sketch === 'true');
/** Every practice control: on screen, label on one line, and (touch) at least 44px. */
const practiceControls = (page) =>
  page.$$eval('[data-testid="practice-bar"] button', (els) =>
    els.map((b) => {
      const r = b.getBoundingClientRect();
      return { id: b.dataset.testid, w: Math.round(r.width), h: Math.round(r.height), inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, wraps: b.scrollWidth > b.clientWidth + 1 || r.height > 60 };
    }),
  );

async function practiceDemo(page, label, vw, vh, { touch = false, shots = false, lang = 'en' } = {}) {
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1', 'amber.9.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1']], melded: false, seed: `practice-${vw}` });
  // A turn timer: it keeps running (and showing) while you practise.
  await page.evaluate(() => {
    const T = window.__tilewise;
    T.replace({ ...T.getState(), turnTimeLimit: 90 });
  });
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  const real0 = await realWorking(page);
  const slots0 = JSON.stringify(await rackSlots(page));
  const toggle = '[data-testid="practice-toggle"]';
  const press = (sel) => (touch ? page.tap(sel) : page.click(sel));
  check(!!(await page.$(toggle)) && (await page.getAttribute(toggle, 'aria-pressed')) === 'false', `${label}: a Practice switch is offered on your turn`);
  await press(toggle);
  const endOff = await page.isDisabled('[data-testid="end-turn"]');
  const drawOff = await page.isDisabled('[data-testid="draw"]');
  const tag = await page.textContent('[data-testid="sketch-tag"]').catch(() => '');
  check((await sketching(page)) && endOff && drawOff && tag.length > 0 && (await page.getAttribute(toggle, 'aria-pressed')) === 'true', `${label}: Practice on marks the table as a sketch ("${tag.trim()}"), End turn and Draw are off`);

  // Try anything, even before the opening meld: take a table tile and build a run.
  const cell = await freeCell(page);
  for (const [k, id] of ['teal.10.1', 'teal.11.1', 'teal.12.1'].entries()) await dragToCell(page, rackTile(id), cell.r, cell.c + k);
  await dragToCell(page, boardTileSel('amber.3.1'), cell.r + 2, cell.c);
  const sketched = await tableSets(page);
  const keepBlocked = await page.$eval('[data-testid="practice-keep"]', (e) => ({ off: e.disabled, block: e.dataset.block }));
  const line = await page.textContent('[data-testid="practice-line"]').catch(() => '');
  check(sketched.some((x) => x.tiles.join() === 'teal.10.1,teal.11.1,teal.12.1') && (await realWorking(page)) === real0, `${label}: moves in the sketch change nothing in the real game (${sketched.length} sets on the sketch)`);
  check(keepBlocked.off && keepBlocked.block === 'touch-before-meld' && line.length > 0, `${label}: Keep this is refused while the sketch touches the table before the opening meld (${keepBlocked.block}: "${line.trim()}")`);
  const timer1 = await page.textContent('[data-testid="my-countdown"]').catch(() => null);
  if (shots) {
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}practice-sketch-${lang}-${vw}x${vh}.png` });
  }
  // Reset: exactly the real turn again, rack slots included.
  await press('[data-testid="practice-reset"]');
  check((await sketching(page)) && JSON.stringify(await tableSets(page)) === JSON.stringify([{ pos: '0-0', tiles: ['amber.1.1', 'amber.2.1', 'amber.3.1'], invalid: false }]) && JSON.stringify(await rackSlots(page)) === slots0, `${label}: Reset restores the exact real table and rack, still in practice`);
  // A lone tile is not a legal turn so far: Keep this stays off, drawn as unavailable, and the bar says why.
  await dragToCell(page, rackTile('coral.5.1'), cell.r, cell.c);
  const lone = await page.$eval('[data-testid="practice-keep"]', (e) => ({ off: e.disabled, block: e.dataset.block, bg: getComputedStyle(e).backgroundColor, described: e.getAttribute('aria-describedby') }));
  const why = await page.textContent('[data-testid="practice-why"]').catch(() => '');
  const whyBox = await page.$eval('[data-testid="practice-why"]', (e) => {
    const r = e.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && e.scrollWidth <= e.clientWidth + 1;
  }).catch(() => false);
  check(lone.off && lone.block === 'invalid-set' && lone.described === 'practice-why' && why.includes(lang === 'ko' ? '고쳐' : 'Fix the invalid set') && whyBox, `${label}: with a lone tile on the sketch Keep this is off (fill ${lone.bg}) and the bar says why, in full ("${why.trim()}")`);
  // Practice off does the same.
  await press(toggle);
  check(!(await sketching(page)) && (await realWorking(page)) === real0 && JSON.stringify(await rackSlots(page)) === slots0 && !(await page.$(boardTileSel('coral.5.1'))), `${label}: turning Practice off restores the exact real state`);
  await page.waitForTimeout(1100);
  const timer2 = await page.textContent('[data-testid="my-countdown"]').catch(() => null);
  check(timer1 !== null && timer2 !== null && Number(timer2) < Number(timer1), `${label}: the turn timer kept running and showing through practice (${timer1} -> ${timer2})`);

  // Keep this: a legal sketch becomes the real moves so far (one step Undo move takes back).
  await press(toggle);
  for (const [k, id] of ['teal.10.1', 'teal.11.1', 'teal.12.1'].entries()) await dragToCell(page, rackTile(id), cell.r, cell.c + k);
  const sketch = JSON.stringify(await tableSets(page));
  const canKeep = !(await page.isDisabled('[data-testid="practice-keep"]'));
  await press('[data-testid="practice-keep"]');
  const w = JSON.parse(await realWorking(page));
  check(canKeep && !(await sketching(page)) && JSON.stringify(await tableSets(page)) === sketch && w.table.some((s) => s.join() === 'teal.10.1,teal.11.1,teal.12.1') && !w.rack.includes('teal.10.1'), `${label}: Keep this makes the sketched run the real turn so far and leaves practice`);
  await press('[data-testid="undo-move"]');
  check((await realWorking(page)) === real0, `${label}: Undo move takes the kept sketch back in one step`);
  if (touch) {
    await press(toggle);
    const ctl = await practiceControls(page);
    check(ctl.length === 3 && ctl.every((c) => c.h >= 44 && c.w >= 44 && c.inside && !c.wraps), `${label}: practice controls are 44px or more, on screen, labels on one line (${ctl.map((c) => `${c.id} ${c.w}x${c.h}${c.inside ? '' : ' OUT'}${c.wraps ? ' WRAP' : ''}`).join(', ')})`);
    await press(toggle);
  } else {
    const ctl = await practiceControls(page);
    check(ctl.length === 1 && ctl.every((c) => c.inside && !c.wraps), `${label}: the Practice switch is on screen on one line (${JSON.stringify(ctl)})`);
  }
  const docW = await page.evaluate(() => document.documentElement.scrollWidth);
  check(docW <= vw, `${label}: no horizontal page scroll (${docW}px)`);
}

if (want('practice')) {
  for (const [vw, vh, touch, lang] of [
    [1440, 900, false, 'en'],
    [390, 844, true, 'en'],
    [320, 700, true, 'en'],
    [390, 844, true, 'ko'],
    [1440, 900, false, 'ko'],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, locale: lang === 'ko' ? 'ko-KR' : 'en-US', ...(touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) });
    if (lang === 'ko') await ctx.addInitScript(() => localStorage.setItem('tilewise.lang', 'ko'));
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const L = `practice ${lang} ${vw}x${vh}`;
    if (lang === 'ko') {
      // Korean: the same controls, labels on one line.
      // stageTurn waits for the English status line; stage the same way and wait for the switch instead.
      await openSolo(page, `${BASE}/?seed=practice-ko&speed=relaxed`);
      await page.click('[data-testid="count-2"]');
      await page.click('[data-testid="start"]');
      await page.waitForSelector('[data-testid="game"]');
      await page.evaluate(() => {
        const T = window.__tilewise;
        const E = window.__engine;
        const s = T.getState();
        const rack = ['teal.10.1', 'teal.11.1', 'teal.12.1'];
        const table = [['amber.1.1', 'amber.2.1', 'amber.3.1']];
        const used = new Set([...rack, ...table.flat()]);
        const all = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !used.has(t));
        const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? rack : all.slice(0, 14), hasMelded: true }));
        const l = E.arrangeTable(table, { table: [], pos: [] });
        T.replace({ ...s, players, pool: all.slice(14), current: 0, table: l.table, tablePos: l.pos, working: { table: l.table.map((x) => [...x]), rack: [...rack], pos: l.pos.map((p) => ({ ...p })) }, undo: undefined, error: null });
      });
      await page.waitForSelector('[data-testid="practice-toggle"]', { timeout: 10000 });
      await (touch ? page.tap('[data-testid="practice-toggle"]') : page.click('[data-testid="practice-toggle"]'));
      await dragToCell(page, rackTile('teal.10.1'), 3, 2);
      const ctl = await practiceControls(page);
      const text = await page.textContent('[data-testid="practice-bar"]');
      const koWhy = await page.$eval('[data-testid="practice-why"]', (e) => {
        const r = e.getBoundingClientRect();
        return { text: e.textContent, inside: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && e.scrollWidth <= e.clientWidth + 1 };
      }).catch(() => ({ text: '', inside: false }));
      check(koWhy.text.includes('틀린 세트를 고쳐 주세요') && koWhy.inside && (await page.isDisabled('[data-testid="practice-keep"]')), `${L}: Korean: Keep this is off and the bar says why, in full ("${koWhy.text}")`);
      check(/연습/.test(text) && ctl.length === 3 && ctl.every((c) => c.inside && !c.wraps && (!touch || c.h >= 44)), `${L}: Korean practice bar fits, labels on one line ("${text.trim()}"; ${ctl.map((c) => `${c.w}x${c.h}`).join(' ')})`);
      await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
      await page.screenshot({ path: `${OUT}practice-sketch-ko-${vw}x${vh}.png` });
    } else await practiceDemo(page, L, vw, vh, { touch, shots: true, lang });
    check(errors.length === 0, `${L}: no page errors ${errors.join(' | ')}`);
    await ctx.close();
  }
  // Not on other players' turns, and not in the tutorial (its steps expect specific moves).
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.goto(`${BASE}/?seed=practice-off&speed=relaxed`);
    await page.click('[data-testid="mode-solo"]');
    await page.click('[data-testid="count-4"]');
    await page.click('[data-testid="start"]');
    await page.waitForSelector('[data-testid="game"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="status"]')?.textContent?.startsWith('Your turn'), null, { timeout: 60000 });
    check(!(await page.$('[data-testid="practice-toggle"]')), 'practice: no Practice switch while another player is moving');
    await page.goto(BASE);
    await page.click('[data-testid="tutorial"]');
    await page.click('[data-testid="tutorial-next"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="tutorial-screen"]')?.dataset.step === 'run');
    check(!(await page.$('[data-testid="practice-toggle"]')), 'practice: the tutorial steps offer no Practice switch');
    await page.close();
  }
}

// ---------------------------------------------------------------- player cards: turn (yellow) vs low on tiles (violet)
async function cardColours(vw, vh, phone) {
  const ctx = await browser.newContext(phone ? { viewport: { width: vw, height: vh }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: vw, height: vh } });
  const page = await ctx.newPage();
  const L = `card colours ${vw}x${vh}`;
  await openSolo(page, `${BASE}/?seed=cards&speed=relaxed`);
  await page.click('[data-testid="count-4"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  /** Hand the turn to the human; `mine` and `opp2` set how many tiles the human and seat 2 hold. */
  const stage = (mine, opp2) =>
    page.evaluate(([mine, opp2]) => {
      const T = window.__tilewise;
      const s = T.getState();
      const all = [...s.pool, ...s.players.flatMap((p) => p.rack)];
      const racks = [all.splice(0, mine), all.splice(0, 9), all.splice(0, opp2), all.splice(0, 9)];
      const players = s.players.map((p, i) => ({ ...p, rack: racks[i] }));
      // A new turn number: a computer move already scheduled for the old turn is dropped instead of playing ours.
      T.replace({ ...s, players, pool: all, current: 0, turn: s.turn + 1, table: [], tablePos: [], working: { table: [], rack: [...racks[0]], pos: [] }, error: null });
    }, [mine, opp2]);
  const look = (sel) =>
    page.$eval(sel, (e) => {
      const cs = getComputedStyle(e);
      const badge = e.querySelector('.badge.few');
      const prog = e.querySelector('.ring-prog');
      return {
        border: cs.borderTopColor,
        shadow: cs.boxShadow,
        badge: badge ? { text: badge.textContent, bg: getComputedStyle(badge).backgroundColor, color: getComputedStyle(badge).color, shown: getComputedStyle(badge).display !== 'none' } : null,
        ring: prog ? getComputedStyle(prog).stroke : null,
      };
    });
  const YELLOW = 'rgb(240, 184, 74)';
  const VIOLET = '180, 140, 255';
  await stage(14, 2);
  await myTurn(page);
  await page.waitForTimeout(400);
  const turn = await look('[data-testid="me-card"]');
  const low = await look('[data-testid="opp-2"]');
  const shots = {};
  if (phone) await page.screenshot({ path: `${OUT}cards-opponent-low-${vw}x${vh}.png`, clip: { x: 0, y: 0, width: vw, height: 300 } });
  else {
    shots.turn = (await page.locator('[data-testid="me-card"]').screenshot()).toString('base64');
    shots.low = (await page.locator('[data-testid="opp-2"]').screenshot()).toString('base64');
  }
  check(turn.border === YELLOW && !turn.badge && !turn.shadow.includes(VIOLET), `${L}: on turn: yellow border and glow, no violet (${turn.border})`);
  check(low.badge?.shown && low.badge.bg === `rgb(${VIOLET})` && low.border.includes(VIOLET) && !low.shadow.includes('240, 184, 74'), `${L}: low on tiles: violet badge "${low.badge?.text}" and violet accent, no yellow (${low.badge?.bg})`);
  await stage(2, 9);
  await myTurn(page);
  await page.waitForTimeout(400);
  const both = await look('[data-testid="me-card"]');
  check(both.border === YELLOW && both.shadow.includes('240, 184, 74') && both.shadow.includes(VIOLET) && both.badge?.shown && both.badge.bg === `rgb(${VIOLET})`, `${L}: on turn and low: yellow border/glow plus violet badge and inner accent (${both.badge?.text})`);
  if (phone) await page.screenshot({ path: `${OUT}cards-turn-and-low-${vw}x${vh}.png`, clip: { x: 0, y: 0, width: vw, height: 300 } });
  else {
    shots.both = (await page.locator('[data-testid="me-card"]').screenshot()).toString('base64');
    const sheet = await browser.newPage({ viewport: { width: 760, height: 150 } });
    await sheet.setContent(`<body style="margin:0;background:#0f1a24;display:flex;gap:16px;padding:16px;font:600 13px system-ui;color:#e8eef5">${['turn', 'low', 'both'].map((k) => `<figure style="margin:0;width:230px"><img src="data:image/png;base64,${shots[k]}" style="width:230px"><figcaption>${{ turn: 'On turn', low: 'Low on tiles', both: 'On turn + low' }[k]}</figcaption></figure>`).join('')}</body>`);
    await sheet.screenshot({ path: `${OUT}cards-turn-low-both.png`, fullPage: true });
    await sheet.close();
  }
  await ctx.close();
}

if (want('cards')) {
  await cardColours(1280, 720, false);
  await cardColours(390, 844, true);
}

// ---------------------------------------------------------------- set gaps stay readable at every tile size and during the glide
/**
 * Compaction leaves exactly one empty cell between neighbouring sets. Measure, in
 * the real page, the pixel gap between the last tile of a set and the first tile
 * of the next set in the same row: it must never collapse (at any Auto tile size
 * down to the minimum, and in every animation frame of the glide), and it must
 * read clearly as a set boundary next to the small gap between tiles of one set.
 */
const gapProbe = () => {
  const sets = [...document.querySelectorAll('[data-testid="board"] [data-testid="set"]')].map((el) => {
    const [r, c] = el.dataset.pos.split('-').map(Number);
    const tiles = [...el.querySelectorAll('[data-tile]')].map((t) => t.getBoundingClientRect());
    return { r, c, tiles };
  });
  const rows = new Map();
  for (const x of sets) rows.set(x.r, [...(rows.get(x.r) ?? []), x]);
  let between = Infinity;
  let inside = 0;
  let tw = 0;
  let pairs = 0;
  for (const row of rows.values()) {
    row.sort((a, b) => a.c - b.c);
    for (const x of row) {
      tw = Math.max(tw, x.tiles[0]?.width ?? 0);
      for (let k = 1; k < x.tiles.length; k++) inside = Math.max(inside, x.tiles[k].left - x.tiles[k - 1].right);
    }
    for (let k = 1; k < row.length; k++) {
      const a = row[k - 1].tiles.at(-1);
      const b = row[k].tiles[0];
      if (!a || !b) continue;
      pairs++;
      between = Math.min(between, b.left - a.right);
    }
  }
  return { between, inside, tw, pairs, glide: !!document.querySelector('.table-grid.glide'), cell: Number(document.querySelector('[data-testid="table-grid"]').dataset.cw) };
};

/** A crowded committed table: 32 runs of 3 packed 20 wide with one-cell gaps (7 rows), as compaction leaves it. */
async function stageCrowdedCommitted(page) {
  return page.evaluate(() => {
    const T = window.__tilewise;
    const s = T.getState();
    const sets = [];
    for (const copy of [1, 2]) for (const c of ['teal', 'coral', 'amber', 'plum']) for (const a of [1, 4, 7, 10]) sets.push([0, 1, 2].map((k) => `${c}.${a + k}.${copy}`));
    const pos = [];
    let r = 0;
    let c = 0;
    for (const x of sets) {
      if (c > 0 && c + x.length > 20) (r += 1), (c = 0);
      pos.push({ r, c });
      c += x.length + 1;
    }
    const used = new Set(sets.flat());
    const rest = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !used.has(t));
    const players = s.players.map((p) => ({ ...p, rack: rest.splice(0, 8), hasMelded: true }));
    T.replace({ ...s, players, pool: rest, current: 0, table: sets, tablePos: pos, working: { table: sets.map((x) => [...x]), rack: [...players[0].rack], pos: pos.map((p) => ({ ...p })) }, phase: 'playing', error: null, result: null });
    return { rows: r + 1, sets: sets.length };
  });
}

const gapOk = (g) => g.pairs > 0 && g.between >= 12 && g.between >= 0.9 * g.tw && g.between >= 3 * Math.max(1, g.inside);
const gapText = (g) => `${g.pairs} neighbour pairs, min gap ${g.between.toFixed(1)}px vs tile ${g.tw.toFixed(1)}px and ${g.inside.toFixed(1)}px between tiles of a set, cell ${g.cell}px`;

if (want('gaps')) {
  for (const [vw, vh, phone] of [
    [1280, 720, false],
    [1024, 600, false],
    [800, 520, false],
    [390, 844, true],
  ]) {
    const ctx = await browser.newContext(phone ? { viewport: { width: vw, height: vh }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: vw, height: vh } });
    const page = await ctx.newPage();
    const label = `set gaps ${vw}x${vh}`;
    await openSolo(page, `${BASE}/?seed=gaps-${vw}&speed=relaxed`);
    await page.click('[data-testid="count-6"]');
    await page.click('[data-testid="start"]');
    await page.waitForSelector('[data-testid="game"]');
    await stageCrowdedCommitted(page);
    await myTurn(page);
    await page.waitForTimeout(500);
    const still = await page.evaluate(gapProbe);
    check(gapOk(still), `${label}: Auto tile size, one-cell gaps between sets stay clearly visible (${gapText(still)})`);
    await page.screenshot({ path: `${OUT}set-gaps-${vw}x${vh}.png` });
    // Commit one more set far away: the table grows by a row, compaction pulls it in, Auto shrinks the tiles and
    // everything glides. Sample every animation frame of that glide.
    await page.evaluate(() => {
      const T = window.__tilewise;
      const s = T.getState();
      // A 39-point group of 13s from the player's rack, laid far outside the logical table.
      const meld = ['teal.13.3', 'coral.13.3', 'amber.13.3'];
      const pool = s.pool.filter((t) => !meld.includes(t));
      const others = (rack) => rack.filter((t) => !meld.includes(t));
      const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? [...others(p.rack), ...meld] : others(p.rack) }));
      const table = [...s.working.table, meld];
      const pos = [...s.working.pos, { r: 14, c: 40 }];
      T.replace({ ...s, players, pool, working: { table, rack: others(players[0].rack), pos } });
    });
    await page.waitForTimeout(200);
    // When the glide starts, pause its CSS transitions and seek through them (deterministic, whatever the frame rate).
    await page.evaluate((probeSrc) => {
      const probe = new Function(`return (${probeSrc})()`);
      window.__gapFrames = [];
      const grid = document.querySelector('[data-testid="table-grid"]');
      const mo = new MutationObserver(() => {
        if (!grid.classList.contains('glide')) return;
        mo.disconnect();
        grid.getBoundingClientRect();
        const anims = document.getAnimations().filter((x) => x instanceof CSSTransition);
        anims.forEach((x) => x.pause());
        for (let t = 0; t <= 260; t += 10) {
          anims.forEach((x) => (x.currentTime = t));
          window.__gapFrames.push({ ...probe(), t, anims: anims.length });
        }
        anims.forEach((x) => x.play());
      });
      mo.observe(grid, { attributes: true, attributeFilter: ['class'] });
    }, gapProbe.toString());
    await page.click('[data-testid="end-turn"]');
    await page.waitForTimeout(1400);
    const frames = await page.evaluate(() => window.__gapFrames);
    const gliding = frames.filter((f) => f.glide && f.pairs > 0 && f.anims > 0);
    const worst = gliding.reduce((w, f) => (!w || f.between - 0.9 * f.tw < w.between - 0.9 * w.tw ? f : w), null);
    const after = await page.evaluate(gapProbe);
    check(gliding.length >= 3 && gliding.every(gapOk), `${label}: in all ${gliding.length} glide frames the gap between neighbouring sets never collapses (worst: ${worst ? gapText(worst) : 'none'})`);
    check(gapOk(after), `${label}: after the commit (${gapText(after)})`);
    if (vw === 1280) await page.screenshot({ path: `${OUT}set-gaps-after-commit-${vw}x${vh}.png` });
    await ctx.close();
  }
}

// ---------------------------------------------------------------- computer levels: four in the solo setup (both languages), bots pause before moving
if (want('levels')) {
  const L = 'levels';
  const readLevels = (page) =>
    page.$$eval('[data-testid="level-list"] [role="radio"]', (els) => els.map((e) => ({ id: e.dataset.testid, name: e.querySelector('b')?.textContent ?? '', hint: e.querySelector('small')?.textContent ?? '', on: e.getAttribute('aria-checked') === 'true' })));
  for (const [locale, names] of [
    ['en-US', ['Beginner', 'Easy', 'Normal', 'Hard']],
    ['ko-KR', ['입문', '쉬움', '보통', '어려움']],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openSolo(page, `${BASE}/?seed=levels`);
    const lv = await readLevels(page);
    const ids = lv.map((x) => x.id).join(',');
    check(ids === 'level-beginner,level-easy,level-normal,level-hard', `${L} (${locale}): the solo setup offers four levels, weakest first (${ids})`);
    check(lv.map((x) => x.name).join('|') === names.join('|'), `${L} (${locale}): level names ${lv.map((x) => x.name).join(' / ')}`);
    check(lv.every((x) => x.hint.length > 10) && new Set(lv.map((x) => x.hint)).size === 4, `${L} (${locale}): each level has its own one-line description`);
    check(lv.find((x) => x.on)?.id === 'level-easy', `${L} (${locale}): the default is Easy, the new weaker level`);
    const tag = locale.slice(0, 2);
    await page.locator('[data-testid="solo-setup"]').screenshot({ path: `${OUT}feature-setup-levels-${tag}.png` });
    // Pick Beginner: it is remembered for the next visit (versioned value in localStorage).
    await page.click('[data-testid="level-beginner"]');
    await page.click('[data-testid="start"]');
    await page.waitForSelector('[data-testid="game"]');
    const levels = await page.evaluate(() => window.__tilewise.getState().players.map((p) => p.level));
    check(levels.slice(1).every((l) => l === 'beginner') && levels[0] === 'easy', `${L} (${locale}): computer seats play Beginner; your own seat's Bot switch plays Easy (${levels.join(', ')})`);
    await openSolo(page, `${BASE}/?seed=levels`);
    const again = (await readLevels(page)).find((x) => x.on)?.id;
    const stored = await page.evaluate(() => localStorage.getItem('tilewise.botLevel'));
    check(again === 'level-beginner' && stored === 'v2:beginner', `${L} (${locale}): the chosen level is remembered (${again}, stored "${stored}")`);
    if (tag === 'en') {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('[data-testid="solo-setup"]').screenshot({ path: `${OUT}feature-setup-levels-en-390.png` });
    }
    check(errors.length === 0, `${L} (${locale}): no page errors ${errors.join(' | ')}`);
    await ctx.close();
  }

  // An old unversioned value ('easy' meant the original bot) is read as Normal, once.
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await ctx.addInitScript(() => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('tilewise.botLevel', 'easy');
        sessionStorage.setItem('seeded', '1');
      }
    });
    const page = await ctx.newPage();
    await openSolo(page, `${BASE}/?seed=levels`);
    const on = (await readLevels(page)).find((x) => x.on)?.id;
    const stored = await page.evaluate(() => localStorage.getItem('tilewise.botLevel'));
    check(on === 'level-normal' && stored === 'v2:normal', `${L}: a level saved before the four levels ('easy') opens as Normal and is re-saved as "${stored}"`);
    await ctx.close();
  }

  // Bots visibly pause (about 1-3 s at Normal speed) before they move.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await openSolo(page, `${BASE}/?seed=pause&speed=normal`);
    await page.click('[data-testid="count-3"]');
    await page.click('[data-testid="start"]');
    await page.waitForSelector('[data-testid="game"]');
    const pauses = [];
    for (let i = 0; i < 4; i++) {
      // Our turn: draw. Then time each computer turn from its start to its move.
      const turnNow = await page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));
      const mine = await page.$eval('[data-testid="game"]', (e) => e.classList.contains('my-turn'));
      if (mine) {
        await page.click('[data-testid="draw"]');
        await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, turnNow);
        continue;
      }
      const t0 = Date.now();
      await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, turnNow, { timeout: 10000 });
      pauses.push(Date.now() - t0);
    }
    check(pauses.length >= 2 && pauses.every((ms) => ms >= 700 && ms <= 4000), `${L}: computer players pause before each move like a person (${pauses.join(', ')} ms)`);
    await page.close();
  }
}

/**
 * Stage a 2-player solo position (dev hook): seat 0 to move with `rack`, the computer holding the rest.
 * The table is empty and nobody has opened.
 */
async function stage(page, rack) {
  await page.evaluate((rack) => {
    const T = window.__tilewise;
    const s = T.getState();
    const all = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !rack.includes(t));
    const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? rack : all.slice(0, 14), hasMelded: false }));
    T.replace({ ...s, players, pool: all.slice(14), current: 0, table: [], tablePos: [], working: { table: [], rack: [...rack], pos: [] }, turns: [] });
  }, rack);
  await myTurn(page);
}

if (want('hint')) {
  const L = 'hint';
  for (const [vw, vh] of [
    [1440, 900],
    [390, 844],
    [360, 740],
    [320, 700],
  ]) {
    const page = await browser.newPage({ viewport: { width: vw, height: vh } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openSolo(page, `${BASE}/?seed=hint&speed=fast`);
    await page.click('[data-testid="count-2"]');
    await page.click('[data-testid="start"]');
    await page.waitForSelector('[data-testid="game"]');
    const run = ['teal.10.1', 'teal.11.1', 'teal.12.1'];
    await stage(page, [...run, 'coral.4.1', 'amber.7.1', 'plum.2.1', 'coral.9.1', 'amber.13.1']);
    check(!(await page.$('[data-testid="hints-left"]')), `${L} ${vw}x${vh}: solo hints are unlimited (no counter on the button)`);
    await page.click('[data-testid="hint"]');
    await page.waitForSelector('[data-testid="hint-card"]:not([data-status="working"])');
    const kind = await page.getAttribute('[data-testid="hint-text"]', 'data-kind');
    const glowing = (await page.$$eval('[data-testid="rack"] [data-guide="pick"] [data-tile]', (e) => e.map((x) => x.dataset.tile))).sort();
    const shown = await page.$$eval('[data-testid="step-visual"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
    const meldLine = await page.textContent('[data-testid="hint-card"]');
    check(kind === 'play' && JSON.stringify(glowing) === JSON.stringify(run) && run.every((x) => shown.includes(x)), `${L} ${vw}x${vh}: the hint points at the opening run ${glowing.join(' ')} and shows the set it makes`);
    await page.click('[data-testid="hint-next"]');
    const last = await page.textContent('[data-testid="hint-text"]');
    check(/Step 1 of 1/.test(meldLine) && /33 points toward the 30 you need to open/.test(last), `${L} ${vw}x${vh}: one step, then a last line with the points toward the opening 30 ("${last}")`);
    await page.click('[data-testid="hint-back"]');
    const onTable = await page.$$eval('[data-testid="board"] [data-tile]', (e) => e.length);
    const inRack = await page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length);
    check(onTable === 0 && inRack === 8, `${L} ${vw}x${vh}: the hint does not play the move for you (table ${onTable}, rack ${inRack})`);
    const lines = await page.$eval('[data-testid="hint"] span', (e) => e.getClientRects().length);
    check(lines === 1, `${L} ${vw}x${vh}: the Hint label stays on one line (${lines})`);
    // The dock holds the Hint button too: every turn button is on screen, apart from the others, and shows its whole label.
    const dock = await page.evaluate(() => {
      const els = [...document.querySelectorAll('.dock .turn-btns button, .dock .draw-col button')].filter((b) => b.getClientRects().length);
      const boxes = els.map((b) => b.getBoundingClientRect());
      const overlap = boxes.some((a, i) => boxes.some((b, j) => j > i && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5));
      const outside = boxes.filter((r) => r.left < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5).length;
      const clipped = els.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.dataset.testid);
      return { n: els.length, overlap, outside, clipped };
    });
    check(!dock.overlap && dock.outside === 0 && dock.clipped.length === 0, `${L} ${vw}x${vh}: the dock fits with the Hint button: no overlap, nothing off screen or cut short (${JSON.stringify(dock)})`);
    const card = await page.$eval('[data-testid="hint-card"]', (e) => e.getBoundingClientRect().toJSON());
    check(card.x >= 0 && card.x + card.width <= vw && card.y >= 0 && card.y + card.height <= vh, `${L} ${vw}x${vh}: the hint panel is inside the viewport`);
    await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' });
    await page.screenshot({ path: `${OUT}hint-${vw}x${vh}.png` });
    // Following the hint is a legal opening.
    for (const [k, id] of run.entries()) await dragToCell(page, `[data-testid="rack"] [data-tile="${id}"]`, 1, 2 + k);
    await page.waitForFunction(() => !document.querySelector('[data-testid="end-turn"]').disabled);
    const turn = await page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));
    await page.click('[data-testid="end-turn"]');
    await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, turn);
    check(!(await page.$('[data-testid="hint-card"]')), `${L} ${vw}x${vh}: playing the hinted run ends the turn and the hint goes away`);
    // Nothing to play: the hint says so and points at Draw.
    await stage(page, ['teal.1.1', 'coral.5.1', 'amber.9.1', 'plum.13.1']);
    await page.click('[data-testid="hint"]');
    await page.waitForSelector('[data-testid="hint-card"]:not([data-status="working"])');
    const none = await page.getAttribute('[data-testid="hint-text"]', 'data-kind');
    const drawCue = await page.$eval('[data-testid="draw"]', (b) => b.classList.contains('guided'));
    check(none === 'draw' && drawCue, `${L} ${vw}x${vh}: with no move the hint says draw and points at the Draw button`);
    check(errors.length === 0, `${L} ${vw}x${vh}: no page errors ${errors.join(' | ')}`);
    await page.close();
  }
}

if (want('review')) {
  const L = 'review';
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openSolo(page, `${BASE}/?seed=review&speed=fast`);
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  // A deliberate miss: the rack opens with teal 10-11-12, but we draw.
  const run = ['teal.10.1', 'teal.11.1', 'teal.12.1'];
  await stage(page, [...run, 'coral.4.1', 'amber.7.1', 'plum.2.1', 'coral.9.1', 'amber.13.1', 'plum.6.1', 'teal.1.1']);
  const turn = await page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));
  await page.click('[data-testid="draw"]');
  await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, turn);
  check(!(await page.$('[data-testid="review"]')), `${L}: no review is offered while the round is being played`);
  await page.check('[data-testid="autopilot"]');
  await page.waitForSelector('[data-testid="results"]', { timeout: 240000 });
  check(!(await page.$('[data-testid="review-screen"]')), `${L}: the review does not open by itself when the round ends`);
  const actions = await page.$$eval('.results-actions button', (b) => b.map((x) => x.dataset.testid ?? x.textContent));
  check(actions.includes('review') && actions.includes('again') && actions.includes('new-setup'), `${L}: the results offer Review game beside the other actions (${actions.join(', ')})`);
  await page.click('[data-testid="review"]');
  await page.waitForSelector('[data-testid="review-screen"]');
  const total = await page.$eval('[data-testid="review-pos"]', (e) => Number(e.textContent.match(/of (\d+)/)[1]));
  const logged = await page.evaluate(() => window.__tilewise.getState().turns.length);
  check(total === logged && total > 2, `${L}: the review steps through every turn of the round (${total} of ${logged})`);
  // Step 1 is our draw: a missed play, with the move we could have made.
  await page.waitForSelector('[data-testid="review-verdict"][data-miss]', { timeout: 20000 });
  const first = await page.$eval('[data-testid="review-screen"]', (e) => ({ mine: e.dataset.mine, step: e.dataset.step }));
  const verdict = await page.$eval('[data-testid="review-verdict"]', (e) => ({ miss: e.dataset.miss, text: e.textContent }));
  const sets = await page.$$eval('[data-testid="review-card"] [data-testid="move-sets"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
  check(first.mine === 'true' && verdict.miss === 'true' && run.every((x) => sets.includes(x)), `${L}: our draw on turn 1 is flagged as a missed play with the opening run (${verdict.text})`);
  await page.click('[data-testid="review-better"]');
  await page.waitForSelector('[data-testid="review-actual"]');
  const shownOnTable = (await page.$$eval('[data-testid="board"] [data-guide="guided"] [data-tile]', (e) => e.map((x) => x.dataset.tile))).sort();
  check(run.every((x) => shownOnTable.includes(x)), `${L}: "Show the better move" puts that move on the board (${shownOnTable.join(' ')})`);
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  await page.screenshot({ path: `${OUT}review-miss-1440x900.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  const fits = await page.evaluate(() => {
    const out = [...document.querySelectorAll('[data-testid="review-card"], .review-ctrls button')].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.left < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5;
    }).length;
    const wraps = [...document.querySelectorAll('.review-ctrls button span, .review-ctrls > button')].filter((e) => e.getClientRects().length > 1 || (e.tagName === 'BUTTON' && e.scrollWidth > e.clientWidth + 1)).length;
    return { out, wraps, sw: document.documentElement.scrollWidth };
  });
  check(fits.out === 0 && fits.wraps === 0 && fits.sw <= 390, `${L} 390x844: the review panel and controls fit, labels on one line (${JSON.stringify(fits)})`);
  await page.screenshot({ path: `${OUT}review-miss-390x844.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  // Stepping: next, back, next missed play.
  await page.click('[data-testid="review-next"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="review-screen"]').dataset.step === '1');
  const pos = await page.textContent('[data-testid="review-pos"]');
  await page.click('[data-testid="review-prev"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="review-screen"]').dataset.step === '0');
  check(pos.startsWith('Turn 2 of'), `${L}: Next and Back step through the turns (${pos})`);
  await page.waitForSelector('[data-testid="review-summary"][data-done="true"]', { timeout: 120000 });
  const summary = await page.$eval('[data-testid="review-summary"]', (e) => ({ text: e.textContent, misses: Number(e.dataset.misses) }));
  check(summary.misses >= 1, `${L}: every turn of ours was checked (${summary.text})`);
  // Walk all steps: a miss is only ever claimed on our own turns.
  let badClaim = 0;
  for (let i = 1; i < total; i++) {
    await page.click('[data-testid="review-next"]');
    await page.waitForFunction((i) => document.querySelector('[data-testid="review-screen"]').dataset.step === String(i), i);
    const st = await page.$eval('[data-testid="review-screen"]', (e) => e.dataset.mine);
    const claims = await page.$('[data-testid="review-verdict"][data-miss="true"]');
    if (st !== 'true' && claims) badClaim++;
  }
  check(badClaim === 0, `${L}: misses are only claimed on your own turns`);
  await page.click('[data-testid="review-close"]');
  await page.waitForSelector('[data-testid="results"]');
  check(true, `${L}: closing the review returns to the results`);
  check(errors.length === 0, `${L}: no page errors ${errors.join(' | ')}`);
  await page.close();
}

/** The first visible table spot with room for `len` tiles and an empty cell on each side (and the rows around it free). */
/** The first table cell (row by row) where `len` tiles fit with an empty cell on both sides. */
function freeSpot(page, len) {
  return page.evaluate((len) => {
    const g = document.querySelector('[data-testid="table-grid"]');
    const taken = new Set();
    for (const s of document.querySelectorAll('[data-testid="board"] [data-testid="set"]')) {
      const [r, c] = s.dataset.pos.split('-').map(Number);
      const n = s.querySelectorAll('[data-tile]').length;
      for (let k = -1; k <= n; k++) taken.add(`${r},${c + k}`);
    }
    const rows = Number(g.dataset.rows);
    const cols = Number(g.dataset.cols);
    for (let r = 0; r < rows; r++)
      for (let c = 1; c + len < cols; c++) {
        let ok = true;
        for (let k = -1; k <= len && ok; k++) ok = !taken.has(`${r},${c + k}`);
        if (ok) return { r, c };
      }
    return null;
  }, len);
}

if (want('tutorial')) {
  const L = 'tutorial';
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The tutorial is local: it never opens the online game's socket (the dev server's own reload socket does not count).
  const gameSockets = [];
  page.on('websocket', (ws) => new URL(ws.url()).pathname === '/ws' && gameSockets.push(ws.url()));
  const stepNow = () => page.$eval('[data-testid="tutorial-screen"]', (e) => e.dataset.step);
  const waitStep = (id, timeout = 15000) => page.waitForFunction((id) => document.querySelector('[data-testid="tutorial-screen"]')?.dataset.step === id, id, { timeout });
  const glowing = () => page.$$eval('[data-guide="guided"] [data-tile]', (e) => e.map((x) => x.dataset.tile).sort());
  /** Lay `tiles` (from the rack or the table) side by side at a free spot. */
  const lay = async (tiles) => {
    const at = await freeSpot(page, tiles.length);
    for (const [k, id] of tiles.entries()) await dragToCell(page, `[data-tile="${id}"]`, at.r, at.c + k);
  };
  await page.goto(BASE);
  await page.click('[data-testid="tutorial"]');
  await page.waitForSelector('[data-testid="tutorial-screen"]');
  check((await stepNow()) === 'welcome', `${L}: the Tutorial entry on the home screen opens the guided game`);
  await page.click('[data-testid="tutorial-next"]');
  await waitStep('run');
  const runGlow = await glowing();
  check(JSON.stringify(runGlow) === JSON.stringify(['teal.10.1', 'teal.11.1', 'teal.12.1']), `${L}: the run step points at the tiles to play (${runGlow.join(' ')})`);
  await lay(['teal.10.1', 'teal.11.1', 'teal.12.1']);
  await waitStep('group');
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  await page.screenshot({ path: `${OUT}tutorial-step-1440x900.png` });
  check(true, `${L}: building the run on the real table moves on to the group step`);
  await lay(['coral.9.1', 'amber.9.1', 'plum.9.1']);
  await waitStep('meld');
  check(await page.$eval('[data-testid="end-turn"]', (b) => b.classList.contains('guided') && !b.disabled), `${L}: the opening meld step points at End turn, which is ready`);
  await page.click('[data-testid="end-turn"]');
  check((await page.textContent('[data-testid="tutorial-text"]')).includes('is playing'), `${L}: during the opponent's turn the panel says so`);
  await waitStep('add');
  await myTurn(page);
  // Add teal 13 to the end of the teal run.
  const sets = await tableSets(page);
  const run = sets.find((x) => x.tiles.includes('teal.12.1'));
  const [rr, rc] = run.pos.split('-').map(Number);
  await dragToCell(page, '[data-testid="rack"] [data-tile="teal.13.1"]', rr, rc + run.tiles.length);
  await waitStep('rework');
  // Take amber 13 off the opponent's run and group it with coral 13 and plum 13.
  await lay(['amber.13.1', 'coral.13.1', 'plum.13.1']);
  await waitStep('commit');
  await page.click('[data-testid="end-turn"]');
  await waitStep('joker');
  await myTurn(page);
  await lay(['coral.5.1', 'J.1', 'coral.7.1']);
  await page.waitForFunction(() => !document.querySelector('[data-testid="end-turn"]').disabled);
  await page.click('[data-testid="end-turn"]');
  await waitStep('draw');
  await myTurn(page);
  check(await page.$eval('[data-testid="draw"]', (b) => b.classList.contains('guided')), `${L}: the drawing step points at the Draw button`);
  await page.click('[data-testid="draw"]');
  await waitStep('win');
  await myTurn(page);
  await lay(['plum.1.1', 'plum.2.1', 'plum.3.1', 'plum.4.1']);
  await page.waitForFunction(() => !document.querySelector('[data-testid="end-turn"]').disabled);
  await page.click('[data-testid="end-turn"]');
  await waitStep('finish');
  const done = await page.$$eval('[data-testid="tutorial-step"] button', (b) => b.map((x) => x.dataset.testid));
  check(['tutorial-restart', 'tutorial-home', 'tutorial-play'].every((x) => done.includes(x)), `${L}: completed: run, group, opening meld, add, rework, joker, draw and going out (${done.join(', ')})`);
  await page.screenshot({ path: `${OUT}tutorial-done-1440x900.png` });
  await page.click('[data-testid="tutorial-restart"]');
  await waitStep('welcome');
  const rack = await page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length);
  const onTable = await page.$$eval('[data-testid="board"] [data-tile]', (e) => e.length);
  check(rack === 15 && onTable === 0, `${L}: Restart deals the same hand again (${rack} tiles, table ${onTable})`);
  await page.click('[data-testid="quit"]');
  await page.waitForSelector('[data-testid="home"]');
  check(true, `${L}: it can be left at any time (Quit returns home)`);
  check(gameSockets.length === 0, `${L}: the whole tutorial runs without connecting to a host (${gameSockets.length} game sockets)`);
  check(errors.length === 0, `${L}: no page errors ${errors.join(' | ')}`);
  await page.close();

  // Phone width: the step panel, the glowing tiles and the drag all work at 390x844.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const perrors = [];
  phone.on('pageerror', (e) => perrors.push(e.message));
  await phone.goto(BASE);
  await phone.click('[data-testid="tutorial"]');
  await phone.click('[data-testid="tutorial-next"]');
  await phone.waitForFunction(() => document.querySelector('[data-testid="tutorial-screen"]')?.dataset.step === 'run');
  const at = await freeSpot(phone, 3);
  for (const [k, id] of ['teal.10.1', 'teal.11.1', 'teal.12.1'].entries()) await dragToCell(phone, `[data-tile="${id}"]`, at.r, at.c + k);
  await phone.waitForFunction(() => document.querySelector('[data-testid="tutorial-screen"]')?.dataset.step === 'group');
  const fits = await phone.evaluate(() => {
    const p = document.querySelector('[data-testid="tutorial-step"]').getBoundingClientRect();
    const lines = [...document.querySelectorAll('[data-testid="tutorial-step"] button')].filter((b) => b.scrollWidth > b.clientWidth + 1).length;
    return { inside: p.left >= 0 && p.right <= innerWidth && p.bottom <= innerHeight, lines, sw: document.documentElement.scrollWidth };
  });
  check(fits.inside && fits.lines === 0 && fits.sw <= 390, `${L} 390x844: the step panel fits and its buttons do not wrap (${JSON.stringify(fits)})`);
  await phone.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  await phone.screenshot({ path: `${OUT}tutorial-step-390x844.png` });
  check(perrors.length === 0, `${L} 390x844: no page errors ${perrors.join(' | ')}`);
  await phone.close();
}

// ---------------------------------------------------------------- colour themes: picker, persistence, every screen, fit
/** What each theme must paint: page background, the four tile numbers and the accent (turn, selection, primary action). */
const THEME_LOOK = {
  classic: { bg: 'rgb(15, 26, 36)', tiles: ['rgb(12, 122, 124)', 'rgb(165, 53, 25)', 'rgb(146, 101, 8)', 'rgb(122, 62, 161)'], accent: 'rgb(240, 184, 74)' },
  daylight: { bg: 'rgb(239, 231, 217)', tiles: ['rgb(29, 90, 160)', 'rgb(181, 54, 27)', 'rgb(135, 88, 0)', 'rgb(35, 30, 26)'], accent: 'rgb(122, 43, 94)' },
  midnight: { bg: 'rgb(6, 8, 11)', tiles: ['rgb(63, 211, 255)', 'rgb(255, 115, 71)', 'rgb(255, 212, 59)', 'rgb(244, 246, 250)'], accent: 'rgb(200, 245, 60)' },
  sorbet: { bg: 'rgb(255, 243, 236)', tiles: ['rgb(0, 105, 92)', 'rgb(168, 50, 26)', 'rgb(122, 82, 0)', 'rgb(100, 56, 168)'], accent: 'rgb(194, 24, 91)' },
  snow: { bg: 'rgb(232, 238, 244)', tiles: ['rgb(0, 103, 107)', 'rgb(142, 22, 26)', 'rgb(138, 102, 0)', 'rgb(91, 59, 158)'], accent: 'rgb(29, 88, 168)' },
  holly: { bg: 'rgb(12, 28, 22)', tiles: ['rgb(0, 102, 79)', 'rgb(126, 16, 20)', 'rgb(134, 98, 0)', 'rgb(69, 40, 138)'], accent: 'rgb(240, 198, 90)' },
};
/** The seasonal default: a browser with no stored choice gets one of these at random (src/ui/themeDefaults.ts). */
const DEFAULT_THEMES = ['snow', 'holly'];
const THEME_IDS = Object.keys(THEME_LOOK);

/** The page's theme as the player sees it: <html data-theme>, the stored choice, the page and tile colours, theme-color. */
const themeState = (page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const num = (c) => {
      const e = document.querySelector(`.tile.c-${c}:not(.small) .num`);
      return e ? getComputedStyle(e).color : null;
    };
    return {
      id: root.dataset.theme,
      saved: localStorage.getItem('tilewise.theme'),
      bg: getComputedStyle(document.body).backgroundColor,
      tiles: ['teal', 'coral', 'amber', 'plum'].map(num),
      meta: document.querySelector('meta[name="theme-color"]')?.content,
      bgToken: getComputedStyle(root).getPropertyValue('--bg').trim(),
    };
  });

/** Every visible control (and an open popover) inside the viewport; no sideways scroll; no label on two lines. */
const controlsFit = (page, scope, { vertical = true } = {}) =>
  page.evaluate(
    ([scope, vertical]) => {
      const vw = innerWidth;
      const vh = innerHeight;
      const els = [...document.querySelectorAll(`${scope} :is(button, input, select, label.toggle), ${scope} .popover`)].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
      const out = els
        .filter((e) => {
          const b = e.getBoundingClientRect();
          return b.left < -0.5 || b.right > vw + 0.5 || (vertical && (b.top < -0.5 || b.bottom > vh + 0.5));
        })
        .map((e) => e.dataset.testid || e.className);
      // A label that runs onto a second line, or out of its button.
      const wrapped = [...document.querySelectorAll(`${scope} :is(.theme-opt, .pop-btn, .turn-btns button, .topbar button, .home-prefs button, .draw-col button)`)]
        .filter((e) => {
          if (!e.getClientRects().length) return false;
          const box = e.getBoundingClientRect();
          const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.textContent.trim() || !n.parentElement.getClientRects().length) continue;
            const r = document.createRange();
            r.selectNodeContents(n);
            const tops = new Set([...r.getClientRects()].map((q) => Math.round(q.top)));
            const t = r.getBoundingClientRect();
            if (tops.size > 1 || t.left < box.left - 0.5 || t.right > box.right + 0.5) return true;
          }
          return false;
        })
        .map((e) => e.dataset.testid || e.textContent);
      return { n: els.length, out, wrapped, sw: document.documentElement.scrollWidth, vw };
    },
    [scope, vertical],
  );

/**
 * What the player sees inside `scopes`, measured from the computed styles: every visible text 4.5:1 against what is
 * painted behind it (a disabled control's label 3:1: its own fill and ink), every icon and every live control's edge
 * (its border or its fill, whichever stands out more from what surrounds it) 3:1, the focus ring 3:1 against the
 * surface it is drawn on, and each of `rings` (selection rings, the sketch frame: an outline) 3:1 too. A see-through
 * layer is painted over what lies under it; a gradient counts at its worst stop.
 */
const paintAudit = (page, scopes, rings = []) =>
  page.evaluate(
    ([scopes, rings]) => {
      const parse = (c) => {
        c = c.trim();
        if (c.startsWith('#')) {
          const h = c.length === 4 ? [...c.slice(1)].map((x) => x + x).join('') : c.slice(1);
          return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1);
        }
        const m = /rgba?\(([^)]+)\)/.exec(c);
        if (!m) return null;
        const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
        return [r, g, b, a];
      };
      const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
      const lum = (c) => c.slice(0, 3).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
      const ratio = (a, b) => {
        const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
        return (x + 0.05) / (y + 0.05);
      };
      const shown = (e) => {
        if (!e.getClientRects().length) return false;
        for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return false;
        }
        return true;
      };
      /** The colours painted at `e` (its own background included), page first: one per gradient stop of a layer. */
      const behind = (e) => {
        const chain = [];
        for (let n = e; n; n = n.parentElement) chain.unshift(n);
        let bases = [[255, 255, 255, 1]];
        for (const n of chain) {
          const cs = getComputedStyle(n);
          const fill = parse(cs.backgroundColor);
          if (fill && fill[3] > 0) bases = bases.map((b) => over(fill, b));
          // Gradient layers that cover the box (a repeating pattern or a thin sized strip, like the rack's ledge, does not).
          const sizes = cs.backgroundSize.split(',').map((x) => x.trim());
          const layers = cs.backgroundImage.split(/,(?![^(]*\))(?![^(]*\([^(]*\))/);
          const stops = layers
            .filter((l, i) => /gradient/.test(l) && !/repeating/.test(l) && /^(auto|cover|100% 100%|auto auto)$/.test(sizes[i % sizes.length] ?? 'auto'))
            .flatMap((l) => [...l.matchAll(/rgba?\([^)]+\)/g)].map((m) => parse(m[0])))
            .filter((c) => c[3] > 0.02);
          if (stops.length) bases = bases.flatMap((b) => stops.map((st) => over(st, b))).slice(0, 16);
        }
        return bases;
      };
      const worst = (fg, at) => Math.min(...behind(at).map((b) => ratio(over(fg, b), b)));
      const name = (e) => e.dataset?.testid || e.getAttribute('aria-label') || (typeof e.className === 'string' ? e.className : e.tagName).trim() || e.tagName;
      const root = getComputedStyle(document.documentElement);
      const focus = parse(root.getPropertyValue('--focus'));
      const els = [...new Set(scopes.flatMap((s) => [...document.querySelectorAll(`${s}, ${s} *`)]))].filter((e) => !e.closest('.tile, .theme-swatch') && shown(e));
      const fails = [];
      const n = { texts: 0, edges: 0, icons: 0, rings: 0 };
      for (const e of els) {
        const cs = getComputedStyle(e);
        const off = !!e.closest('button:disabled, input:disabled, fieldset:disabled, label:has(input:disabled)');
        // Text hidden from assistive tech is decoration (an avatar's initial beside the name).
        if (!e.closest('[aria-hidden="true"]') && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())) {
          n.texts++;
          const r = worst(parse(cs.color), e);
          if (r < (off ? 3 : 4.5)) fails.push(`text "${e.textContent.trim().slice(0, 28)}" ${r.toFixed(2)}`);
        }
        if (e.matches('svg.icon') && !off) {
          n.icons++;
          const r = worst(parse(cs.stroke && cs.stroke !== 'none' ? cs.stroke : cs.color), e.parentElement);
          if (r < 3) fails.push(`icon in ${name(e.parentElement)} ${r.toFixed(2)}`);
        }
        // A text link (.link-btn) and the log ticker are their own labels: no box, so only their text is judged.
        if (e.matches('button:not(.link-btn):not(.log), select, input:not([type="checkbox"]):not([type="radio"])') && !off) {
          n.edges++;
          const border = parse(cs.borderTopColor);
          const fill = parse(cs.backgroundColor);
          const edge = Math.max(parseFloat(cs.borderTopWidth) > 0 && border ? worst(border, e.parentElement) : 1, fill && fill[3] > 0 ? worst(fill, e.parentElement) : 1);
          if (edge < 3) fails.push(`edge ${name(e)} ${edge.toFixed(2)}`);
          const ring = worst(focus, e.parentElement);
          if (ring < 3) fails.push(`focus ring ${name(e)} ${ring.toFixed(2)}`);
        }
      }
      for (const e of rings.flatMap((s) => [...document.querySelectorAll(s)]).filter(shown)) {
        n.rings++;
        const cs = getComputedStyle(e);
        const r = worst(parse(cs.outlineColor), parseFloat(cs.outlineOffset) < 0 ? e : e.parentElement);
        if (r < 3) fails.push(`ring ${name(e)} ${r.toFixed(2)}`);
      }
      return { ...n, fails };
    },
    [scopes, rings],
  );

async function pickTheme(page, id, where) {
  const panel = where === 'home' ? 'theme' : 'menu';
  if (!(await page.$(`[data-testid="${panel}-panel"]`))) await page.click(`[data-testid="${panel}"]`);
  await page.click(`[data-testid="theme-opt-${id}"]`);
  await page.waitForFunction((id) => document.documentElement.dataset.theme === id, id);
  // Player cards ease their border colour over 0.2 s.
  await page.waitForTimeout(300);
}

if (want('themes')) {
  const L = 'themes';
  // Fresh browser: one of the seasonal defaults, not saved as a choice, and the first paint already carries it (set by
  // index.html before the app runs).
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, freshTheme: true });
  await ctx.addInitScript(() =>
    document.addEventListener('readystatechange', () => {
      if (document.readyState === 'interactive') window.__themeAtParse = { theme: document.documentElement.dataset.theme, app: document.getElementById('root')?.childElementCount ?? -1 };
    }),
  );
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const sockets = [];
  page.on('websocket', (ws) => !ws.url().includes('/@vite') && !ws.url().includes('token=') && sockets.push(ws.url()));
  await page.goto(BASE);
  await page.waitForSelector('[data-testid="home"]');
  const first = await themeState(page);
  const firstParse = await page.evaluate(() => window.__themeAtParse);
  check(DEFAULT_THEMES.includes(first.id) && first.saved === null && first.bg === THEME_LOOK[first.id].bg && first.meta === first.bgToken && firstParse?.theme === first.id && firstParse.app === 0, `${L}: a new browser starts in a seasonal default (${first.id}, theme-color ${first.meta}), unsaved, from the first paint`);

  // Home: the Theme button opens the six themes, each with a live mini table; the theme in use is checked.
  await page.click('[data-testid="theme"]');
  const opts = await page.$$eval('[data-testid^="theme-opt-"]', (els) =>
    els.map((e) => ({
      id: e.dataset.testid.slice('theme-opt-'.length),
      name: e.querySelector('.theme-name').textContent,
      on: e.getAttribute('aria-checked'),
      tiles: e.querySelectorAll('.theme-swatch .tile').length,
      swatchTheme: e.querySelector('.theme-swatch').dataset.theme,
      felt: getComputedStyle(e.querySelector('.theme-swatch')).backgroundImage,
      num: getComputedStyle(e.querySelector('.theme-swatch .tile.c-teal .num')).color,
    })),
  );
  check(opts.map((o) => o.name).join() === 'Classic,Daylight,Midnight,Sorbet,First Snow,Holly' && opts.every((o) => o.tiles === 4 && o.swatchTheme === o.id) && opts.filter((o) => o.on === 'true').map((o) => o.id).join() === first.id, `${L}: home Theme shows Classic, Daylight, Midnight, Sorbet, First Snow and Holly, each with a 4-tile preview, ${first.id} checked`);
  check(new Set(opts.map((o) => o.felt)).size === THEME_IDS.length && opts.every((o) => o.num === THEME_LOOK[o.id].tiles[0]), `${L}: each preview is painted in its own theme while the page is in ${first.id} (${opts.map((o) => o.num).join(' | ')})`);
  await page.screenshot({ path: `${OUT}themes-picker-home-1440x900.png` });

  // Home -> Daylight at once (no reload), and the previews keep their own colours.
  await pickTheme(page, 'daylight', 'home');
  const day = await themeState(page);
  const swatchesAfter = await page.$$eval('.theme-swatch .tile.c-teal .num', (els) => els.map((e) => getComputedStyle(e).color));
  check(day.id === 'daylight' && day.saved === 'daylight' && day.bg === THEME_LOOK.daylight.bg && day.meta === '#efe7d9' && swatchesAfter.join() === opts.map((o) => o.num).join(), `${L}: picking Daylight on home switches the page at once, saves it and updates theme-color (${day.bg}, ${day.meta})`);
  await page.keyboard.press('Escape');

  // A solo game: switch through all four from the in-game menu; the key colours follow every time.
  await page.click('[data-testid="mode-solo"]');
  await page.click('[data-testid="count-4"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await myTurn(page);
  await page.click('[data-testid="rack"] [data-tile] >> nth=0');
  const seen = {};
  for (const id of THEME_IDS) {
    await pickTheme(page, id, 'game');
    const st = await themeState(page);
    const live = await page.evaluate(() => ({
      selected: getComputedStyle(document.querySelector('[data-testid="rack"] .tile.selected')).outlineColor,
      me: getComputedStyle(document.querySelector('[data-testid="me-card"]')).borderTopColor,
      draw: getComputedStyle(document.querySelector('[data-testid="draw"]')).backgroundColor,
      checked: document.querySelector('[data-testid="menu-panel"] .theme-choices [aria-checked="true"]')?.dataset.testid,
    }));
    seen[id] = { ...st, ...live };
    const want = THEME_LOOK[id];
    const tilesOk = st.tiles.every((c, i) => c === null || c === want.tiles[i]) && st.tiles.some(Boolean);
    check(st.id === id && st.saved === id && st.bg === want.bg && tilesOk && live.selected === want.accent && live.me === want.accent && live.draw === want.accent && live.checked === `theme-opt-${id}` && st.meta === st.bgToken, `${L}: in-game menu -> ${id}: page ${st.bg}, tile numbers ${st.tiles.filter(Boolean).join(' ')}, accent on the selection, the turn card and Draw (${JSON.stringify(live)})`);
    await page.screenshot({ path: `${OUT}themes-game-${id}-1440x900.png` });
  }
  const n = THEME_IDS.length;
  check(new Set(THEME_IDS.map((id) => seen[id].bg)).size === n && new Set(THEME_IDS.map((id) => seen[id].selected)).size === n && new Set(THEME_IDS.map((id) => seen[id].meta)).size === n, `${L}: background, accent and theme-color differ in all ${n} themes`);

  // Sorbet tints each tile face in its colour; Midnight draws a flat 1px rim instead of a drop shadow.
  await pickTheme(page, 'sorbet', 'game');
  const faces = await page.$$eval('[data-testid="rack"] .tile:not(.joker)', (els) => [...new Set(els.map((e) => getComputedStyle(e).backgroundImage))].length);
  await pickTheme(page, 'midnight', 'game');
  const rim = await page.$eval('[data-testid="rack"] .tile:not(.joker)', (e) => getComputedStyle(e).boxShadow);
  check(faces >= 2 && /0px 0px 0px 1px inset/.test(rim), `${L}: Sorbet tints tile faces per colour (${faces} face colours in the rack); Midnight tiles have a 1px rim (${rim})`);

  // Persisted per browser: a reload keeps Midnight from the very first paint.
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForSelector('[data-testid="home"]');
  const parse = await page.evaluate(() => window.__themeAtParse);
  const reloaded = await themeState(page);
  check(parse?.theme === 'midnight' && parse.app === 0 && reloaded.id === 'midnight' && reloaded.bg === THEME_LOOK.midnight.bg, `${L}: after a reload the page is still Midnight, set before the app first renders (${JSON.stringify(parse)})`);

  // Every screen follows the theme: setup, friends, tutorial, game with hint and log, results and review.
  const screenBg = async (name) => {
    const st = await themeState(page);
    return `${name}:${st.id === 'midnight' && st.bg === THEME_LOOK.midnight.bg ? 'ok' : st.bg}`;
  };
  const screens = [];
  await page.click('[data-testid="mode-friends"]');
  await page.waitForSelector('[data-testid="friends"]');
  screens.push(await screenBg('friends'));
  await page.click('[data-testid="back"]');
  await page.click('[data-testid="tutorial"]');
  await page.waitForSelector('[data-testid="tutorial-screen"]');
  screens.push(await screenBg('tutorial'));
  await page.screenshot({ path: `${OUT}themes-tutorial-midnight-1440x900.png` });
  await page.click('[data-testid="quit"]');
  await page.waitForSelector('[data-testid="home"]');
  await openSolo(page, `${BASE}/?seed=themes&speed=fast`);
  screens.push(await screenBg('setup'));
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await myTurn(page);
  await page.click('[data-testid="hint"]');
  await page.waitForSelector('[data-testid="hint-text"]:not([data-kind="working"])');
  screens.push(await screenBg('hint'));
  await page.screenshot({ path: `${OUT}themes-hint-midnight-1440x900.png` });
  await page.click('[data-testid="log-open"]');
  await page.waitForSelector('[data-testid="log-panel"]');
  screens.push(await screenBg('log'));
  await page.click('[data-testid="log-close"]');
  await page.check('[data-testid="autopilot"]');
  await page.waitForSelector('[data-testid="results"]', { timeout: 240000 });
  screens.push(await screenBg('results'));
  await page.screenshot({ path: `${OUT}themes-results-midnight-1440x900.png` });
  await page.click('[data-testid="review"]');
  await page.waitForSelector('[data-testid="review-screen"]');
  screens.push(await screenBg('review'));
  await page.screenshot({ path: `${OUT}themes-review-midnight-1440x900.png` });
  check(screens.every((s) => s.endsWith(':ok')), `${L}: Midnight carries through every screen (${screens.join(', ')})`);
  check(sockets.length === 0, `${L}: choosing a theme in solo play opens no connection (${sockets.join(' ')})`);
  check(errors.length === 0, `${L}: no page errors ${errors.join(' | ')}`);
  await ctx.close();

  // Fit: at 1440x900, 390x844 and 320x700, in every theme, every control stays on screen (home with the picker open,
  // the game with the menu open), labels keep one line, and the table layout holds.
  for (const [vw, vh] of [
    [1440, 900],
    [390, 844],
    [320, 700],
  ]) {
    const phone = vw < 500;
    const fctx = await browser.newContext({ viewport: { width: vw, height: vh }, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 });
    const fp = await fctx.newPage();
    const ferrors = [];
    fp.on('pageerror', (e) => ferrors.push(e.message));
    await fp.goto(BASE);
    await fp.waitForSelector('[data-testid="home"]');
    for (const id of THEME_IDS) {
      await pickTheme(fp, id, 'home');
      const fit = await controlsFit(fp, '[data-testid="home"] .home-prefs', { vertical: true });
      const page = await controlsFit(fp, '[data-testid="home"]', { vertical: false });
      check(fit.n >= 8 && fit.out.length === 0 && page.out.length === 0 && fit.wrapped.length === 0 && page.sw <= vw, `${L} ${id} home ${vw}x${vh}: the picker and all ${page.n} home controls inside the viewport, labels on one line, no sideways scroll (${page.sw}px${[...fit.out, ...page.out, ...fit.wrapped].length ? `; ${[...fit.out, ...page.out, ...fit.wrapped].join(', ')}` : ''})`);
      if (vw !== 1440 || id === 'sorbet') await fp.screenshot({ path: `${OUT}themes-picker-home-${id}-${vw}x${vh}.png` });
      await fp.keyboard.press('Escape');
    }
    await openSolo(fp, `${BASE}/?seed=themefit&speed=fast`);
    await fp.click('[data-testid="count-4"]');
    await fp.click('[data-testid="start"]');
    await fp.waitForSelector('[data-testid="game"]');
    await myTurn(fp);
    await fp.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
    for (const id of THEME_IDS) {
      await pickTheme(fp, id, 'game');
      const fit = await controlsFit(fp, '[data-testid="game"]');
      check(fit.n >= 20 && fit.out.length === 0 && fit.wrapped.length === 0 && fit.sw <= vw, `${L} ${id} game ${vw}x${vh}: with the menu open, all ${fit.n} controls inside the viewport, labels on one line (${fit.sw}px${[...fit.out, ...fit.wrapped].length ? `; ${[...fit.out, ...fit.wrapped].join(', ')}` : ''})`);
      await fp.screenshot({ path: `${OUT}themes-menu-${id}-${vw}x${vh}.png` });
      await fp.keyboard.press('Escape');
      // The table layout checks expect a table of 300px or more, which 320x700 does not leave room for in any theme.
      if (vh >= 740) await checkLayout(fp, `${L} ${id} game ${vw}x${vh}`, 4, vw, vh);
      await fp.screenshot({ path: `${OUT}themes-game-${id}-${vw}x${vh}.png` });
    }

    // Practice mode in every theme: the bar, its frame and the sketch marking, Keep this off with its reason (a lone
    // tile is not a legal turn so far), then the multi-selection: all painted to the bar, all on screen.
    await stageTurn(fp, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1', 'amber.9.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1']], melded: true, seed: `themepractice-${vw}` });
    await fp.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
    const press = (sel) => (phone ? fp.tap(sel) : fp.click(sel));
    await press('[data-testid="practice-toggle"]');
    const cell = await freeCell(fp);
    await dragToCell(fp, rackTile('coral.5.1'), cell.r, cell.c);
    for (const id of THEME_IDS) {
      await pickTheme(fp, id, 'game');
      await fp.keyboard.press('Escape');
      await fp.waitForTimeout(250);
      const keep = await fp.$eval('[data-testid="practice-keep"]', (e) => ({ off: e.disabled, block: e.dataset.block, bg: getComputedStyle(e).backgroundColor, accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() }));
      const why = await fp.textContent('[data-testid="practice-why"]').catch(() => '');
      const paint = await paintAudit(fp, ['[data-testid="practice-bar"]', '[data-testid="practice-line"]'], ['[data-testid="board"].sketch']);
      const fit = await controlsFit(fp, '[data-testid="game"]');
      check(
        keep.off && keep.block === 'invalid-set' && why.includes('Fix the invalid set') && paint.texts >= 3 && paint.edges >= 2 && paint.rings === 1 && paint.fails.length === 0 && fit.out.length === 0 && fit.sw <= vw,
        `${L} ${id} practice ${vw}x${vh}: Keep this is off and says why ("${why.trim()}", fill ${keep.bg}); bar, frame and sketch marking readable (${paint.texts} texts, ${paint.edges} controls, ${paint.icons} icons${paint.fails.length ? `; ${paint.fails.join(', ')}` : ''}); all on screen${fit.out.length ? ` (${fit.out.join(', ')})` : ''}`,
      );
      await fp.screenshot({ path: `${OUT}themes-practice-${id}-${vw}x${vh}.png` });
      // Multi-select: two rack tiles picked (a long-press on touch does the same), the selection line under the table.
      for (const t of ['teal.10.1', 'teal.11.1']) await press(rackTile(t));
      const sel = await paintAudit(fp, ['[data-testid="selection-line"]', '[data-testid="practice-bar"]'], ['[data-testid="rack"] .tile.selected']);
      check(sel.rings === 2 && sel.texts >= 2 && sel.fails.length === 0, `${L} ${id} practice ${vw}x${vh}: the multi-selection's rings and line read in this theme (${sel.rings} rings${sel.fails.length ? `; ${sel.fails.join(', ')}` : ''})`);
      await fp.keyboard.press('Escape');
      await fp.waitForFunction(() => !document.querySelector('[data-testid="rack"] .tile.selected'));
    }
    check(ferrors.length === 0, `${L} ${vw}x${vh}: no page errors ${ferrors.join(' | ')}`);
    await fctx.close();
  }

  // Korean: the theme names and the label are translated, and still fit at 320 and 390.
  for (const [vw, vh] of [
    [390, 844],
    [320, 700],
  ]) {
    const kctx = await browser.newContext({ viewport: { width: vw, height: vh }, locale: 'ko-KR', hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const kp = await kctx.newPage();
    await kp.goto(BASE);
    await kp.waitForSelector('[data-testid="home"]');
    await kp.click('[data-testid="theme"]');
    const names = await kp.$$eval('.theme-name', (els) => els.map((e) => e.textContent).join());
    const title = await kp.getAttribute('[data-testid="theme"]', 'title');
    await pickTheme(kp, 'daylight', 'home');
    const fit = await controlsFit(kp, '[data-testid="home"] .home-prefs');
    check(names === '클래식,한낮,한밤,셔벗,첫눈,호랑가시' && title === '테마' && fit.out.length === 0 && fit.wrapped.length === 0 && fit.sw <= vw, `${L} Korean ${vw}x${vh}: "${title}" lists ${names} and fits (${fit.sw}px)`);
    await kp.screenshot({ path: `${OUT}themes-picker-home-ko-${vw}x${vh}.png` });
    await kp.keyboard.press('Escape');
    await openSolo(kp, `${BASE}/?seed=themeko&speed=fast`);
    await kp.click('[data-testid="start"]');
    await kp.waitForSelector('[data-testid="game"]');
    await pickTheme(kp, 'sorbet', 'game');
    const gfit = await controlsFit(kp, '[data-testid="game"]');
    const label = await kp.$eval('.menu-theme > span', (e) => e.textContent);
    check(label === '테마' && gfit.out.length === 0 && gfit.wrapped.length === 0, `${L} Korean ${vw}x${vh}: the in-game menu's 테마 section fits (${gfit.n} controls)`);
    await kp.screenshot({ path: `${OUT}themes-menu-ko-${vw}x${vh}.png` });
    await kctx.close();
  }
}

// ---------------------------------------------------------------- seasonal themes: the random default, snowfall, characters
if (want('seasonal')) {
  const L = 'seasonal';
  /** In the page: the theme in use, the stored choice and this tab's default. */
  const seasonState = (page) =>
    page.evaluate(() => ({ id: document.documentElement.dataset.theme, saved: localStorage.getItem('tilewise.theme'), season: localStorage.getItem('tilewise.themeSeason'), session: sessionStorage.getItem('tilewise.themeSession') }));

  // A browser that never chose: every new tab (a new session) gets one of the two defaults, unsaved; a reload in the
  // same tab keeps it; over fresh tabs both come up.
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 }, freshTheme: true });
  const tabs = [];
  for (let i = 0; i < 24 && new Set(tabs.map((t) => t.id)).size < 2; i++) {
    const tab = await fresh.newPage();
    await tab.goto(BASE);
    await tab.waitForSelector('[data-testid="home"]');
    const st = await seasonState(tab);
    const reloads = [];
    for (let r = 0; r < 3; r++) {
      await tab.reload();
      await tab.waitForSelector('[data-testid="home"]');
      reloads.push((await seasonState(tab)).id);
    }
    tabs.push({ ...st, reloads });
    await tab.close();
  }
  const ids = tabs.map((t) => t.id);
  check(tabs.every((t) => DEFAULT_THEMES.includes(t.id) && t.saved === null && t.session === t.id), `${L}: with no choice stored, every new tab starts in First Snow or Holly and stores nothing as a choice (${ids.join(' ')})`);
  check(tabs.every((t) => t.reloads.every((r) => r === t.id)), `${L}: a reload in the same tab keeps that tab's theme (${tabs.map((t) => `${t.id}x${t.reloads.length}`).join(' ')})`);
  check(new Set(ids).size === 2, `${L}: both seasonal themes come up over fresh sessions, so a new session may differ (${tabs.length} tabs: ${ids.join(' ')})`);

  // An explicit pick is saved and used in every later session: Classic as much as any other.
  for (const id of ['classic', 'holly', 'snow']) {
    const tab = await fresh.newPage();
    await tab.goto(BASE);
    await pickTheme(tab, id, 'home');
    await tab.close();
    const later = [];
    for (let i = 0; i < 3; i++) {
      const t2 = await fresh.newPage();
      await t2.goto(BASE);
      await t2.waitForSelector('[data-testid="home"]');
      later.push(await seasonState(t2));
      await t2.close();
    }
    check(later.every((x) => x.id === id && x.saved === id && x.season === THEME_SEASON), `${L}: picking ${id} in the picker saves it with the season (${THEME_SEASON}); three new sessions all open in ${id} (${later.map((x) => x.id).join(' ')})`);
  }
  await fresh.close();

  // A browser that chose a theme before this season (saved without the season id, Classic as much as any other) sees
  // the season once: every new tab opens in First Snow or Holly like a new browser, and the old pick stays stored. Once
  // it picks a theme in the picker (its old one, or the one already showing), every new tab and a new browser session
  // keep that pick.
  for (const [id, pick] of [
    ['classic', 'classic'],
    ['sorbet', 'showing'],
  ]) {
    const old = await browser.newContext({ viewport: { width: 1440, height: 900 }, freshTheme: true, storageState: { cookies: [], origins: [{ origin: BASE, localStorage: [{ name: 'tilewise.theme', value: id }] }] } });
    const seen = [];
    for (let i = 0; i < 3; i++) {
      const tab = await old.newPage();
      await tab.goto(BASE);
      await tab.waitForSelector('[data-testid="home"]');
      const st = await seasonState(tab);
      await tab.reload();
      await tab.waitForSelector('[data-testid="home"]');
      seen.push({ ...st, reload: (await seasonState(tab)).id });
      await tab.close();
    }
    check(
      seen.every((x) => DEFAULT_THEMES.includes(x.id) && x.reload === x.id && x.session === x.id && x.saved === id && x.season === null),
      `${L}: a browser that chose ${id} before the season opens every new tab in a seasonal theme, kept on reload, with ${id} still stored (${seen.map((x) => `${x.id}/${x.saved}`).join(' ')})`,
    );
    const tab = await old.newPage();
    await tab.goto(BASE);
    await tab.waitForSelector('[data-testid="home"]');
    const want = pick === 'showing' ? (await seasonState(tab)).id : pick;
    await pickTheme(tab, want, 'home');
    await tab.close();
    const later = [];
    for (let i = 0; i < 3; i++) {
      const t2 = await old.newPage();
      await t2.goto(BASE);
      await t2.waitForSelector('[data-testid="home"]');
      later.push(await seasonState(t2));
      await t2.close();
    }
    // A new browser session: the same stored data, nothing from the old tabs.
    const again = await browser.newContext({ viewport: { width: 1440, height: 900 }, freshTheme: true, storageState: await old.storageState() });
    const t3 = await again.newPage();
    await t3.goto(BASE);
    await t3.waitForSelector('[data-testid="home"]');
    later.push(await seasonState(t3));
    await again.close();
    check(
      later.every((x) => x.id === want && x.saved === want && x.season === THEME_SEASON),
      `${L}: after that browser picks ${want}${pick === 'showing' ? ' (the theme already showing)' : ''}, three new tabs and a new session all open in it (${later.map((x) => x.id).join(' ')})`,
    );
    await old.close();
  }

  /** What the seasonal extras put on the page now. */
  const extras = (page) =>
    page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      const flakes = (s) => document.querySelectorAll(`${s} .snow-flake`).length;
      const scene = q('[data-testid="side-scene"] .xmas-scene');
      return {
        pageSnow: flakes('[data-testid="snowfall-page"]'),
        tableSnow: flakes('[data-testid="snowfall-table"]'),
        home: document.querySelectorAll('[data-testid="home-scenes"] .xmas-scene').length,
        side: !!scene && scene.getClientRects().length > 0,
        option: !!q('[data-testid="snowfall"]'),
        paused: !!q('.snowfall.paused'),
        anim: [...new Set([...document.querySelectorAll('.snow-flake')].map((f) => getComputedStyle(f).animationName))].join(),
      };
    });

  // Snow falls only in First Snow; the characters show in First Snow and Holly; Classic has neither.
  const sctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const sp = await sctx.newPage();
  const serrors = [];
  sp.on('pageerror', (e) => serrors.push(e.message));
  const looks = {};
  for (const id of ['snow', 'holly', 'classic']) {
    await sp.goto(BASE);
    await pickTheme(sp, id, 'home');
    const home = await extras(sp);
    await sp.keyboard.press('Escape');
    await openSolo(sp, `${BASE}/?seed=season-${id}&speed=fast`);
    await sp.click('[data-testid="count-4"]');
    await sp.click('[data-testid="start"]');
    await sp.waitForSelector('[data-testid="game"]');
    await myTurn(sp);
    const game = await extras(sp);
    looks[id] = { home, game };
  }
  check(looks.snow.home.pageSnow === 22 && looks.snow.home.home === 2 && looks.snow.home.option && looks.snow.game.tableSnow === 14 && looks.snow.game.side && looks.snow.game.anim === 'snow-fall', `${L}: First Snow: light snowfall on the home screen (22 flakes) and the table (14), its corner scenes, the scene by the players, and the Snowfall option (${JSON.stringify(looks.snow)})`);
  check(looks.holly.home.pageSnow === 0 && looks.holly.game.tableSnow === 0 && looks.holly.home.home === 2 && looks.holly.game.side && !looks.holly.home.option, `${L}: Holly: the characters but no snow and no Snowfall option (${JSON.stringify(looks.holly)})`);
  check(Object.values(looks.classic).every((x) => x.pageSnow === 0 && x.tableSnow === 0 && x.home === 0 && !x.side && !x.option), `${L}: Classic: no snow and no characters (${JSON.stringify(looks.classic)})`);

  // The Snowfall option: off stops it at once and is remembered; on brings it back.
  await pickTheme(sp, 'snow', 'game');
  await sp.uncheck('[data-testid="snowfall"]');
  const off = await extras(sp);
  await sp.keyboard.press('Escape');
  await sp.reload();
  await sp.waitForSelector('[data-testid="home"]');
  const offReload = { ...(await extras(sp)), stored: await sp.evaluate(() => localStorage.getItem('tilewise.snowfall')) };
  await sp.click('[data-testid="theme"]');
  await sp.check('[data-testid="snowfall"]');
  const back = await extras(sp);
  await sp.keyboard.press('Escape');
  check(off.tableSnow === 0 && off.side && offReload.pageSnow === 0 && offReload.stored === '0' && back.pageSnow === 22, `${L}: Snowfall off removes the snow at once and stays off after a reload (characters stay); on brings it back (${off.tableSnow}/${offReload.pageSnow}/${back.pageSnow})`);

  // Reduced motion: the game's own setting stops the snow; a hidden tab pauses it.
  await sp.evaluate(() => window.__a11y.set({ motion: 'reduce' }));
  const forced = await extras(sp);
  await sp.evaluate(() => window.__a11y.set({ motion: 'system' }));
  await sp.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const hidden = await sp.evaluate(() => ({ paused: !!document.querySelector('.snowfall.paused'), state: getComputedStyle(document.querySelector('.snow-flake')).animationPlayState }));
  await sp.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const shown = await extras(sp);
  check(forced.pageSnow === 0 && hidden.paused && hidden.state === 'paused' && !shown.paused && shown.pageSnow === 22, `${L}: reduced motion forced on in the settings removes the snow; a hidden tab pauses it (${hidden.state}) and it resumes when shown`);
  check(serrors.length === 0, `${L}: no page errors ${serrors.join(' | ')}`);
  await sctx.close();

  // The system's reduced-motion setting: no snow at all, and the option says why.
  const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const rp = await rctx.newPage();
  await rp.goto(BASE);
  await pickTheme(rp, 'snow', 'home');
  const sys = { ...(await extras(rp)), hint: await rp.textContent('#snowfall-hint').catch(() => '') };
  check(sys.pageSnow === 0 && sys.home === 2 && sys.option && /reduced motion/.test(sys.hint), `${L}: with the system's reduced motion, First Snow shows its characters but no snow, and the option explains ("${sys.hint}")`);
  await rctx.close();

  // Never in the way: at 1440x900, 390x844 and 320x700, in both themes, the characters and the snow overlap no control,
  // card, rack or text, the table's snow stays inside the table, and clicks on the rack and the table reach them.
  /** In the page: every decoration box and what it overlaps; what is under each flake and each rack tile. */
  const inTheWay = (page) =>
    page.evaluate(() => {
      const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
      const box = (e) => e.getBoundingClientRect();
      const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      const decos = [...document.querySelectorAll('.xmas-scene')].filter((e) => shown(e) && !e.closest('.theme-swatch'));
      const solid = [...document.querySelectorAll('button, input, select, a, .pcard, [data-testid="rack"], [data-testid="board"], h1, .tagline, .brand-tiles, .mode-card, .tutorial-entry, .topbar, .opp-strip')].filter(shown);
      const clashes = [];
      for (const d of decos) for (const s of solid) if (hit(box(d), box(s))) clashes.push(`${d.parentElement.dataset.testid}/${s.dataset.testid || s.className || s.tagName}`);
      const board = document.querySelector('[data-testid="board"]');
      // The table's snow is clipped to a box inside the table (a flake past its edge is not drawn).
      const clip = document.querySelector('[data-testid="snowfall-table"]');
      const outside = clip && board ? (() => {
        const b = box(clip);
        const r = box(board);
        return Number(getComputedStyle(clip).overflow !== 'hidden' || b.left < r.left - 1 || b.top < r.top - 1 || b.right > r.right + 1 || b.bottom > r.bottom + 1);
      })() : 0;
      const points = [...document.querySelectorAll('[data-testid="rack"] [data-tile], .snow-flake, .xmas-scene')].filter(shown).map((e) => {
        const b = box(e);
        return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      });
      const caught = points.filter((e) => e && e.closest('.snowfall, .xmas-scene, .home-scenes, .side-scene')).length;
      return { decos: decos.length, clashes, outside, caught, rackInSnow: !!document.querySelector('[data-testid="rack"] .snowfall') };
    });
  // Every other screen in both themes, at desktop and phone width: setup, friends, tutorial, results and review read
  // (text 4.5:1, controls and icons 3:1) and keep every control on screen.
  for (const [vw, vh] of [
    [1440, 900],
    [390, 844],
  ]) {
    const phone = vw < 500;
    for (const id of ['snow', 'holly']) {
      const xctx = await browser.newContext({ viewport: { width: vw, height: vh }, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1, storageState: { cookies: [], origins: [{ origin: BASE, localStorage: [{ name: 'tilewise.theme', value: id }] }] } });
      const xp = await xctx.newPage();
      const xerrors = [];
      xp.on('pageerror', (e) => xerrors.push(e.message));
      const seen = [];
      const audit = async (name, scopes) => {
        const a = await paintAudit(xp, scopes);
        const fit = await controlsFit(xp, 'body', { vertical: false });
        seen.push(`${name}:${a.texts}t/${a.edges}e`);
        check(a.texts >= 2 && a.fails.length === 0 && fit.out.length === 0 && fit.sw <= vw, `${L} ${id} ${name} ${vw}x${vh}: reads and fits (${a.texts} texts, ${a.edges} controls, ${a.icons} icons${a.fails.length ? `; ${a.fails.join(', ')}` : ''}${fit.out.length ? `; off screen: ${fit.out.join(', ')}` : ''})`);
        await xp.screenshot({ path: `${OUT}seasonal-${name}-${id}-${vw}x${vh}.png` });
      };
      await xp.goto(BASE);
      await xp.waitForSelector('[data-testid="home"]');
      await audit('home', ['[data-testid="home"]']);
      await xp.click('[data-testid="mode-friends"]');
      await xp.waitForSelector('[data-testid="friends"]');
      await audit('friends', ['[data-testid="friends"]']);
      await xp.click('[data-testid="back"]');
      await xp.click('[data-testid="tutorial"]');
      await xp.waitForSelector('[data-testid="tutorial-screen"]');
      await audit('tutorial', ['[data-testid="tutorial-screen"]']);
      await xp.click('[data-testid="quit"]');
      await xp.waitForSelector('[data-testid="home"]');
      await openSolo(xp, `${BASE}/?seed=season-walk&speed=fast`);
      await audit('setup', ['[data-testid="solo-setup"]']);
      await xp.click('[data-testid="count-2"]');
      await xp.click('[data-testid="start"]');
      await xp.waitForSelector('[data-testid="game"]');
      await myTurn(xp);
      await xp.check('[data-testid="autopilot"]');
      await xp.waitForSelector('[data-testid="results"]', { timeout: 240000 });
      await audit('results', ['[data-testid="results"]']);
      await xp.click('[data-testid="review"]');
      await xp.waitForSelector('[data-testid="review-screen"]');
      await audit('review', ['[data-testid="review-screen"]']);
      check(xerrors.length === 0, `${L} ${id} ${vw}x${vh}: no page errors on the screen walk (${seen.join(' ')}) ${xerrors.join(' | ')}`);
      await xctx.close();
    }
  }

  for (const [vw, vh] of [
    [1440, 900],
    [390, 844],
    [320, 700],
  ]) {
    const phone = vw < 500;
    for (const id of ['snow', 'holly']) {
      const wctx = await browser.newContext({ viewport: { width: vw, height: vh }, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1, storageState: { cookies: [], origins: [{ origin: BASE, localStorage: [{ name: 'tilewise.theme', value: id }] }] } });
      const wp = await wctx.newPage();
      await wp.goto(`${BASE}/?seed=season-fit&players=4`);
      await wp.waitForSelector('[data-testid="home"]');
      const home = await inTheWay(wp);
      const homeScroll = await wp.evaluate(() => document.documentElement.scrollWidth);
      await wp.screenshot({ path: `${OUT}seasonal-home-${id}-${vw}x${vh}.png` });
      await wp.click('[data-testid="mode-solo"]');
      await wp.click('[data-testid="start"]');
      await wp.waitForSelector('[data-testid="game"]');
      await myTurn(wp);
      await wp.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
      const game = await inTheWay(wp);
      // A real click (a tap on a phone) on a rack tile selects it; one on the table with it selected places it there.
      const first = await wp.$eval('[data-testid="rack"] [data-tile]', (e) => e.dataset.tile);
      await (phone ? wp.tap(rackTile(first)) : wp.click(rackTile(first)));
      const picked = await wp.$eval(rackTile(first), (e) => e.classList.contains('selected') || !!e.closest('.selected'));
      const cell = await freeCell(wp);
      const pt = await cellPoint(wp, cell.r, cell.c);
      await (phone ? wp.touchscreen.tap(pt.x, pt.y) : wp.mouse.click(pt.x, pt.y));
      const placed = await wp.waitForFunction((id) => !!document.querySelector(`[data-testid="board"] [data-tile="${id}"]`), first, { timeout: 3000 }).then(() => true, () => false);
      await wp.screenshot({ path: `${OUT}seasonal-game-${id}-${vw}x${vh}.png` });
      const sideShown = game.decos > 0;
      check(home.clashes.length === 0 && home.caught === 0 && homeScroll <= vw, `${L} ${id} home ${vw}x${vh}: ${home.decos} scenes overlap no button, card or text, catch no click, no sideways scroll${home.clashes.length ? ` (${home.clashes.join(', ')})` : ''}`);
      check(game.clashes.length === 0 && game.caught === 0 && game.outside === 0 && !game.rackInSnow && picked && placed, `${L} ${id} game ${vw}x${vh}: ${sideShown ? 'the scene by the players' : 'no scene (no room)'} and the snow overlap no control, card or the rack, stay in their place, and a click on the rack and the table reaches them (picked ${picked}, placed ${placed}, ${game.caught} caught${game.outside ? ', snow box outside the table' : ''}${game.clashes.length ? `; ${game.clashes.join(', ')}` : ''})`);
      if (!phone) check(sideShown, `${L} ${id} game ${vw}x${vh}: with four players the wide layout has room for the scene by the players`);
      await wctx.close();
    }
  }
}

// ---------------------------------------------------------------- accessibility: keyboard play, help, live region, shapes, sizes
/** Where keyboard focus is: a tile (and whether it is on the table or the rack), a control's test id, or BODY. */
const focusAt = (page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return 'BODY';
    if (a.dataset.tile) return `${a.closest('[data-band="table"]') ? 'table' : a.closest('[data-band="rack"]') ? 'rack' : 'tile'}:${a.dataset.tile}`;
    return a.dataset.testid || a.getAttribute('aria-label') || a.className || a.tagName;
  });
/**
 * The focused element's ring as painted: its outline (style, width, colour) and the worst contrast of that colour
 * against what is painted around it (the nearest backgrounds behind its parent, every gradient stop counted).
 */
const focusRing = (page) =>
  page.evaluate(() => {
    const parse = (c) => {
      const m = /rgba?\(([^)]+)\)/.exec(c);
      if (!m) return null;
      const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [r, g, b, a];
    };
    const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
    const lum = (c) => c.slice(0, 3).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    };
    const a = document.activeElement;
    if (!a || a === document.body) return null;
    const cs = getComputedStyle(a);
    const chain = [];
    for (let n = a.parentElement; n; n = n.parentElement) chain.unshift(n);
    let bases = [[255, 255, 255, 1]];
    for (const n of chain) {
      const s = getComputedStyle(n);
      const fill = parse(s.backgroundColor);
      if (fill && fill[3] > 0) bases = bases.map((b) => over(fill, b));
      const stops = s.backgroundImage
        .split(/,(?![^(]*\))(?![^(]*\([^(]*\))/)
        .filter((l) => /gradient/.test(l) && !/repeating/.test(l))
        .flatMap((l) => [...l.matchAll(/rgba?\([^)]+\)/g)].map((m) => parse(m[0])))
        .filter((c) => c[3] > 0.02);
      if (stops.length) bases = bases.flatMap((b) => stops.map((st) => over(st, b))).slice(0, 16);
    }
    const ring = parse(cs.outlineColor);
    const focus = getComputedStyle(document.documentElement).getPropertyValue('--focus').trim();
    return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), colour: cs.outlineColor, contrast: ring ? Math.min(...bases.map((b) => ratio(ring, b))) : 0, isFocusToken: !!focus };
  });
const ringOk = (r) => !!r && r.style !== 'none' && r.width >= 2 && r.contrast >= 3;
const liveText = (page) => page.$eval('[data-testid="live-region"]', (e) => e.textContent.trim());
/** Wait until the live region has said something containing `text` (it is coalesced, so up to ~2 s). */
const heard = (page, text, timeout = 4000) =>
  page
    .waitForFunction((t) => document.querySelector('[data-testid="live-region"]')?.textContent.includes(t), text, { timeout })
    .then(() => true)
    .catch(() => false);
/** Press Tab (or Shift+Tab) until `pred(focusAt)` holds; the focus path, or null when it never got there. */
async function tabTo(page, pred, { back = false, max = 40 } = {}) {
  const path = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
    const at = await focusAt(page);
    path.push(at);
    if (pred(at)) return path;
  }
  return null;
}
/** Press `key` until focus is on `target` (at most `max` times); whether it got there. */
async function arrowTo(page, target, key = 'ArrowRight', max = 30) {
  for (let i = 0; i < max; i++) {
    if ((await focusAt(page)) === target) return true;
    await page.keyboard.press(key);
  }
  return (await focusAt(page)) === target;
}
/** With focus in the rack: select exactly `ids` with Home, the arrows and Space. */
async function pickRack(page, ids) {
  for (const id of ids) {
    await page.keyboard.press('Home');
    if (await arrowTo(page, `rack:${id}`)) await page.keyboard.press('Space');
  }
}
const tableIds = (page) => page.$$eval('[data-testid="set"]', (els) => els.map((s) => [...s.querySelectorAll('[data-tile]')].map((t) => t.dataset.tile)));
const setNames = (page) => page.$$eval('[data-testid="set"]', (els) => els.map((s) => s.getAttribute('aria-label')));

// ------------------------------------------------------------------ hint steps: one small move at a time
/** A solo game (in `lang`) staged at the human's turn with this rack and table. */
async function stageHint(page, { rack, table, melded = true, lang = 'en' }) {
  await page.goto(`${BASE}/?seed=hint-steps&speed=relaxed`);
  await page.waitForSelector('[data-testid="home"]');
  await page.click(`[data-testid="lang-${lang}"]`);
  await page.click('[data-testid="mode-solo"]');
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  await page.evaluate(
    ({ rack, table, melded }) => {
      const T = window.__tilewise;
      const E = window.__engine;
      const s = T.getState();
      const used = new Set([...rack, ...table.flat()]);
      const all = [...s.pool, ...s.players.flatMap((p) => p.rack)].filter((t) => !used.has(t));
      const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? rack : all.slice(0, 14), hasMelded: i === 0 ? melded : true }));
      const l = E.arrangeTable(table, { table: [], pos: [] });
      T.replace({ ...s, players, pool: all.slice(14), current: 0, turn: s.turn + 1, table: l.table, tablePos: l.pos, working: { table: l.table.map((x) => [...x]), rack: [...rack], pos: l.pos.map((p) => ({ ...p })) }, undo: undefined, error: null });
    },
    { rack, table, melded },
  );
  await page.waitForFunction(() => window.__tilewise.getState().current === 0 && !document.querySelector('[data-testid="end-turn"]')?.closest('[hidden]'));
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached', timeout: 5000 }).catch(() => {});
}
const HS = {
  // The coral 5 frees the joker, which then completes teal 9-10: three steps.
  joker: { rack: ['coral.5.1', 'teal.9.1', 'teal.10.1', 'amber.2.1'], table: [['coral.4.1', 'J.1', 'coral.6.1'], ['plum.1.1', 'plum.2.1', 'plum.3.1']] },
  // A run split in the middle for a group of 4s, a joker swapped out and moved, a run extended: five steps.
  // Ten steps on a table of six sets (a seeded game): shown in parts.
  long: {
    rack: ['teal.3.1', 'teal.8.1', 'teal.9.2', 'teal.12.1', 'coral.1.2', 'amber.8.2', 'amber.11.2', 'plum.1.2', 'plum.4.2', 'plum.7.2', 'plum.11.2', 'coral.10.2', 'plum.9.1', 'plum.7.1', 'plum.12.1', 'amber.10.1', 'plum.3.2'],
    table: [['teal.10.2', 'amber.10.2', 'plum.10.1'], ['teal.13.2', 'coral.13.2', 'amber.13.1', 'plum.13.1'], ['amber.3.1', 'amber.4.2', 'amber.5.1'], ['coral.1.1', 'coral.2.1', 'coral.3.1', 'coral.4.1'], ['teal.5.1', 'coral.5.2', 'plum.5.1'], ['teal.6.1', 'coral.6.1', 'plum.6.2']],
  },
  rework: { rack: ['coral.5.1', 'amber.4.1', 'plum.4.1', 'teal.9.2', 'amber.13.1'], table: [[1, 2, 3, 4, 5, 6, 7].map((n) => `teal.${n}.1`), ['coral.4.1', 'J.1', 'coral.6.1'], ['plum.10.1', 'plum.11.1', 'plum.12.1']] },
};
/** Wait until the card has worked its steps out for the table as it is now. */
const stepsReady = (page) => page.waitForFunction(() => document.querySelector('[data-testid="hint-card"]')?.dataset.status === 'ready', null, { timeout: 8000 }).then(() => frames(page, 2));
const card = (page) => page.$eval('[data-testid="hint-card"]', (e) => ({ status: e.dataset.status, parts: Number(e.dataset.parts), part: Number(e.dataset.part), partDone: e.dataset.partDone === 'true', step: Number(e.dataset.step), live: Number(e.dataset.live), count: Number(e.dataset.count), off: e.dataset.off === 'true', of: e.querySelector('[data-testid="hint-step-of"]')?.textContent ?? '', text: e.querySelector('[data-testid="hint-text"]')?.textContent ?? '', tech: e.querySelector('[data-testid="hint-tech"]')?.dataset.technique ?? null }));
/** The step's marks: tiles to pick up and where they go (outside the card), and whether the arrow joins them. */
const marks = (page) =>
  page.evaluate(() => {
    const out = (sel) => [...document.querySelectorAll(sel)].filter((e) => !e.closest('.coach-slot'));
    const ids = (els) => els.map((e) => e.querySelector('[data-tile]')?.dataset.tile ?? e.dataset.testid ?? e.className);
    const pick = out('[data-guide="pick"]');
    const drop = out('[data-guide="drop"]');
    const cardBox = document.querySelector('[data-testid="hint-card"]')?.getBoundingClientRect();
    const covered = [...pick, ...drop].filter((e) => {
      const r = e.getBoundingClientRect();
      return cardBox && r.left < cardBox.right && cardBox.left < r.right && r.top < cardBox.bottom && cardBox.top < r.bottom;
    });
    const style = (els) => (els[0] ? getComputedStyle(els[0].querySelector('.tile') ?? els[0]) : null);
    const ps = style(pick);
    const ds = style(drop.filter((e) => e.querySelector('.tile')));
    return {
      pick: ids(pick),
      drop: ids(drop),
      arrow: !!document.querySelector('[data-testid="guide-arrow"] path'),
      covered: covered.length,
      pickRing: ps ? `${ps.outlineStyle} ${ps.outlineColor} ${ps.outlineWidth}` : null,
      dropRing: ds ? `${ds.outlineStyle} ${ds.outlineColor} ${ds.outlineWidth}` : null,
      place: document.querySelector('.coach-slot')?.dataset.place ?? null,
    };
  });
const tileCount = (page) => page.$$eval('[data-testid="board"] [data-tile]', (e) => e.length);

if (want('hint-steps')) {
  const L = 'hint steps';
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await stageHint(page, HS.joker);
  await page.click('[data-testid="hint"]');
  await stepsReady(page);
  // The arrow is drawn once the marks have been measured (a few frames after they appear).
  await until(page, () => !!document.querySelector('[data-testid="guide-arrow"] path'));
  let c = await card(page);
  let m = await marks(page);
  check(c.count === 3 && c.step === 0 && c.of === 'Step 1 of 3' && c.tech === 'replace-joker', `${L}: the joker hint comes as 3 steps, one shown at a time ("${c.of}", ${c.tech}): "${c.text}"`);
  check(/coral 5/.test(c.text) && /coral 4-joker-6 run/.test(c.text) && !/\d+,\s*\d+|row|column|J\.1/.test(c.text), `${L}: the step names tiles and sets as a person would (colour and number, "the coral 4-joker-6 run"), no ids or coordinates`);
  check(m.pick.join() === 'coral.5.1' && m.drop.sort().join() === 'J.1,coral.4.1,coral.6.1' && m.arrow, `${L}: the tile to pick up and the set it goes to are marked on the rack and table, joined by an arrow (${m.pick} → ${m.drop})`);
  check(!!m.pickRing && !!m.dropRing && m.pickRing.startsWith('solid') && m.dropRing.startsWith('dashed') && m.pickRing.split(' ').slice(1).join(' ') !== m.dropRing.split(' ').slice(1).join(' '), `${L}: pick-up and target look different by line style as well as colour (${m.pickRing} / ${m.dropRing})`);
  check(await heard(page, 'step 1 of 3'), `${L}: the step is read out ("${await liveText(page)}")`);
  // Next and Back only move the view.
  await page.click('[data-testid="hint-next"]');
  await frames(page, 2);
  c = await card(page);
  m = await marks(page);
  check(c.step === 1 && c.live === 0 && c.of === 'Step 2 of 3' && c.tech === 'new-set' && m.pick.sort().join() === 'teal.10.1,teal.9.1' && (await tileCount(page)) === 6, `${L}: Next shows step 2 (${c.tech}: ${m.pick}) and its tiles, without moving anything (${await tileCount(page)} table tiles)`);
  check(await page.isDisabled('[data-testid="hint-do"]'), `${L}: "Do this step for me" waits while looking ahead`);
  await page.click('[data-testid="hint-back"]');
  c = await card(page);
  check(c.step === 0 && c.of === 'Step 1 of 3', `${L}: Back returns to step 1`);
  // Step 1 by hand: drag the coral 5 next to the coral 6. The card moves on by itself.
  const six = await page.$eval('[data-testid="board"] [data-tile="coral.6.1"]', (e) => e.closest('[data-set]').dataset.pos.split('-').map(Number));
  await dragToCell(page, '[data-testid="rack"] [data-tile="coral.5.1"]', six[0], six[1] + 3);
  await until(page, () => document.querySelector('[data-testid="hint-card"]')?.dataset.live === '1');
  await stepsReady(page);
  c = await card(page);
  check(c.live === 1 && c.step === 1 && c.of === `Step 2 of ${c.count}`, `${L}: doing step 1 by hand moves the hint on to step 2 (${c.of})`);
  check(await heard(page, 'step 2 of'), `${L}: and step 2 is read out`);
  // Step 2 for me: the tiles glide to their place.
  await page.click('[data-testid="hint-do"]');
  const gliding = await page.evaluate(() => document.getAnimations().some((a) => a.effect?.target?.matches?.('[data-tile]') && a.playState === 'running'));
  await until(page, () => document.querySelector('[data-testid="hint-card"]')?.dataset.live === '2');
  await stepsReady(page);
  c = await card(page);
  m = await marks(page);
  check(c.live === 2 && c.of === `Step 3 of ${c.count}` && c.tech === 'free-joker' && gliding, `${L}: "Do this step for me" does just that step, with the tiles gliding into place (now ${c.of}, ${c.tech}, live ${c.live}, glide ${gliding})`);
  check(m.pick.join() === 'J.1' && m.drop.sort().join() === 'teal.10.1,teal.9.1', `${L}: step 3 points from the joker to the teal 9-10`);
  // Something else: an extra tile on the table. The card says so and offers steps from here.
  await page.click('[data-testid="hint-back"]');
  const empty = await page.evaluate(() => {
    const g = document.querySelector('[data-testid="table-grid"]');
    return { r: Number(g.dataset.rows) - 2, c: 1 };
  });
  await dragToCell(page, '[data-testid="rack"] [data-tile="amber.2.1"]', empty.r, empty.c);
  await until(page, () => document.querySelector('[data-testid="hint-card"]')?.dataset.off === 'true');
  c = await card(page);
  const offText = await page.textContent('[data-testid="hint-off"]').catch(() => '');
  check(c.off && /different move/.test(offText) && (await page.isVisible('[data-testid="hint-recompute"]')), `${L}: after a different move the card says so gently and offers steps from here ("${offText.trim()}")`);
  check(await heard(page, 'different move'), `${L}: the change is read out too`);
  await page.click('[data-testid="hint-recompute"]');
  await stepsReady(page);
  await page.click('[data-testid="hint-all"]');
  c = await card(page);
  check(!c.off && c.count >= 2 && c.live === 0 && c.tech === 'back-to-rack' && /amber 2 back on your rack/.test(c.text), `${L}: recomputed from the table as it is: ${c.count} steps ("${c.text}", ${(await page.$$eval('[data-testid="hint-list"] li', (e) => e.map((x) => x.textContent)).catch(() => [])).join(' / ')})`);
  await page.click('[data-testid="hint-all"]');
  for (let i = 0; i < 6 && (await card(page)).live < (await card(page)).count; i++) {
    await stepsReady(page);
    const before = (await card(page)).live;
    await page.click('[data-testid="hint-do"]');
    await until(page, (b) => Number(document.querySelector('[data-testid="hint-card"]')?.dataset.live) > b, before);
  }
  await stepsReady(page);
  c = await card(page);
  const done = await page.textContent('[data-testid="hint-text"]');
  const endGuided = await page.$eval('[data-testid="end-turn"]', (b) => !b.disabled && b.classList.contains('guided'));
  check(c.live === c.count && /All steps done/.test(done) && endGuided, `${L}: after the last step the card says so, shows the finished table and points at End turn ("${done}")`);
  check((done.match(/End turn/g) ?? []).length === 1, `${L}: the last card says "End turn" once, not twice ("${done}")`);
  const turn = await page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));
  await page.click('[data-testid="end-turn"]');
  check(await until(page, (t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, turn), `${L}: End turn accepts the table the steps built`);
  check(errors.length === 0, `${L}: no page errors ${errors.join(' | ')}`);
  await page.close();

  {
    // The other copy: the rack holds both coral 5s and the player plays the one the step did not mark.
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await stageHint(p, { rack: ['coral.5.1', 'coral.5.2', 'amber.12.1'], table: [['coral.2.1', 'coral.3.1', 'coral.4.1'], ['teal.5.1', 'amber.5.1', 'plum.5.1']] });
    await p.click('[data-testid="hint"]');
    await stepsReady(p);
    m = await marks(p);
    const first = m.pick[0];
    const other = first === 'coral.5.1' ? 'coral.5.2' : 'coral.5.1';
    const dropSet = await p.$eval(`[data-testid="board"] [data-tile="${m.drop[0]}"]`, (e) => e.closest('[data-set]').dataset.pos.split('-').map(Number));
    const dropLen = m.drop.length;
    // Dropped on the set's last tile: it goes into that set (the cell after it may be the gap to the next set).
    await dragToCell(p, `[data-testid="rack"] [data-tile="${other}"]`, dropSet[0], dropSet[1] + dropLen - 1);
    await until(p, () => document.querySelector('[data-testid="hint-card"]')?.dataset.live === '1');
    await stepsReady(p);
    m = await marks(p);
    const inRack = await p.$$eval('[data-testid="rack"] [data-guide="pick"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
    check(m.pick.length === 1 && m.pick[0] === first && inRack.includes(first), `${L}: after step 1 is done with the other coral 5 (${other}), step 2 marks the coral 5 still on the rack (${m.pick} in rack: ${inRack})`);
    await p.click('[data-testid="hint-do"]');
    await until(p, () => { const c = document.querySelector('[data-testid="hint-card"]'); return c && c.dataset.live === c.dataset.count; });
    check(await p.$eval('[data-testid="end-turn"]', (b) => !b.disabled), `${L}: and doing step 2 for me finishes a table End turn accepts`);
    check(errs.length === 0, `${L}: no page errors (other copy) ${errs.join(' | ')}`);
    await p.close();
  }
  {
    // Steps that cannot be worked out: the move is still shown (as its finished sets), never "draw a tile".
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await stageHint(p, HS.joker);
    await p.evaluate(() => (window.__tilewiseFailSteps = true));
    await p.click('[data-testid="hint"]');
    await p.waitForSelector('[data-testid="hint-card"][data-status="failed"]');
    const text = await p.textContent('[data-testid="hint-text"]');
    const shown = await p.$$eval('[data-testid="move-sets"] [data-tile]', (e) => e.length);
    const glow = await p.$$eval('[data-testid="rack"] [data-guide="guided"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
    check(/could not be broken into steps/.test(text) && !/Draw a tile/.test(text) && shown >= 6 && glow.length === 3, `${L}: when steps cannot be built the card says so and still shows the move (${shown} tiles in the finished sets, ${glow.length} rack tiles glowing): "${text}"`);
    // "Try again" plans afresh (locally: no hint is used).
    await p.evaluate(() => (window.__tilewiseFailSteps = false));
    await p.click('[data-testid="hint-retry"]');
    await stepsReady(p);
    c = await card(p);
    check(c.count === 3 && c.live === 0, `${L}: "Try again" on the failed card works the steps out (${c.of})`);
    // Failed again, then the table changes: it tries again by itself for the new table.
    await stageHint(p, HS.joker);
    await p.evaluate(() => (window.__tilewiseFailSteps = true));
    await p.click('[data-testid="hint"]');
    await p.waitForSelector('[data-testid="hint-card"][data-status="failed"]');
    await p.evaluate(() => (window.__tilewiseFailSteps = false));
    const six = await p.$eval('[data-testid="board"] [data-tile="coral.6.1"]', (e) => e.closest('[data-set]').dataset.pos.split('-').map(Number));
    await dragToCell(p, '[data-testid="rack"] [data-tile="coral.5.1"]', six[0], six[1]);
    await stepsReady(p);
    c = await card(p);
    check(c.status === 'ready' && !c.off && c.live === 0 && c.count >= 1, `${L}: after a failed plan, changing the table plans again from the new table (now ${c.of})`);
    await p.close();
  }
  {
    // A planner that hangs: after the timeout the card shows the move without steps, and "Try again" recovers.
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await stageHint(p, HS.joker);
    await p.evaluate(() => ((window.__tilewiseHangSteps = true), (window.__tilewiseStepsTimeoutMs = 1500)));
    await p.click('[data-testid="hint"]');
    const gaveUp = await p.waitForSelector('[data-testid="hint-card"][data-status="failed"]', { timeout: 6000 }).then(() => true, () => false);
    check(gaveUp && (await p.isVisible('[data-testid="hint-retry"]')), `${L}: a planner that hangs gives up after its timeout and offers "Try again"`);
    await p.evaluate(() => (window.__tilewiseHangSteps = false));
    await p.click('[data-testid="hint-retry"]');
    await stepsReady(p);
    c = await card(p);
    check(c.count === 3, `${L}: "Try again" after a hang works the steps out (${c.of})`);
    await p.close();
  }
  {
    // A step done out of order and undone (Undo turn) before the re-plan comes back: the late result is dropped.
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await stageHint(p, { rack: ['coral.5.1', 'coral.5.2', 'amber.12.1'], table: [['coral.2.1', 'coral.3.1', 'coral.4.1'], ['teal.5.1', 'amber.5.1', 'plum.5.1']] });
    await p.click('[data-testid="hint"]');
    await stepsReady(p);
    m = await marks(p);
    // Step 2's set: the one step 1 does not go to.
    const firstSet = m.drop[0];
    const otherSet = firstSet.startsWith('coral') ? 'teal.5.1' : 'coral.2.1';
    const at = await p.$eval(`[data-testid="board"] [data-tile="${otherSet}"]`, (e) => ({ pos: e.closest('[data-set]').dataset.pos.split('-').map(Number), n: e.closest('[data-set]').querySelectorAll('[data-tile]').length }));
    await p.evaluate(() => (window.__tilewiseStepsDelayMs = 1500));
    await dragToCell(p, '[data-testid="rack"] [data-tile="coral.5.2"]', at.pos[0], at.pos[1] + at.n - 1);
    await p.click('[data-testid="undo"]');
    await p.waitForTimeout(2500);
    await p.evaluate(() => (window.__tilewiseStepsDelayMs = 0));
    await frames(p, 3);
    c = await card(p);
    check(!c.off && c.live === 0 && c.count === 2 && c.status === 'ready', `${L}: a step done out of order and undone before the re-plan returns leaves the card on step 1 of 2 (live ${c.live}, ${c.count} steps, off ${c.off})`);
    await p.close();
  }
  {
    // A long hint comes in parts: at most six steps at a time, each part finishing a set, then "Next part".
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await stageHint(p, HS.long);
    await p.click('[data-testid="hint"]');
    await stepsReady(p);
    c = await card(p);
    const firstPart = await p.$eval('[data-testid="hint-step-of"]', (e) => e.textContent);
    check(c.parts > 1 && /^Part 1 of \d · step 1 of [1-6]$/.test(firstPart), `${L}: a ${c.count}-step hint comes in ${c.parts} parts ("${firstPart}")`);
    const partLen = Number(firstPart.split(' of ').pop());
    for (let i = 1; i < partLen; i++) await p.click('[data-testid="hint-next"]');
    check(await p.isDisabled('[data-testid="hint-next"]'), `${L}: Next stops at the end of part 1 until it is done`);
    await p.click('[data-testid="hint-all"]');
    const listed = await p.$$eval('[data-testid="hint-list"] li', (e) => e.length);
    check(listed === partLen + 1 && (await p.isVisible('[data-testid="hint-list-later"]')), `${L}: the list shows part 1's ${partLen} steps and says more follow`);
    await p.click('[data-testid="hint-all"]');
    for (let i = 0; i < partLen; i++) {
      await p.click('[data-testid="hint-back"]').catch(() => {});
    }
    for (let i = 0; i < partLen; i++) {
      await stepsReady(p);
      const before = (await card(p)).live;
      await p.click('[data-testid="hint-do"]');
      await until(p, (b) => Number(document.querySelector('[data-testid="hint-card"]')?.dataset.live) > b, before);
    }
    await stepsReady(p);
    c = await card(p);
    const doneText = await p.textContent('[data-testid="hint-text"]');
    check(c.partDone && /Part 1 of \d is done/.test(doneText) && (await p.isVisible('[data-testid="hint-next-part"]')), `${L}: after part 1 the card says so and offers the next part ("${doneText}")`);
    // Between parts the words match what End turn would do with the table as it is.
    const endOk = await p.$eval('[data-testid="hint-text"]', (e) => e.dataset.endOk === 'true');
    const endOn = await p.$eval('[data-testid="end-turn"]', (b) => !b.disabled);
    check(endOk === endOn && (endOk ? /End turn would accept it now/ : /End turn stays off/).test(doneText), `${L}: the part-done words say whether End turn accepts the table there (End turn ${endOn ? 'on' : 'off'})`);
    await p.click('[data-testid="hint-next-part"]');
    const second = await p.$eval('[data-testid="hint-step-of"]', (e) => e.textContent);
    check(/^Part 2 of \d · step 1 of [1-6]$/.test(second), `${L}: "Next part" shows part 2 ("${second}")`);
    // Start again from here after a different move: the new steps start at part 1 again, with later parts held back.
    // Undo turn (back to step 1 of the same steps), then a tile the hint does not use onto the table: off the steps.
    await p.click('[data-testid="undo"]');
    await until(p, () => document.querySelector('[data-testid="hint-card"]')?.dataset.live === '0', null, 8000);
    const grid = await p.evaluate(() => Number(document.querySelector('[data-testid="table-grid"]').dataset.rows));
    // A rack tile the hint does not play.
    const unused = await p.evaluate(() => {
      const s = window.__tilewise.getState();
      const h = window.__engine.planHint(s, 0);
      return s.players[0].rack.find((x) => !h.move.tiles.includes(x));
    });
    await dragToCell(p, `[data-testid="rack"] [data-tile="${unused}"]`, grid - 2, 1);
    await until(p, () => document.querySelector('[data-testid="hint-card"]')?.dataset.off === 'true', null, 8000);
    await p.click('[data-testid="hint-recompute"]');
    await stepsReady(p);
    c = await card(p);
    if (c.parts > 1) {
      await p.click('[data-testid="hint-all"]');
      const again = await p.$eval('[data-testid="hint-step-of"]', (e) => e.textContent);
      check(c.part === 0 && /^Part 1 of/.test(again) && (await p.isVisible('[data-testid="hint-list-later"]')), `${L}: after "Show steps from here" the parts start again at part 1 with the later parts held back ("${again}")`);
    } else check(false, `${L}: after "Show steps from here" the new plan should come in parts again (${c.count} steps)`);
    check(errs.length === 0, `${L}: no page errors (parts) ${errs.join(' | ')}`);
    await p.close();
  }
  for (const [vw, vh] of [
    [390, 844],
    [390, 640],
    [360, 560],
  ]) {
    // Phone, crowded table: whatever the step, the card (full or as a bar) never covers the step's marks.
    const p = await browser.newPage({ viewport: { width: vw, height: vh } });
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await stageHint(p, HS.long);
    await p.click('[data-testid="hint"]');
    await stepsReady(p);
    const seen = [];
    for (let i = 0; i < 12; i++) {
      c = await card(p);
      if (c.live >= c.count) break;
      if (c.partDone) {
        await p.click('[data-testid="hint-next-part"]');
        await stepsReady(p);
        continue;
      }
      await frames(p, 6);
      m = await marks(p);
      const size = await p.$eval('.coach-slot', (e) => `${e.dataset.size ?? 'full'}/${e.dataset.place ?? 'bottom'}`);
      seen.push(`${c.live + 1}:${m.covered ? 'COVERED' : 'clear'}(${size})`);
      const before = c.live;
      await p.click('[data-testid="hint-do"]');
      await until(p, (b) => Number(document.querySelector('[data-testid="hint-card"]')?.dataset.live) !== b, before);
      await stepsReady(p);
    }
    check(seen.length >= 6 && seen.every((x) => x.includes('clear')), `${L} ${vw}x${vh}: on a crowded table the card never covers the current step's marks (${seen.join(' ')})`);
    await p.screenshot({ path: `${OUT}hint-steps-crowded-${vw}x${vh}.png` });
    check(errs.length === 0, `${L} ${vw}x${vh}: no page errors (crowded) ${errs.join(' | ')}`);
    await p.close();
  }

  // The step list, the keyboard and the live region; screenshots of a five-step rework in English and Korean.
  for (const lang of ['en', 'ko']) {
    for (const [vw, vh] of [
      [1440, 900],
      [390, 844],
    ]) {
      const p = await browser.newPage({ viewport: { width: vw, height: vh } });
      const errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await stageHint(p, { ...HS.rework, lang });
      await p.click('[data-testid="hint"]');
      await stepsReady(p);
      c = await card(p);
      check(c.count >= 4 && c.tech === 'split', `${L} ${lang} ${vw}x${vh}: the rework hint starts by splitting the teal run (${c.count} steps): "${c.text}"`);
      if (lang === 'ko') check(/청록 4/.test(c.text) && /런/.test(c.text) && /요\./.test(c.text) && !/니다|십시오/.test(c.text) && !/[a-z]{3,}/.test(c.text), `${L} ko: the step reads in Korean (해요체, like the tutorial), with the game's colour names: "${c.text}"`);
      // Walk every step with Next: the card never covers what the step points at.
      const coveredAt = [];
      for (let i = 0; i < c.count; i++) {
        await frames(p, 3);
        m = await marks(p);
        if (m.covered) coveredAt.push(`${i + 1}:${m.covered}`);
        await p.click('[data-testid="hint-next"]');
      }
      check(coveredAt.length === 0, `${L} ${lang} ${vw}x${vh}: on every step the card stays off the tiles it points at${coveredAt.length ? ` (covered: ${coveredAt.join(' ')})` : ''}`);
      await p.click('[data-testid="hint-back"]');
      await p.click('[data-testid="hint-list-0"]').catch(() => {});
      if (!(await p.$('[data-testid="hint-list"]'))) await p.click('[data-testid="hint-all"]');
      await p.click('[data-testid="hint-list-0"]');
      const items = await p.$$eval('[data-testid="hint-list"] li', (e) => e.length);
      check(items === c.count + 1, `${L} ${lang} ${vw}x${vh}: "All steps" lists every step and the finished table (${items} items)`);
      if (vw === 1440) {
        await frames(p, 3);
        await p.screenshot({ path: `${OUT}hint-steps-rework-${lang}-${vw}x${vh}.png` });
        await p.click('[data-testid="hint-all"]');
      }
      await frames(p, 3);
      if (vw === 390) await p.screenshot({ path: `${OUT}hint-steps-rework-${lang}-${vw}x${vh}.png` });
      if (lang === 'en' && vw === 1440) {
        // Keyboard: Tab reaches the card's buttons; Enter on Next moves on and the new step is read out.
        await p.evaluate(() => document.activeElement?.blur());
        const path = await tabTo(p, (a) => a === 'hint-next', { max: 80 });
        await p.keyboard.press('Enter');
        c = await card(p);
        check(!!path && c.step === 1 && (await heard(p, 'step 2 of')), `${L}: from the keyboard, Tab reaches Next and Enter shows step 2, which is read out`);
      }
      check(errs.length === 0, `${L} ${lang} ${vw}x${vh}: no page errors ${errs.join(' | ')}`);
      await p.close();
    }
  }

  // Every theme: the marks are visible and told apart.
  for (const theme of THEME_IDS) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await p.addInitScript((id) => localStorage.setItem('tilewise.theme', id), theme);
    await stageHint(p, HS.joker);
    await p.click('[data-testid="hint"]');
    await p.waitForSelector('[data-testid="hint-card"]:not([data-status="working"])');
    await frames(p, 3);
    m = await marks(p);
    const applied = await p.evaluate(() => document.documentElement.dataset.theme ?? 'classic');
    const visible = (ring) => !!ring && !/rgba\(0, 0, 0, 0\)|transparent/.test(ring) && parseFloat(ring.split(' ').pop()) >= 2;
    check(applied === theme && visible(m.pickRing) && visible(m.dropRing) && m.pickRing !== m.dropRing && m.arrow, `${L} ${theme}: pick-up and target marks are visible and different (${m.pickRing} / ${m.dropRing}), with the arrow`);
    await p.screenshot({ path: `${OUT}hint-steps-${theme}-1280x800.png` });
    await p.close();
  }
}

if (want('keys')) {
  const L = 'keys';
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const lost = [];
  /** After every action: focus is somewhere (never the page itself) and its ring shows. */
  const after = async (what) => {
    // Focus moves in effects after the action renders: wait until it is on an element, then give the ring two frames.
    await until(page, () => document.activeElement && document.activeElement !== document.body, undefined, 1000);
    await frames(page);
    const at = await focusAt(page);
    const ring = await focusRing(page);
    if (at === 'BODY' || !ringOk(ring)) lost.push(`${what}: ${at} ${JSON.stringify(ring)}`);
    return at;
  };

  // A full solo turn from the keyboard alone: open with a run, add to it, undo, put it back, end the turn.
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'teal.13.1', 'coral.5.1', 'amber.9.1'], seed: 'keys-turn' });
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  await page.evaluate(() => document.activeElement?.blur());
  const into = await tabTo(page, (a) => a.startsWith('rack:'));
  check(!!into && into[into.length - 1] === 'rack:teal.10.1', `${L}: Tab reaches the rack as one stop, on its first tile (${into?.join(' > ')})`);
  await after('tab into rack');
  const order = into.slice(0, -1);
  check(order.indexOf('menu') < order.indexOf('quit') && (order.includes('practice-toggle') ? order.indexOf('quit') < order.indexOf('practice-toggle') : true), `${L}: the tab order runs the top bar first, then the table's own bar, then the table and the rack (${order.join(', ')})`);
  await page.keyboard.press('Space');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  const sel = await selectedTiles(page);
  check(sel.join() === 'teal.10.1,teal.11.1,teal.12.1' && (await after('select')) === 'rack:teal.12.1', `${L}: Space and Shift+Right select three rack tiles (${sel.join(', ')}), focus on the last`);
  check(await heard(page, '3 selected'), `${L}: the live region says how many are selected ("${await liveText(page)}")`);
  await page.keyboard.press('n');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="set"]').length === 1);
  const opened = await tableIds(page);
  const focusOnTable = await after('new set');
  check(opened[0]?.join() === 'teal.10.1,teal.11.1,teal.12.1' && focusOnTable === 'table:teal.10.1', `${L}: N lays them down as a new set and focus follows to the table (${opened.map((s) => s.join(' ')).join(' | ')}, focus ${focusOnTable})`);
  check((await setNames(page))[0] === 'Run of 3, valid' && (await heard(page, 'Run of 3, valid')), `${L}: the set is a named group "Run of 3, valid", and the live region says so ("${await liveText(page)}")`);
  // Add teal 13 at the end: Tab to the rack (next stop after the table), select, Shift+Tab back, End, Shift+Enter.
  await page.keyboard.press('Tab');
  const rackFocus = await after('tab to rack');
  await page.keyboard.press('ArrowLeft'); // the rack's stop is its first tile; teal 13 is now first
  await page.keyboard.press('Space');
  // Back past the selection line's Clear link (a stop while something is selected) to the table.
  const viaClear = await tabTo(page, (a) => a.startsWith('table:'), { back: true, max: 3 });
  const back = await after('back to table');
  await page.keyboard.press('End');
  const end = await after('end of set');
  await page.keyboard.press('Shift+Enter');
  await page.waitForFunction(() => document.querySelector('[data-testid="set"]')?.querySelectorAll('[data-tile]').length === 4);
  const four = await tableIds(page);
  check(rackFocus === 'rack:teal.13.1' && viaClear?.join() === 'clear-selection,table:teal.10.1' && end === 'table:teal.12.1' && four[0].join() === 'teal.10.1,teal.11.1,teal.12.1,teal.13.1', `${L}: Shift+Enter on the set's last tile adds the selection after it (${four[0].join(' ')}; focus ${rackFocus} > ${viaClear?.join(' > ')} > ${end})`);
  check(await heard(page, 'Run of 4, valid'), `${L}: the live region reads the set it joined ("${await liveText(page)}")`);
  // Undo the step (Ctrl+Z), redo it, then undo with the Undo move button reached by Tab.
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.querySelector('[data-testid="set"]')?.querySelectorAll('[data-tile]').length === 3);
  await after('ctrl+z');
  await page.keyboard.press('Control+Shift+z');
  await page.waitForFunction(() => document.querySelector('[data-testid="set"]')?.querySelectorAll('[data-tile]').length === 4);
  const toUndo = await tabTo(page, (a) => a === 'undo-move');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-testid="set"]')?.querySelectorAll('[data-tile]').length === 3);
  const afterUndo = await after('undo button');
  check(!!toUndo && afterUndo !== 'BODY', `${L}: Ctrl+Z undoes and Ctrl+Shift+Z redoes the add; the Undo move button, reached with Tab, undoes it again (focus then ${afterUndo})`);
  // Undo turn with the keyboard: everything back on the rack.
  const toUndoTurn = await tabTo(page, (a) => a === 'undo');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="set"]').length === 0);
  const afterTurnUndo = await after('undo turn');
  check(!!toUndoTurn && (await rackSlots(page)).filter((s) => s.id).length === 6 && afterTurnUndo !== 'BODY', `${L}: Undo turn from the keyboard puts all six tiles back, and focus stays on the page (${afterTurnUndo})`);
  // Again, all four at once, then End turn with the keyboard.
  const inRack = (await focusAt(page)).startsWith('rack:') ? ['rack'] : await tabTo(page, (a) => a.startsWith('rack:'), { max: 60 });
  await pickRack(page, ['teal.10.1', 'teal.11.1', 'teal.12.1', 'teal.13.1']);
  await page.keyboard.press('n');
  await page.waitForFunction(() => document.querySelector('[data-testid="set"]')?.querySelectorAll('[data-tile]').length === 4);
  const turn0 = await turnNow(page);
  const toEnd = await tabTo(page, (a) => a === 'end-turn');
  await page.keyboard.press('Enter');
  await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, turn0);
  const afterEnd = await after('end turn');
  const committed = await page.evaluate(() => window.__tilewise.getState().table.map((s) => s.join(' ')));
  check(!!inRack && !!toEnd && committed.includes('teal.10.1 teal.11.1 teal.12.1 teal.13.1') && afterEnd !== 'BODY', `${L}: End turn from the keyboard commits the opening run (${committed.join(' | ')}); focus moves on to ${afterEnd}, not the page`);
  check(await heard(page, 'turn', 6000), `${L}: the live region announces the turn change or the next play ("${await liveText(page)}")`);
  await page.screenshot({ path: `${OUT}a11y-keys-turn-1440x900.png` });

  // A keyboard-only draw.
  await stageTurn(page, { rack: ['coral.1.1', 'amber.5.1', 'plum.9.1'], seed: 'keys-draw' });
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  await page.evaluate(() => document.activeElement?.blur());
  const toDraw = await tabTo(page, (a) => a === 'draw', { max: 60 });
  const t1 = await turnNow(page);
  await page.keyboard.press('Enter');
  await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, t1);
  const afterDraw = await after('draw');
  const rackNow = (await rackSlots(page)).filter((s) => s.id).length;
  check(!!toDraw && rackNow === 4 && afterDraw !== 'BODY' && afterDraw !== 'draw', `${L}: Draw from the keyboard takes a tile (rack ${rackNow}) and, the button off, focus moves to ${afterDraw}`);

  // Pick up a whole set with M, move it with the arrows, put it down with Enter; Escape puts one back.
  await stageTurn(page, { rack: ['coral.5.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1'], ['teal.7.1', 'coral.7.1', 'plum.7.1']], melded: true, seed: 'keys-lift' });
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  await page.focus('[data-testid="table-grid"] [tabindex="0"]');
  const pos0 = await page.$$eval('[data-testid="set"]', (e) => e.map((s) => s.dataset.pos));
  const from = await page.evaluate(() => document.activeElement.closest('[data-testid="set"]').dataset.pos);
  await page.keyboard.press('m');
  const lifted = await page.$eval('[data-testid="kb-lift"]', (e) => e.dataset.cell).catch(() => null);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  const target = await page.$eval('[data-testid="kb-lift"]', (e) => e.dataset.cell).catch(() => null);
  await page.screenshot({ path: `${OUT}a11y-keys-lift-1440x900.png` });
  await page.keyboard.press('Enter');
  await page.waitForFunction((p) => [...document.querySelectorAll('[data-testid="set"]')].map((s) => s.dataset.pos).join() !== p, pos0.join());
  const pos1 = await page.$$eval('[data-testid="set"]', (e) => e.map((s) => s.dataset.pos));
  const afterLift = await after('set put down');
  check(lifted === from && target !== lifted && pos1.includes(target) && afterLift.startsWith('table:'), `${L}: M picks up the focused set (${lifted}), arrows move its outline (${target}), Enter puts it down there (${pos1.join(', ')})`);
  check(await heard(page, 'Set moved'), `${L}: the live region follows the pickup ("${await liveText(page)}")`);
  await page.keyboard.press('m');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  const cancelled = await page.$('[data-testid="kb-lift"]');
  const pos2 = await page.$$eval('[data-testid="set"]', (e) => e.map((s) => s.dataset.pos));
  check(!cancelled && pos2.join() === pos1.join() && (await heard(page, 'Set put back')), `${L}: Escape puts a picked-up set back where it was`);
  // Into an existing set at a chosen spot: coral 5 in front of the group's first tile is refused, at the end it is fine.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await tabTo(page, (a) => a.startsWith('table:'), { back: true, max: 3 });
  const groupTile = await page.evaluate(() => [...document.querySelectorAll('[data-testid="set"]')].find((s) => s.querySelector('[data-tile="teal.7.1"]')).querySelector('[data-tile]').dataset.tile);
  await page.keyboard.press('Home');
  (await arrowTo(page, `table:${groupTile}`)) || (await arrowTo(page, `table:${groupTile}`, 'ArrowLeft'));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="set"]')].some((s) => s.querySelector('[data-tile="coral.5.1"]')));
  const mixed = (await setNames(page)).find((n) => n.startsWith('Set of 4') || n.startsWith('Group of 4'));
  check(!!mixed && mixed.includes('invalid') && (await heard(page, 'invalid')), `${L}: Enter puts the selection in front of the focused table tile; the group names itself invalid and the live region says why ("${mixed}")`);
  // Backspace sends it back to the rack.
  (await arrowTo(page, 'table:coral.5.1', 'ArrowLeft')) || (await arrowTo(page, 'table:coral.5.1', 'ArrowRight'));
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => !!document.querySelector('[data-testid="rack"] [data-tile="coral.5.1"]'));
  const afterBack = await after('backspace');
  check(afterBack === 'rack:coral.5.1' && (await heard(page, 'Back on your rack')), `${L}: Backspace sends the focused table tile back to the rack, focus follows it (${afterBack})`);
  // Escape clears a selection.
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  check((await selectedTiles(page)).length === 0, `${L}: Escape clears the selection`);

  // Practice from the keyboard: toggle, sketch with keys, Reset, then Keep this.
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1']], melded: true, seed: 'keys-practice' });
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  await page.evaluate(() => document.activeElement?.blur());
  const toToggle = await tabTo(page, (a) => a === 'practice-toggle');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-testid="board"]')?.dataset.sketch === 'true');
  const sketchRun = async () => {
    await tabTo(page, (a) => a.startsWith('rack:'), { max: 60 });
    await pickRack(page, ['teal.10.1', 'teal.11.1', 'teal.12.1']);
    await page.keyboard.press('n');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="set"]').length === 2);
  };
  await sketchRun();
  const real = await page.evaluate(() => window.__tilewise.getState().working.table.length);
  const toReset = await tabTo(page, (a) => a === 'practice-reset', { back: true });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="set"]').length === 1);
  const afterReset = await after('practice reset');
  check(!!toToggle && real === 1 && !!toReset && afterReset !== 'BODY', `${L}: Practice on with Enter; a keyboard sketch stays private (real table ${real} set); Reset (Shift+Tab, Enter) clears it, focus ${afterReset}`);
  await sketchRun();
  const toKeep = await tabTo(page, (a) => a === 'practice-keep', { back: true });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-testid="board"]')?.dataset.sketch !== 'true');
  const kept = await page.evaluate(() => window.__tilewise.getState().working.table.map((s) => s.join(' ')));
  const afterKeep = await after('practice keep');
  check(!!toKeep && kept.includes('teal.10.1 teal.11.1 teal.12.1') && afterKeep !== 'BODY', `${L}: Keep this from the keyboard makes the sketch the real turn (${kept.join(' | ')}); focus ${afterKeep}`);
  await page.screenshot({ path: `${OUT}a11y-keys-practice-1440x900.png` });

  // The keyboard shortcuts help: the ? key and the menu; focus stays inside and comes back.
  await page.focus('[data-testid="rack"] [tabindex="0"]');
  const before = await focusAt(page);
  await page.keyboard.press('?');
  await page.waitForSelector('[data-testid="keys-dialog"]');
  const inside = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    inside.push(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="keys-dialog"]')));
  }
  const rows = await page.$$eval('[data-testid="keys-dialog"] dt', (e) => e.length);
  await page.screenshot({ path: `${OUT}a11y-keys-help-1440x900.png` });
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="keys-dialog"]', { state: 'detached' });
  const restored = await focusAt(page);
  check(inside.every(Boolean) && rows >= 12 && restored === before, `${L}: ? opens the shortcuts (${rows} entries), Tab stays in the dialog, Escape closes it and focus returns to ${restored}`);
  await page.focus('[data-testid="menu"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="menu-panel"]');
  const firstInMenu = await page.evaluate(() => !!document.activeElement?.closest('[data-testid="menu-panel"]'));
  const toA11y = await tabTo(page, (a) => a === 'menu-a11y');
  const trapped = await page.evaluate(() => !!document.activeElement?.closest('[data-testid="menu-panel"]'));
  await page.keyboard.press('Enter');
  const toKeys = await tabTo(page, (a) => a === 'a11y-keys');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="keys-dialog"]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="keys-dialog"]', { state: 'detached' });
  const menuBack = await focusAt(page);
  check(firstInMenu && !!toA11y && trapped && !!toKeys && menuBack !== 'BODY', `${L}: the menu opens with focus inside it, its Accessibility section opens with Enter, and Keyboard shortcuts opens the help (focus back on ${menuBack})`);
  await page.focus('[data-testid="menu"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="menu-panel"]');
  let wrapped = true;
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    if (!(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="menu-panel"]')))) wrapped = false;
  }
  await page.keyboard.press('Escape');
  const menuClosed = await focusAt(page);
  check(wrapped && menuClosed === 'menu', `${L}: Tab cycles inside the open menu; Escape closes it and focus returns to the Menu button (${menuClosed})`);
  check(lost.length === 0, `${L}: after every keyboard action focus was on a control or tile with a visible ring (3:1), never lost to the page ${lost.join(' | ')}`);
  check(errors.length === 0, `${L}: no page errors ${errors.join(' | ')}`);
  await page.close();

  // Focus is visible in every theme: a rack tile, a table tile, a selected tile and a button.
  const tp = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await stageTurn(tp, { rack: ['teal.10.1', 'teal.11.1', 'coral.5.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1']], melded: true, seed: 'keys-themes' });
  await tp.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  for (const id of THEME_IDS) {
    await pickTheme(tp, id, 'game');
    await tp.keyboard.press('Escape');
    const rings = {};
    await tp.focus('[data-testid="rack"] [tabindex="0"]');
    await tp.keyboard.press('ArrowRight');
    rings.rack = await focusRing(tp);
    await tp.keyboard.press('Space');
    rings.selected = await focusRing(tp);
    await tp.keyboard.press('Escape');
    await tp.focus('[data-testid="table-grid"] [tabindex="0"]');
    await tp.keyboard.press('ArrowRight');
    rings.table = await focusRing(tp);
    await tp.screenshot({ path: `${OUT}a11y-focus-table-${id}-1440x900.png` });
    await tp.focus('[data-testid="draw"]');
    await tp.keyboard.press('Shift+Tab');
    await tp.keyboard.press('Tab');
    rings.button = await focusRing(tp);
    const bad = Object.entries(rings).filter(([, r]) => !ringOk(r));
    check(bad.length === 0, `${L} ${id}: the focus ring shows on a rack tile, a selected tile, a table tile and a button, 3:1 or better (${Object.entries(rings).map(([k, r]) => `${k} ${r?.width}px ${r?.contrast?.toFixed(1)}`).join(', ')})`);
  }
  await tp.close();
}

if (want('keys-guide')) {
  const L = 'keys-guide';
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Hint: asked for with the keyboard, read out, and the rack's keyboard stop is on the first tile it points at.
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1', 'amber.9.1'], seed: 'keys-hint' });
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  await page.evaluate(() => document.activeElement?.blur());
  const toHint = await tabTo(page, (a) => a === 'hint', { max: 60 });
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="hint-text"]:not([data-kind="working"])');
  const said = await heard(page, 'Hint, step 1 of 1:');
  const stop = await page.$eval('[data-testid="rack"] [tabindex="0"]', (e) => e.dataset.tile);
  const glow = await page.$$eval('[data-testid="rack"] [data-guide="pick"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
  check(!!toHint && said && glow.includes(stop), `${L}: Hint from the keyboard is read out ("${await liveText(page)}") and the rack's tab stop is on a glowing tile (${stop})`);
  check((await liveText(page)).includes('teal 10'), `${L}: the hint's sets are read as tile names`);

  // Tutorial: each step is read out; the step's tiles are where Tab lands in the rack; it can be done with keys.
  await page.goto(BASE);
  await page.click('[data-testid="tutorial"]');
  await page.waitForSelector('[data-testid="tutorial-screen"]');
  const welcome = await heard(page, 'Welcome to Tilewise');
  await page.focus('[data-testid="tutorial-next"]');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-testid="tutorial-screen"]')?.dataset.step === 'run');
  const runSaid = await heard(page, 'A run');
  const runTiles = await page.$$eval('[data-testid="rack"] [data-guide="guided"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
  await page.evaluate(() => document.activeElement?.blur());
  const toRack = await tabTo(page, (a) => a.startsWith('rack:'), { max: 60 });
  const landed = toRack?.[toRack.length - 1];
  check(welcome && runSaid && landed === `rack:${runTiles[0]}`, `${L}: the tutorial reads each step ("A run"), and Tab lands on the step's first glowing tile (${landed})`);
  await pickRack(page, runTiles);
  await page.keyboard.press('n');
  const next = await page.waitForFunction(() => document.querySelector('[data-testid="tutorial-screen"]')?.dataset.step === 'group', null, { timeout: 5000 }).then(() => true, () => false);
  check(next && (await heard(page, 'A group')), `${L}: the step's run made with the keyboard moves the tutorial on, and the next step is read ("${await liveText(page)}")`);
  await page.screenshot({ path: `${OUT}a11y-keys-tutorial-1440x900.png` });

  // Review: from the results with the keyboard; arrows on the table move between tiles, elsewhere they step turns.
  // Two turns of ours (open with a run, then go out with another), so the review has steps to move between.
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1', 'coral.6.1', 'coral.7.1'], seed: 'keys-review' });
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  let toEnd = true;
  for (const run of [
    ['teal.10.1', 'teal.11.1', 'teal.12.1'],
    ['coral.5.1', 'coral.6.1', 'coral.7.1'],
  ]) {
    await myTurn(page);
    await page.evaluate(() => document.activeElement?.blur());
    await tabTo(page, (a) => a.startsWith('rack:'), { max: 60 });
    await pickRack(page, run);
    await page.keyboard.press('n');
    toEnd = toEnd && !!(await tabTo(page, (a) => a === 'end-turn'));
    await page.keyboard.press('Enter');
  }
  await page.waitForSelector('[data-testid="results"]', { timeout: 60000 });
  const inDialog = await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
  // One sentence break between the title and the rest ("…round! You emptied your rack.", never "round!. You emptied their rack.").
  const resultSaid = await heard(page, 'You win the round! You emptied your rack.');
  const toReview = await tabTo(page, (a) => a === 'review');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="review-screen"]');
  const step0 = await page.$eval('[data-testid="review-screen"]', (e) => Number(e.dataset.step));
  await page.focus('[data-testid="review-next"]');
  await page.keyboard.press('ArrowRight');
  const step1 = await page.$eval('[data-testid="review-screen"]', (e) => Number(e.dataset.step));
  const tableTile = await page.$('[data-testid="table-grid"] [tabindex="0"]');
  if (tableTile) await tableTile.focus();
  const f0 = await focusAt(page);
  await page.keyboard.press('ArrowRight');
  const step2 = await page.$eval('[data-testid="review-screen"]', (e) => Number(e.dataset.step));
  const f1 = await focusAt(page);
  const reviewSaid = await heard(page, 'Turn');
  check(!!toEnd && inDialog && resultSaid && !!toReview, `${L}: the results open as a dialog with focus inside and are read out; Review is reached with Tab`);
  check(step1 === step0 + 1 && (!tableTile || (step2 === step1 && f1 !== f0)) && reviewSaid, `${L}: in the review the arrows step turns (${step0} -> ${step1}), but on the table they move between tiles (${f0} -> ${f1}, still step ${step2}); each step is read ("${await liveText(page)}")`);
  check(errors.length === 0, `${L}: no page errors ${errors.join(' | ')}`);
  await page.close();
}

if (want('shapes')) {
  const L = 'shapes';
  // Bigger shape marks in every theme: on the rack, on the table and in mini tiles (theme swatches, hint), at phone and desktop size.
  for (const [vw, vh] of [
    [390, 844],
    [1440, 900],
  ]) {
    const phone = vw < 500;
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 });
    const page = await ctx.newPage();
    await stageTurn(page, { rack: ['teal.10.1', 'coral.10.1', 'amber.10.1', 'plum.10.1', 'J.1', 'teal.3.1'], table: [['teal.7.1', 'coral.7.1', 'amber.7.1', 'plum.7.1']], melded: true, seed: `shapes-${vw}` });
    await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
    const measure = () =>
      page.evaluate(() => {
        const one = (sel) => {
          const t = document.querySelector(sel);
          if (!t) return null;
          const g = t.querySelector('.glyph')?.getBoundingClientRect();
          const m = t.querySelector('.glyph-mark');
          const tb = t.getBoundingClientRect();
          const n = t.querySelector('.num')?.getBoundingClientRect();
          return { tw: tb.width, glyph: g ? g.width : 0, mark: m && getComputedStyle(m).display !== 'none' ? m.getBoundingClientRect().width : 0, markTop: m ? m.getBoundingClientRect().top - tb.top : 0, inside: !!g && g.bottom <= tb.bottom + 0.5 && (!n || n.bottom <= g.top + 1) };
        };
        const shapes = [...document.querySelectorAll('[data-testid="rack"] .tile:not(.joker) .glyph')].map((g) => g.innerHTML.replace(/\s+/g, ' '));
        return { rack: one('[data-testid="rack"] .tile.c-coral'), table: one('[data-testid="board"] .tile.c-amber'), joker: !!document.querySelector('[data-testid="rack"] .tile.joker .joker-mark') && !document.querySelector('[data-testid="rack"] .tile.joker .glyph'), shapes: new Set(shapes).size };
      });
    const off = await measure();
    await page.evaluate(() => window.__a11y.set({ shapes: true }));
    for (const id of THEME_IDS) {
      await pickTheme(page, id, 'game');
      const swatch = await page.evaluate(() => {
        const t = document.querySelector('[data-testid="menu-panel"] .theme-swatch .tile.c-plum');
        const g = t.querySelector('.glyph').getBoundingClientRect();
        const m = t.querySelector('.glyph-mark');
        return { tw: t.getBoundingClientRect().width, glyph: g.width, mark: getComputedStyle(m).display !== 'none' ? m.getBoundingClientRect().width : 0 };
      });
      await page.keyboard.press('Escape');
      const on = await measure();
      const fill = await page.$$eval('[data-testid="rack"] .tile:not(.joker)', (els) => els.map((e) => getComputedStyle(e.querySelector('.glyph-mark')).fill === getComputedStyle(e.querySelector('.num')).color));
      check(
        on.rack.glyph >= off.rack.glyph * 1.4 && on.table.glyph >= off.table.glyph * 1.4 && on.rack.mark >= 5 && on.table.mark >= 5 && on.rack.inside && on.table.inside && on.joker && on.shapes === 4 && fill.every(Boolean),
        `${L} ${id} ${vw}x${vh}: bigger shapes on the rack (${off.rack.glyph.toFixed(1)} -> ${on.rack.glyph.toFixed(1)}px) and the table (${off.table.glyph.toFixed(1)} -> ${on.table.glyph.toFixed(1)}px), a ${on.rack.mark.toFixed(1)}px mark beside the number, four shapes, the joker its star`,
      );
      check(swatch.mark >= 5 && swatch.glyph >= 0.4 * swatch.tw, `${L} ${id} ${vw}x${vh}: mini tiles (theme swatch, ${swatch.tw.toFixed(0)}px) show the bigger shape (${swatch.glyph.toFixed(1)}px) and the mark (${swatch.mark.toFixed(1)}px)`);
      await page.screenshot({ path: `${OUT}a11y-shapes-${id}-${vw}x${vh}.png` });
    }
    // The hint's mini tiles too.
    await page.click('[data-testid="hint"]');
    await page.waitForSelector('[data-testid="hint-text"]:not([data-kind="working"])');
    const mini = await page.$$eval('[data-testid="step-visual"] .tile:not(.joker), [data-testid="move-sets"] .tile:not(.joker)', (els) => els.map((t) => ({ tw: t.getBoundingClientRect().width, glyph: t.querySelector('.glyph').getBoundingClientRect().width, mark: t.querySelector('.glyph-mark').getBoundingClientRect().width })));
    check(mini.length > 0 && mini.every((m) => m.glyph >= 0.4 * m.tw && m.mark >= 5), `${L} ${vw}x${vh}: the hint's mini tiles carry the bigger shape and the mark (${mini.length} tiles, ${mini[0]?.tw.toFixed(0)}px)`);
    await page.screenshot({ path: `${OUT}a11y-shapes-hint-${vw}x${vh}.png` });
    await ctx.close();
  }
}

if (want('sizes')) {
  const L = 'sizes';
  // Every text size and tile size, in every theme, from 320 to 1920 px wide: nothing off screen, no label on two lines,
  // the table a usable size, and Fit still frames the whole table.
  const COMBOS = ['normal', 'large', 'larger'].flatMap((text) => ['normal', 'large'].map((tiles) => ({ text, tiles })));
  /** Like controlsFit, but a control inside a scrolling panel that is itself on screen counts as reachable. */
  const reach = (page, scope) =>
    page.evaluate((scope) => {
      const vw = innerWidth;
      const vh = innerHeight;
      const scroller = (e) => {
        for (let n = e.parentElement; n; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1)) return n;
        }
        return null;
      };
      const inView = (b) => b.left >= -0.5 && b.right <= vw + 0.5 && b.top >= -0.5 && b.bottom <= vh + 0.5;
      const els = [...document.querySelectorAll(`${scope} :is(button, input, select, label.toggle), ${scope} .popover`)].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
      const out = els
        .filter((e) => {
          if (inView(e.getBoundingClientRect())) return false;
          const s = scroller(e);
          return !(s && s !== document.documentElement && inView(s.getBoundingClientRect()));
        })
        .map((e) => e.dataset.testid || e.className);
      const wrapped = [...document.querySelectorAll(`${scope} :is(.theme-opt, .pop-btn, .turn-btns button, .topbar button, .home-prefs button, .draw-col button, .practice-slot button, .seg button)`)]
        .filter((e) => {
          if (!e.getClientRects().length) return false;
          const box = e.getBoundingClientRect();
          const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.textContent.trim() || !n.parentElement.getClientRects().length) continue;
            const r = document.createRange();
            r.selectNodeContents(n);
            const tops = new Set([...r.getClientRects()].map((q) => Math.round(q.top)));
            const t = r.getBoundingClientRect();
            if (tops.size > 1 || t.left < box.left - 0.5 || t.right > box.right + 0.5) return true;
          }
          return false;
        })
        .map((e) => e.dataset.testid || e.textContent);
      const board = document.querySelector('[data-testid="board"]')?.getBoundingClientRect();
      return { n: els.length, out, wrapped, sw: document.documentElement.scrollWidth, board: board ? { w: Math.round(board.width), h: Math.round(board.height) } : null };
    }, scope);
  for (const [vw, vh] of [
    [320, 700],
    [390, 844],
    [1440, 900],
    [1920, 1080],
  ]) {
    const phone = vw < 500;
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE);
    await page.waitForSelector('[data-testid="home"]');
    const homeBad = [];
    for (const c of COMBOS)
      for (const id of THEME_IDS) {
        await page.evaluate(([c, id]) => (window.__a11y.set({ ...c, shapes: true }), localStorage.setItem('tilewise.theme', id), (document.documentElement.dataset.theme = id)), [c, id]);
        await page.click('[data-testid="a11y"]');
        const f = await reach(page, '[data-testid="home"] .home-prefs');
        if (f.out.length || f.wrapped.length || f.sw > vw) homeBad.push(`${c.text}/${c.tiles}/${id}: ${[...f.out, ...f.wrapped].join(' ')} ${f.sw}px`);
        if (c.text === 'larger' && c.tiles === 'large' && id === 'classic') await page.screenshot({ path: `${OUT}a11y-sizes-home-larger-${vw}x${vh}.png` });
        await page.keyboard.press('Escape');
      }
    check(homeBad.length === 0, `${L} home ${vw}x${vh}: with the Accessibility panel open, the home controls fit at all 6 size combinations in every theme ${homeBad.join(' | ')}`);
    await page.evaluate(() => window.__a11y.set({ text: 'normal', tiles: 'normal' }));
    await stageTurn(page, { rack: ['teal.1.1', 'teal.2.1', 'teal.3.1', 'teal.4.1', 'coral.5.1', 'coral.6.1', 'amber.7.1', 'amber.8.1', 'plum.9.1', 'plum.10.1', 'teal.11.1', 'coral.12.1', 'amber.13.1', 'J.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1'], ['plum.4.1', 'coral.4.1', 'amber.4.1'], ['teal.8.1', 'teal.9.1', 'teal.10.1', 'teal.11.2']], melded: true, seed: `sizes-${vw}` });
    await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
    const gameBad = [];
    const boards = [];
    for (const c of COMBOS) {
      for (const id of THEME_IDS) {
        await page.evaluate(([c, id]) => (window.__a11y.set({ ...c, shapes: true }), localStorage.setItem('tilewise.theme', id), (document.documentElement.dataset.theme = id)), [c, id]);
        await page.waitForTimeout(60);
        const f = await reach(page, '[data-testid="game"]');
        if (f.out.length || f.wrapped.length || f.sw > vw) gameBad.push(`${c.text}/${c.tiles}/${id}: ${[...f.out, ...f.wrapped].join(' ')} ${f.sw}px`);
        // The menu open, with its Accessibility section open too.
        await page.click('[data-testid="menu"]');
        await page.click('[data-testid="menu-a11y"]');
        const m = await reach(page, '[data-testid="game"]');
        if (m.out.length || m.wrapped.length || m.sw > vw) gameBad.push(`menu ${c.text}/${c.tiles}/${id}: ${[...m.out, ...m.wrapped].join(' ')} ${m.sw}px`);
        await page.keyboard.press('Escape');
        if (id === 'classic') boards.push(`${c.text}/${c.tiles} ${f.board.w}x${f.board.h}`);
        if (id === 'classic' && c.text === 'larger' && c.tiles === 'large') await page.screenshot({ path: `${OUT}a11y-sizes-game-larger-${vw}x${vh}.png` });
      }
      // Fit and zoom still work at this size: Fit frames every set without a scrollbar; zoom changes the tile size.
      await page.click('[data-testid="fit"]');
      await page.waitForTimeout(80);
      const fitted = await fitCheck(page);
      const cw = () => page.$eval('[data-testid="table-grid"]', (e) => Number(e.dataset.cw));
      const tw0 = await cw();
      await page.click('[data-testid="zoom-in"]');
      const tw1 = await cw();
      await page.click('[data-testid="zoom-out"]');
      const tw2 = await cw();
      if (!(fitsNoScroll(fitted) && (tw1 > tw0 || tw0 >= 62) && tw2 < Math.max(tw1, tw0 + 1))) gameBad.push(`fit/zoom ${c.text}/${c.tiles}: ${fitText(fitted)} zoom ${tw0}->${tw1}->${tw2}`);
    }
    const minBoard = Math.min(...boards.map((b) => Number(b.split(' ')[1].split('x')[1])));
    check(gameBad.length === 0, `${L} game ${vw}x${vh}: every control on screen (or in its scrolling panel), no label on two lines, with and without the menu open, at all 6 size combinations in every theme; Fit and zoom work at each ${gameBad.join(' | ')}`);
    check(minBoard >= (vh >= 840 ? 200 : 150), `${L} game ${vw}x${vh}: the table stays a usable size (${boards.join(', ')})`);
    // Large tiles really are larger: on the table (by default size) and on the rack.
    // On a small table (Auto shrinks a big one to fit). The rack's columns fill the dock's width, so where the dock is
    // the limit (1440 wide) its tiles grow only a little; they must still grow.
    await page.evaluate(() => window.__a11y.set({ text: 'normal', tiles: 'normal' }));
    await stageTurn(page, { rack: ['teal.1.1', 'coral.2.1', 'amber.3.1', 'plum.4.1'], table: [['teal.7.1', 'teal.8.1', 'teal.9.1']], melded: true, seed: `sizes-small-${vw}` });
    const sizesNow = () => page.evaluate(() => ({ rack: document.querySelector('[data-testid="rack"] .tile').getBoundingClientRect().width, table: document.querySelector('[data-testid="board"] .tile').getBoundingClientRect().width }));
    await page.evaluate(() => window.__a11y.set({ text: 'normal', tiles: 'normal' }));
    await page.waitForTimeout(400);
    const small = await sizesNow();
    await page.evaluate(() => window.__a11y.set({ tiles: 'large' }));
    await page.waitForTimeout(400);
    const big = await sizesNow();
    const root = await page.evaluate(() => [getComputedStyle(document.documentElement).fontSize, (window.__a11y.set({ text: 'larger' }), getComputedStyle(document.documentElement).fontSize)]);
    check(big.table > small.table * 1.15 && big.rack > small.rack && root[0] === '16px' && root[1] === '20px', `${L} ${vw}x${vh}: large tiles are larger on the table (${small.table.toFixed(0)} -> ${big.table.toFixed(0)}px) and on the rack (${small.rack.toFixed(0)} -> ${big.rack.toFixed(0)}px); Larger text is 125% of the browser's size (${root.join(' -> ')})`);
    await page.evaluate(() => window.__a11y.set({ text: 'normal', tiles: 'normal', shapes: false }));
    check(errors.length === 0, `${L} ${vw}x${vh}: no page errors ${errors.join(' | ')}`);
    await ctx.close();
  }
  // Remembered per browser and applied before the first paint.
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() =>
    document.addEventListener('readystatechange', () => {
      if (document.readyState === 'interactive') window.__a11yAtParse = { ...document.documentElement.dataset, app: document.getElementById('root')?.childElementCount ?? -1 };
    }),
  );
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.click('[data-testid="a11y"]');
  await page.click('[data-testid="a11y-text-larger"]');
  await page.click('[data-testid="a11y-tiles-large"]');
  await page.check('[data-testid="a11y-shapes"]');
  await page.check('[data-testid="a11y-motion"]');
  await page.screenshot({ path: `${OUT}a11y-settings-home-1440x900.png` });
  await page.reload();
  await page.waitForSelector('[data-testid="home"]');
  const parse = await page.evaluate(() => window.__a11yAtParse);
  const saved = await page.evaluate(() => ['tilewise.textSize', 'tilewise.tileSize', 'tilewise.shapes', 'tilewise.motion'].map((k) => localStorage.getItem(k)));
  check(parse?.text === 'larger' && parse.tiles === 'large' && parse.shapes === 'on' && parse.motion === 'reduce' && parse.app === 0 && saved.join() === 'larger,large,1,reduce', `${L}: the settings are saved in this browser and on <html> before the app renders (${JSON.stringify(parse)})`);
  // Reduce motion forced on: the turn banner fades instead of moving, like the system setting.
  await openSolo(page, `${BASE}/?seed=motion&speed=fast`);
  // The banner lives 1.5 s and may come up with the first render: record it in the page rather than race a lookup.
  await watchBanner(page);
  await page.click('[data-testid="count-2"]');
  await page.click('[data-testid="start"]');
  await page.waitForSelector('[data-testid="game"]');
  const banner = await page.waitForFunction(() => window.__banner.anim, null, { timeout: 20000 }).then((h) => h.jsonValue()).catch(() => null);
  check(banner === 'turn-banner-fade', `${L}: Reduce motion forced on uses the reduced-motion animations without the system setting (banner: ${banner})`);
  // Korean: the section and the dialog are translated.
  await page.click('[data-testid="menu"]');
  await page.click('[data-testid="lang-ko"]');
  await page.click('[data-testid="menu-a11y"]');
  const ko = await page.$eval('[data-testid="a11y-settings"]', (e) => e.textContent);
  await page.screenshot({ path: `${OUT}a11y-settings-menu-ko-1440x900.png` });
  await page.keyboard.press('Escape');
  await page.keyboard.press('?');
  await page.waitForSelector('[data-testid="keys-dialog"]');
  const koHelp = await page.$eval('[data-testid="keys-dialog"] h2', (e) => e.textContent);
  await page.screenshot({ path: `${OUT}a11y-keys-help-ko-1440x900.png` });
  await page.keyboard.press('Escape');
  check(/모양 표시 크게/.test(ko) && /글자 크기/.test(ko) && /움직임 줄이기/.test(ko) && koHelp === '키보드 단축키', `${L}: in Korean the Accessibility section and the shortcuts are translated ("${koHelp}")`);
  await page.click('[data-testid="menu"]');
  await page.click('[data-testid="lang-en"]');
  await ctx.close();
  // Korean at phone size, largest text and tiles: home with the panel, and the game.
  const kctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ko-KR', hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await kctx.addInitScript(() => {
    localStorage.setItem('tilewise.textSize', 'larger');
    localStorage.setItem('tilewise.tileSize', 'large');
    localStorage.setItem('tilewise.shapes', '1');
  });
  const kp = await kctx.newPage();
  await kp.goto(BASE);
  await kp.click('[data-testid="a11y"]');
  const kfit = await controlsFit(kp, '[data-testid="home"] .home-prefs');
  await kp.screenshot({ path: `${OUT}a11y-settings-home-ko-390x844.png` });
  check(kfit.out.length === 0 && kfit.wrapped.length === 0 && kfit.sw <= 390, `${L}: Korean at 390px with the largest text: the Accessibility panel fits (${kfit.n} controls)`);
  await kctx.close();
}

if (want('axtree')) {
  const L = 'axtree';
  /*
   * An automated rule check without a new dependency: Chrome's own accessibility tree (CDP Accessibility domain) and
   * the DOM. Rules: every control and option has an accessible name; listbox options carry aria-selected; every
   * aria-labelledby / aria-describedby / aria-controls points at an element that exists; ids are unique; no positive
   * tabindex; every image-like element is named or hidden.
   */
  const audit = async (page) => {
    const cdp = await page.context().newCDPSession(page);
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    await cdp.detach();
    const ROLES = new Set(['button', 'checkbox', 'radio', 'option', 'link', 'textbox', 'combobox', 'listbox', 'menuitem', 'switch', 'slider', 'spinbutton', 'tab', 'dialog', 'group', 'radiogroup']);
    const unnamed = nodes
      .filter((n) => !n.ignored && ROLES.has(n.role?.value) && !(n.name?.value ?? '').trim())
      // A group or radiogroup without a name is only a wrapper; the others must be named.
      .filter((n) => !['group'].includes(n.role.value))
      .map((n) => `${n.role.value}#${n.backendDOMNodeId}`);
    const dom = await page.evaluate(() => {
      const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
      const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
      const refs = [...document.querySelectorAll('[aria-labelledby], [aria-describedby], [aria-controls]')].flatMap((e) =>
        ['aria-labelledby', 'aria-describedby', 'aria-controls'].flatMap((a) => (e.getAttribute(a) ?? '').split(/\s+/).filter(Boolean).filter((id) => !document.getElementById(id)).map((id) => `${a}=${id}`)),
      );
      const positive = [...document.querySelectorAll('[tabindex]')].filter((e) => Number(e.getAttribute('tabindex')) > 0).length;
      const options = [...document.querySelectorAll('[role="option"]')].filter((e) => !e.hasAttribute('aria-selected')).length;
      const svgs = [...document.querySelectorAll('svg')].filter((s) => s.getAttribute('aria-hidden') !== 'true' && !s.closest('[aria-hidden="true"]') && !s.getAttribute('aria-label') && !s.querySelector('title')).length;
      return { dup, refs, positive, options, svgs };
    });
    return { unnamed, ...dom, nodes: nodes.length };
  };
  const ok = (a) => a.unnamed.length === 0 && a.dup.length === 0 && a.refs.length === 0 && a.positive === 0 && a.options === 0 && a.svgs === 0;
  const text = (a) => `${a.nodes} nodes${a.unnamed.length ? `; unnamed ${a.unnamed.slice(0, 6).join(' ')}` : ''}${a.dup.length ? `; duplicate ids ${a.dup.join(' ')}` : ''}${a.refs.length ? `; broken refs ${a.refs.join(' ')}` : ''}${a.positive ? `; ${a.positive} positive tabindex` : ''}${a.options ? `; ${a.options} options without aria-selected` : ''}${a.svgs ? `; ${a.svgs} unnamed svgs` : ''}`;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const screens = [];
  await page.goto(BASE);
  await page.waitForSelector('[data-testid="home"]');
  screens.push(['home', await audit(page)]);
  await page.click('[data-testid="a11y"]');
  screens.push(['home accessibility panel', await audit(page)]);
  await page.keyboard.press('Escape');
  await page.click('[data-testid="theme"]');
  screens.push(['home theme picker', await audit(page)]);
  await page.keyboard.press('Escape');
  await stageTurn(page, { rack: ['teal.10.1', 'teal.11.1', 'teal.12.1', 'coral.5.1'], table: [['amber.1.1', 'amber.2.1', 'amber.3.1'], ['coral.7.1', 'plum.7.1']], melded: true, seed: 'axtree' });
  screens.push(['game', await audit(page)]);
  await page.click('[data-testid="menu"]');
  await page.click('[data-testid="menu-a11y"]');
  screens.push(['game menu', await audit(page)]);
  await page.keyboard.press('Escape');
  await page.click('[data-testid="hint"]');
  await page.waitForSelector('[data-testid="hint-text"]:not([data-kind="working"])');
  screens.push(['game hint', await audit(page)]);
  await page.click('[data-testid="practice-toggle"]');
  screens.push(['game practice', await audit(page)]);
  await page.keyboard.press('?');
  await page.waitForSelector('[data-testid="keys-dialog"]');
  screens.push(['shortcuts', await audit(page)]);
  await page.keyboard.press('Escape');
  await page.click('[data-testid="log-open"]');
  screens.push(['game log', await audit(page)]);
  await page.click('[data-testid="log-close"]');
  await page.goto(BASE);
  await page.click('[data-testid="tutorial"]');
  await page.waitForSelector('[data-testid="tutorial-screen"]');
  screens.push(['tutorial', await audit(page)]);
  for (const [name, a] of screens) check(ok(a), `${L} ${name}: Chrome's accessibility tree and the DOM pass the rule check (${text(a)})`);
  await page.close();
}

if (want('labels')) {
  /*
   * Set notes on a 390px phone: a joker set (its reading is the longest note) and an invalid set (its reason) at the
   * right edge, the left edge, the bottom (both in one row), packed between other sets, on a zoomed and scrolled
   * table, and while watching someone else (no spare row; a 16-letter name in the "is rearranging" tag). English and
   * Korean, the smallest and the largest tile and text sizes; the tag and the notes again in every theme (themes
   * change fonts, not the layout). Every shown note stays inside the visible board, covers no tile, grip, "!" flag or
   * other note, and neither the board nor the page scrolls sideways. Then the low-tile warning on a six-player
   * phone strip with a chess clock: the count stays readable.
   */
  const VW = 390;
  const VH = 844;
  const JOKER_SET = ['teal.5.1', 'teal.6.1', 'J.1']; // the joker could be 4 or 7: "Joker = 7 (the higher-scoring reading counts)"
  const BAD_SET = ['coral.3.1', 'amber.5.1', 'plum.9.1'];
  const FILL = [['amber.10.1', 'amber.11.1', 'amber.12.1'], ['teal.1.1', 'teal.2.1', 'teal.3.1'], ['plum.4.1', 'plum.5.1', 'plum.6.1'], ['coral.10.1', 'coral.11.1', 'coral.12.1']];
  const LONG_NAME = 'WWWWWWWWWWWWWWWW'; // the longest name a player can pick (16)
  const THEMES = THEME_IDS;
  const SIZES = [
    { tiles: 'normal', text: 'normal' },
    { tiles: 'large', text: 'larger' },
  ];
  const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  /**
   * Lays sets out at explicit cells. On your turn, or watch=true: another player (a person, so nothing plays by itself)
   * is placing them live; a watcher's table keeps no spare row or column.
   */
  const lay = (page, sets, watch = false) =>
    page.evaluate(
      ({ sets, watch, LONG_NAME }) => {
        const T = window.__tilewise;
        const s = T.getState();
        const table = sets.map((x) => [...x.tiles]);
        const pos = sets.map((x) => ({ r: x.r, c: x.c }));
        // Every tile once: the sets on the table, the rest dealt again from what is left.
        const used = new Set(table.flat());
        const all = [...s.pool, ...s.players.flatMap((p) => p.rack), ...s.table.flat()].filter((t) => !used.has(t));
        const rack = all.slice(0, 6);
        const players = s.players.map((p, i) => ({ ...p, rack: i === 0 ? rack : all.slice(6, 20), hasMelded: true, ...(watch && i === 1 ? { name: LONG_NAME, isBot: false } : {}) }));
        const live = { table: table.map((x) => [...x]), rack: watch ? players[1].rack : [...rack], pos: pos.map((p) => ({ ...p })) };
        T.replace({ ...s, players, pool: all.slice(20), current: watch ? 1 : 0, turn: s.turn + 1, table: watch ? [] : table, tablePos: watch ? [] : pos, working: live, undo: undefined, error: null });
      },
      { sets, watch, LONG_NAME },
    );
  /** Waits until the n notes are on the table and placed; false (not a stale measurement) when they never are. */
  const settled = async (page, n) => {
    const ok = await page
      .waitForFunction((n) => {
        const ls = [...document.querySelectorAll('[data-testid="board"] .set-label')];
        return ls.length === n && ls.every((l) => l.dataset.form && l.dataset.form !== 'measure');
      }, n, { timeout: 15000 })
      .then(() => true, () => false);
    if (ok) await frames(page);
    return ok;
  };
  const measure = (page) =>
    page.evaluate(() => {
      const hit = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
      const board = document.querySelector('[data-testid="board"]');
      const bb = board.getBoundingClientRect();
      const tiles = [...board.querySelectorAll('[data-tile]')].map((t) => t.getBoundingClientRect());
      const grips = [...board.querySelectorAll('.set-handle')].map((t) => t.getBoundingClientRect());
      const flags = [...board.querySelectorAll('.set.invalid')].map((s) => {
        const r = s.getBoundingClientRect();
        const cs = getComputedStyle(s, '::after');
        const w = parseFloat(cs.width);
        const top = r.top + parseFloat(cs.top);
        return { left: r.right - parseFloat(cs.right) - w, right: r.right - parseFloat(cs.right), top, bottom: top + parseFloat(cs.height) };
      });
      // What floats over the table from the coach slot (practice bar pieces, hint card).
      const pe = (e) => (e ? getComputedStyle(e).pointerEvents : 'auto');
      const floats = [...document.querySelectorAll('.coach-slot *')].filter((e) => pe(e) !== 'none' && pe(e.parentElement) === 'none').map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
      const all = [...board.querySelectorAll('.set-label')];
      const shown = all.filter((el) => el.dataset.form === 'full' || el.dataset.form === 'short');
      const rects = shown.map((el) => el.getBoundingClientRect());
      const labels = all.map((el) => {
        const k = shown.indexOf(el);
        const r = k >= 0 ? rects[k] : null;
        return {
          text: el.querySelector('.lf').textContent,
          form: el.dataset.form,
          side: el.dataset.side,
          inside: !r || (r.left >= bb.left - 0.5 && r.right <= bb.right + 0.5 && r.top >= bb.top - 0.5 && r.bottom <= bb.bottom + 0.5),
          onTiles: !!r && tiles.some((t) => hit(r, t)),
          onGrip: !!r && grips.some((t) => hit(r, t)),
          onFlag: !!r && flags.some((t) => hit(r, t)),
          onLabel: !!r && rects.some((o, j) => j !== k && hit(r, o)),
          onFloat: !!r && floats.some((f) => hit(r, f)),
          // Under or over its set, not also under or over a neighbour in that row (it would read as the neighbour's).
          neighbour: !!r && ['below', 'above'].includes(el.dataset.side) && (() => {
            const own = el.closest('[data-set]');
            const row = own.dataset.pos.split('-')[0];
            return [...board.querySelectorAll('[data-testid="set"]')].some((o) => o !== own && o.dataset.pos.split('-')[0] === row && (() => {
              const b = o.getBoundingClientRect();
              return r.left < b.right - 0.5 && r.right > b.left + 0.5;
            })());
          })(),
          // Next to its own set (within 8px), not slid away from it.
          far: !!r && (() => {
            const s = el.closest('[data-set]').getBoundingClientRect();
            return Math.max(0, s.left - r.right, r.left - s.right) > 8 || Math.max(0, s.top - r.bottom, r.top - s.bottom) > 8;
          })(),
          cut: !!r && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1),
          title: el.closest('[data-set]').title,
        };
      });
      const de = document.documentElement;
      const tag = board.querySelector('.live-tag');
      let live = null;
      if (tag) {
        const tr = tag.getBoundingClientRect();
        const verb = [...tag.children].filter((c) => !c.classList.contains('live-name'));
        live = {
          title: tag.title,
          inside: tr.left >= bb.left - 0.5 && tr.right <= bb.right + 0.5,
          oneLine: tag.scrollHeight <= tag.clientHeight + 1,
          verbShown: verb.length > 0 && verb.every((v) => v.getBoundingClientRect().right <= tr.right + 0.5 && v.scrollWidth <= v.clientWidth + 1),
          name: tag.querySelector('.live-name').textContent,
          // The space between the name and the rest of the sentence is still drawn.
          spaced: verb.every((v) => !/^\s/.test(v.textContent) || /^\s/.test(v.innerText)) && verb.every((v) => !/\s$/.test(v.textContent) || /\s$/.test(v.innerText)),
        };
      }
      return { pageSw: de.scrollWidth, pageCw: de.clientWidth, sw: board.scrollWidth, cw: board.clientWidth, sh: board.scrollHeight, ch: board.clientHeight, labels, live };
    });
  /** Problems with one measurement ('' when sound); shownAll: every note must be shown (sparse layouts). */
  const problems = (m, { shownAll, longFull = shownAll, scroll = true, lang }) => {
    const out = [];
    if (m.pageSw > m.pageCw) out.push(`page scrolls ${m.pageSw}/${m.pageCw}`);
    if (scroll && (m.sw > m.cw || m.sh > m.ch)) out.push(`board scrolls ${m.sw}/${m.cw} x ${m.sh}/${m.ch}`);
    for (const l of m.labels) {
      const bad = ['inside', 'onTiles', 'onGrip', 'onFlag', 'onLabel', 'cut', 'far', 'neighbour', 'onFloat'].filter((k) => (k === 'inside' ? !l.inside : l[k]));
      if (bad.length) out.push(`"${l.text}" ${l.form}/${l.side}: ${bad.join(',')}`);
      if (shownAll && l.form === 'none') out.push(`"${l.text}" not shown`);
      if (l.form !== 'full' && l.title !== l.text) out.push(`"${l.text}" ${l.form} without the full text as tooltip`);
    }
    if (longFull && !m.labels.some((l) => (lang === 'ko' ? l.text.includes('점수가 높은 쪽') : l.text.includes('higher-scoring')) && l.form === 'full')) out.push('the long joker note is not shown in full');
    return out.join('; ');
  };
  const sum = (m) => m.labels.map((l) => `${l.form}${l.side ? `/${l.side}` : ''}`).join(',');

  for (const lang of ['en', 'ko'])
    for (const size of SIZES) {
      const L = `labels ${lang} tiles:${size.tiles} text:${size.text} ${VW}x${VH}`;
      const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, locale: lang === 'ko' ? 'ko-KR' : 'en-US', hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
      await ctx.addInitScript(
        ({ lang, size }) => {
          localStorage.setItem('tilewise.lang', lang);
          localStorage.setItem('tilewise.tileSize', size.tiles);
          localStorage.setItem('tilewise.textSize', size.text);
          localStorage.setItem('tilewise.motion', 'reduce');
        },
        { lang, size },
      );
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await openSolo(page, `${BASE}/?seed=labels&speed=relaxed`);
      await page.click('[data-testid="count-2"]');
      await page.click('[data-testid="start"]');
      await page.waitForSelector('[data-testid="game"]');
      await lay(page, [{ tiles: JOKER_SET, r: 0, c: 0 }]);
      if (!(await settled(page, 1))) {
        check(false, `${L}: the joker note never appeared`);
        await ctx.close();
        continue;
      }
      // The cells that fill the board without a scrollbar: Auto keeps one spare column and row free on your turn.
      const g = await page.evaluate(() => {
        const b = document.querySelector('[data-testid="board"]');
        const grid = document.querySelector('[data-testid="table-grid"]');
        return { cols: Math.floor(b.clientWidth / Number(grid.dataset.cw)), rows: Math.floor(b.clientHeight / Number(grid.dataset.ch)) };
      });
      const R = Math.max(0, g.cols - 1 - 3);
      const B = Math.max(0, g.rows - 2);
      const scenes = [
        ['right', [{ tiles: JOKER_SET, r: 0, c: R }, { tiles: BAD_SET, r: 2, c: R }], { shownAll: true }],
        ['left', [{ tiles: JOKER_SET, r: 0, c: 0 }, { tiles: BAD_SET, r: 2, c: 0 }], { shownAll: true }],
        // Both in the bottom row when they fit side by side: the joker note must not land on the reason, nor reach under
        // the other set (it may fall back to its short form).
        ['bottom', [{ tiles: JOKER_SET, r: B, c: R }, { tiles: BAD_SET, r: R >= 4 ? B : Math.max(0, B - 2), c: 0 }], { shownAll: true, longFull: false }],
        // Packed: sets right above, below and beside the joker set; notes may shrink or hide, never cover a tile.
        ['packed', [{ tiles: FILL[0], r: 0, c: 0 }, { tiles: JOKER_SET, r: 1, c: 0 }, { tiles: FILL[1], r: 2, c: 0 }, { tiles: BAD_SET, r: 1, c: R }, { tiles: FILL[2], r: 0, c: R }, { tiles: FILL[3], r: 2, c: R }], { shownAll: false }],
      ];
      const fails = [];
      const seen = [];
      for (const [where, sets, opts] of scenes) {
        await lay(page, sets);
        if (!(await settled(page, 2))) {
          fails.push(`${where}: the notes never appeared`);
          continue;
        }
        const m = await measure(page);
        const p = problems(m, { ...opts, lang });
        seen.push(`${where} ${sum(m)}`);
        if (p) fails.push(`${where}: ${p}`);
        if (size.tiles === 'normal' || where !== 'packed') await page.screenshot({ path: `${OUT}labels-${lang}-${where}${size.tiles === 'large' ? '-large' : ''}-${VW}x${VH}.png` });
      }
      // A hint card opens over the table (nothing else changes): the notes move off it, and come back once it closes.
      {
        await lay(page, [{ tiles: JOKER_SET, r: B, c: 0 }, { tiles: BAD_SET, r: B, c: R }]);
        const ok = await settled(page, 2);
        const before = ok ? sum(await measure(page)) : '';
        await page.click('[data-testid="hint"]');
        const card = await page.waitForSelector('[data-testid="hint-card"]:not([data-status="working"])', { timeout: 10000 }).then(() => true, () => false);
        await frames(page);
        await frames(page);
        const open = await measure(page);
        await page.screenshot({ path: `${OUT}labels-${lang}-hint${size.tiles === 'large' ? '-large' : ''}-${VW}x${VH}.png` });
        await page.click('[data-testid="hint-close"]').catch(() => {});
        const closed = await page.waitForSelector('[data-testid="hint-card"]:not([data-status="working"])', { state: 'detached', timeout: 5000 }).then(() => true, () => false);
        await frames(page);
        await frames(page);
        const after = await measure(page);
        const p = [problems(open, { shownAll: false, longFull: false, lang }), problems(after, { shownAll: true, longFull: false, lang })].filter(Boolean).join('; ');
        seen.push(`hint ${before} -> ${sum(open)} -> ${sum(after)}`);
        if (!ok || !card || !closed || p || sum(after) !== before) fails.push(`hint: ${!ok ? 'notes never appeared; ' : ''}${!card ? 'no hint card; ' : ''}${!closed ? 'the card did not close; ' : ''}${sum(after) !== before ? `not back where they were (${before} -> ${sum(after)}); ` : ''}${p}`);
      }
      // Zoomed in past the board, scrolled to each side: notes stay in the visible part, and follow the scroll.
      {
        await lay(page, [{ tiles: JOKER_SET, r: 0, c: R + 1 }, { tiles: BAD_SET, r: 2, c: 0 }]);
        const ok = await settled(page, 2);
        for (let k = 0; k < 3; k++) await page.click('[data-testid="zoom-in"]');
        await frames(page);
        const wide = await page.evaluate(() => {
          const b = document.querySelector('[data-testid="board"]');
          return b.scrollWidth > b.clientWidth;
        });
        for (const side of ['right', 'left']) {
          await page.evaluate((side) => {
            const b = document.querySelector('[data-testid="board"]');
            b.scrollLeft = side === 'right' ? b.scrollWidth : 0;
          }, side);
          await frames(page);
          await frames(page);
          const m = await measure(page);
          const p = problems(m, { shownAll: false, scroll: false, lang });
          seen.push(`zoomed ${side} ${sum(m)}`);
          if (!ok || !wide || p) fails.push(`zoomed ${side}: ${!ok ? 'notes never appeared; ' : ''}${!wide ? 'the table did not get wider than the board; ' : ''}${p}`);
          if (size.tiles === 'normal') await page.screenshot({ path: `${OUT}labels-${lang}-zoomed-${side}-${VW}x${VH}.png` });
        }
        for (let k = 0; k < 3; k++) await page.click('[data-testid="zoom-out"]');
      }
      // Watching someone else, flush in the corner (no spare row), in every theme.
      {
        await lay(page, [{ tiles: JOKER_SET, r: g.rows - 1, c: g.cols - 3 }, { tiles: BAD_SET, r: g.cols >= 7 ? g.rows - 1 : 0, c: 0 }], true);
        const ok = (await page.waitForSelector('.live-tag', { timeout: 15000 }).then(() => true, () => false)) && (await settled(page, 2));
        if (!ok) fails.push('watching: the "is rearranging" tag or the notes never appeared');
        else
          for (const theme of THEMES) {
            await page.evaluate((th) => (document.documentElement.dataset.theme = th), theme);
            await frames(page);
            await frames(page);
            const m = await measure(page);
            const lv = m.live;
            const tagBad = !lv ? 'no tag' : [!lv.inside && 'tag outside', !lv.oneLine && 'tag on two lines', !lv.verbShown && 'verb cut off', !lv.spaced && 'no space after the name', !lv.title.includes(LONG_NAME) && 'no full-text title'].filter(Boolean).join(',');
            const p = [problems(m, { shownAll: true, longFull: false, lang }), tagBad].filter(Boolean).join('; ');
            seen.push(`watching ${theme} ${sum(m)}`);
            if (p) fails.push(`watching ${theme}: ${p}`);
            if (theme === 'classic' || theme === 'daylight') await page.screenshot({ path: `${OUT}labels-${lang}-watching-${theme}${size.tiles === 'large' ? '-large' : ''}-${VW}x${VH}.png` });
          }
        await page.evaluate(() => (document.documentElement.dataset.theme = 'classic'));
      }
      check(fails.length === 0, `${L}: set notes (right edge, left edge, bottom row, packed, hint card open + closed, zoomed + scrolled, watching in every theme) stay in the visible board, next to their set, off every tile, grip, "!" flag and other note; the "is rearranging" tag keeps its verb (${fails.length ? fails.join(' | ') : seen.join('; ')})`);
      check(errors.length === 0, `${L}: no page errors ${errors.join(' | ')}`);
      await ctx.close();
    }

  // Low-tile warning on the phone strip: six players, three cards to a row, a chess clock on every card.
  for (const [lang, text] of [['en', 'normal'], ['ko', 'larger']]) {
    const L = `labels low-tile ${lang} text:${text} 6 players + clock ${VW}x${VH}`;
    const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, locale: lang === 'ko' ? 'ko-KR' : 'en-US', hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await ctx.addInitScript(({ lang, text }) => (localStorage.setItem('tilewise.lang', lang), localStorage.setItem('tilewise.textSize', text), localStorage.setItem('tilewise.tileSize', 'large')), { lang, text });
    const page = await ctx.newPage();
    await openSolo(page, `${BASE}/?seed=labels-badges&speed=relaxed`);
    await page.click('[data-testid="count-6"]');
    await page.click('[data-testid="start"]');
    await page.waitForSelector('[data-testid="game"]');
    await page.evaluate(() => {
      const T = window.__tilewise;
      const s = T.getState();
      const all = [...s.pool, ...s.players.flatMap((p) => p.rack)];
      let k = 0;
      const take = (m) => all.slice(k, (k += m));
      const players = s.players.map((p, i) => ({ ...p, rack: take(i === 0 ? 10 : i % 2 ? 1 : 2), hasMelded: true }));
      T.replace({ ...s, players, pool: all.slice(k), current: 0, turn: s.turn + 1, turnTimeLimit: 0, clock: { bankMs: players.map(() => 599000), incrementMs: 0 }, table: [], tablePos: [], working: { table: [], rack: [...players[0].rack], pos: [] }, undo: undefined, error: null });
    });
    const appeared = await page.waitForFunction(() => document.querySelectorAll('.pcard .badge.few').length === 5 && document.querySelectorAll('[data-testid^="bank-"]').length === 6, null, { timeout: 15000 }).then(() => true, () => false);
    const fails = [];
    let seenCards = '';
    if (!appeared) fails.push('the low-tile warnings or the clocks never appeared');
    else
      for (const theme of THEMES) {
        await page.evaluate((th) => (document.documentElement.dataset.theme = th), theme);
        await frames(page);
        const cards = await page.evaluate(() =>
          [...document.querySelectorAll('.pcard[data-few]')].map((card) => {
            const c = card.getBoundingClientRect();
            const inCard = (e) => {
              const r = e.getBoundingClientRect();
              return r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && e.scrollWidth <= e.clientWidth + 1;
            };
            const count = card.querySelector('.count');
            const bank = card.querySelector('[data-testid^="bank-"]');
            return {
              count: count.innerText.trim(),
              pill: getComputedStyle(count).backgroundColor !== 'rgba(0, 0, 0, 0)',
              countOk: inCard(count),
              bank: bank.innerText.trim(),
              bankOk: inCard(bank),
              said: card.querySelector('.badge.few').textContent,
              tiles: card.dataset.few === 'last' ? '1' : '2',
            };
          }),
        );
        const sw = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
        const bad = cards.filter((x) => x.count !== x.tiles || !x.pill || !x.countOk || !/^\d+:\d\d$/.test(x.bank) || !x.bankOk || !x.said);
        if (cards.length !== 5 || bad.length || !sw) fails.push(`${theme}: ${JSON.stringify(bad)}${sw ? '' : ' page scrolls'}`);
        else if (theme === 'classic') seenCards = cards.map((x) => `${x.count}|${x.bank}|${x.said}`).join(' ');
        if (theme === 'classic' || theme === 'daylight') await page.screenshot({ path: `${OUT}labels-badges-${lang}-${theme}-${VW}x${VH}.png` });
      }
    check(fails.length === 0, `${L}: in every theme each card's tile count shows as the warning pill in full ("1"/"2"), its clock reads in full, the warning is still read out (${fails.length ? fails.join(' | ') : seenCards})`);
    await ctx.close();
  }
}

await browser.close();
server.kill();
const failed = results.filter((r) => r.startsWith('FAIL'));
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots in ${OUT}`);
process.exit(failed.length ? 1 : 0);
