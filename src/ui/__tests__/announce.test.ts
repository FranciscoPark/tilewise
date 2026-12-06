import { describe, expect, it } from 'vitest';
import { Announcer, MAX_PARTS, MIN_GAP_MS, WINDOW_MS, combine } from '../announce.ts';

/** A clock the test moves by hand. */
function fakeClock() {
  let now = 0;
  let timers: { at: number; f: () => void; id: number }[] = [];
  let next = 1;
  return {
    clock: {
      now: () => now,
      setTimeout: (f: () => void, ms: number) => {
        const id = next++;
        timers.push({ at: now + ms, f, id });
        return id;
      },
      clearTimeout: (id: unknown) => {
        timers = timers.filter((t) => t.id !== id);
      },
    },
    advance(ms: number) {
      now += ms;
      for (const t of timers.filter((x) => x.at <= now).sort((a, b) => a.at - b.at)) {
        timers = timers.filter((x) => x !== t);
        t.f();
      }
    },
  };
}

const more = (n: number) => `${n} more.`;

describe('live region coalescing', () => {
  it('reads a short batch in order, as sentences, without repeats', () => {
    expect(combine(['Ana played 3 tiles.', 'Your turn.'], more)).toBe('Ana played 3 tiles. Your turn.');
    expect(combine(['Your turn.', 'Your turn.'], more)).toBe('Your turn.');
  });

  it('a burst keeps only the newest parts behind a count', () => {
    const parts = ['A drew a tile.', 'B drew a tile.', 'C played 3 tiles.', 'D drew a tile.', 'Your turn.'];
    expect(combine(parts, more)).toBe(`3 more. D drew a tile. Your turn.`);
    expect(combine(parts, more).split('. ').length).toBeLessThanOrEqual(MAX_PARTS + 1);
  });

  it('messages within the window become one; the next waits out the minimum gap', () => {
    const { clock, advance } = fakeClock();
    const said: string[] = [];
    const a = new Announcer((t) => said.push(t), more, clock);
    a.push('Ben drew a tile');
    advance(100);
    a.push('Cleo played 3 tiles');
    advance(WINDOW_MS);
    expect(said).toEqual(['Ben drew a tile. Cleo played 3 tiles.']);
    a.push('Your turn');
    advance(WINDOW_MS);
    expect(said).toHaveLength(1);
    advance(MIN_GAP_MS);
    expect(said).toEqual(['Ben drew a tile. Cleo played 3 tiles.', 'Your turn.']);
  });

  it('a fast run of computer turns is read as a handful of messages, not one per move', () => {
    const { clock, advance } = fakeClock();
    const said: string[] = [];
    const a = new Announcer((t) => said.push(t), more, clock);
    // 30 moves, one every 150 ms (4.5 s of play).
    for (let i = 0; i < 30; i++) {
      a.push(`Bot ${i} drew a tile`);
      advance(150);
    }
    advance(MIN_GAP_MS + WINDOW_MS);
    expect(said.length).toBeLessThanOrEqual(Math.ceil(4500 / MIN_GAP_MS) + 1);
    expect(said[said.length - 1]).toContain('Bot 29 drew a tile.');
    expect(said.every((t) => t.split('. ').length <= MAX_PARTS + 1)).toBe(true);
  });

  it('a newer message with the same key replaces a waiting one', () => {
    const { clock, advance } = fakeClock();
    const said: string[] = [];
    const a = new Announcer((t) => said.push(t), more, clock);
    a.push('1 selected', 'sel');
    a.push('2 selected', 'sel');
    a.push('Ana drew a tile');
    a.push('3 selected', 'sel');
    advance(WINDOW_MS);
    expect(said).toEqual(['Ana drew a tile. 3 selected.']);
  });

  it('flush reads at once; clear forgets', () => {
    const { clock, advance } = fakeClock();
    const said: string[] = [];
    const a = new Announcer((t) => said.push(t), more, clock);
    a.push('Hint: draw a tile.');
    a.flush();
    expect(said).toEqual(['Hint: draw a tile.']);
    a.push('Stale');
    a.clear();
    advance(MIN_GAP_MS * 2);
    expect(said).toHaveLength(1);
  });
});
