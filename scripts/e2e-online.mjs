/**
 * Online browser check: one real host server, several browser contexts (each its
 * own localStorage, like separate devices). Three humans + three computer players
 * play a 6-seat game to the results.
 *   npm run build && npm run e2e:online      (expects Google Chrome installed)
 * Screenshots go to ./screenshots/online-*.png
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer as createNetServer, connect as connectNet } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { ONLINE_HINTS } from '../src/engine/hint.ts';

const PORT = Number(process.env.E2E_PORT) || 5188;
const BASE = `http://localhost:${PORT}`;
const OUT = new URL('../screenshots/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

// Rooms are saved to a throwaway data directory, so the host can be killed and restarted mid-game.
const DATA = mkdtempSync(join(tmpdir(), 'tilewise-e2e-'));
let server = null;
/** Start (or restart) the host; resolves with what it printed once it is listening. */
function startServer() {
  const child = spawn(process.execPath, ['server/main.ts'], {
    env: { ...process.env, PORT: String(PORT), TILEWISE_BOT_DELAY_MS: '300', TILEWISE_DATA_DIR: DATA },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server = child;
  let out = '';
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`server did not start\n${out}`)), 15000);
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('Ctrl+C stops')) clearTimeout(t), resolve(out);
    });
    child.stderr.on('data', (d) => process.stderr.write(d));
  });
}
process.on('exit', () => {
  server?.kill();
  rmSync(DATA, { recursive: true, force: true });
});
/** Stop a host and wait until it has exited: it saves its rooms on the way out, so its data directory can only be removed after that. */
const stopHost = (child) => new Promise((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve() : (child.once('exit', resolve), child.kill())));
process.on('unhandledRejection', (e) => {
  console.error(e);
  process.exit(1);
});
const printed = await startServer();

const browser = await chromium.launch({ channel: 'chrome', headless: true });
// The UI follows the browser language; pin the test browsers to English unless a check asks for another locale.
{
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  // The Auto switch pauses like a person (1-3 s); a smaller think-time scale keeps these games short.
  const fastThink = () => {
    window.__TILEWISE_THINK_SCALE__ = 0.15;
  };
  // A browser with no stored theme gets a random seasonal one; these checks expect Classic unless they pick one.
  // The pin only fills an empty slot, so a theme picked during a check still sticks.
  const pinClassic = () => {
    try {
      if (!localStorage.getItem('tilewise.theme')) localStorage.setItem('tilewise.theme', 'classic');
    } catch {
      /* about:blank has no storage */
    }
  };
  browser.newContext = async (o = {}) => {
    const ctx = await newContext({ locale: 'en-US', ...o });
    await ctx.addInitScript(fastThink);
    await ctx.addInitScript(pinClassic);
    return ctx;
  };
  browser.newPage = async (o = {}) => {
    const page = await newPage({ locale: 'en-US', ...o });
    await page.addInitScript(fastThink);
    await page.addInitScript(pinClassic);
    return page;
  };
}
const results = [];
const check = (cond, msg) => {
  results.push(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
};
const TILE_RE = /\b(?:teal|coral|amber|plum)\.\d+\.\d+\b|\bJ\.\d+\b/g;

/** A player = its own browser context (separate localStorage) + page, recording every WebSocket frame it receives. */
/**
 * Lobby checkboxes show the room's config, so a click only sticks once the host has echoed it back:
 * click, then wait for the confirmed state (page.check would verify before the round trip ends).
 */
async function setLobbyBox(page, sel, on) {
  if ((await page.isChecked(sel)) !== on) await page.click(sel);
  await page.waitForFunction(([s, v]) => document.querySelector(s)?.checked === v, [sel, on], { timeout: 5000 });
}

async function player(name, viewport = { width: 1280, height: 720 }, extra = {}) {
  const ctx = await browser.newContext({ viewport, ...extra });
  const p = { name, ctx, frames: [], errors: [] };
  p.attach = (page) => {
    p.page = page;
    page.on('pageerror', (e) => p.errors.push(e.message));
    page.on('websocket', (ws) => ws.on('framereceived', (f) => p.frames.push(String(f.payload))));
  };
  p.attach(await ctx.newPage());
  return p;
}

const turnOf = (page) => page.$eval('[data-testid="game"]', (e) => Number(e.dataset.turn));
const isMyTurn = (page) => page.$eval('[data-testid="status"]', (e) => e.textContent.startsWith('Your turn')).catch(() => false);
const waitMyTurn = (page, timeout = 90000) =>
  page.waitForFunction(() => document.querySelector('[data-testid="status"]')?.textContent?.startsWith('Your turn'), null, { timeout });

/** Screen point at the centre of table cell (r, c), scrolled into view. */
const cellPoint = (page, r, c) =>
  page.evaluate(
    ([r, c]) => {
      const g = document.querySelector('[data-testid="table-grid"]');
      const board = document.querySelector('[data-testid="board"]');
      const cw = Number(g.dataset.cw);
      const ch = Number(g.dataset.ch);
      board.scrollLeft = Math.max(0, c * cw - board.clientWidth / 2);
      board.scrollTop = Math.max(0, r * ch - board.clientHeight / 2);
      const gb = g.getBoundingClientRect();
      return { x: gb.left + (c + 0.5) * cw, y: gb.top + (r + 0.6) * ch };
    },
    [r, c],
  );
async function dragToCell(page, fromSel, r, c) {
  await page.locator(fromSel).scrollIntoViewIfNeeded();
  const from = await page.locator(fromSel).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y - 10, { steps: 4 });
  const to = await cellPoint(page, r, c);
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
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

/** "r-c:tile,tile" for every set on a player's table, in reading order. */
const tableSets = (page) => page.$$eval('[data-testid="board"] [data-testid="set"]', (els) => els.map((e) => `${e.dataset.pos}:${[...e.querySelectorAll('[data-tile]')].map((t) => t.dataset.tile).join(',')}`).sort());
/** A free spot (row with nothing in it) below everything on the table. */
const freeRow = (page) => page.$$eval('[data-testid="board"] [data-testid="set"]', (els) => els.reduce((m, e) => Math.max(m, Number(e.dataset.pos.split('-')[0]) + 2), 1));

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

/** Every visible control and open popover inside the viewport, and no sideways scroll. */
const onScreen = (page) =>
  page.evaluate(() => {
    const out = [...document.querySelectorAll('button, input, select, .popover')]
      .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')
      .filter((e) => {
        const b = e.getBoundingClientRect();
        return b.left < -0.5 || b.right > innerWidth + 0.5 || b.top < -0.5 || b.bottom > innerHeight + 0.5;
      })
      .map((e) => e.dataset.testid || e.className);
    return { out, sw: document.documentElement.scrollWidth, vw: innerWidth };
  });

/** Rows of controls in the top bar (the log line under them not counted). */
const barRows = (page) =>
  page.evaluate(() => {
    const items = [...document.querySelectorAll('.topbar :is(button, label.toggle)')].filter((e) => !e.closest('.popover') && !e.matches('.log') && e.getClientRects().length);
    // Items of one row share their middle (the bar centres them); a new row starts a clear step further down.
    const mids = items.map((e) => (e.getBoundingClientRect().top + e.getBoundingClientRect().bottom) / 2).sort((a, b) => a - b);
    return mids.filter((m, i) => i === 0 || m - mids[i - 1] > 12).length;
  });

/**
 * Reaction bubbles against what they must not cover: the reconnecting banner, the hint panel, the practice bar,
 * the table, the rack, the turn controls and every top-bar control (the log ticker under a spectator's reaction and
 * the watching chip it belongs to excepted: the bubble lets clicks through to both).
 */
const bubbleClash = (page) =>
  page.evaluate(() => {
    const r = (e) => e.getBoundingClientRect();
    const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const bubbles = [...document.querySelectorAll('.bubble')].filter((e) => e.getClientRects().length);
    const guarded = ['[data-testid="net-banner"]', '.coach', '[data-testid="practice-bar"]', '[data-testid="board"]', '[data-testid="rack"]', '.turn-btns', '.draw-col', '[data-testid="watch-dock"]', '.topbar button:not(.log):not([data-testid="watch-open"])']
      .flatMap((s) => [...document.querySelectorAll(s)])
      .filter((e) => e.getClientRects().length && !e.closest('.bubble'));
    const clashes = bubbles.flatMap((b) => guarded.filter((g) => hit(r(b), r(g))).map((g) => `${b.dataset.testid}/${g.dataset.testid || g.className}`));
    return { bubbles: bubbles.length, clashes };
  });

/** A touch long-press on `sel`, as the pointer events a finger sends (held 700 ms, past the 450 ms long-press). */
const longPress = (page, sel) =>
  page.evaluate(async (sel) => {
    const e = document.querySelector(sel);
    if (!e) return false;
    const b = e.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 9, isPrimary: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, button: 0, buttons: 1 };
    e.dispatchEvent(new PointerEvent('pointerdown', at));
    await new Promise((res) => setTimeout(res, 700));
    e.dispatchEvent(new PointerEvent('pointerup', { ...at, buttons: 0 }));
    window.dispatchEvent(new PointerEvent('pointerup', { ...at, buttons: 0 }));
    return true;
  }, sel);

/** Three rack tiles that make a valid set, in table order: a run of one colour or a group of three colours (a joker may fill in), else null. */
function findSet(ids) {
  const tiles = ids.filter((t) => !t.startsWith('J')).map((t) => ({ id: t, c: t.split('.')[0], n: Number(t.split('.')[1]) }));
  const joker = ids.find((t) => t.startsWith('J'));
  for (const a of tiles) {
    const b = tiles.find((x) => x.c === a.c && x.n === a.n + 1);
    const c = b && tiles.find((x) => x.c === a.c && x.n === a.n + 2);
    if (c) return [a.id, b.id, c.id];
    const group = [a, ...tiles.filter((x) => x.n === a.n && x.c !== a.c)].filter((x, i, l) => l.findIndex((y) => y.c === x.c) === i);
    if (group.length >= 3) return group.slice(0, 3).map((x) => x.id);
    if (joker && b) return a.n + 1 === 13 ? [joker, a.id, b.id] : [a.id, b.id, joker];
  }
  return null;
}

/** Counts vibrations and sound cues in the page (installed before the app runs). */
const feelSpy = () => {
  window.__vibes = 0;
  window.__sounds = [];
  try {
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: () => ((window.__vibes += 1), true) });
  } catch {
    /* no vibrate on this browser */
  }
  window.__tilewiseSoundSpy = (cue, info) => window.__sounds.push({ cue, ...info });
};


/**
 * E2E_ONLY=hints,review,themes,reconnect,stall (or a list with main) runs only those sections; "main" is the long game below.
 * The default runs everything. Sections after "main" are functions so they can also run on their own.
 */
const ONLY = process.env.E2E_ONLY;
const want = (name) => !ONLY || ONLY.split(',').includes(name);
async function finish() {
  await browser.close();
  await stopHost(server);
  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots in ${OUT}`);
  process.exit(failed.length ? 1 : 0);
}

// ------------------------------------------------------------------ hints: 2 per player per round, counted by the server
async function hintsSection() {
  const L = 'online hints';
  const h = await player('Hana', { width: 1440, height: 900 });
  const page = h.page;
  await page.goto(BASE);
  await page.click('[data-testid="mode-friends"]');
  await page.fill('[data-testid="name"]', 'Hana');
  await page.click('[data-testid="create-room"]');
  await page.waitForSelector('[data-testid="lobby"]');
  const hcode = (await page.textContent('[data-testid="room-code-display"]')).trim();
  await page.click('[data-testid="lobby-count-2"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.startsWith('2 players'));
  await page.click('[data-testid="lobby-start"]');
  await page.waitForSelector('[data-testid="game"]');
  const left = () => page.$eval('[data-testid="hints-left"]', (e) => Number(e.dataset.left));
  check((await left()) === 2, `${L}: the Hint button shows 2 hints left at the start (${await left()})`);
  /** On Hana's turn: press Hint, wait for the hint, then draw. */
  async function useHint(n, { shot } = {}) {
    await waitMyTurn(page, 30000);
    await page.click('[data-testid="hint"]');
    await page.waitForSelector('[data-testid="hint-card"]:not([data-status="working"])', { timeout: 10000 });
    await page.waitForSelector('[data-testid="rack"] [data-guide="pick"], [data-testid="hint-text"][data-kind="draw"]', { timeout: 5000 }).catch(() => {});
    await page.waitForFunction((n) => Number(document.querySelector('[data-testid="hints-left"]')?.dataset.left) === 2 - n, n, { timeout: 10000 });
    const kind = await page.getAttribute('[data-testid="hint-text"]', 'data-kind');
    const glowing = await page.$$eval('[data-testid="rack"] [data-guide="pick"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
    const rack = await page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
    check(kind === 'draw' ? glowing.length === 0 : glowing.length > 0 && glowing.every((x) => rack.includes(x)), `${L}: hint ${n} shown (${kind}${glowing.length ? `: ${glowing.join(' ')}` : ''}), ${2 - n} left`);
    if (shot) {
      await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' });
      await page.screenshot({ path: `${OUT}${shot}` });
    }
    // Asking again on the same turn shows the same hint without using another one.
    await page.click('[data-testid="hint-close"]');
    await page.click('[data-testid="hint"]');
    await page.waitForSelector('[data-testid="hint-card"]:not([data-status="working"])');
    check((await left()) === 2 - n, `${L}: hiding and showing hint ${n} again on the same turn uses no hint (${await left()} left)`);
    const turn = await turnOf(page);
    await page.click('[data-testid="draw"]');
    await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, turn);
  }
  await useHint(1, { shot: 'online-hint-1440x900.png' });
  // A reload keeps the count (the server holds it).
  await page.reload();
  await page.waitForSelector('[data-testid="game"]');
  await page.waitForSelector('[data-testid="hints-left"]');
  check((await left()) === 1, `${L}: after a page reload the button still shows 1 hint left (${await left()})`);
  await useHint(2);
  await waitMyTurn(page, 30000);
  const disabled = await page.$eval('[data-testid="hint"]', (b) => b.disabled);
  check((await left()) === 0 && disabled, `${L}: at 0 the Hint button is disabled (left ${await left()}, disabled ${disabled})`);
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' });
  await page.screenshot({ path: `${OUT}online-hints-0-1440x900.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const lines = await page.$eval('[data-testid="hint"] span', (e) => e.getClientRects().length);
  check(lines === 1, `${L}: at 390x844 the Hint label does not wrap (${lines} line)`);
  await page.screenshot({ path: `${OUT}online-hints-0-390x844.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  // After another reload, a 3rd hint sent straight over the socket (bypassing the disabled button) is refused by the server.
  await page.reload();
  await page.waitForSelector('[data-testid="game"]');
  await waitMyTurn(page, 30000);
  check((await left()) === 0 && (await page.$eval('[data-testid="hint"]', (b) => b.disabled)), `${L}: after a reload at 0 the button is still disabled`);
  const refused = await page.evaluate(
    ({ code }) =>
      new Promise((resolve) => {
        const token = localStorage.getItem(`tilewise.seat.${code}`);
        const ws = new WebSocket(`ws://${location.host}/ws`);
        let turn = null;
        ws.onopen = () => ws.send(JSON.stringify({ t: 'join', room: code, name: 'Hana', token }));
        ws.onmessage = (ev) => {
          const m = JSON.parse(ev.data);
          if (m.t === 'room' && turn === null && m.room.game) {
            turn = m.room.game.turn;
            ws.send(JSON.stringify({ t: 'hint', turn }));
          } else if (m.t === 'error') resolve(m.code);
          else if (m.t === 'room' && m.room.hints.hint) resolve(`granted (${m.room.hints.left} left)`);
        };
        setTimeout(() => resolve('no answer'), 8000);
      }),
    { code: hcode },
  );
  check(refused === 'no-hints', `${L}: the server refuses a 3rd hint sent from the client directly (${refused})`);
  check(h.errors.length === 0, `${L}: no page errors ${h.errors.join(' | ')}`);
  await h.ctx.close();
}

// ------------------------------------------------------------------ post-game review, online: only after the round, only your own racks
async function reviewSection() {
  const L = 'online review';
  const r = await player('Rui', { width: 1440, height: 900 });
  const page = r.page;
  // Lets the check hold the line down: while __hold is set, new sockets go nowhere, so the page stays "Reconnecting".
  await r.ctx.addInitScript(() => {
    window.__TILEWISE_NET__ = { pingEvery: 1000, pongWithin: 1500, connectWithin: 1000, maxBackoff: 500, giveUpAfter: 60000 };
    const W = window.WebSocket;
    window.__socks = [];
    window.WebSocket = class extends W {
      constructor(url, ...a) {
        super(window.__hold ? 'ws://127.0.0.1:9/ws' : url, ...a);
        window.__socks.push(this);
      }
    };
  });
  await page.goto(BASE);
  await page.click('[data-testid="mode-friends"]');
  await page.fill('[data-testid="name"]', 'Rui');
  await page.click('[data-testid="create-room"]');
  await page.waitForSelector('[data-testid="lobby"]');
  await page.click('[data-testid="lobby-count-2"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.startsWith('2 players'));
  await page.click('[data-testid="lobby-start"]');
  await page.waitForSelector('[data-testid="game"]');
  const seat = await page.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat));
  await page.check('[data-testid="autopilot"]');
  await page.waitForSelector('[data-testid="results"]', { timeout: 300000 });
  const early = r.frames.filter((f) => f.startsWith('{"t":"review"'));
  check(early.length === 0 && !(await page.$('[data-testid="review-screen"]')), `${L}: nothing about the review is sent or opened before it is asked for`);
  // The line drops on the results screen: Review game is locked until the room is back.
  await page.evaluate(() => ((window.__hold = true), window.__socks.at(-1).close()));
  await page.waitForSelector('[data-testid="reconnecting"]', { timeout: 5000 });
  const reviewLocked = await page.isDisabled('[data-testid="review"]');
  await page.evaluate(() => (window.__hold = false));
  await page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 10000 });
  check(reviewLocked && !(await page.isDisabled('[data-testid="review"]')), `${L}: Review game is locked while reconnecting and works again once the room is back`);
  await page.click('[data-testid="review"]');
  await page.waitForSelector('[data-testid="review-screen"]', { timeout: 15000 });
  const frame = r.frames.find((f) => f.startsWith('{"t":"review"'));
  const review = frame ? JSON.parse(frame).review : null;
  const racks = review ? review.steps.filter((x) => x.rack) : [];
  check(!!review && racks.length > 0 && racks.every((x) => x.seat === seat), `${L}: the review carries racks only for your own turns (${racks.length} of ${review?.steps.length} steps, all seat ${seat})`);
  const total = await page.$eval('[data-testid="review-pos"]', (e) => Number(e.textContent.match(/of (\d+)/)[1]));
  check(total === review?.steps.length, `${L}: the review steps through every turn (${total})`);
  await page.click('[data-testid="review-next"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="review-screen"]').dataset.step === '1');
  // A reconnect while reading the review leaves it open where it was.
  await page.evaluate(() => window.__socks.at(-1).close());
  await page.waitForSelector('[data-testid="reconnecting"]', { timeout: 5000 });
  await page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 10000 });
  const kept = await page.$eval('[data-testid="review-screen"]', (e) => e.dataset.step).catch(() => null);
  check(kept === '1', `${L}: the review stays open on the same step through a reconnect (step ${kept})`);
  await page.click('[data-testid="review-close"]');
  await page.waitForSelector('[data-testid="results"]');
  check(true, `${L}: Next steps on and Close returns to the results`);
  check(r.errors.length === 0, `${L}: no page errors ${r.errors.join(' | ')}`);
  await r.ctx.close();
}

