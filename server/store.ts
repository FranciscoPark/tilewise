import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Rooms on disk: one JSON file per room under the data directory
 * (data/rooms/<CODE>.json by default; the directory is gitignored).
 *
 *  - Writes are atomic: the JSON goes to a temporary file that is then renamed
 *    over the old one, so a crash mid-write leaves the previous version intact.
 *  - Writes are debounced per room: a burst of moves (live rearrangement sends
 *    several updates a second) becomes one write shortly after it settles.
 *  - flush() writes everything pending synchronously (shutdown).
 */

export interface StoreOptions {
  dir: string;
  /** Delay after the last change before a room is written (ms). */
  debounceMs?: number;
  log?: (line: string) => void;
}

export class RoomStore {
  readonly dir: string;
  private debounceMs: number;
  private log: (line: string) => void;
  private pending = new Map<string, { timer: ReturnType<typeof setTimeout>; snapshot: () => unknown }>();

  constructor(opts: StoreOptions) {
    this.dir = join(opts.dir, 'rooms');
    this.debounceMs = opts.debounceMs ?? 250;
    this.log = opts.log ?? (() => {});
    mkdirSync(this.dir, { recursive: true });
  }

  private file(code: string) {
    return join(this.dir, `${code}.json`);
  }

  /** Write `code` soon; `snapshot` is called at write time, so the latest state is saved. */
  schedule(code: string, snapshot: () => unknown): void {
    const prev = this.pending.get(code);
    if (prev) clearTimeout(prev.timer);
    const timer = setTimeout(() => this.write(code), this.debounceMs);
    timer.unref?.();
    this.pending.set(code, { timer, snapshot });
  }

  /** Write one room now. */
  write(code: string): void {
    const p = this.pending.get(code);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(code);
    try {
      const data = JSON.stringify(p.snapshot());
      const file = this.file(code);
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, data);
      renameSync(tmp, file);
    } catch (e) {
      this.log(`could not save room ${code}: ${(e as Error).message}`);
    }
  }

  /** Write every pending room synchronously (on shutdown). */
  flush(): void {
    for (const code of [...this.pending.keys()]) this.write(code);
  }

  remove(code: string): void {
    const p = this.pending.get(code);
    if (p) clearTimeout(p.timer);
    this.pending.delete(code);
    try {
      if (existsSync(this.file(code))) unlinkSync(this.file(code));
    } catch {
      /* already gone */
    }
  }

  /** Every saved room that parses; broken files are skipped (and reported). */
  loadAll(): unknown[] {
    const out: unknown[] = [];
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      try {
        out.push(JSON.parse(readFileSync(join(this.dir, name), 'utf8')));
      } catch (e) {
        this.log(`skipping unreadable room file ${name}: ${(e as Error).message}`);
      }
    }
    return out;
  }
}