// ------------------------------------------------------------------ practice: a private sketch of your turn, online
async function practiceSection() {
  const L = 'online practice';
  // Quick reconnects, and a handle on the page's socket so the check can drop it like a network change.
  const net = () => {
    window.__TILEWISE_NET__ = { pingEvery: 1000, pongWithin: 1500, connectWithin: 1500, maxBackoff: 500, giveUpAfter: 60000 };
    const W = window.WebSocket;
    window.__socks = [];
    window.WebSocket = class extends W {
      constructor(...a) {
        super(...a);
        window.__socks.push(this);
      }
    };
  };
  const pia = await player('Pia', { width: 1440, height: 900 });
  const quinn = await player('Quinn', { width: 390, height: 844 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  for (const p of [pia, quinn]) await p.ctx.addInitScript(net);
  await pia.page.goto(BASE);
  await pia.page.click('[data-testid="mode-friends"]');
  await pia.page.fill('[data-testid="name"]', 'Pia');
  await pia.page.click('[data-testid="create-room"]');
  await pia.page.waitForSelector('[data-testid="lobby"]');
  const pcode = (await pia.page.textContent('[data-testid="room-code-display"]')).trim();
  await quinn.page.goto(`${BASE}/?room=${pcode}`);
  await quinn.page.fill('[data-testid="name"]', 'Quinn');
  await quinn.page.click('[data-testid="join-room"]');
  await quinn.page.waitForSelector('[data-testid="lobby"]');
  await setLobbyBox(pia.page, '[data-testid="lobby-bots"]', false);
  await pia.page.selectOption('[data-testid="lobby-timer"]', '90');
  await pia.page.click('[data-testid="lobby-count-2"]');
  await pia.page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.startsWith('2 players'));
  await pia.page.click('[data-testid="lobby-start"]');
  for (const p of [pia, quinn]) await p.page.waitForSelector('[data-testid="game"]');
  await Promise.race([waitMyTurn(pia.page, 15000), waitMyTurn(quinn.page, 15000)]);
  const mover = (await isMyTurn(pia.page)) ? pia : quinn;
  const other = mover === pia ? quinn : pia;
  const size = mover === pia ? '1440x900' : '390x844';
  const page = mover.page;
  await waitMyTurn(page, 15000);
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  const toggle = '[data-testid="practice-toggle"]';
  const press = (sel) => (mover === quinn ? page.tap(sel) : page.click(sel));
  const sketching = (pg) => pg.$eval('[data-testid="board"]', (e) => e.dataset.sketch === 'true');
  const has = (pg, where, id) => pg.$(`[data-testid="${where}"] [data-tile="${id}"]`).then((e) => !!e);
  const id = await page.getAttribute('[data-testid="rack"] [data-tile]', 'data-tile');
  const row = await freeRow(page);
  check(!!(await other.page.$(toggle)) === false && !!(await page.$(toggle)), `${L}: only ${mover.name}, whose turn it is, gets the Practice switch`);

  // Practice on: a tile goes onto the sketch; the other player sees nothing of it, over the wire or on screen.
  await press(toggle);
  const n0 = other.frames.length;
  await dragToCell(page, `[data-testid="rack"] [data-tile="${id}"]`, row, 2);
  await page.waitForTimeout(1200);
  const onSketch = await has(page, 'board', id);
  const leaked = other.frames.slice(n0).filter((f) => f.includes(id)).length;
  check((await sketching(page)) && onSketch && !(await has(other.page, 'board', id)) && leaked === 0 && !(await other.page.$('[data-testid="board"].live')), `${L}: ${mover.name}'s sketched move (${id}) never reaches ${other.name} (${leaked} frames mention it, no live rearrangement shown)`);
  check(await page.isDisabled('[data-testid="end-turn"]'), `${L}: End turn is unavailable while practising`);
  const myClock1 = await page.textContent('[data-testid="my-countdown"]').catch(() => null);
  const theirClock1 = await other.page.$eval(`[data-testid="opp-${await page.$eval('[data-testid="game"]', (e) => e.dataset.seat)}"] .timer`, (e) => e.textContent).catch(() => null);
  await page.screenshot({ path: `${OUT}online-practice-${size}.png` });
  await page.waitForTimeout(1100);
  const myClock2 = await page.textContent('[data-testid="my-countdown"]').catch(() => null);
  check(myClock1 !== null && Number(myClock2) < Number(myClock1) && theirClock1 !== null, `${L}: the turn timer keeps running and showing during practice (${myClock1} -> ${myClock2}; ${other.name} sees ${theirClock1})`);

  // Reset: the real turn again.
  await press('[data-testid="practice-reset"]');
  check((await sketching(page)) && (await has(page, 'rack', id)) && !(await has(page, 'board', id)), `${L}: Reset puts ${id} back on the rack`);

  // A reconnect in the middle of practice: back to the real (server) state, cleanly.
  await dragToCell(page, `[data-testid="rack"] [data-tile="${id}"]`, row, 2);
  await page.evaluate(() => window.__socks.at(-1).close());
  const shown = await page.waitForSelector('[data-testid="reconnecting"]', { timeout: 5000 }).then(() => true, () => false);
  await page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 15000 });
  await waitMyTurn(page, 5000);
  const [mine, theirs] = await Promise.all([tableSets(page), tableSets(other.page)]);
  check(shown && !(await sketching(page)) && (await has(page, 'rack', id)) && JSON.stringify(mine) === JSON.stringify(theirs) && (await page.getAttribute(toggle, 'aria-pressed')) === 'false', `${L}: a reconnect during practice returns ${mover.name} to the real turn (sketch gone, ${id} on the rack, same table as ${other.name})`);

  // A host restart in the middle of practice: the same, once the host is back with the saved room.
  await press(toggle);
  await dragToCell(page, `[data-testid="rack"] [data-tile="${id}"]`, row, 2);
  const sketchedBefore = await sketching(page);
  await stopHost(server);
  const down = await page.waitForSelector('[data-testid="reconnecting"]', { timeout: 10000 }).then(() => true, () => false);
  const leftWhileDown = !(await sketching(page));
  await startServer();
  await page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 20000 });
  await other.page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 20000 });
  await waitMyTurn(page, 10000);
  const [mine2, theirs2] = await Promise.all([tableSets(page), tableSets(other.page)]);
  check(sketchedBefore && down && leftWhileDown && !(await sketching(page)) && (await has(page, 'rack', id)) && JSON.stringify(mine2) === JSON.stringify(theirs2) && (await page.getAttribute(toggle, 'aria-pressed')) === 'false', `${L}: a host restart during practice: the sketch goes as soon as the line drops, and once the host is back ${mover.name} is on the real turn (${id} on the rack, same table as ${other.name})`);

  // A lone tile is not a legal turn so far: Keep this stays off and the bar says why.
  await press(toggle);
  await dragToCell(page, `[data-testid="rack"] [data-tile="${id}"]`, row, 2);
  const lone = await page.$eval('[data-testid="practice-keep"]', (e) => ({ off: e.disabled, block: e.dataset.block }));
  const why = await page.textContent('[data-testid="practice-why"]').catch(() => '');
  check(lone.off && lone.block === 'invalid-set' && why.includes('Fix the invalid set'), `${L}: with ${id} alone on the sketch Keep this is off and says why ("${why.trim()}")`);
  await press('[data-testid="practice-reset"]');

  // Keep this: a valid set from the rack (both draw until the mover holds one) becomes real and streams like any move.
  let set = null;
  for (let round = 0; round < 8 && !(set = findSet(await page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.map((x) => x.dataset.tile)))); round++) {
    await press(toggle);
    const t = await turnOf(page);
    await press('[data-testid="draw"]');
    await other.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, t, { timeout: 10000 });
    await waitMyTurn(other.page, 10000);
    await (other === quinn ? other.page.tap('[data-testid="draw"]') : other.page.click('[data-testid="draw"]'));
    await waitMyTurn(page, 10000);
    await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
    if (await page.$(`${toggle}[aria-pressed="true"]`)) await press(toggle);
    await press(toggle);
  }
  for (const [k, t] of set.entries()) await dragToCell(page, `[data-testid="rack"] [data-tile="${t}"]`, row, 2 + k);
  const canKeep = !(await page.isDisabled('[data-testid="practice-keep"]'));
  await press('[data-testid="practice-keep"]');
  const arrived = await other.page.waitForFunction((ids) => ids.every((id) => !!document.querySelector(`[data-testid="board"] [data-tile="${id}"]`)), set, { timeout: 5000 }).then(() => true, () => false);
  check(canKeep && !(await sketching(page)) && arrived, `${L}: Keep this is on for a valid set (${set.join(' ')}); after keeping it ${other.name} sees it on the table (the server got it)`);
  // Undo turn and draw: the turn passes as usual.
  const turn = await turnOf(page);
  await press('[data-testid="undo"]');
  await other.page.waitForFunction((id) => !document.querySelector(`[data-testid="board"] [data-tile="${id}"]`), set[0], { timeout: 5000 }).catch(() => {});
  await press('[data-testid="draw"]');
  await other.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, turn, { timeout: 10000 });
  check(!(await has(other.page, 'board', set[0])), `${L}: Undo turn and Draw still work after keeping a sketch; the turn passes`);
  check(pia.errors.length === 0 && quinn.errors.length === 0, `${L}: no page errors ${[...pia.errors, ...quinn.errors].join(' | ')}`);
  await pia.ctx.close();
  await quinn.ctx.close();
}

// ------------------------------------------------------------------ spectators and reactions: two players and a spectator
/**
 * Its own host (bots fill one seat, so a seat frees up between rounds). The spectator reaches it through a small
 * TCP proxy that can cut the line, like the reconnect checks. Runs alone with E2E_ONLY=spectate.
 */
async function spectateSection() {
  const L = 'spectate';
  const PORT5 = PORT + 5;
  const B5 = `http://localhost:${PORT5}`;
  const host5 = spawn(process.execPath, ['server/main.ts'], {
    env: { ...process.env, PORT: String(PORT5), TILEWISE_BOT_DELAY_MS: '200', TILEWISE_DATA_DIR: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  host5.stderr.on('data', (d) => process.stderr.write(d));
  process.on('exit', () => host5.kill());
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('spectate host did not start')), 15000);
    let log = '';
    host5.stdout.on('data', (d) => ((log += d), log.includes('Ctrl+C stops') && (clearTimeout(t), resolve())));
  });
  // The spectator's line: cut() closes the host's side and leaves the browser's side silent; heal() restores it.
  const pairs = new Set();
  let cutting = false;
  const proxy = createNetServer((down) => {
    if (cutting) return void pairs.add({ down, up: null });
    const up = connectNet(PORT5, '127.0.0.1');
    const pair = { down, up };
    pairs.add(pair);
    down.on('data', (d) => !cutting && up.write(d));
    up.on('data', (d) => !cutting && down.write(d));
    const end = () => (pairs.delete(pair), down.destroy(), up.destroy());
    down.on('error', end).on('close', () => !cutting && end());
    up.on('error', () => {}).on('close', () => !cutting && end());
  });
  await new Promise((r) => proxy.listen(PORT5 + 1, '127.0.0.1', r));
  const line = {
    base: `http://localhost:${PORT5 + 1}`,
    cut() {
      cutting = true;
      for (const p of pairs) p.up?.destroy();
    },
    heal() {
      cutting = false;
      for (const p of pairs) p.down.destroy();
      pairs.clear();
    },
  };
  const quickNet = () => {
    window.__TILEWISE_NET__ = { pingEvery: 1000, pongWithin: 1500, connectWithin: 2000, maxBackoff: 1000, giveUpAfter: 20000 };
    const W = window.WebSocket;
    window.__socks = [];
    window.WebSocket = class extends W {
      constructor(...a) {
        super(...a);
        window.__socks.push(this);
      }
    };
  };
  const shot = (p, what) => p.page.screenshot({ path: `${OUT}online-${what}-${p.page.viewportSize().width}x${p.page.viewportSize().height}.png` });
  /** Screenshots of one state at the three checked widths (the page is resized and put back). */
  const shots = async (p, what, sizes = [[1440, 900], [390, 844], [320, 700]]) => {
    const was = p.page.viewportSize();
    for (const [width, height] of sizes) {
      await p.page.setViewportSize({ width, height });
      await p.page.waitForTimeout(150);
      await shot(p, what);
    }
    await p.page.setViewportSize(was);
  };
  const rect = (page, sel) => page.$eval(sel, (e) => e.getBoundingClientRect().toJSON()).catch(() => null);
  const overlaps = (a, b) => !!a && !!b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  /** No reaction bubble over the table, the rack or the turn controls; every control of the bar on screen. */
  const clearOfPlay = (page) =>
    page.evaluate(() => {
      const r = (e) => e.getBoundingClientRect();
      const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const bubbles = [...document.querySelectorAll('.bubble')].map(r);
      const play = ['[data-testid="board"]', '[data-testid="rack"]', '.turn-btns', '.draw-col', '[data-testid="watch-dock"]'].flatMap((s) => [...document.querySelectorAll(s)]).filter((e) => e.offsetParent).map(r);
      const off = [...document.querySelectorAll('.topbar button, [data-testid="watch-dock"] button')].filter((b) => b.offsetParent && (r(b).right > innerWidth + 0.5 || r(b).left < -0.5)).length;
      return { bubbles: bubbles.length, covered: bubbles.some((b) => play.some((p) => hit(b, p))), off, scroll: document.documentElement.scrollWidth > innerWidth };
    });

  const pia = await player('Pia', { width: 1440, height: 900 });
  const quinn = await player('Quinn', { width: 390, height: 844 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const sam = await player('Sam', { width: 320, height: 700 });
  await sam.ctx.addInitScript(quickNet);
  await pia.page.goto(B5);
  await pia.page.click('[data-testid="mode-friends"]');
  await pia.page.fill('[data-testid="name"]', 'Pia');
  await pia.page.click('[data-testid="create-room"]');
  await pia.page.waitForSelector('[data-testid="lobby"]');
  const code5 = (await pia.page.textContent('[data-testid="room-code-display"]')).trim();
  await quinn.page.goto(`${B5}/?room=${code5}`);
  await quinn.page.fill('[data-testid="name"]', 'Quinn');
  await quinn.page.click('[data-testid="join-room"]');
  await quinn.page.waitForSelector('[data-testid="lobby"]');
  await pia.page.click('[data-testid="lobby-count-3"]');
  await pia.page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.startsWith('3 players'));
  check(await pia.page.isChecked('[data-testid="lobby-spectators"]') && (await pia.page.isChecked('[data-testid="lobby-emotes"]')), `${L}: watching and reactions are on by default in the lobby`);

  // --- The invite link offers "Just watch"; the spectator waits in the lobby without a seat or a PIN.
  await sam.page.goto(`${line.base}/?room=${code5}`);
  await sam.page.fill('[data-testid="name"]', 'Sam');
  await shots(sam, 'spectate-friends-watch');
  await sam.page.click('[data-testid="watch-room"]');
  await sam.page.waitForSelector('[data-testid="lobby-watching"]');
  const samPin = await sam.page.$('[data-testid="my-pin"]');
  const samBoxes = await sam.page.$$eval('[data-testid="lobby"] input[type="checkbox"]', (e) => e.every((x) => x.disabled));
  await pia.page.waitForSelector('[data-testid="lobby-watchers"] [data-testid^="watcher-"]');
  const listed = await pia.page.textContent('[data-testid="lobby-watchers"]');
  check(!samPin && samBoxes && listed.includes('Sam') && listed.includes('1 watching'), `${L}: Sam watches the lobby (no seat PIN, settings locked); Pia's lobby lists "${listed.trim()}"`);
  await shots(sam, 'spectate-lobby-sam');
  await shots(pia, 'spectate-lobby-host', [[1440, 900], [390, 844], [320, 700]]);

  // --- The game starts: Sam sees the whole table live, every player's tile count, and no rack.
  await pia.page.click('[data-testid="lobby-start"]');
  for (const p of [pia, quinn, sam]) await p.page.waitForSelector('[data-testid="game"]', { timeout: 10000 });
  const samSeat = await sam.page.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat));
  const cards = await sam.page.$$eval('[data-testid^="opp-"]', (e) => e.length);
  const samRack = await sam.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length);
  const turnBtns = await sam.page.$('[data-testid="end-turn"]');
  check(samSeat === -1 && cards === 3 && samRack === 0 && !turnBtns && (await sam.page.isVisible('[data-testid="watch-dock"]')), `${L}: Sam's table: all ${cards} players as cards, no rack, no turn buttons, a "You are watching" bar`);
  const chip = await pia.page.waitForSelector('[data-testid="watching"][data-count="1"]', { timeout: 5000 }).then(() => true, () => false);
  const chipQ = await quinn.page.waitForSelector('[data-testid="watching"][data-count="1"]', { timeout: 5000 }).then(() => true, () => false);
  check(chip && chipQ && (await pia.page.textContent('[data-testid="watch-open"]')).includes('1 watching'), `${L}: Pia and Quinn see "1 watching" in the top bar`);
  for (const p of [pia, quinn]) await p.page.check('[data-testid="autopilot"]');
  const t0 = await turnOf(sam.page);
  await sam.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) >= t + 4, t0, { timeout: 60000 });
  for (const p of [pia, quinn]) await p.page.uncheck('[data-testid="autopilot"]');
  // Let the table settle on a human's turn (autoplay off), then compare.
  const waitHuman = async () => {
    for (let i = 0; i < 200; i++) {
      if ((await isMyTurn(pia.page)) || (await isMyTurn(quinn.page))) return;
      await pia.page.waitForTimeout(100);
    }
  };
  await waitHuman();
  await sam.page.waitForTimeout(500);
  const [tPia, tSam] = await Promise.all([tableSets(pia.page), tableSets(sam.page)]);
  const counts = (p) => p.page.$$eval('[data-testid^="opp-"] .count, [data-testid="me-card"] .count', (e) => e.map((x) => Number(x.textContent.trim())).sort().join());
  const [cPia, cSam] = await Promise.all([counts(pia), counts(sam)]);
  const logSam = await sam.page.$$eval('[data-testid="log-strip"] span', (e) => e.length);
  check(JSON.stringify(tPia) === JSON.stringify(tSam) && cPia === cSam && logSam > 0 && (await turnOf(sam.page)) >= t0 + 4, `${L}: watching live: Sam's table, tile counts (${cSam}) and log match the players' as turns go by`);
  await shots(sam, 'spectate-table-sam');
  await shots(pia, 'spectate-table-host', [[1440, 900]]);

  // --- Nothing private reaches the spectator: no rack key, no pool/seed, no tile from a rack.
  {
    const racks = new Set([...(await pia.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.map((x) => x.dataset.tile))), ...(await quinn.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.map((x) => x.dataset.tile)))]);
    let bad = 0;
    let leaked = 0;
    let myRack = 0;
    for (const f of sam.frames) {
      const m = JSON.parse(f);
      if (m.t === 'joined') continue; // Sam's own spectator token (seat -1, empty PIN)
      if (/"(pool|seed|rng|botKey|working|rack|pin)"\s*:/.test(f)) bad++;
      if (m.t === 'room' && m.room.game?.myRack?.length) myRack++;
      for (const id of f.match(TILE_RE) ?? []) if (racks.has(id)) leaked++;
    }
    check(racks.size >= 6 && bad === 0 && leaked === 0 && myRack === 0 && sam.frames.length > 5, `${L}: ${sam.frames.length} frames to Sam: no rack, pool, seed or PIN field and none of the ${racks.size} tiles on Pia's and Quinn's racks (${bad} fields, ${leaked} tiles, ${myRack} racks)`);
  }

  // --- A move sent by hand on the spectator's own socket is refused; the game does not change.
  {
    const before = await turnOf(pia.page);
    const tableBefore = await tableSets(pia.page);
    const refused = await sam.page.evaluate(
      ([turn]) =>
        new Promise((resolve) => {
          const ws = window.__socks.filter((s) => s.readyState === 1).at(-1);
          const codes = [];
          const on = (ev) => {
            const m = JSON.parse(ev.data);
            if (m.t === 'error') codes.push(m.code);
            if (codes.length === 4) ws.removeEventListener('message', on), resolve(codes);
          };
          ws.addEventListener('message', on);
          ws.send(JSON.stringify({ t: 'draw', turn }));
          ws.send(JSON.stringify({ t: 'endTurn', turn, working: { table: [], rack: [], pos: [] } }));
          ws.send(JSON.stringify({ t: 'hint', turn }));
          ws.send(JSON.stringify({ t: 'config', config: { spectators: false } }));
          setTimeout(() => resolve(codes), 4000);
        }),
      [before],
    );
    await pia.page.waitForTimeout(400);
    const toast = await sam.page.textContent('[data-testid="toast"]').catch(() => '');
    check(refused.join() === 'watching,watching,watching,watching' && (await turnOf(pia.page)) === before && JSON.stringify(await tableSets(pia.page)) === JSON.stringify(tableBefore), `${L}: draw, end turn, hint and settings sent on Sam's raw socket are refused (${refused.join(', ')}); the turn and table are unchanged`);
    check(toast.includes('Spectators can only watch'), `${L}: and Sam is told so ("${toast}")`);
  }

  // --- Reactions: keyboard and pointer; icons with labels; on the sender's card or the watching indicator.
  {
    await quinn.page.click('[data-testid="react"]');
    await quinn.page.waitForSelector('[data-testid="react-panel"]');
    const items = await quinn.page.$$eval('[data-testid="react-panel"] button', (e) => e.map((b) => ({ id: b.dataset.testid, label: b.textContent.trim(), icon: !!b.querySelector('svg.icon') })));
    check(items.length === 7 && items.every((i) => i.icon && i.label && !/\p{Extended_Pictographic}/u.test(i.label)), `${L}: the picker offers 7 reactions, each an SVG icon with a text label (${items.map((i) => i.label).join(' / ')})`);
    await shots(quinn, 'spectate-picker-quinn', [[390, 844], [320, 700]]);
    await quinn.page.click('[data-testid="react-nice"]');
    const quinnSeat = await quinn.page.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat));
    const seen = await Promise.all([pia, sam].map((p) => p.page.waitForFunction((s) => document.querySelector(`[data-testid="bubble-${s}"]`)?.textContent === 'Nice move!', quinnSeat, { timeout: 5000 }).then(() => true, () => false)));
    const icon = await sam.page.$(`[data-testid="bubble-${quinnSeat}"] svg.icon`);
    check(seen.every(Boolean) && !!icon, `${L}: Quinn's "Nice move!" shows with its icon on Quinn's card for Pia and for Sam`);
    await sam.page.waitForTimeout(350); // past the pop-in
    await shots(sam, 'spectate-bubble-sam', [[320, 700]]);
    await shot(pia, 'spectate-bubble-host');
    // Keyboard: open the picker, move with the arrows, pick with Enter.
    await sam.page.focus('[data-testid="react"]');
    await sam.page.keyboard.press('Enter');
    await sam.page.waitForSelector('[data-testid="react-panel"]');
    const firstFocus = await sam.page.evaluate(() => document.activeElement?.dataset.testid);
    await sam.page.keyboard.press('ArrowRight');
    const moved = await sam.page.evaluate(() => document.activeElement?.dataset.testid);
    await shots(sam, 'spectate-picker-sam');
    await sam.page.keyboard.press('Enter');
    const back = await sam.page.evaluate(() => document.activeElement?.dataset.testid);
    check(firstFocus === 'react-nice' && moved === 'react-wow' && back === 'react', `${L}: keyboard: the picker opens on the first reaction, arrows move (${firstFocus} -> ${moved}), Enter sends and focus returns to the button (${back})`);
    const seenBy = await Promise.all([pia, quinn, sam].map((p) => p.page.waitForFunction(() => document.querySelector('[data-testid="watch-bubble"]')?.textContent, null, { timeout: 5000 }).then((h) => h.jsonValue(), () => null)));
    // Placement, measured while the bubble is up at each page's width (1440, 390, 320): never over the table,
    // the rack or the turn controls, and the top bar stays on screen.
    const layouts = await Promise.all([pia, quinn, sam].map(async (p) => ({ w: p.page.viewportSize().width, ...(await clearOfPlay(p.page)) })));
    await pia.page.waitForTimeout(350); // past the pop-in
    await Promise.all([pia, quinn, sam].map((p) => shot(p, 'spectate-watch-bubble')));
    check(seenBy.every((x) => x === 'Sam: Wow!'), `${L}: Sam's reaction shows on the watching indicator for everyone ("${seenBy.join('", "')}")`);
    check(layouts.every((l) => l.bubbles >= 1 && !l.covered && l.off === 0 && !l.scroll), `${L}: reaction bubbles stay clear of the table, rack and turn controls; the top bar fits (${layouts.map((l) => `${l.w}px: ${l.bubbles} bubble(s)${l.covered ? ' COVERED' : ''}${l.off ? ` ${l.off} off-screen` : ''}`).join(', ')})`);
    // Rate limit: a short burst passes, then the server says to slow down.
    for (let i = 0; i < 4; i++) {
      await sam.page.click('[data-testid="react"]');
      await sam.page.click('[data-testid="react-thanks"]');
    }
    const slow = await sam.page.waitForFunction(() => document.querySelector('[data-testid="toast"]')?.textContent.includes('Slow down'), null, { timeout: 5000 }).then(() => true, () => false);
    const errs = sam.frames.map((f) => JSON.parse(f)).filter((m) => m.t === 'error' && m.code === 'rate-react').length;
    check(slow && errs >= 1, `${L}: a quick burst of reactions ends in "Slow down a little." from the server (${errs} refused)`);
    // Mute: Pia hides reactions (remembered in this browser); Sam still sees Quinn's.
    await pia.page.click('[data-testid="menu"]');
    await pia.page.check('[data-testid="mute-reactions"]');
    await pia.page.keyboard.press('Escape');
    await quinn.page.click('[data-testid="react"]');
    await quinn.page.click('[data-testid="react-gg"]');
    const samSees = await sam.page.waitForFunction((s) => document.querySelector(`[data-testid="bubble-${s}"]`)?.textContent === 'Good game!', quinnSeat, { timeout: 5000 }).then(() => true, () => false);
    await pia.page.waitForTimeout(300);
    const piaSees = await pia.page.$('.bubble');
    const stored = await pia.page.evaluate(() => localStorage.getItem('tilewise.muteReactions'));
    check(samSees && !piaSees && stored === '1', `${L}: Pia mutes reactions (saved in her browser): Quinn's "Good game!" reaches Sam, Pia sees nothing`);
    await pia.page.click('[data-testid="menu"]');
    await pia.page.uncheck('[data-testid="mute-reactions"]');
    await pia.page.keyboard.press('Escape');
    // Korean: the picker and the spectator bar.
    await sam.page.click('[data-testid="menu"]');
    await sam.page.click('[data-testid="lang-ko"]');
    await sam.page.keyboard.press('Escape');
    await sam.page.click('[data-testid="react"]');
    const koLabel = await sam.page.textContent('[data-testid="react-thanks"]');
    const koDock = await sam.page.textContent('[data-testid="watch-dock"]');
    // A toast still up from before the switch (the "slow down" refusal) follows the language too.
    const koToast = await sam.page.textContent('[data-testid="toast"]').catch(() => null);
    check(koToast === null || (!/Slow down/.test(koToast) && /천천히/.test(koToast)), `${L}: a server refusal still on screen switches to Korean with the page ("${koToast}")`);
    await shots(sam, 'spectate-ko-sam');
    await sam.page.keyboard.press('Escape');
    check(koLabel.includes('고마워요') && /구경/.test(koDock), `${L}: in Korean the reactions and the spectator bar are translated ("${koLabel.trim()}", "${koDock.trim()}")`);
    await sam.page.click('[data-testid="menu"]');
    await sam.page.click('[data-testid="lang-en"]');
    await sam.page.keyboard.press('Escape');
  }

  // --- The spectator's line drops: "Reconnecting", then back as a spectator by itself.
  {
    line.cut();
    const lost = await sam.page.waitForSelector('[data-testid="reconnecting"]', { timeout: 10000 }).then(() => true, () => false);
    const gone = await pia.page.waitForSelector('[data-testid="watching"]', { state: 'detached', timeout: 10000 }).then(() => true, () => false);
    await shots(sam, 'spectate-reconnecting-sam', [[320, 700]]);
    line.heal();
    const back = await sam.page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 15000 }).then(() => true, () => false);
    const again = await pia.page.waitForSelector('[data-testid="watching"][data-count="1"]', { timeout: 10000 }).then(() => true, () => false);
    const seatAfter = await sam.page.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat)).catch(() => null);
    check(lost && gone && back && again && seatAfter === -1 && (await sam.page.isVisible('[data-testid="watch-dock"]')), `${L}: Sam's line is cut: "Reconnecting", the count drops for Pia; healed, Sam is back as a spectator and counted again`);
  }

  // --- Between rounds the computer seat is free: Sam takes it from the results, and plays the next round.
  {
    for (const p of [pia, quinn]) await p.page.check('[data-testid="autopilot"]');
    await sam.page.waitForSelector('[data-testid="results"]', { timeout: 300000 });
    const sit = await sam.page.waitForSelector('[data-testid="results-sit"]', { timeout: 5000 }).then(() => true, () => false);
    const noReady = !(await sam.page.$('[data-testid="ready"]')) && !(await sam.page.$('[data-testid="again"]')) && !(await sam.page.$('[data-testid="review"]'));
    await shots(sam, 'spectate-results-sam');
    check(sit && noReady, `${L}: Sam sees the results with "Take a free seat" (no ready, deal or review buttons)`);
    await sam.page.click('[data-testid="results-sit"]');
    await sam.page.waitForFunction(() => Number(document.querySelector('[data-testid="game"]')?.dataset.seat) === 2, null, { timeout: 5000 });
    const gone = await pia.page.waitForSelector('[data-testid="watching"]', { state: 'detached', timeout: 5000 }).then(() => true, () => false);
    await pia.page.click('[data-testid="again"]');
    await sam.page.waitForFunction(() => document.querySelector('[data-testid="game"]')?.dataset.phase === 'playing', null, { timeout: 15000 });
    const rack = await sam.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length);
    const named = await pia.page.waitForFunction(() => document.querySelector('[data-testid="opp-2"]')?.textContent.includes('Sam') && document.querySelector('[data-testid="opp-2"]').textContent, null, { timeout: 5000 }).then((h) => h.jsonValue(), () => '');
    const seated = await sam.page.evaluate(() => document.querySelector('[data-testid="watch-dock"]') === null);
    check(gone && rack >= 13 && named.includes('Sam') && seated, `${L}: Sam takes seat 2 between rounds: round 2 deals Sam ${rack} tiles and Pia sees Sam in that seat (${gone}, ${rack}, "${named}", ${seated})`);
    await shot(sam, 'spectate-seated-sam');
  }

  // --- A late arrival is offered a choice (watch, or a seat PIN); then the host turns reactions and watching off.
  {
    const tom = await player('Tom', { width: 390, height: 844 });
    await tom.page.goto(`${B5}/?room=${code5}`);
    await tom.page.fill('[data-testid="name"]', 'Tom');
    await tom.page.click('[data-testid="join-room"]');
    await tom.page.waitForSelector('[data-testid="watch-instead"]', { timeout: 5000 });
    const both = (await tom.page.isVisible('[data-testid="pin-retry"]')) && (await tom.page.textContent('h1')).includes('started');
    await shots(tom, 'spectate-choice-tom');
    await tom.page.click('[data-testid="watch-instead"]');
    await tom.page.waitForSelector('[data-testid="watch-dock"]', { timeout: 10000 });
    check(both, `${L}: a late arrival sees "This game has started" with Watch the game and Enter my seat PIN; Watch takes Tom to the table`);
    // Korean choice screen.
    const kim = await player('Kim', { width: 320, height: 700 }, { locale: 'ko-KR' });
    await kim.page.goto(`${B5}/?room=${code5}`);
    await kim.page.fill('[data-testid="name"]', '김');
    await kim.page.click('[data-testid="join-room"]');
    await kim.page.waitForSelector('[data-testid="watch-instead"]', { timeout: 5000 });
    const koChoice = await kim.page.textContent('[data-testid="watch-instead"]');
    await shot(kim, 'spectate-choice-ko');
    check(/구경/.test(koChoice), `${L}: the choice reads in Korean too ("${koChoice.trim()}")`);
    await kim.ctx.close();
    // Reactions off: the smiley is disabled for players and the spectator.
    await pia.page.click('[data-testid="menu"]');
    await shots(pia, 'spectate-host-menu', [[1440, 900], [390, 844], [320, 700]]);
    await setLobbyBox(pia.page, '[data-testid="host-emotes"]', false);
    await pia.page.keyboard.press('Escape');
    const off = await Promise.all([sam, tom].map((p) => p.page.waitForSelector('[data-testid="react"]:disabled', { timeout: 5000 }).then(() => true, () => false)));
    check(off.every(Boolean), `${L}: the host turns reactions off: the reaction button is disabled for Sam and for spectator Tom`);
    await shot(tom, 'spectate-emotes-off-tom');
    // Watching off: Tom is sent away and told why; the indicator goes.
    await pia.page.click('[data-testid="menu"]');
    await setLobbyBox(pia.page, '[data-testid="host-spectators"]', false);
    await pia.page.keyboard.press('Escape');
    const told = await tom.page.waitForSelector('[data-testid="fatal"]', { timeout: 5000 }).then((e) => e.textContent(), () => '');
    const chipGone = await pia.page.waitForSelector('[data-testid="watching"]', { state: 'detached', timeout: 5000 }).then(() => true, () => false);
    check(told.includes('turned watching off') && chipGone, `${L}: the host turns watching off: Tom is told "${told}" and the indicator goes`);
    await shot(tom, 'spectate-watch-off-tom');
    check(tom.errors.length === 0, `${L}: no page errors for Tom ${tom.errors.join(' | ')}`);
    await tom.ctx.close();
  }
  check([pia, quinn, sam].every((p) => p.errors.length === 0), `${L}: no page errors ${[pia, quinn, sam].flatMap((p) => p.errors).join(' | ')}`);
  for (const p of [pia, quinn, sam]) await p.ctx.close();
  proxy.close();
  await stopHost(host5);
}

if (!want('main')) {
  if (want('keys')) await keysSection();
  if (want('hints')) await hintsSection();
  if (want('review')) await reviewSection();
  if (want('themes')) await themesSection();
  if (want('practice')) await practiceSection();
  if (want('reconnect')) await reconnectChecks();
  if (want('spectate')) await spectateSection();
  if (want('stall')) await stallSection();
  await finish();
}

// ------------------------------------------------------------------ server banner
check(/Same Wi-Fi:\s+http:\/\/\d+\.\d+\.\d+\.\d+:(\d+)/.test(printed) || printed.includes('no network address'), `server prints a LAN URL (${(printed.match(/Same Wi-Fi:\s+(\S+)/) ?? [])[1]})`);

// ------------------------------------------------------------------ lobby
const ana = await player('Ana');
let ben = await player('Ben');
const cy = await player('Cy', { width: 390, height: 844 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

await ana.page.goto(BASE);
await ana.page.click('[data-testid="mode-friends"]');
await ana.page.fill('[data-testid="name"]', 'Ana');
await ana.page.click('[data-testid="create-room"]');
await ana.page.waitForSelector('[data-testid="lobby"]');
const code = (await ana.page.textContent('[data-testid="room-code-display"]')).trim();
const link = await ana.page.inputValue('[data-testid="room-link"]');
check(/^[A-Z2-9]{5}$/.test(code), `room created with code ${code}`);
check(link === `${BASE}/?room=${code}`, `share link is ${link}`);
check(new URL(ana.page.url()).searchParams.get('room') === code, 'host URL now carries ?room=CODE (refresh rejoins)');
{
  const lanIp = (printed.match(/Same Wi-Fi:\s+(http:\/\/[\d.]+:\d+)/) ?? [])[1];
  const shown = await ana.page.waitForSelector('[data-testid="lan-link"]', { timeout: 3000 }).then((e) => e.textContent(), () => null);
  check(!lanIp || shown?.includes(`${lanIp}/?room=${code}`), `lobby opened on localhost also shows the Wi-Fi link (${shown})`);
}

// Ben follows the link; Cy types the code on a phone.
await ben.page.goto(link);
await ben.page.waitForSelector('[data-testid="friends"]');
{
  const prefilled = await ben.page.inputValue('[data-testid="room-code"]');
  const notice = await ben.page.textContent('[data-testid="invite"]');
  check(prefilled === code && notice.includes(`You were invited to room ${code}`), `invite link skips home: join screen with code ${prefilled} filled in and the invite notice`);
}
await ben.page.fill('[data-testid="name"]', 'Ben');
await ben.page.click('[data-testid="join-room"]');
await cy.page.goto(BASE);
await cy.page.click('[data-testid="mode-friends"]');
await cy.page.fill('[data-testid="name"]', 'Cy');
await cy.page.fill('[data-testid="room-code"]', code.toLowerCase());
await cy.page.click('[data-testid="join-room"]');
await cy.page.waitForSelector('[data-testid="lobby"]');

await ana.page.click('[data-testid="lobby-count-6"]');
await ana.page.waitForFunction(() => document.querySelectorAll('[data-testid="seats"] li').length === 6 && document.body.textContent.includes('Cy'));
await ben.page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.startsWith('6 players, 160 tiles'));
const seatNames = await ana.page.$$eval('[data-testid="seats"] li .seat-name', (els) => els.map((e) => e.textContent));
check(seatNames.slice(0, 3).join() === 'Ana,Ben,Cy', `lobby seats: ${seatNames.join(', ')}`);
check((await ben.page.$('[data-testid="lobby-wait"]')) !== null && (await ben.page.$('[data-testid="lobby-start"]')) === null, 'only the host gets the Start button');
check(await ben.page.isDisabled('[data-testid="lobby-timer"]'), 'guests see the settings read-only');
// Every player gets a short seat PIN in the lobby (to rejoin from another device).
{
  const pins = await Promise.all([ana, ben, cy].map((p) => p.page.textContent('[data-testid="my-pin"]').then((x) => x.trim())));
  check(pins.every((x) => /^\d{4}$/.test(x)), `each player sees their own 4-digit rejoin PIN in the lobby (${pins.join(', ')})`);
  await ben.page.screenshot({ path: `${OUT}online-lobby-pin-ben-1280x720.png` });
}
await ana.page.screenshot({ path: `${OUT}online-lobby-host-1280x720.png` });
await cy.page.screenshot({ path: `${OUT}online-lobby-guest-390x844.png` });

// ------------------------------------------------------------------ start
await ana.page.click('[data-testid="lobby-start"]');
for (const p of [ana, ben, cy]) await p.page.waitForSelector('[data-testid="game"]');
for (const p of [ana, ben, cy]) {
  const rack = await p.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length);
  const opps = await p.page.$$eval('[data-testid^="opp-"]', (e) => e.length);
  const rows = await p.page.$$eval('[data-testid="rack"] [data-slot]', (els) => new Set(els.map((e) => e.dataset.slot.split('-')[0])).size);
  check(rack === 14 && opps === 5 && rows === 2, `${p.name}: own 14-tile rack in a two-row tray and 5 opponent cards`);
}
const pool = await ana.page.$eval('[data-testid="pool"]', (e) => parseInt(e.textContent.trim(), 10));
check(pool <= 160 - 84 && pool >= 160 - 84 - 6, `6 players use the 160-tile set (pool ${pool})`);
const seats = await Promise.all([ana, ben, cy].map((p) => p.page.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat))));
check(new Set(seats).size === 3, `each browser sits in its own seat (${seats.join(', ')})`);

// ------------------------------------------------------------------ live rearrangement
// Whoever of the three humans gets a turn first stages a tile; the other two must see it on their tables before End turn.
/** Tiles a player put on the table and took back: everyone saw them legitimately. */
const shownOnTable = new Set();
async function firstHumanTurn() {
  const ps = [ana, ben, cy];
  for (let i = 0; i < 400; i++) {
    for (const p of ps) if (await isMyTurn(p.page)) return p;
    await ana.page.waitForTimeout(100);
  }
  throw new Error('no human turn');
}
{
  const mover = await firstHumanTurn();
  const watchers = [ana, ben, cy].filter((p) => p !== mover);
  const [id, id2] = await mover.page.$$eval('[data-testid="rack"] [data-tile]', (els) => els.slice(0, 2).map((e) => e.dataset.tile));
  shownOnTable.add(id);
  shownOnTable.add(id2);
  const row = await freeRow(mover.page);
  // Tap-to-move one tile onto a cell, drag another to a different spot: two separate one-tile sets at chosen positions.
  await mover.page.click(`[data-testid="rack"] [data-tile="${id}"]`);
  const tap = await cellPoint(mover.page, row, 2);
  await mover.page.mouse.click(tap.x, tap.y);
  await dragToCell(mover.page, `[data-testid="rack"] [data-tile="${id2}"]`, row + 1, 6);
  const mine = await tableSets(mover.page);
  check(mine.includes(`${row}-2:${id}`) && mine.includes(`${row + 1}-6:${id2}`), `${mover.name} placed ${id} at ${row}-2 and ${id2} at ${row + 1}-6`);
  for (const w of watchers) {
    const seen = await w.page
      .waitForFunction(([a, b]) => !!document.querySelector(`[data-testid="board"] [data-pos="${a}"] [data-tile]`) && !!document.querySelector(`[data-testid="board"] [data-pos="${b}"]`) && !!document.querySelector('.live-tag'), [`${row}-2`, `${row + 1}-6`], { timeout: 5000 })
      .then(() => true, () => false);
    const same = JSON.stringify(await tableSets(w.page)) === JSON.stringify(mine);
    check(seen && same, `${w.name} sees ${mover.name}'s tiles live at the same table positions before End turn`);
  }
  // Moving a whole set by its grip is streamed too.
  const idx = await mover.page.$$eval('[data-testid="board"] [data-testid="set"]', (els, p) => els.findIndex((e) => e.dataset.pos === p), `${row + 1}-6`);
  await dragSet(mover.page, idx, row + 2, 1);
  for (const w of watchers) {
    const moved = await w.page
      .waitForFunction((p) => !!document.querySelector(`[data-testid="board"] [data-pos="${p}"]`), `${row + 2}-1`, { timeout: 5000 })
      .then(() => true, () => false);
    check(moved, `${w.name} sees the set move to ${row + 2}-1 live`);
  }
  await w0screens(mover, watchers[0]);
  await mover.page.click('[data-testid="undo"]');
  for (const w of watchers) {
    const gone = await w.page
      .waitForFunction((t) => !document.querySelector(`[data-testid="board"] [data-tile="${t}"]`), id, { timeout: 5000 })
      .then(() => true, () => false);
    check(gone, `${w.name} sees the undo too`);
  }
  // Out-of-turn: the watchers' buttons are disabled.
  check(await watchers[0].page.isDisabled('[data-testid="draw"]'), `${watchers[0].name}: Draw disabled when it is not their turn`);
  await mover.page.click('[data-testid="draw"]');
}
async function w0screens(mover, watcher) {
  await mover.page.screenshot({ path: `${OUT}online-live-mover-${mover.name.toLowerCase()}.png` });
  await watcher.page.screenshot({ path: `${OUT}online-live-watcher-${watcher.name.toLowerCase()}.png` });
}

// ------------------------------------------------------------------ autoplay to mid-game
for (const p of [ana, ben, cy]) await p.page.check('[data-testid="autopilot"]');
await ana.page.waitForFunction(() => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) >= 6, null, { timeout: 180000 });

// ------------------------------------------------------------------ reconnect: Cy's phone drops and comes back via the same link
{
  const cySeat = seats[2];
  // Cy arranges the rack by hand first: park a tile in an empty slot of the other row.
  await cy.page.uncheck('[data-testid="autopilot"]');
  const slots = () =>
    cy.page.$$eval('[data-testid="rack"] [data-slot]', (els) => els.map((e) => `${e.dataset.slot}=${e.querySelector('[data-tile]')?.dataset.tile ?? ''}`).join(' '));
  const firstTile = await cy.page.$eval('[data-testid="rack"] [data-slot] [data-tile]', (e) => ({ id: e.dataset.tile, r: e.closest('[data-slot]').dataset.slot.split('-')[0] }));
  const otherRow = firstTile.r === '0' ? 1 : 0;
  const target = await cy.page.$$eval(`[data-testid="rack"] [data-slot^="${otherRow}-"]`, (els) => els.find((e) => !e.querySelector('[data-tile]')).dataset.slot);
  const from = await cy.page.locator(`[data-tile="${firstTile.id}"]`).boundingBox();
  const to = await cy.page.locator(`[data-slot="${target}"]`).boundingBox();
  await cy.page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await cy.page.mouse.down();
  await cy.page.mouse.move(from.x + 20, from.y - 10, { steps: 4 });
  await cy.page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await cy.page.mouse.up();
  const placed = await cy.page.$eval(`[data-tile="${firstTile.id}"]`, (e) => e.closest('[data-slot]').dataset.slot);
  check(placed === target, `Cy moved ${firstTile.id} to empty slot ${target} in the other row`);
  const arranged = await slots();
  // Ana and Ben pause their autoplay while Cy is away, so the round cannot run out before Cy is back.
  for (const p of [ana, ben]) await p.page.uncheck('[data-testid="autopilot"]');
  await cy.page.close();
  const away = await ana.page.waitForSelector(`[data-testid="away-${cySeat}"]`, { timeout: 10000 }).then(() => true, () => false);
  check(away, 'Ana sees Cy marked away after the drop');
  // Leaver handling: the host hands Cy's empty seat to the computer.
  await ana.page.click(`[data-testid="bot-seat-${cySeat}"]`);
  const handed = await ana.page.waitForSelector(`[data-testid="botctl-${cySeat}"]`, { timeout: 5000 }).then(() => true, () => false);
  const cyLogBefore = await ana.page.evaluate(() => document.querySelector('[data-testid="game"]').dataset.turn);
  check(handed, `the host hands Cy's empty seat to the computer (turn ${cyLogBefore})`);
  // A stand-in always plays at Easy, whatever the lobby levels were.
  const standIn = await ana.page.$eval(`[data-testid="botctl-${cySeat}"]`, (e) => ({ level: e.dataset.level, text: e.textContent }));
  check(standIn.level === 'easy' && standIn.text.includes('Easy'), `the computer standing in for Cy plays at Easy (${JSON.stringify(standIn)})`);
  cy.attach(await cy.ctx.newPage());
  await cy.page.goto(`${BASE}/?room=${code}`); // same browser: seat token in localStorage
  // Generous timeout: browser contexts on one site share a renderer process here, so the other players' autoplay can stall this page for a few seconds.
  await cy.page.waitForSelector('[data-testid="game"]', { timeout: 30000 });
  const seatAgain = await cy.page.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat));
  check(seatAgain === cySeat, `Cy rejoined the same seat (${seatAgain}) with no name prompt`);
  const restored = await slots();
  // The computer played Cy's seat meanwhile: every tile Cy still holds is in the slot Cy left it in.
  const held = new Map(restored.split(' ').map((x) => x.split('=')).filter(([, id]) => id).map(([slot, id]) => [id, slot]));
  const kept = arranged.split(' ').map((x) => x.split('=')).filter(([, id]) => id && held.has(id)).every(([slot, id]) => held.get(id) === slot);
  check(kept && (!held.has(firstTile.id) || held.get(firstTile.id) === target), `Cy's rack arrangement survived the reconnect (${held.size} tiles kept their slots)`);
  const back = await ana.page.waitForSelector(`[data-testid="away-${cySeat}"]`, { state: 'detached', timeout: 10000 }).then(() => true, () => false);
  check(back, 'Ana sees Cy back online');
  // The computer keeps the seat until Cy takes it back, which happens at the start of the seat's next turn.
  await cy.page.waitForSelector('[data-testid="reclaim"]', { timeout: 5000 });
  await cy.page.screenshot({ path: `${OUT}online-reclaim-cy-390x844.png` });
  await cy.page.click('[data-testid="reclaim"]');
  const pending = await cy.page.waitForSelector('[data-testid="reclaim-pending"]', { timeout: 5000 }).then(() => true, () => false);
  for (const p of [ana, ben]) await p.page.check('[data-testid="autopilot"]');
  await ana.page.waitForSelector(`[data-testid="botctl-${cySeat}"]`, { state: 'detached', timeout: 60000 });
  const cyTurn = await cy.page.waitForFunction(() => document.querySelector('[data-testid="status"]')?.textContent?.startsWith('Your turn'), null, { timeout: 5000 }).then(() => true, () => false);
  check(pending && cyTurn, `Cy taps "Take my seat back" and gets it at the start of the seat's next turn (it is Cy's turn: ${cyTurn})`);
  await cy.page.check('[data-testid="autopilot"]');
}

// ------------------------------------------------------------------ the host crashes mid-game and comes back
{
  // Freeze the table on a human's turn (computer players only move on their own turns).
  for (const p of [ana, ben, cy]) await p.page.uncheck('[data-testid="autopilot"]');
  const onTurn = await firstHumanTurn();
  await ana.page.waitForTimeout(800); // let the debounced save land
  const snap = async (p) => ({
    turn: await turnOf(p.page),
    rack: (await p.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.map((x) => x.dataset.tile))).sort().join(),
    table: (await tableSets(p.page)).join(' '),
  });
  const before = await Promise.all([ana, ben, cy].map(snap));
  server.kill('SIGKILL');
  const lost = await ana.page.waitForSelector('[data-testid="net-banner"]', { timeout: 10000 }).then(() => true, () => false);
  await ana.page.screenshot({ path: `${OUT}online-restart-reconnecting-ana-1280x720.png` });
  await startServer();
  const backOnline = await Promise.all([ana, ben, cy].map((p) => p.page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 30000 }).then(() => true, () => false)));
  await ana.page.waitForTimeout(500);
  const after = await Promise.all([ana, ben, cy].map(snap));
  const same = after.every((a, i) => a.turn === before[i].turn && a.rack === before[i].rack && a.table === before[i].table);
  check(lost && backOnline.every(Boolean), `host killed (SIGKILL) and restarted: every browser shows "Reconnecting…" and reconnects by itself (${backOnline.join(', ')})`);
  check(same, `after the restart the game is exactly where it was: turn ${after[0].turn}, same racks and table (${onTurn.name} on turn)`);
  // The player on turn simply goes on (draws); the computer players follow.
  await onTurn.page.click('[data-testid="draw"]');
  const moved = await ana.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, after[0].turn, { timeout: 30000 }).then(() => true, () => false);
  check(moved, `and the game carries on after the restart (${onTurn.name} draws, turn ${after[0].turn} -> next)`);
}

// ------------------------------------------------------------------ Ben rejoins from a fresh browser with name + PIN
{
  await ben.page.click('[data-testid="menu"]');
  const pin = (await ben.page.textContent('[data-testid="menu-pin"]')).trim();
  await ben.page.screenshot({ path: `${OUT}online-menu-pin-ben-1280x720.png` });
  await ben.page.keyboard.press('Escape');
  const benSeat = seats[1];
  const fresh = await player('Ben');
  await fresh.page.goto(BASE);
  await fresh.page.click('[data-testid="mode-friends"]');
  await fresh.page.fill('[data-testid="name"]', 'Ben');
  await fresh.page.fill('[data-testid="room-code"]', code);
  await fresh.page.fill('[data-testid="room-pin"]', pin);
  await fresh.page.click('[data-testid="join-room"]');
  await fresh.page.waitForSelector('[data-testid="game"]', { timeout: 10000 });
  const seatThere = await fresh.page.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat));
  const oldTold = await ben.page.waitForSelector('[data-testid="fatal"]', { timeout: 5000 }).then((e) => e.textContent(), () => null);
  check(seatThere === benSeat && !!oldTold, `a fresh browser with name + PIN ${pin} takes Ben's seat ${seatThere}; the old window says "${oldTold}"`);
  // A wrong PIN is refused.
  const nope = await player('Mallory');
  await nope.page.goto(BASE);
  await nope.page.click('[data-testid="mode-friends"]');
  await nope.page.fill('[data-testid="name"]', 'Ben');
  await nope.page.fill('[data-testid="room-code"]', code);
  await nope.page.fill('[data-testid="room-pin"]', pin === '0000' ? '1111' : '0000');
  await nope.page.click('[data-testid="join-room"]');
  const refused = await nope.page.waitForSelector('[data-testid="fatal"]', { timeout: 5000 }).then((e) => e.textContent(), () => '');
  check(refused.includes('PIN'), `a wrong PIN is refused ("${refused}")`);
  await nope.ctx.close();
  await ben.ctx.close();
  ben = fresh;
}

// ------------------------------------------------------------------ reactions (presets only), with a per-player mute
{
  const anaSeat = seats[0];
  await ana.page.click('[data-testid="react"]');
  await ana.page.click('[data-testid="react-nice"]');
  const bubble = await ben.page.waitForSelector(`[data-testid="bubble-${anaSeat}"]`, { timeout: 5000 }).then((e) => e.textContent(), () => null);
  await ben.page.screenshot({ path: `${OUT}online-reaction-ben-1280x720.png` });
  check(bubble === 'Nice move!', `Ana's "Nice move!" pops up on her card for Ben (${bubble})`);
  // Ben mutes reactions; Cy still sees them.
  await ben.page.click('[data-testid="menu"]');
  await ben.page.check('[data-testid="mute-reactions"]');
  await ben.page.keyboard.press('Escape');
  await ana.page.waitForTimeout(1400);
  await ana.page.click('[data-testid="react"]');
  await ana.page.click('[data-testid="react-gg"]');
  // Wait for the new phrase itself: Ana's "Nice move!" can still be on Cy's screen (a bubble lasts 2.6 s), and waiting for any
  // bubble returned that old one on a slow run.
  const cySees = await cy.page
    .waitForFunction((seat) => document.querySelector(`[data-testid="bubble-${seat}"]`)?.textContent === 'Good game!', anaSeat, { timeout: 5000 })
    .then(() => 'Good game!', () => cy.page.$eval(`[data-testid="bubble-${anaSeat}"]`, (e) => e.textContent).catch(() => null));
  await ben.page.waitForTimeout(300);
  const benSees = await ben.page.$(`[data-testid="bubble-${anaSeat}"]`);
  check(cySees === 'Good game!' && !benSees, `"Good game!" reaches Cy; Ben has reactions muted and sees nothing (${cySees})`);
}

// ------------------------------------------------------------------ mid-game screenshots from two players
// Ana (autoplay off) waits for her turn; Ben and Cy play on automatically.
await ana.page.uncheck('[data-testid="autopilot"]');
for (const p of [ben, cy]) await p.page.check('[data-testid="autopilot"]');
await waitMyTurn(ana.page);
await ana.page.screenshot({ path: `${OUT}online-midgame-ana-1280x720.png` });
await ben.page.screenshot({ path: `${OUT}online-midgame-ben-1280x720.png` });
await cy.page.screenshot({ path: `${OUT}online-midgame-cy-390x844.png` });
const anaRack = await ana.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
const benBoard = await ben.page.$$eval('[data-testid="board"] [data-tile]', (e) => e.map((x) => x.dataset.tile));
check(!anaRack.some((t) => benBoard.includes(t)), 'Ben\'s screen shows none of Ana\'s rack tiles');
// Each client reads the game in its own language: Ben switches to Korean, Ana stays in English.
{
  await ben.page.click('[data-testid="menu"]');
  await ben.page.click('[data-testid="lang-ko"]');
  await ben.page.keyboard.press('Escape');
  const benLog = await ben.page.textContent('[data-testid="log-strip"]');
  const benStatus = await ben.page.textContent('[data-testid="status"]');
  const anaLog = await ana.page.textContent('[data-testid="log-strip"]');
  await ben.page.screenshot({ path: `${OUT}online-korean-ben-1280x720.png` });
  check(/님/.test(benLog) && /[가-힣]/.test(benStatus) && !/[가-힣]/.test(anaLog), `Ben switched to Korean: his log reads "${benLog.trim().slice(0, 40)}…" while Ana's stays English ("${anaLog.trim().slice(0, 40)}…")`);
  await ben.page.click('[data-testid="menu"]');
  await ben.page.click('[data-testid="lang-en"]');
  await ben.page.keyboard.press('Escape');
}
// The game log panel holds the whole round so far (newest first); the top bar keeps the last three.
{
  await ben.page.click('[data-testid="log-open"]');
  // The game is paused on Ana's turn (her autoplay is off), so the log holds exactly the finished turns:
  // read the entries and the turn in one pass, and expect one entry per turn from turn 1, at least a full round of six.
  const { entries, turnNow } = await ben.page.evaluate(() => ({
    entries: [...document.querySelectorAll('[data-testid="log-entry"]')].map((x) => x.textContent),
    turnNow: Number(document.querySelector('[data-testid="game"]').dataset.turn),
  }));
  const turnNo = (s) => Number((s?.match(/Turn (\d+)/) ?? [])[1]);
  const firstTurn = turnNo(entries[entries.length - 1]);
  check(entries.length === turnNow - 1 && entries.length >= 6 && firstTurn === 1 && turnNo(entries[0]) === turnNow - 1, `Ben's log panel lists all ${entries.length} turns, newest first (turn ${turnNow} back to ${firstTurn})`);
  await ben.page.screenshot({ path: `${OUT}online-log-ben-1280x720.png` });
  await ben.page.click('[data-testid="log-close"]');
}
await ana.page.check('[data-testid="autopilot"]');

// ------------------------------------------------------------------ results
for (const p of [ana, ben, cy]) await p.page.waitForSelector('[data-testid="results"]', { timeout: 300000 });
for (const p of [ana, ben, cy]) {
  const scores = await p.page.$$eval('[data-testid="standing"] .score', (els) => els.map((e) => Number(e.textContent.replace('+', ''))));
  check(scores.length === 6 && scores.reduce((a, b) => a + b, 0) === 0, `${p.name}: results list 6 players, scores sum to 0 (${scores.join(', ')})`);
}
check((await ana.page.$('[data-testid="again"]')) !== null, 'host can deal the next round');
check((await ben.page.$('[data-testid="waiting-host"]')) !== null, 'guests wait for the host');
await ana.page.screenshot({ path: `${OUT}online-results-ana-1280x720.png` });
await ben.page.screenshot({ path: `${OUT}online-results-ben-1280x720.png` });

// Everyone ends up looking at the same table, with sets at the same positions and none overlapping.
{
  const tables = await Promise.all([ana, ben, cy].map((p) => tableSets(p.page)));
  check(tables[0].length > 0 && tables.every((t) => JSON.stringify(t) === JSON.stringify(tables[0])), `all three players see the same ${tables[0].length} sets at the same positions`);
  const cells = new Set();
  let clash = 0;
  for (const s of tables[0]) {
    const [pos, tiles] = s.split(':');
    const [r, c] = pos.split('-').map(Number);
    const n = tiles.split(',').length;
    for (let k = -1; k <= n; k++) {
      const key = `${r},${c + k}`;
      if (k >= 0 && k < n && cells.has(key)) clash++;
      if (k >= 0 && k < n) cells.add(key);
    }
  }
  const touching = tables[0].some((a) => tables[0].some((b) => a !== b && a.split(':')[0].split('-')[0] === b.split(':')[0].split('-')[0] && Number(b.split('-')[1].split(':')[0]) === Number(a.split('-')[1].split(':')[0]) + a.split(':')[1].split(',').length));
  check(clash === 0 && !touching, 'the final table has no overlapping or touching sets');
}

// ------------------------------------------------------------------ privacy over the wire
for (const p of [ana, ben, cy]) {
  const msgs = p.frames.map((f) => JSON.parse(f));
  const final = [...msgs].reverse().find((m) => m.t === 'room' && m.room.game?.result)?.room.game;
  const mine = final.mySeat;
  const othersFinal = new Set(final.result.standings.filter((s) => s.seat !== mine).flatMap((s) => s.rack));
  let leaks = 0;
  let forbidden = 0;
  const leaked = new Set();
  for (const f of p.frames) {
    if (/"(pool|seed|rng|botKey|working)"\s*:/.test(f)) forbidden++;
    const m = JSON.parse(f);
    if (m.t === 'room' && m.room.game?.result) continue; // racks are revealed at the end
    for (const id of f.match(TILE_RE) ?? []) if (othersFinal.has(id) && !shownOnTable.has(id)) leaks++, leaked.add(id);
  }
  check(forbidden === 0 && leaks === 0, `${p.name}: ${p.frames.length} frames, none with pool/seed/rng or another player's rack tiles ${[...leaked].join(' ')}`);
  check(p.errors.length === 0, `${p.name}: no page errors ${p.errors.join(' | ')}`);
}

// ------------------------------------------------------------------ play again: same room, same seats, running scoreboard
{
  const sb = await ana.page.$$eval('[data-testid="score-row"]', (e) => e.length);
  const benSeat = seats[1];
  await ben.page.click('[data-testid="ready"]');
  const readySeen = await ana.page.waitForSelector(`[data-testid="ready-${benSeat}"]`, { timeout: 5000 }).then(() => true, () => false);
  check(sb === 6 && readySeen, `results show a 6-row scoreboard; Ben marks ready and Ana sees it (${sb} rows)`);
  await ana.page.screenshot({ path: `${OUT}online-play-again-ana-1280x720.png` });
  const totals = await ana.page.$$eval('[data-testid="score-total"]', (e) => e.map((x) => Number(x.textContent)));
  await ana.page.click('[data-testid="again"]');
  for (const p of [ana, ben, cy]) await p.page.waitForFunction(() => document.querySelector('[data-testid="game"]')?.dataset.phase === 'playing', null, { timeout: 20000 });
  const racks = await Promise.all([ana, ben, cy].map((p) => p.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length)));
  const seatsAgain = await Promise.all([ana, ben, cy].map((p) => p.page.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat))));
    // (Autoplay is still on, so a player may already have played or drawn on the first turns.)
  check(racks.every((n) => n >= 3 && n <= 16) && seatsAgain.join() === seats.join(), `Play again deals round 2 in the same room with the same seats (${seatsAgain.join(', ')}; racks ${racks.join(', ')})`);
  check(totals.reduce((a, b) => a + b, 0) === 0, `scoreboard totals carry over and sum to 0 (${totals.join(', ')})`);
}

// ------------------------------------------------------------------ leaving returns home
{
  await ben.page.click('[data-testid="quit"]');
  const home = await ben.page.waitForSelector('[data-testid="home"]', { timeout: 5000 }).then(() => true, () => false);
  check(home && !new URL(ben.page.url()).searchParams.has('room'), 'leaving the room mid-game returns Ben to the home screen');
  await ben.page.click('[data-testid="mode-friends"]');
  check((await ben.page.inputValue('[data-testid="name"]')) === 'Ben', 'the friends screen remembers Ben\'s name');
  // Leaving from the lobby also lands on home.
  const dee = await player('Dee');
  await dee.page.goto(BASE);
  await dee.page.click('[data-testid="mode-friends"]');
  await dee.page.fill('[data-testid="name"]', 'Dee');
  await dee.page.click('[data-testid="create-room"]');
  await dee.page.waitForSelector('[data-testid="lobby"]');
  // Room settings: a Hard computer seat, the 16-tile deal, and a chess clock; the game starts with all three.
  await dee.page.click('[data-testid="lobby-count-6"]');
  // A new room already has computer seats 1-3 (4 players, empty seats filled), so wait for the 6-player update itself.
  await dee.page.waitForSelector('[data-testid="bot-level-5"]');
  // Every computer seat offers the four levels, Easy by default; the host sets each seat on its own.
  const levelOpts = await dee.page.$$eval('[data-testid="bot-level-1"] option', (e) => e.map((x) => `${x.value}:${x.textContent}`));
  const defaults = await dee.page.$$eval('[data-testid^="bot-level-"]', (e) => e.map((x) => x.value));
  check(levelOpts.join(',') === 'beginner:Beginner,easy:Easy,normal:Normal,hard:Hard' && defaults.length === 5 && defaults.every((v) => v === 'easy'), `lobby: each computer seat offers four levels, Easy by default (${levelOpts.join(', ')}; ${defaults.join(',')})`);
  await dee.page.selectOption('[data-testid="bot-level-1"]', 'beginner');
  await dee.page.waitForFunction(() => document.querySelector('[data-testid="bot-level-1"]')?.value === 'beginner');
  await dee.page.selectOption('[data-testid="bot-level-4"]', 'normal');
  await dee.page.waitForFunction(() => document.querySelector('[data-testid="bot-level-4"]')?.value === 'normal');
  await dee.page.selectOption('[data-testid="bot-level-3"]', 'hard');
  await dee.page.waitForFunction(() => document.querySelector('[data-testid="bot-level-3"]')?.value === 'hard');
  const perSeat = await dee.page.$$eval('[data-testid^="bot-level-"]', (e) => e.map((x) => x.value));
  check(perSeat.join(',') === 'beginner,easy,hard,normal,easy', `lobby: the host sets a level per computer seat (${perSeat.join(',')})`);
  check(await dee.page.isVisible('[data-testid="substitute-note"]'), 'lobby: a note says stand-ins for absent players play at Easy');
  await setLobbyBox(dee.page, '[data-testid="lobby-deal16"]', true);
  await dee.page.selectOption('[data-testid="lobby-timer"]', 'bank');
  await dee.page.selectOption('[data-testid="lobby-timer-bank"]', '180');
  await dee.page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.includes('16 each'));
  const lobbyLevel = await dee.page.$eval('[data-testid="bot-level-3"]', (e) => e.value);
  await dee.page.screenshot({ path: `${OUT}online-lobby-settings-dee-1280x720.png` });
  await dee.page.click('[data-testid="lobby-start"]');
  await dee.page.waitForSelector('[data-testid="game"]');
  const deeRack = await dee.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.length);
  const banks = await dee.page.$$eval('[data-testid^="bank-"]', (e) => e.map((x) => x.textContent));
  check(lobbyLevel === 'hard' && deeRack === 16 && banks.length === 6 && banks.every((b) => /^[0-3]:\d\d$/.test(b)), `lobby settings reach the game: Hard seat, 16 tiles dealt (${deeRack}), 3-minute chess clock on every card (${banks.join(' ')})`);
  await dee.page.screenshot({ path: `${OUT}online-chess-clock-dee-1280x720.png` });
  await dee.page.click('[data-testid="quit"]');
  check(await dee.page.waitForSelector('[data-testid="home"]', { timeout: 5000 }).then(() => true, () => false), 'leaving that game returns to the home screen');
  await dee.page.click('[data-testid="mode-friends"]');
  await dee.page.click('[data-testid="create-room"]');
  await dee.page.waitForSelector('[data-testid="lobby"]');
  await dee.page.click('[data-testid="lobby-leave"]');
  check(await dee.page.waitForSelector('[data-testid="home"]', { timeout: 5000 }).then(() => true, () => false), 'leaving a lobby returns to the home screen');
  check(dee.errors.length === 0 && ben.errors.length === 0, `no page errors after leaving ${[...dee.errors, ...ben.errors].join(' | ')}`);
}

// ------------------------------------------------------------------ auto-compact + "your turn" cue, online
// A second host deals every room from a fixed seed, so the opening meld of the first mover is known in advance.
{
  const E = await import('../src/engine/index.ts');
  const PORT2 = PORT + 1;
  const B2 = `http://localhost:${PORT2}`;
  // Find a seed where the first mover of a 2-player game can open with what they were dealt.
  let SEED = null;
  let deal = null;
  for (let i = 0; i < 200 && !SEED; i++) {
    const g = E.createGame({ seed: `cmp-${i}-1`, turnTimeLimit: 0, players: [{ name: 'A', isBot: false }, { name: 'B', isBot: false }] });
    const plan = E.planBotTurn(g);
    if (plan && plan.table.length >= 2 && plan.table.every((x) => x.length <= 5)) (SEED = `cmp-${i}`), (deal = { mover: g.current, sets: plan.table.map((x) => E.analyzeSet(x, g.rules).ordered ?? x) });
  }
  check(!!SEED, `found a seed whose first mover can meld (${SEED}: seat ${deal?.mover} plays ${deal?.sets.map((x) => x.length).join('+')} tiles)`);
  const host2 = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT2), TILEWISE_SEED: SEED, TILEWISE_DATA_DIR: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
  process.on('exit', () => host2.kill());
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('second host did not start')), 15000);
    let log = '';
    host2.stdout.on('data', (d) => ((log += d), log.includes('Ctrl+C stops') && (clearTimeout(t), resolve())));
  });

  const fitCheck = (page) =>
    page.evaluate(() => {
      const b = document.querySelector('[data-testid="board"]');
      const bb = b.getBoundingClientRect();
      const tiles = [...b.querySelectorAll('[data-tile]')].map((t) => t.getBoundingClientRect());
      const out = tiles.filter((r) => r.left < bb.left - 0.5 || r.right > bb.right + 0.5 || r.top < bb.top - 0.5 || r.bottom > bb.bottom + 0.5 || r.right > innerWidth || r.bottom > innerHeight).length;
      return { sw: b.scrollWidth, cw: b.clientWidth, sh: b.scrollHeight, ch: b.clientHeight, n: tiles.length, out };
    });
  const fitText = (f) => `${f.sw}/${f.cw} x ${f.sh}/${f.ch}px, ${f.n} tiles, ${f.out} outside`;

  /** Ana (1280x720) hosts a 2-human room, Dot joins on a phone (390x844); returns them in seat order. */
  async function seededRoom(tag) {
    const a = await player(`Ana${tag}`);
    const d = await player(`Dot${tag}`, { width: 390, height: 844 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await a.page.goto(B2);
    await a.page.click('[data-testid="mode-friends"]');
    await a.page.fill('[data-testid="name"]', 'Ana');
    await a.page.click('[data-testid="create-room"]');
    await a.page.waitForSelector('[data-testid="lobby"]');
    const code2 = (await a.page.textContent('[data-testid="room-code-display"]')).trim();
    await d.page.goto(`${B2}/?room=${code2}`);
    await d.page.fill('[data-testid="name"]', 'Dot');
    await d.page.click('[data-testid="join-room"]');
    await d.page.waitForSelector('[data-testid="lobby"]');
    await setLobbyBox(a.page, '[data-testid="lobby-bots"]', false);
    await a.page.click('[data-testid="lobby-count-2"]');
    await a.page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.startsWith('2 players'));
    await a.page.click('[data-testid="lobby-start"]');
    for (const p of [a, d]) await p.page.waitForSelector('[data-testid="game"]');
    return [a, d];
  }

  /** The mover lays the opening sets in the bottom-right corner of what they can see: past the 20 x 6 logical table. */
  async function layFar(mover) {
    const grid = await mover.page.$eval('[data-testid="table-grid"]', (g) => ({ cols: Number(g.dataset.cols), rows: Number(g.dataset.rows) }));
    const placed = [];
    for (const [k, set] of deal.sets.entries()) {
      const r = grid.rows - 1 - 2 * k;
      const c = Math.max(0, grid.cols - set.length - 1);
      for (const [j, id] of set.entries()) {
        // A drop can miss on a busy machine: retry from wherever the tile ended up.
        for (let tries = 0; tries < 3; tries++) {
          const where = await mover.page.$eval(`[data-tile="${id}"]`, (e) => (e.closest('[data-slot]') ? 'rack' : `${e.closest('[data-pos]').dataset.pos}`)).catch(() => 'rack');
          const at = await mover.page.$$eval('[data-testid="board"] [data-testid="set"]', (els, id) => {
            const s = els.find((e) => e.querySelector(`[data-tile="${id}"]`));
            if (!s) return null;
            const [r, c] = s.dataset.pos.split('-').map(Number);
            return `${r}-${c + [...s.querySelectorAll('[data-tile]')].findIndex((t) => t.dataset.tile === id)}`;
          }, id);
          if (at === `${r}-${c + j}`) break;
          await dragToCell(mover.page, where === 'rack' ? `[data-testid="rack"] [data-tile="${id}"]` : `[data-testid="board"] [data-tile="${id}"]`, r, c + j);
        }
      }
      placed.push(`${r}-${c}`);
    }
    return placed;
  }

  // --- Auto on: End turn compacts, everybody gets the same layout, nobody scrolls.
  {
    const [a, d] = await seededRoom('1');
    const ps = [a, d];
    const mover = ps[deal.mover];
    const other = ps[1 - deal.mover];
    await waitMyTurn(mover.page, 10000);
    const placed = await layFar(mover);
    const mine = await tableSets(mover.page);
    check(placed.every((p) => mine.some((x) => x.startsWith(`${p}:`))), `${mover.name} laid ${deal.sets.length} sets far out at ${placed.join(' ')} (past the 20 x 6 logical table)`);
    await other.page.waitForFunction((n) => document.querySelectorAll('[data-testid="board"] [data-tile]').length === n, deal.sets.flat().length, { timeout: 5000 }).catch(() => {});
    for (const p of ps) await p.page.screenshot({ path: `${OUT}online-compact-before-${p === a ? '1280x720' : '390x844'}.png` });
    const turn = await turnOf(mover.page);
    // The banner for the turn that is about to arrive on the other screen: nothing shows yet.
    check(!(await other.page.$('[data-testid="turn-banner"]')), `${other.name}: no banner while it is not their turn`);
    // The banner is on screen for 1.5 s. Finding it with Playwright round trips and only then starting a drag made
    // this check depend on how fast the test driver is: on a loaded machine the banner was often gone before the drag
    // began. So the page itself records when the banner mounts and unmounts and which pointer events of the drag
    // reach its box, and the player is already mid-drag when the turn arrives.
    await other.page.evaluate(() => {
      const rec = (window.__banner = { shown: 0, hidden: 0, rect: null, over: 0, upOver: false, upAt: 0 });
      const now = () => Math.round(performance.now());
      const box = () => document.querySelector('[data-testid="turn-banner"]')?.getBoundingClientRect();
      const inside = (e, r) => !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      new MutationObserver(() => {
        const r = box();
        if (r && !rec.shown) (rec.shown = now()), (rec.rect = r.toJSON());
        if (!r && rec.shown && !rec.hidden) rec.hidden = now();
      }).observe(document.body, { childList: true, subtree: true });
      // elementsFromPoint skips pointer-events: none, so hit-test the banner's box directly.
      addEventListener('pointermove', (e) => e.buttons && inside(e, box()) && rec.over++, true);
      addEventListener('pointerup', (e) => ((rec.upOver = inside(e, box())), (rec.upAt = now())), true);
    });
    // Pick up a rack tile (rearranging the rack is allowed at any time) and hold it over the middle of the table,
    // where the banner will appear.
    const id = await other.page.getAttribute('[data-testid="rack"] [data-tile]', 'data-tile');
    const from = await other.page.locator(`[data-testid="rack"] [data-tile="${id}"]`).boundingBox();
    const mid = await other.page.$eval('[data-testid="board"]', (b) => {
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await other.page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await other.page.mouse.down();
    await other.page.mouse.move(from.x + from.width / 2 + 8, from.y - 8, { steps: 2 });
    await other.page.mouse.move(mid.x, mid.y, { steps: 3 });
    await mover.page.click('[data-testid="end-turn"]');
    // Both players see the opening sets glow once the compacted table settles.
    const glowWait = Promise.all(
      ps.map((p) =>
        p.page
          .waitForFunction((n) => document.querySelectorAll('[data-testid="board"] [data-glow="true"]').length === n, deal.sets.flat().length, { timeout: 8000 })
          .then(() => true, () => false),
      ),
    );
    const shown = await other.page.waitForFunction(() => window.__banner.shown > 0, null, { timeout: 10000 }).then(() => true, () => false);
    check(shown, `${other.name}: the "Your turn" banner appears when the turn arrives online`);
    // The turn is here: carry the tile across the banner and let go on the table cell under it.
    await other.page.mouse.move(mid.x + 6, mid.y + 3, { steps: 2 });
    await other.page.mouse.up();
    for (const p of ps) await p.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, turn, { timeout: 10000 });
    const landed = await other.page
      .waitForFunction((id) => !!document.querySelector(`[data-testid="board"] [data-tile="${id}"]`), id, { timeout: 3000 })
      .then(() => true, () => false);
    const rec = await other.page.evaluate(() => window.__banner);
    const onBanner = rec.over + (rec.upOver ? 1 : 0);
    const centred = !!rec.rect && Math.abs(rec.rect.x + rec.rect.width / 2 - mid.x) <= 12 && Math.abs(rec.rect.y + rec.rect.height / 2 - mid.y) <= 12;
    check(
      centred && onBanner > 0 && landed,
      `${other.name}: a drag in progress when the banner appears goes through it and drops ${id} on the table (${onBanner} pointer events on the banner, released ${rec.upAt - rec.shown} ms after it appeared)`,
    );
    const glowSeen = await glowWait;
    check(glowSeen.every(Boolean), `after ${mover.name} commits, the ${deal.sets.flat().length} new tiles glow for both players (${glowSeen.join(', ')})`);
    await other.page.screenshot({ path: `${OUT}online-turn-banner-${other === a ? '1280x720' : '390x844'}.png` });
    const gone = await other.page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached', timeout: 5000 }).then(() => true, () => false);
    check(gone, `${other.name}: the banner goes away by itself (on the page for ${(await other.page.evaluate(() => window.__banner.hidden - window.__banner.shown))} ms)`);
    check(!(await mover.page.$('[data-testid="turn-banner"]')), `${mover.name}: sees nothing extra when the turn passes to ${other.name}`);
    await other.page.click('[data-testid="undo"]');
    await other.page.waitForTimeout(500);
    const tables = await Promise.all(ps.map((p) => tableSets(p.page)));
    const inside = tables[0].every((x) => {
      const [pos, tiles] = x.split(':');
      const [r, c] = pos.split('-').map(Number);
      return r < 6 && c + tiles.split(',').length <= 20;
    });
    check(JSON.stringify(tables[0]) === JSON.stringify(tables[1]) && inside, `both players see the same compacted table inside the 20 x 6 logical area (${tables[0].map((x) => x.split(':')[0]).join(' ')})`);
    for (const p of ps) {
      const f = await fitCheck(p.page);
      const size = p === a ? '1280x720' : '390x844';
      check(f.sw <= f.cw && f.sh <= f.ch && f.out === 0, `${p.name} (${size}): no scrollbars after the commit, every tile visible (${fitText(f)})`);
      await p.page.screenshot({ path: `${OUT}online-compact-after-${size}.png` });
    }
    check(a.errors.length === 0 && d.errors.length === 0, `no page errors ${[...a.errors, ...d.errors].join(' | ')}`);
    await a.ctx.close();
    await d.ctx.close();
  }

  // --- Auto off: the mover's commit keeps the positions exactly as placed.
  {
    const [a, d] = await seededRoom('2');
    const ps = [a, d];
    const mover = ps[deal.mover];
    await waitMyTurn(mover.page, 10000);
    await mover.page.uncheck('[data-testid="auto-fit"]');
    await layFar(mover);
    const mine = await tableSets(mover.page);
    const turn = await turnOf(mover.page);
    await mover.page.click('[data-testid="end-turn"]');
    for (const p of ps) await p.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, turn, { timeout: 10000 });
    const tables = await Promise.all(ps.map((p) => tableSets(p.page)));
    check(tables.every((t) => JSON.stringify(t) === JSON.stringify(mine)), `Auto off: ${mover.name}'s commit keeps the sets where they were placed, for both players (${mine.map((x) => x.split(':')[0]).join(' ')})`);
    await a.ctx.close();
    await d.ctx.close();
  }
  host2.kill();
}

// ------------------------------------------------------------------ colour themes: each player sees their own, nothing goes over the wire
async function themesSection() {
  const L = 'online themes';
  const BG = { midnight: 'rgb(6, 8, 11)', sorbet: 'rgb(255, 243, 236)', daylight: 'rgb(239, 231, 217)' };
  const tia = await player('Tia', { width: 1440, height: 900 });
  const uma = await player('Uma', { width: 390, height: 844 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const sent = [];
  for (const p of [tia, uma]) {
    // Lets the check drop Uma's line on purpose (as in the review section), to see the reconnecting state in her theme.
    await p.ctx.addInitScript(() => {
      window.__TILEWISE_NET__ = { pingEvery: 1000, pongWithin: 1500, connectWithin: 1000, maxBackoff: 500, giveUpAfter: 60000 };
      const W = window.WebSocket;
      window.__socks = [];
      window.WebSocket = class extends W {
        constructor(url, ...a) {
          super(window.__hold ? 'ws://127.0.0.1:9/ws' : url, ...a);
          window.__socks.push(this);
        }
      };
    });
    p.page.on('websocket', (ws) => ws.on('framesent', (f) => sent.push(String(f.payload))));
  }
  const look = (page) => page.evaluate(() => `${document.documentElement.dataset.theme} ${getComputedStyle(document.body).backgroundColor}`);
  const pickOnHome = async (page, id) => {
    await page.click('[data-testid="theme"]');
    await page.click(`[data-testid="theme-opt-${id}"]`);
    await page.keyboard.press('Escape');
  };
  await tia.page.goto(BASE);
  await pickOnHome(tia.page, 'midnight');
  await uma.page.goto(BASE);
  await pickOnHome(uma.page, 'sorbet');

  await tia.page.click('[data-testid="mode-friends"]');
  await tia.page.fill('[data-testid="name"]', 'Tia');
  await tia.page.click('[data-testid="create-room"]');
  await tia.page.waitForSelector('[data-testid="lobby"]');
  const code = (await tia.page.textContent('[data-testid="room-code-display"]')).trim();
  await uma.page.click('[data-testid="mode-friends"]');
  await uma.page.fill('[data-testid="name"]', 'Uma');
  await uma.page.fill('[data-testid="room-code"]', code);
  await uma.page.click('[data-testid="join-room"]');
  await uma.page.waitForSelector('[data-testid="lobby"]');
  await tia.page.click('[data-testid="lobby-count-3"]');
  await uma.page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.startsWith('3 players'));
  const lobby = [await look(tia.page), await look(uma.page)];
  check(lobby[0] === `midnight ${BG.midnight}` && lobby[1] === `sorbet ${BG.sorbet}`, `${L}: in the same lobby Tia sees Midnight and Uma sees Sorbet (${lobby.join(' / ')})`);
  await tia.page.screenshot({ path: `${OUT}online-themes-lobby-midnight-1440x900.png` });
  await uma.page.screenshot({ path: `${OUT}online-themes-lobby-sorbet-390x844.png` });

  await tia.page.click('[data-testid="lobby-start"]');
  for (const p of [tia, uma]) await p.page.waitForSelector('[data-testid="game"]');
  const game = [await look(tia.page), await look(uma.page)];
  check(game[0] === `midnight ${BG.midnight}` && game[1] === `sorbet ${BG.sorbet}`, `${L}: at the table each keeps their own theme (${game.join(' / ')})`);

  // Uma switches to Daylight from the in-game menu: only her page changes.
  await uma.page.click('[data-testid="menu"]');
  await uma.page.click('[data-testid="theme-opt-daylight"]');
  await uma.page.keyboard.press('Escape');
  await tia.page.waitForTimeout(800);
  const switched = [await look(tia.page), await look(uma.page)];
  check(switched[0] === `midnight ${BG.midnight}` && switched[1] === `daylight ${BG.daylight}`, `${L}: Uma's switch to Daylight changes only her own screen (${switched.join(' / ')})`);
  await tia.page.screenshot({ path: `${OUT}online-themes-game-midnight-1440x900.png` });
  await uma.page.screenshot({ path: `${OUT}online-themes-game-daylight-390x844.png` });

  // Her line drops: the reconnecting state is drawn in her theme too, and she comes back still in Daylight.
  await uma.page.evaluate(() => ((window.__hold = true), window.__socks.at(-1).close()));
  await uma.page.waitForSelector('[data-testid="reconnecting"]', { timeout: 5000 });
  const banner = await uma.page.$eval('[data-testid="net-banner"]', (e) => getComputedStyle(e).backgroundColor);
  await uma.page.screenshot({ path: `${OUT}online-themes-reconnecting-daylight-390x844.png` });
  await uma.page.evaluate(() => (window.__hold = false));
  await uma.page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 10000 });
  check(banner === 'rgb(244, 236, 223)' && (await look(uma.page)) === `daylight ${BG.daylight}`, `${L}: the reconnecting banner uses Daylight's panel colour (${banner}) and the theme survives the reconnect`);

  // ---- A spectator, in every theme: the Watch or PIN choice, the spectator's table and the reaction popover (a
  // player's too) at 1440, 390 and 320. Text 4.5:1; control edges, icons and focus rings 3:1; nothing off screen.
  const THEME_IDS = ['classic', 'daylight', 'midnight', 'sorbet', 'snow', 'holly'];
  const SIZES = [
    [1440, 900],
    [390, 844],
    [320, 700],
  ];
  const vic = await player('Vic', { width: 390, height: 844 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await vic.ctx.addInitScript(feelSpy);
  vic.page.on('websocket', (ws) => ws.on('framesent', (f) => sent.push(String(f.payload))));
  const audited = (a, fit) => `${a.texts} texts, ${a.edges} controls, ${a.icons} icons${a.fails.length ? `; ${a.fails.join(', ')}` : ''}${fit.out.length ? `; off screen: ${fit.out.join(', ')}` : ''}${fit.sw > fit.vw ? `; ${fit.sw}px wide` : ''}`;
  const clean = (a, fit) => a.fails.length === 0 && fit.out.length === 0 && fit.sw <= fit.vw;
  for (const id of THEME_IDS) {
    await vic.page.goto(BASE);
    await pickOnHome(vic.page, id);
    await vic.page.goto(`${BASE}/?room=${code}`);
    await vic.page.fill('[data-testid="name"]', 'Vic');
    await vic.page.click('[data-testid="join-room"]');
    await vic.page.waitForSelector('[data-testid="watch-instead"]');
    for (const [w, h] of SIZES) {
      await vic.page.setViewportSize({ width: w, height: h });
      await vic.page.waitForTimeout(120);
      const a = await paintAudit(vic.page, ['.setup-card']);
      const fit = await onScreen(vic.page);
      check(a.texts >= 3 && a.edges >= 3 && clean(a, fit) && (await look(vic.page)).startsWith(id), `${L} ${id} ${w}x${h}: the Watch or PIN choice reads and fits (${audited(a, fit)})`);
      if (w === 390) await vic.page.screenshot({ path: `${OUT}online-themes-watch-choice-${id}-${w}x${h}.png` });
    }
    await vic.page.setViewportSize({ width: 390, height: 844 });
  }
  await vic.page.click('[data-testid="watch-instead"]');
  await vic.page.waitForSelector('[data-testid="watch-dock"]');
  await tia.page.waitForSelector('[data-testid="watching"][data-count="1"]');
  // The spectator's own theme choice applies (from the in-game menu, like a player's), and only on Vic's screen.
  for (const id of THEME_IDS) {
    const otherLooks = [await look(tia.page), await look(uma.page)];
    await vic.page.click('[data-testid="menu"]');
    await vic.page.click(`[data-testid="theme-opt-${id}"]`);
    await vic.page.keyboard.press('Escape');
    await vic.page.waitForTimeout(300);
    const st = await vic.page.evaluate(() => ({ theme: document.documentElement.dataset.theme, saved: localStorage.getItem('tilewise.theme'), bg: getComputedStyle(document.body).backgroundColor, bgToken: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() }));
    check(st.theme === id && st.saved === id && JSON.stringify([await look(tia.page), await look(uma.page)]) === JSON.stringify(otherLooks), `${L}: spectator Vic picks ${id} from the menu: his page switches (${st.bg}) and is saved; Tia and Uma keep theirs`);
    for (const [w, h] of SIZES) {
      await vic.page.setViewportSize({ width: w, height: h });
      await vic.page.waitForTimeout(150);
      const a = await paintAudit(vic.page, ['.topbar', '[data-testid="watch-dock"]', '[data-testid="players"]']);
      const fit = await onScreen(vic.page);
      check(a.texts >= 6 && a.edges >= 6 && a.icons >= 2 && clean(a, fit), `${L} ${id} ${w}x${h}: the spectator's table: top bar, players, the watching dock and its note (${audited(a, fit)})`);
      await vic.page.screenshot({ path: `${OUT}online-themes-spectator-${id}-${w}x${h}.png` });
      await vic.page.click('[data-testid="react"]');
      await vic.page.waitForSelector('[data-testid="react-panel"]');
      const pa = await paintAudit(vic.page, ['[data-testid="react-panel"]']);
      const pfit = await onScreen(vic.page);
      check(pa.texts === 7 && pa.icons === 7 && pa.edges === 7 && clean(pa, pfit), `${L} ${id} ${w}x${h}: the spectator's reaction popover (${audited(pa, pfit)})`);
      await vic.page.screenshot({ path: `${OUT}online-themes-react-${id}-${w}x${h}.png` });
      await vic.page.keyboard.press('Escape');
    }
    await vic.page.setViewportSize({ width: 390, height: 844 });
    // A player's popover in the same theme, at the player's own size (Uma also at 320), and the bubbles it sends.
    for (const p of [tia, uma]) {
      await p.page.click('[data-testid="menu"]');
      await p.page.click(`[data-testid="theme-opt-${id}"]`);
      await p.page.keyboard.press('Escape');
    }
    for (const [p, w, h] of [
      [tia, 1440, 900],
      [uma, 390, 844],
      [uma, 320, 700],
    ]) {
      await p.page.setViewportSize({ width: w, height: h });
      await p.page.waitForTimeout(150);
      await p.page.click('[data-testid="react"]');
      await p.page.waitForSelector('[data-testid="react-panel"]');
      const pa = await paintAudit(p.page, ['[data-testid="react-panel"]']);
      const pfit = await onScreen(p.page);
      check(pa.texts === 7 && pa.icons === 7 && clean(pa, pfit), `${L} ${id} ${w}x${h}: ${p.name}'s reaction popover (${audited(pa, pfit)})`);
      await p.page.keyboard.press('Escape');
    }
    await uma.page.setViewportSize({ width: 390, height: 844 });
    await uma.page.click('[data-testid="react"]');
    await uma.page.click('[data-testid="react-thanks"]');
    await vic.page.click('[data-testid="react"]');
    await vic.page.click('[data-testid="react-wow"]');
    await vic.page.waitForSelector('.bubble');
    await tia.page.waitForSelector('[data-testid="watch-bubble"]');
    await tia.page.waitForTimeout(400); // past the pop-in
    const bubbleLooks = await Promise.all(
      [tia, uma, vic].map(async (p) => ({ name: p.name, a: await paintAudit(p.page, ['.bubble']), c: await bubbleClash(p.page) })),
    );
    check(bubbleLooks.every((b) => b.a.texts >= 1 && b.a.fails.length === 0 && b.c.clashes.length === 0), `${L} ${id}: reaction bubbles read and cover no control for Tia, Uma and Vic (${bubbleLooks.map((b) => `${b.name}: ${b.c.bubbles} bubble(s)${b.a.fails.length ? ` ${b.a.fails.join(', ')}` : ''}${b.c.clashes.length ? ` over ${b.c.clashes.join(', ')}` : ''}`).join('; ')})`);
    await uma.page.screenshot({ path: `${OUT}online-themes-bubbles-${id}-390x844.png` });
    await tia.page.waitForTimeout(2600); // let the bubbles go before the next theme (and stay under the rate limit)
  }

  // The phone top bar: the controls share the room chip's row, so online it keeps to two rows at 390 (three at 320),
  // with every control on screen.
  for (const [w, h] of [
    [390, 844],
    [320, 700],
  ]) {
    await uma.page.setViewportSize({ width: w, height: h });
    await uma.page.waitForTimeout(150);
    const rows = await barRows(uma.page);
    const fit = await onScreen(uma.page);
    check(rows <= (w >= 390 ? 2 : 3) && fit.out.length === 0 && fit.sw <= w, `${L} ${w}x${h}: Uma's top bar (room, reactions, watching, log, zoom, Auto, Bot, sound, menu, Quit) takes ${rows} rows, all on screen${fit.out.length ? ` (${fit.out.join(', ')})` : ''}`);
    await uma.page.screenshot({ path: `${OUT}online-themes-topbar-${w}x${h}.png` });
  }
  await uma.page.setViewportSize({ width: 390, height: 844 });

  // ---- Everything at once on Uma's turn: the hint panel and the practice bar open, a player's and a spectator's
  // reaction arriving, then her line dropping: no bubble over the banner, the hint, the bar or a top-bar control.
  await uma.page.evaluate(feelSpy);
  await tia.page.check('[data-testid="autopilot"]');
  await waitMyTurn(uma.page, 90000);
  await tia.page.uncheck('[data-testid="autopilot"]');
  await uma.page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  // A long-press on her rack while online does start a multi-selection (the gesture the next checks rely on).
  const firstRack = await uma.page.getAttribute('[data-testid="rack"] [data-tile]', 'data-tile');
  const vibes0 = await uma.page.evaluate(() => window.__vibes); // the "your turn" buzz may already be counted
  await longPress(uma.page, `[data-testid="rack"] [data-tile="${firstRack}"]`);
  const held = await uma.page.$eval('[data-testid="selection-line"]', (e) => e.dataset.mode).catch(() => null);
  const heldVibes = (await uma.page.evaluate(() => window.__vibes)) - vibes0;
  check(held === 'select' && heldVibes === 1, `${L}: a touch long-press on Uma's rack starts a multi-selection while she is online, with its tick (${held}, ${heldVibes} vibration)`);
  await uma.page.keyboard.press('Escape');
  await uma.page.tap('[data-testid="hint"]');
  await uma.page.waitForSelector('[data-testid="hint-text"]:not([data-kind="working"])');
  await uma.page.tap('[data-testid="practice-toggle"]');
  await tia.page.click('[data-testid="react"]');
  await tia.page.click('[data-testid="react-nice"]');
  await vic.page.click('[data-testid="react"]');
  await vic.page.click('[data-testid="react-thanks"]');
  await uma.page.waitForFunction(() => document.querySelectorAll('.bubble').length >= 2, null, { timeout: 5000 }).catch(() => {});
  const busy = await bubbleClash(uma.page);
  await uma.page.screenshot({ path: `${OUT}online-themes-busy-390x844.png` });
  check(busy.bubbles >= 2 && busy.clashes.length === 0 && (await uma.page.isVisible('.coach')) && (await uma.page.isVisible('[data-testid="practice-bar"]')), `${L}: hint panel, practice bar and ${busy.bubbles} reaction bubbles on Uma's phone: nothing overlaps${busy.clashes.length ? ` (${busy.clashes.join(', ')})` : ''}`);
  await uma.page.waitForTimeout(2700);
  await uma.page.evaluate(() => ((window.__hold = true), window.__socks.at(-1).close()));
  await uma.page.waitForSelector('[data-testid="reconnecting"]', { timeout: 5000 });
  await vic.page.click('[data-testid="react"]');
  await vic.page.click('[data-testid="react-gg"]');
  await tia.page.waitForSelector('[data-testid="watch-bubble"]');
  // While she is offline: practice is left, a long-press does nothing, and nothing vibrates.
  const vibesBefore = await uma.page.evaluate(() => window.__vibes);
  await longPress(uma.page, `[data-testid="rack"] [data-tile="${firstRack}"]`);
  // The release still counts as a tap (a tap picks a rack tile at any time); the long-press itself (its tick, the
  // multi-select mode) does not happen.
  const offline = await uma.page.evaluate(() => ({ selected: document.querySelectorAll('.tile.selected').length, sketch: document.querySelector('[data-testid="board"]')?.dataset.sketch ?? null, vibes: window.__vibes }));
  const banner2 = await bubbleClash(uma.page);
  await uma.page.screenshot({ path: `${OUT}online-themes-reconnecting-busy-390x844.png` });
  check(offline.selected <= 1 && offline.sketch === null && offline.vibes === vibesBefore && banner2.clashes.length === 0, `${L}: reconnecting: practice is left, a long-press does not fire (${offline.vibes - vibesBefore} vibrations, ${offline.selected} tile picked by the release), and no bubble covers the banner${banner2.clashes.length ? ` (${banner2.clashes.join(', ')})` : ''}`);
  await uma.page.keyboard.press('Escape');
  await uma.page.evaluate(() => (window.__hold = false));
  await uma.page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 10000 });

  // ---- The spectator: no play sounds or vibrations, only the emote cue; a long-press on the table does nothing.
  // A quick burst of reactions ends in a refusal from the server (a toast, which a player hears and feels).
  for (let i = 0; i < 5; i++) {
    await vic.page.click('[data-testid="react"]');
    await vic.page.click('[data-testid="react-nice"]');
  }
  await vic.page.waitForFunction(() => document.querySelector('[data-testid="toast"]')?.textContent.includes('Slow down'), null, { timeout: 5000 }).catch(() => {});
  await longPress(vic.page, '[data-testid="board"] [data-tile]');
  const vicFeel = await vic.page.evaluate(() => ({ vibes: window.__vibes, cues: [...new Set(window.__sounds.map((x) => x.cue))], selected: document.querySelectorAll('.tile.selected').length }));
  check(vicFeel.vibes === 0 && vicFeel.cues.join() === 'emote' && vicFeel.selected === 0, `${L}: spectator Vic, through turns, reactions and refusals, heard only the emote cue (${vicFeel.cues.join(', ')}), felt ${vicFeel.vibes} vibrations, and a long-press on the table selected nothing`);
  check(vic.errors.length === 0, `${L}: no page errors for Vic ${vic.errors.join(' | ')}`);
  await vic.ctx.close();

  // Nothing about the theme travels: not in what either player sends, not in what they receive.
  const themeWords = /theme|classic|daylight|midnight|sorbet|snow|holly/i;
  const leaked = [...sent, ...tia.frames, ...uma.frames].filter((f) => themeWords.test(f));
  check(sent.length > 3 && leaked.length === 0, `${L}: no theme in any of the ${sent.length} frames sent or ${tia.frames.length + uma.frames.length} received (${leaked.slice(0, 2).join(' | ')})`);
  check(tia.errors.length === 0 && uma.errors.length === 0, `${L}: no page errors ${[...tia.errors, ...uma.errors].join(' | ')}`);
  await tia.page.click('[data-testid="quit"]').catch(() => {});
  await tia.ctx.close();
  await uma.ctx.close();
}

if (want('hints')) await hintsSection();
if (want('review')) await reviewSection();
if (want('themes')) await themesSection();
if (want('practice')) await practiceSection();
// ------------------------------------------------------------------ dropped connections
if (want('reconnect')) await reconnectChecks();
if (want('spectate')) await spectateSection();
if (want('keys')) await keysSection();
if (want('stall')) await stallSection();
await finish();

/**
 * A third host with a short away grace (8 s). Each player reaches it through their own small TCP proxy, which can
 * "cut" that player's line the way a phone losing Wi-Fi does: the host sees the connection close, the browser sees
 * nothing at all (no close event), so only the client's keep-alive can notice. Runs alone with E2E_ONLY=reconnect.
 */
async function reconnectChecks() {
  const PORT3 = PORT + 2;
  const B3 = `http://localhost:${PORT3}`;
  const AWAY_SEC = 8;
  const DATA3 = mkdtempSync(join(tmpdir(), 'tilewise-e2e-rc-'));
  let host3 = null;
  const startHost3 = () => {
    host3 = spawn(process.execPath, ['server/main.ts'], {
      env: { ...process.env, PORT: String(PORT3), TILEWISE_BOT_DELAY_MS: '300', TILEWISE_AWAY_SEC: String(AWAY_SEC), TILEWISE_DATA_DIR: DATA3 },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    host3.stderr.on('data', (d) => process.stderr.write(d));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('reconnect host did not start')), 15000);
      let log = '';
      host3.stdout.on('data', (d) => ((log += d), log.includes('Ctrl+C stops') && (clearTimeout(t), resolve())));
    });
  };
  process.on('exit', () => {
    host3?.kill();
    rmSync(DATA3, { recursive: true, force: true });
  });
  await startHost3();

  /** A TCP proxy in front of host3. cut(): the host's side closes, the browser's side goes silent. heal(): back to normal. */
  async function lineTo(port) {
    const pairs = new Set();
    let cut = false;
    const srv = createNetServer((down) => {
      if (cut) return void pairs.add({ down, up: null }); // a new connection during the cut just hangs
      const up = connectNet(PORT3, '127.0.0.1');
      const pair = { down, up };
      pairs.add(pair);
      down.on('data', (d) => !cut && up.write(d));
      up.on('data', (d) => !cut && down.write(d));
      const end = () => (pairs.delete(pair), down.destroy(), up.destroy());
      down.on('error', end).on('close', () => !cut && end());
      up.on('error', () => {}).on('close', () => !cut && end());
    });
    await new Promise((r) => srv.listen(port, '127.0.0.1', r));
    process.on('exit', () => srv.close());
    return {
      base: `http://localhost:${port}`,
      cut() {
        cut = true;
        for (const p of pairs) p.up?.destroy();
      },
      heal() {
        cut = false;
        for (const p of pairs) p.down.destroy();
        pairs.clear();
      },
    };
  }
  const lineE = await lineTo(PORT3 + 1);
  const lineF = await lineTo(PORT3 + 2);

  // Short keep-alive and give-up times for these pages (players get 10 s / 5 s / 45 s).
  const quickNet = () => {
    window.__TILEWISE_NET__ = { pingEvery: 1000, pongWithin: 1500, connectWithin: 2000, maxBackoff: 1000, giveUpAfter: 12000 };
    // Lets the check close the page's socket the way a network change does, and tell a reload from a resume.
    const W = window.WebSocket;
    window.__socks = [];
    window.WebSocket = class extends W {
      constructor(...a) {
        super(...a);
        window.__socks.push(this);
      }
    };
    window.__pageId ??= Math.random();
  };
  const rcPlayer = async (name, line, viewport, extra = {}) => {
    const p = await player(name, viewport, extra);
    await p.ctx.addInitScript(quickNet);
    p.line = line;
    return p;
  };
  const eve = await rcPlayer('Eve', lineE, { width: 1440, height: 900 });
  let fay = await rcPlayer('Fay', lineF, { width: 390, height: 844 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await eve.page.goto(lineE.base);
  await eve.page.click('[data-testid="mode-friends"]');
  await eve.page.fill('[data-testid="name"]', 'Eve');
  await eve.page.click('[data-testid="create-room"]');
  await eve.page.waitForSelector('[data-testid="lobby"]');
  const code3 = (await eve.page.textContent('[data-testid="room-code-display"]')).trim();
  const link3 = (line) => `${line.base}/?room=${code3}`;
  await fay.page.goto(link3(lineF));
  await fay.page.fill('[data-testid="name"]', 'Fay');
  await fay.page.click('[data-testid="join-room"]');
  await fay.page.waitForSelector('[data-testid="lobby"]');
  await eve.page.click('[data-testid="lobby-bots"]');
  await eve.page.waitForFunction(() => !document.querySelector('[data-testid="lobby-bots"]').checked);
  await eve.page.click('[data-testid="lobby-count-2"]');
  await eve.page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.startsWith('2 players'));
  await eve.page.click('[data-testid="lobby-start"]');
  for (const p of [eve, fay]) await p.page.waitForSelector('[data-testid="game"]');
  const seatOf = (p) => p.page.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat));
  const rackOf = (p) => p.page.$$eval('[data-testid="rack"] [data-tile]', (e) => e.map((x) => x.dataset.tile).sort());
  const tableTiles = (p) => p.page.$$eval('[data-testid="board"] [data-testid="set"] [data-tile]', (e) => e.map((x) => x.dataset.tile).sort());
  const moverNow = async () => {
    for (let i = 0; i < 100; i++) {
      for (const p of [eve, fay]) if (await isMyTurn(p.page)) return p;
      await eve.page.waitForTimeout(100);
    }
    throw new Error('no turn');
  };
  /** Stage one rack tile on an empty row of the table (not committed). */
  const stageOne = async (p) => {
    const id = await p.page.$eval('[data-testid="rack"] [data-tile]', (e) => e.dataset.tile);
    await p.page.click(`[data-testid="rack"] [data-tile="${id}"]`);
    const at = await cellPoint(p.page, (await freeRow(p.page)) + 1, 3);
    await p.page.mouse.click(at.x, at.y);
    await p.page.waitForFunction((id) => !!document.querySelector(`[data-testid="board"] [data-tile="${id}"]`), id);
    await p.page.waitForTimeout(400); // the live update is sent 120 ms after the last change
    return id;
  };
  /** Both pages are past `turn`. */
  const passed = (turn) => Promise.all([eve, fay].map((p) => p.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, turn, { timeout: 30000 })));
  const size = (p) => `${p.page.viewportSize().width}x${p.page.viewportSize().height}`;
  const shot = (p, what) => p.page.screenshot({ path: `${OUT}online-${what}-${size(p)}.png` });

  // --- The player on turn loses the line for a few seconds (twice: Eve on a laptop, then Fay on a phone).
  for (let round = 0; round < 2; round++) {
    let mover = await moverNow();
    if ((round === 0 && mover !== eve) || (round === 1 && mover !== fay)) {
      const t = await turnOf(mover.page);
      await mover.page.click('[data-testid="draw"]');
      await passed(t);
      mover = mover === eve ? fay : eve;
      await waitMyTurn(mover.page, 10000);
    }
    const other = mover === eve ? fay : eve;
    const seat = await seatOf(mover);
    const turn = await turnOf(mover.page);
    const hintsLeft = () => mover.page.$eval('[data-testid="hints-left"]', (e) => Number(e.dataset.left));
    // On the laptop, a hint first: it has to come through the drop with the turn.
    if (round === 0) {
      await mover.page.click('[data-testid="hint"]');
      await mover.page.waitForSelector('[data-testid="hint-card"]:not([data-status="working"])', { timeout: 10000 });
      await mover.page.click('[data-testid="hint-close"]');
    }
    const leftBefore = await hintsLeft();
    const staged = await stageOne(mover);
    const pageId = await mover.page.evaluate(() => window.__pageId);
    mover.line.cut();
    const t0 = Date.now();
    const noticed = await mover.page.waitForSelector('[data-testid="reconnecting"]', { timeout: 6000 }).then(() => Date.now() - t0, () => null);
    const offlineSeen = await other.page.waitForSelector(`[data-testid="seat-offline-${seat}"]`, { timeout: 5000 }).then(() => true, () => false);
    const locked = await mover.page.isDisabled('[data-testid="draw"]');
    const hintLocked = await mover.page.isDisabled('[data-testid="hint"]');
    await shot(mover, 'reconnecting');
    await shot(other, 'seat-offline');
    check(noticed !== null && noticed < 5000, `${mover.name} (${size(mover)}): a silent line is noticed by the keep-alive and shows "Reconnecting" (${noticed} ms), with the turn buttons locked (${locked})`);
    check(offlineSeen, `${other.name} (${size(other)}): sees ${mover.name}'s seat marked offline`);
    check(locked, `${mover.name}: nothing can be moved while reconnecting`);
    check(hintLocked, `${mover.name}: the Hint button is locked with the board while reconnecting`);
    await mover.page.waitForTimeout(1500);
    mover.line.heal();
    const resumed = await mover.page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 8000 }).then(() => Date.now() - t0, () => null);
    const backSeen = await other.page.waitForSelector(`[data-testid="seat-back-${seat}"]`, { timeout: 5000 }).then(() => true, () => false);
    if (backSeen) await shot(other, 'seat-back');
    const sameTurn = (await turnOf(mover.page)) === turn && (await isMyTurn(mover.page));
    const mine = await tableTiles(mover);
    const theirs = await tableTiles(other);
    const rack = await rackOf(mover);
    const samePage = (await mover.page.evaluate(() => window.__pageId)) === pageId;
    check(resumed !== null && samePage, `${mover.name}: reconnects by itself without a reload (${resumed} ms after the cut)`);
    check(backSeen, `${other.name}: sees ${mover.name} come back`);
    check(sameTurn, `${mover.name}: a short drop on their turn costs nothing: still their turn ${turn}`);
    const leftAfter = await hintsLeft();
    const hintEnabled = !(await mover.page.isDisabled('[data-testid="hint"]'));
    if (round === 0) {
      // This turn's hint was already counted: showing it again is free, and it is the same one.
      await mover.page.click('[data-testid="hint"]');
      await mover.page.waitForSelector('[data-testid="hint-card"]:not([data-status="working"])', { timeout: 5000 });
    }
    check(leftAfter === leftBefore && (round === 1 || leftAfter === ONLINE_HINTS - 1) && hintEnabled && (await hintsLeft()) === leftBefore, `${mover.name}: the hint count comes through the drop (${leftBefore} -> ${leftAfter} left) and the Hint button works again`);
    if (round === 0) await mover.page.click('[data-testid="hint-close"]');
    check(mine.includes(staged) && !rack.includes(staged) && JSON.stringify(mine) === JSON.stringify(theirs), `${mover.name}: the staged tile ${staged} is still on the table, not on the rack, and both players see the same table`);
    // Take it back and pass.
    await mover.page.click('[data-testid="undo"]');
    await mover.page.waitForFunction((id) => !!document.querySelector(`[data-testid="rack"] [data-tile="${id}"]`), staged);
    await mover.page.click('[data-testid="draw"]');
    await passed(turn);
  }

  // --- Reload mid-turn with a staged move: the table comes back as the server has it, for everyone.
  {
    const mover = await moverNow();
    const other = mover === eve ? fay : eve;
    const staged = await stageOne(mover);
    const total = (await rackOf(mover)).length + (await tableTiles(mover)).length;
    await mover.page.reload();
    await mover.page.waitForSelector('[data-testid="game"]', { timeout: 15000 });
    await mover.page.waitForFunction((id) => !!document.querySelector(`[data-testid="board"] [data-tile="${id}"]`), staged, { timeout: 5000 }).catch(() => {});
    const mine = await tableTiles(mover);
    const theirs = await tableTiles(other);
    const rack = await rackOf(mover);
    check(mine.includes(staged) && !rack.includes(staged) && JSON.stringify(mine) === JSON.stringify(theirs) && rack.length + mine.length === total, `${mover.name} reloads mid-turn: the staged tile ${staged} is still on the table and matches what ${other.name} sees; no tile lost or doubled (${rack.length}+${mine.length})`);
    check(await isMyTurn(mover.page), `${mover.name}: still their turn after the reload`);
    await mover.page.click('[data-testid="undo"]');
    await mover.page.waitForFunction((id) => !!document.querySelector(`[data-testid="rack"] [data-tile="${id}"]`), staged);
    const turn = await turnOf(mover.page);
    await mover.page.click('[data-testid="draw"]');
    await passed(turn);
  }

  // --- Off turn, the socket closes (network change): back on its own, same page.
  {
    const off = (await isMyTurn(fay.page)) ? eve : fay;
    const pageId = await off.page.evaluate(() => window.__pageId);
    await off.page.evaluate(() => window.__socks.at(-1).close());
    const shown = await off.page.waitForSelector('[data-testid="reconnecting"]', { timeout: 3000 }).then(() => true, () => false);
    const back = await off.page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 8000 }).then(() => true, () => false);
    const same = (await off.page.evaluate(() => window.__pageId)) === pageId;
    check(shown && back && same, `${off.name}: a closed socket off turn shows "Reconnecting" and resumes by itself without a reload`);
  }

  // --- The player on turn stays away: the turn passes after the grace (drawing a tile, as the timer would);
  //     after the give-up time their page offers Retry and Leave, and Retry brings them back.
  {
    const mover = await moverNow();
    const other = mover === eve ? fay : eve;
    const seat = await seatOf(mover);
    const turn = await turnOf(mover.page);
    const rack = (await rackOf(mover)).length;
    mover.line.cut();
    const t0 = Date.now();
    const countdown = await other.page.waitForSelector(`[data-testid="away-countdown-${seat}"]`, { timeout: 6000 }).then((e) => e.textContent(), () => null);
    await shot(other, 'away-countdown');
    await other.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, turn, { timeout: 30000 });
    const passedAfter = (Date.now() - t0) / 1000;
    const passedLog = await other.page.$eval('[data-testid="status"]', (e) => e.textContent).catch(() => '');
    check(/^\d+s$/.test(countdown ?? '') && passedAfter >= AWAY_SEC - 1 && passedAfter < AWAY_SEC + 6, `${mover.name} stays away on their turn: ${other.name} sees "away" with a countdown (${countdown}) and the turn passes after ${passedAfter.toFixed(1)} s (grace ${AWAY_SEC} s; now "${passedLog}")`);
    const failed = await mover.page.waitForSelector('[data-testid="reconnect-failed"]', { timeout: 20000 }).then(() => (Date.now() - t0) / 1000, () => null);
    const buttons = (await mover.page.isVisible('[data-testid="reconnect-retry"]')) && (await mover.page.isVisible('[data-testid="reconnect-leave"]'));
    await shot(mover, 'reconnect-failed');
    check(failed !== null && buttons, `${mover.name}: after ${failed?.toFixed(1)} s without the host the page says so and offers Try again and Leave`);
    mover.line.heal();
    await mover.page.click('[data-testid="reconnect-retry"]');
    const back = await mover.page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 8000 }).then(() => true, () => false);
    await mover.page.waitForTimeout(300);
    const rackNow = (await rackOf(mover)).length;
    check(back && rackNow === rack + 1 && !(await isMyTurn(mover.page)), `${mover.name}: Try again brings them back to their seat with the current game (rack ${rack} -> ${rackNow}, the turn moved on)`);
  }

  // --- Same seat in a second tab: the newest one takes it; the older one says so plainly and stays stopped.
  {
    const seat = await seatOf(fay);
    const tab2 = await fay.ctx.newPage();
    await tab2.goto(link3(lineF));
    await tab2.waitForSelector('[data-testid="game"]', { timeout: 15000 });
    const told = await fay.page.waitForSelector('[data-testid="fatal"]', { timeout: 5000 }).then((e) => e.textContent(), () => null);
    await fay.page.waitForTimeout(3000);
    const stillStopped = (await fay.page.$('[data-testid="fatal"]')) !== null && (await fay.page.$('[data-testid="game"]')) === null;
    const tab2Seat = await tab2.$eval('[data-testid="game"]', (e) => Number(e.dataset.seat));
    await fay.page.screenshot({ path: `${OUT}online-seat-elsewhere-390x844.png` });
    check(!!told && told.includes('another window') && stillStopped && tab2Seat === seat, `a second tab takes Fay's seat ${tab2Seat}; the first says "${told}" and does not fight back`);
    // "Use my seat in this window" takes it back on purpose.
    await fay.page.click('[data-testid="take-seat-here"]');
    await fay.page.waitForSelector('[data-testid="game"]', { timeout: 15000 });
    const tab2Told = await tab2.waitForSelector('[data-testid="fatal"]', { timeout: 5000 }).then(() => true, () => false);
    check(tab2Told && (await seatOf(fay)) === seat, 'the first tab takes the seat back on request; the second tab is told');
    await tab2.close();
  }

  // --- Close the tab, open the invite link again later in the same browser.
  {
    const seat = await seatOf(fay);
    await fay.page.close();
    await eve.page.waitForSelector(`[data-testid="seat-offline-${seat}"]`, { timeout: 5000 });
    fay.attach(await fay.ctx.newPage());
    await fay.page.goto(link3(lineF));
    await fay.page.waitForSelector('[data-testid="game"]', { timeout: 15000 });
    check((await seatOf(fay)) === seat, `Fay closes the tab and opens the link again: straight back to seat ${seat}, no name or PIN asked`);
  }

  // --- Another device: the room code without the PIN explains what to do, then name + PIN takes the seat back.
  {
    const seat = await seatOf(fay);
    await fay.page.click('[data-testid="menu"]');
    const pin = (await fay.page.textContent('[data-testid="menu-pin"]')).trim();
    await fay.page.keyboard.press('Escape');
    const rack = await rackOf(fay);
    const phone2 = await rcPlayer('Fay2', lineF, { width: 390, height: 844 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await phone2.page.goto(link3(lineF));
    await phone2.page.fill('[data-testid="name"]', 'Fay');
    await phone2.page.click('[data-testid="join-room"]');
    await phone2.page.waitForSelector('[data-testid="pin-retry"]', { timeout: 5000 });
    await phone2.page.click('[data-testid="pin-retry"]');
    const notice = await phone2.page.waitForSelector('[data-testid="pin-needed"]', { timeout: 5000 }).then((e) => e.textContent(), () => '');
    const hint = await phone2.page.textContent('[data-testid="pin-hint"]');
    const prefilled = await phone2.page.inputValue('[data-testid="room-code"]');
    await phone2.page.fill('[data-testid="name"]', 'Fay');
    await phone2.page.screenshot({ path: `${OUT}online-pin-needed-390x844.png` });
    check(notice.includes(code3) && notice.includes('seat PIN') && hint.includes('game menu') && prefilled === code3, `a second device without the PIN is told the game has started and where to find the PIN ("${notice}" / "${hint}")`);
    await phone2.page.fill('[data-testid="room-pin"]', pin);
    await phone2.page.click('[data-testid="join-room"]');
    await phone2.page.waitForSelector('[data-testid="game"]', { timeout: 15000 });
    const told = await fay.page.waitForSelector('[data-testid="fatal"]', { timeout: 5000 }).then(() => true, () => false);
    check((await seatOf(phone2)) === seat && JSON.stringify(await rackOf(phone2)) === JSON.stringify(rack) && told, `with name + PIN ${pin} the second device has Fay's seat ${seat} and rack; the first device is told`);
    await fay.ctx.close();
    fay = phone2;
  }

  // --- The host restarts mid-game: both pages show the calm reconnecting state and come back to their seats.
  {
    const mover = await moverNow();
    const staged = await stageOne(mover);
    await eve.page.waitForTimeout(600); // let the debounced save land
    const snap = (p) => Promise.all([seatOf(p), turnOf(p.page), rackOf(p), tableTiles(p), p.page.$eval('[data-testid="hints-left"]', (e) => Number(e.dataset.left))]).then(([seat, turn, rack, table, hints]) => ({ seat, turn, rack: rack.join(), table: table.join(), hints }));
    const before = await Promise.all([eve, fay].map(snap));
    host3.kill('SIGKILL');
    const shown = await Promise.all([eve, fay].map((p) => p.page.waitForSelector('[data-testid="reconnecting"]', { timeout: 8000 }).then(() => true, () => false)));
    await startHost3();
    const back = await Promise.all([eve, fay].map((p) => p.page.waitForSelector('[data-testid="net-banner"]', { state: 'detached', timeout: 15000 }).then(() => true, () => false)));
    await eve.page.waitForTimeout(500);
    const after = await Promise.all([eve, fay].map(snap));
    check(shown.every(Boolean) && back.every(Boolean), `host restart: both pages show "Reconnecting" and come back by themselves (${shown.join(',')} / ${back.join(',')})`);
    check(JSON.stringify(after) === JSON.stringify(before) && after.every((a) => a.table.includes(staged)), `after the restart both are in their seats with the same turn, racks, table and hints left (${after.map((a) => a.hints).join(', ')}), staged tile ${staged} included`);
    const offline = await eve.page.$$('[data-testid^="seat-offline-"]');
    check(offline.length === 0, 'and nobody is shown offline any more');
  }
  check(eve.errors.length === 0 && fay.errors.length === 0, `no page errors in the reconnect checks ${[...eve.errors, ...fay.errors].join(' | ')}`);
  await eve.ctx.close();
  await fay.ctx.close();
  await stopHost(host3);
}

/**
 * Keyboard play online: the player whose turn it is lays a tile down with keys, takes it back and draws; the other
 * player and a spectator hear it through the live region; the spectator can move around the table with the arrows
 * but nothing they press changes it (and nothing is sent).
 */
async function keysSection() {
  const L = 'online keys';
  const focusAt = (page) =>
    page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body) return 'BODY';
      if (a.dataset.tile) return `${a.closest('[data-band="table"]') ? 'table' : 'rack'}:${a.dataset.tile}`;
      return a.dataset.testid || a.className || a.tagName;
    });
  const tabTo = async (page, pred, max = 60) => {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press('Tab');
      if (pred(await focusAt(page))) return true;
    }
    return false;
  };
  const heard = (page, text, timeout = 6000) =>
    page.waitForFunction((t) => document.querySelector('[data-testid="live-region"]')?.textContent.includes(t), text, { timeout }).then(
      () => true,
      () => false,
    );
  const live = (page) => page.$eval('[data-testid="live-region"]', (e) => e.textContent.trim());
  const ria = await player('Ria', { width: 1440, height: 900 });
  const sid = await player('Sid', { width: 1280, height: 720 });
  const tess = await player('Tess', { width: 390, height: 844 });
  const sentByTess = [];
  tess.page.on('websocket', (ws) => ws.on('framesent', (f) => sentByTess.push(String(f.payload))));
  await ria.page.goto(BASE);
  await ria.page.click('[data-testid="mode-friends"]');
  await ria.page.fill('[data-testid="name"]', 'Ria');
  await ria.page.click('[data-testid="create-room"]');
  await ria.page.waitForSelector('[data-testid="lobby"]');
  const code = (await ria.page.textContent('[data-testid="room-code-display"]')).trim();
  await sid.page.goto(`${BASE}/?room=${code}`);
  await sid.page.fill('[data-testid="name"]', 'Sid');
  await sid.page.click('[data-testid="join-room"]');
  await sid.page.waitForSelector('[data-testid="lobby"]');
  await tess.page.goto(`${BASE}/?room=${code}`);
  await tess.page.fill('[data-testid="name"]', 'Tess');
  await tess.page.click('[data-testid="watch-room"]');
  await tess.page.waitForSelector('[data-testid="lobby-watching"]');
  await setLobbyBox(ria.page, '[data-testid="lobby-bots"]', false);
  await ria.page.click('[data-testid="lobby-count-2"]');
  await ria.page.waitForFunction(() => document.querySelector('[data-testid="lobby-summary"]')?.textContent.startsWith('2 players'));
  await ria.page.click('[data-testid="lobby-start"]');
  for (const p of [ria, sid, tess]) await p.page.waitForSelector('[data-testid="game"]', { timeout: 10000 });
  await Promise.race([waitMyTurn(ria.page, 15000), waitMyTurn(sid.page, 15000)]);
  const mover = (await isMyTurn(ria.page)) ? ria : sid;
  const other = mover === ria ? sid : ria;
  const page = mover.page;
  await page.waitForSelector('[data-testid="turn-banner"]', { state: 'detached' }).catch(() => {});
  const turn0 = await turnOf(page);

  // The mover: Tab to the rack, select a tile, N lays it down as a new set (streamed to the others as usual).
  await page.evaluate(() => document.activeElement?.blur());
  const inRack = await tabTo(page, (a) => a.startsWith('rack:'));
  const tile = (await focusAt(page)).slice(5);
  await page.keyboard.press('Space');
  await page.keyboard.press('n');
  const onTable = await page.waitForSelector(`[data-testid="board"] [data-tile="${tile}"]`, { timeout: 5000 }).then(() => true, () => false);
  const focusTable = await focusAt(page);
  const said = await heard(page, 'Set of 1, invalid');
  const seenLive = await Promise.all([other, tess].map((p) => p.page.waitForSelector(`[data-testid="board"] [data-tile="${tile}"]`, { timeout: 5000 }).then(() => true, () => false)));
  check(inRack && onTable && focusTable === `table:${tile}` && said, `${L}: ${mover.name} lays ${tile} on the table with Space and N; focus follows it; the live region says "${await live(page)}"`);
  check(seenLive.every(Boolean), `${L}: the keyboard move reaches ${other.name} and the spectator like any other (live rearrangement)`);
  await page.screenshot({ path: `${OUT}online-keys-mover-1440x900.png` });

  // The spectator: one tab stop on the table, arrows move, but Space, Enter, M and Backspace change nothing.
  const tp = tess.page;
  const sent0 = sentByTess.length;
  await tp.evaluate(() => document.activeElement?.blur());
  const tReach = await tabTo(tp, (a) => a.startsWith('table:'));
  const tAt = await focusAt(tp);
  const tRack = await tp.$('[data-testid="rack"] [tabindex="0"]').then((e) => !!e && e.isVisible());
  for (const k of ['Space', 'Enter', 'm', 'n', 'Backspace']) await tp.keyboard.press(k);
  const readOnly = await heard(tp, 'You are watching');
  const stillThere = await tp.$(`[data-testid="board"] [data-tile="${tile}"]`);
  await tp.waitForTimeout(400);
  const tessSent = sentByTess.slice(sent0).map((f) => JSON.parse(f).t).filter((t) => t !== 'ping' && t !== 'pong');
  const tFocus = await focusAt(tp);
  check(tReach && tAt === `table:${tile}` && !tRack && readOnly && !!stillThere && tFocus !== 'BODY', `${L}: the spectator reaches the table tile with Tab (${tAt}), has no rack, and keys only say "${await live(tp)}"`);
  check(tessSent.length === 0, `${L}: nothing the spectator pressed was sent (${tessSent.join(', ') || 'no game messages'})`);
  await tp.screenshot({ path: `${OUT}online-keys-spectator-390x844.png` });

  // The mover takes it back (Backspace), then draws from the keyboard; everyone hears the turn change.
  await page.keyboard.press('Backspace');
  const back = await page.waitForSelector(`[data-testid="rack"] [data-tile="${tile}"]`, { timeout: 5000 }).then(() => true, () => false);
  const backFocus = await focusAt(page);
  const toDraw = await tabTo(page, (a) => a === 'draw');
  await page.keyboard.press('Enter');
  await page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]').dataset.turn) > t, turn0, { timeout: 10000 });
  await page.waitForTimeout(300);
  const afterDraw = await focusAt(page);
  const otherTurn = await heard(other.page, 'Your turn');
  const tessHeard = await heard(tp, `${mover.name} drew a tile`);
  check(back && backFocus === `rack:${tile}` && toDraw && afterDraw !== 'BODY', `${L}: Backspace takes the tile back (focus ${backFocus}); Draw from the keyboard ends the turn and focus stays on the page (${afterDraw})`);
  check(otherTurn && tessHeard, `${L}: ${other.name} hears "Your turn" and the spectator hears "${await live(tp)}"`);
  check([ria, sid, tess].every((p) => p.errors.length === 0), `${L}: no page errors ${[ria, sid, tess].flatMap((p) => p.errors).join(' | ')}`);
  for (const p of [ria, sid, tess]) await p.ctx.close();
}

/**
 * A connected player who walks away from an untimed game. A fourth host with a short idle time (2 s instead of
 * 60 s): the host (in Korean) gets an "idle" badge and a Bot button on that seat, the computer plays it, and the
 * player takes the seat back with the same button an away player uses. Runs alone with E2E_ONLY=stall.
 */
async function stallSection() {
  const L = 'stalled turn';
  const PORT6 = PORT + 6;
  const B6 = `http://localhost:${PORT6}`;
  const host6 = spawn(process.execPath, ['server/main.ts'], {
    env: { ...process.env, PORT: String(PORT6), TILEWISE_BOT_DELAY_MS: '300', TILEWISE_STALL_SEC: '2', TILEWISE_DATA_DIR: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  host6.stderr.on('data', (d) => process.stderr.write(d));
  process.on('exit', () => host6.kill());
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('stall host did not start')), 15000);
    let log = '';
    host6.stdout.on('data', (d) => ((log += d), log.includes('Ctrl+C stops') && (clearTimeout(t), resolve())));
  });
  const ana = await player('Ana', { width: 1280, height: 720 }, { locale: 'ko-KR' });
  const bo = await player('Bo', { width: 390, height: 844 });
  await ana.page.goto(B6);
  await ana.page.click('[data-testid="mode-friends"]');
  await ana.page.fill('[data-testid="name"]', 'Ana');
  await ana.page.click('[data-testid="create-room"]');
  await ana.page.waitForSelector('[data-testid="lobby"]');
  const code = (await ana.page.textContent('[data-testid="room-code-display"]')).trim();
  await bo.page.goto(`${B6}/?room=${code}`);
  await bo.page.fill('[data-testid="name"]', 'Bo');
  await bo.page.click('[data-testid="join-room"]');
  await bo.page.waitForSelector('[data-testid="lobby"]');
  await setLobbyBox(ana.page, '[data-testid="lobby-bots"]', false);
  await ana.page.click('[data-testid="lobby-count-2"]');
  await ana.page.waitForFunction(() => /^2/.test(document.querySelector('[data-testid="lobby-summary"]')?.textContent ?? ''));
  await ana.page.click('[data-testid="lobby-start"]');
  for (const p of [ana, bo]) await p.page.waitForSelector('[data-testid="game"]', { timeout: 10000 });
  const anaTurn = () => ana.page.$eval('[data-testid="status"]', (e) => e.textContent.startsWith('내 차례')).catch(() => false);
  const anaDraws = async () => {
    await ana.page.waitForFunction(() => document.querySelector('[data-testid="status"]')?.textContent?.startsWith('내 차례'), null, { timeout: 15000 });
    const t = await turnOf(ana.page);
    await ana.page.click('[data-testid="draw"]');
    await ana.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, t);
  };
  await ana.page.waitForTimeout(500);
  if (await anaTurn()) await anaDraws();
  await waitMyTurn(bo.page, 15000);
  const turn = await turnOf(ana.page);
  // Bo does nothing. Not at once: the badge only comes after the idle time.
  const early = await ana.page.$('[data-testid^="seat-idle-"]');
  const idle = await ana.page.waitForSelector('[data-testid^="seat-idle-"]', { timeout: 8000 }).then(() => true, () => false);
  const badge = idle ? await ana.page.textContent('[data-testid^="seat-idle-"] .badge') : '';
  const btn = idle ? await ana.page.textContent('[data-testid^="seat-idle-"] [data-testid^="bot-seat-"]') : '';
  const boBtn = await bo.page.$('[data-testid^="bot-seat-"]');
  await ana.page.screenshot({ path: `${OUT}online-stalled-host-ko-1280x720.png` });
  check(!early && idle && badge === '응답 없음' && btn === '봇' && !boBtn && (await turnOf(ana.page)) === turn, `${L}: after Bo idles on an untimed turn, the host sees "${badge}" and a "${btn}" button on Bo's seat; Bo does not`);
  // The host hands the seat to the computer: it plays Bo's turn, and Bo is offered the seat back.
  await ana.page.click('[data-testid^="seat-idle-"] [data-testid^="bot-seat-"]');
  const played = await ana.page.waitForFunction((t) => Number(document.querySelector('[data-testid="game"]')?.dataset.turn) > t, turn, { timeout: 10000 }).then(() => true, () => false);
  const offered = await bo.page.waitForSelector('[data-testid="reclaim"]', { timeout: 5000 }).then(() => true, () => false);
  const ctl = await ana.page.$('[data-testid^="botctl-"]');
  await bo.page.screenshot({ path: `${OUT}online-stalled-guest-390x844.png` });
  check(played && offered && !!ctl, `${L}: the computer plays Bo's stalled turn, the host sees it playing that seat, and Bo gets "Take my seat back"`);
  await bo.page.click('[data-testid="reclaim"]');
  await bo.page.waitForSelector('[data-testid="reclaim-pending"]', { timeout: 5000 });
  // The computer may have played more of Bo's turns meanwhile; Ana draws until it is Bo's own turn again.
  for (let i = 0; i < 4 && !(await isMyTurn(bo.page)); i++) {
    if (await anaTurn()) await anaDraws();
    else await ana.page.waitForTimeout(300);
  }
  const back = await waitMyTurn(bo.page, 15000).then(() => true, () => false);
  const stillBot = await ana.page.$('[data-testid^="botctl-"]');
  check(back && !stillBot, `${L}: Bo takes the seat back at the start of their next turn, like an away player`);
  check(ana.errors.length === 0 && bo.errors.length === 0, `${L}: no page errors ${[...ana.errors, ...bo.errors].join(' | ')}`);
  for (const p of [ana, bo]) await p.ctx.close();
  await stopHost(host6);
}
