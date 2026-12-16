import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Host, acceptedEncodings, startHost } from '../app.ts';

/* The built client: compressed copies by Accept-Encoding, with the cache headers kept. */

/*
 * The build rewriting dist while the host serves. Each hook names a file (by the end of its path):
 * `unlinkBeforeOpen` deletes it just before the host opens it, `rewriteAfterStat` replaces its content after the
 * host has read its length, and `failAfterFirstChunk` makes its read fail after the response has started.
 */
const race = vi.hoisted(() => ({ unlinkBeforeOpen: '', rewriteAfterStat: { file: '', content: '' }, failAfterFirstChunk: '' }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fsp = await importOriginal<typeof import('node:fs/promises')>();
  const { unlinkSync, writeFileSync: write } = await import('node:fs');
  const open = (async (path: string, ...rest: unknown[]) => {
    const p = String(path);
    if (race.unlinkBeforeOpen && p.endsWith(race.unlinkBeforeOpen)) unlinkSync(p);
    const fh = await (fsp.open as (...a: unknown[]) => Promise<import('node:fs/promises').FileHandle>)(path, ...rest);
    if (race.rewriteAfterStat.file && p.endsWith(race.rewriteAfterStat.file)) {
      const stat = fh.stat.bind(fh);
      fh.stat = (async (...a: unknown[]) => {
        const st = await (stat as (...b: unknown[]) => Promise<import('node:fs').Stats>)(...a);
        write(p, race.rewriteAfterStat.content); // in place: the open file sees the new content
        return st;
      }) as typeof fh.stat;
    }
    if (race.failAfterFirstChunk && p.endsWith(race.failAfterFirstChunk)) {
      const createReadStream = fh.createReadStream.bind(fh);
      fh.createReadStream = ((...a: Parameters<typeof createReadStream>) => {
        const stream = createReadStream(...a);
        const push = stream.push.bind(stream);
        let chunks = 0;
        stream.push = (chunk: unknown) => {
          if (chunk !== null && ++chunks === 2) process.nextTick(() => stream.destroy(Object.assign(new Error('read failed'), { code: 'EIO' })));
          return push(chunk);
        };
        return stream;
      }) as typeof fh.createReadStream;
    }
    return fh;
  }) as typeof fsp.open;
  return { ...fsp, default: { ...fsp, open }, open };
});

let host: Host;
let dist: string;
const js = `console.log(${JSON.stringify('tilewise '.repeat(2000))});`;
const html = `<!doctype html><title>Tilewise</title>${'<p>hello</p>'.repeat(200)}`;

beforeAll(async () => {
  dist = mkdtempSync(join(tmpdir(), 'tilewise-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), html);
  writeFileSync(join(dist, 'index.html.br'), brotliCompressSync(html));
  writeFileSync(join(dist, 'index.html.gz'), gzipSync(html));
  writeFileSync(join(dist, 'assets', 'index-abc.js'), js);
  writeFileSync(join(dist, 'assets', 'index-abc.js.br'), brotliCompressSync(js));
  writeFileSync(join(dist, 'assets', 'index-abc.js.gz'), gzipSync(js));
  // A text file without compressed copies is served as it is.
  writeFileSync(join(dist, 'assets', 'plain-abc.css'), 'body{color:red}');
  host = await startHost({ port: 0, host: '127.0.0.1', distDir: dist });
});
afterAll(async () => {
  await host.close();
  rmSync(dist, { recursive: true, force: true });
});

/** A raw GET (fetch would decode the body and hide the headers that matter here). */
function get(path: string, encoding?: string, method = 'GET', agent?: Agent): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; complete: boolean }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: host.port, path, method, agent, headers: encoding === undefined ? {} : { 'accept-encoding': encoding } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', () => {}); // a response cut short ("aborted"); `complete` says so
      res.on('close', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks), complete: res.complete }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('compressed static files', () => {
  it('serves brotli first, then gzip, then the plain file, with Vary and the same cache headers', async () => {
    const br = await get('/assets/index-abc.js', 'gzip, deflate, br');
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers.vary).toBe('Accept-Encoding');
    expect(br.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(br.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(Number(br.headers['content-length'])).toBe(br.body.length);
    expect(br.body.length).toBeLessThan(js.length / 10);
    expect(brotliDecompressSync(br.body).toString()).toBe(js);

    const gz = await get('/assets/index-abc.js', 'gzip');
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.body).toString()).toBe(js);

    const plain = await get('/assets/index-abc.js');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers.vary).toBe('Accept-Encoding');
    expect(plain.body.toString()).toBe(js);

    // q=0 refuses an encoding.
    expect((await get('/assets/index-abc.js', 'br;q=0, gzip;q=0.5')).headers['content-encoding']).toBe('gzip');
  });

  it('the page itself (and the room-link fallback) is compressed too and never cached', async () => {
    for (const path of ['/', '/?room=ABCDE']) {
      const r = await get(path, 'br');
      expect(r.headers['content-encoding']).toBe('br');
      expect(r.headers['cache-control']).toBe('no-cache');
      expect(brotliDecompressSync(r.body).toString()).toBe(html);
    }
    const head = await get('/', 'br', 'HEAD');
    expect(head.headers['content-encoding']).toBe('br');
    expect(head.body.length).toBe(0);
  });

  it('a text file without compressed copies is served as it is', async () => {
    const css = await get('/assets/plain-abc.css', 'br, gzip');
    expect(css.headers['content-encoding']).toBeUndefined();
    expect(css.body.toString()).toBe('body{color:red}');
  });

  it('reads Accept-Encoding', () => {
    expect([...acceptedEncodings('gzip, deflate, br, zstd')]).toEqual(['gzip', 'deflate', 'br', 'zstd']);
    expect([...acceptedEncodings('br;q=0, gzip;q=1.0')]).toEqual(['gzip']);
    expect([...acceptedEncodings(undefined)]).toEqual([]);
    // A missing or malformed weight counts as 1; only an explicit 0 refuses.
    expect([...acceptedEncodings('br;q=, gzip;q=0.0, deflate;q')]).toEqual(['br', 'deflate']);
  });
});

describe('a file that changes under the host (npm run build while it serves)', () => {
  it('a file deleted before the read gets a 404, and the host keeps serving', async () => {
    writeFileSync(join(dist, 'assets', 'gone-abc.js'), js);
    race.unlinkBeforeOpen = 'gone-abc.js';
    try {
      const r = await get('/assets/gone-abc.js');
      expect(r.status).toBe(404);
      expect(r.headers['cache-control']).toBeUndefined();
    } finally {
      race.unlinkBeforeOpen = '';
    }
    const ok = await get('/assets/index-abc.js', 'br');
    expect(ok.status).toBe(200);
    expect(brotliDecompressSync(ok.body).toString()).toBe(js);
  });

  it('a compressed copy deleted before the read falls back to the next one, then to the plain file', async () => {
    writeFileSync(join(dist, 'assets', 'gone2-abc.js'), js);
    writeFileSync(join(dist, 'assets', 'gone2-abc.js.br'), brotliCompressSync(js));
    writeFileSync(join(dist, 'assets', 'gone2-abc.js.gz'), gzipSync(js));
    race.unlinkBeforeOpen = 'gone2-abc.js.br';
    try {
      const gz = await get('/assets/gone2-abc.js', 'br, gzip');
      expect(gz.status).toBe(200);
      expect(gz.headers['content-encoding']).toBe('gzip');
      expect(gunzipSync(gz.body).toString()).toBe(js);
    } finally {
      race.unlinkBeforeOpen = '';
    }
    writeFileSync(join(dist, 'assets', 'gone3-abc.js'), js);
    writeFileSync(join(dist, 'assets', 'gone3-abc.js.br'), brotliCompressSync(js));
    race.unlinkBeforeOpen = 'gone3-abc.js.br';
    try {
      const plain = await get('/assets/gone3-abc.js', 'br');
      expect(plain.status).toBe(200);
      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(plain.headers.vary).toBe('Accept-Encoding');
      expect(plain.body.toString()).toBe(js);
    } finally {
      race.unlinkBeforeOpen = '';
    }
  });

  it('a file rewritten longer after its length was read: exactly that many bytes, and the connection stays usable', async () => {
    const before = 'a'.repeat(1000);
    writeFileSync(join(dist, 'assets', 'grow-abc.css'), before);
    race.rewriteAfterStat = { file: 'grow-abc.css', content: 'b'.repeat(5000) };
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const r = await get('/assets/grow-abc.css', undefined, 'GET', agent);
      expect(r.status).toBe(200);
      expect(Number(r.headers['content-length'])).toBe(before.length);
      expect(r.complete).toBe(true);
      expect(r.body.toString()).toBe('b'.repeat(before.length));
      race.rewriteAfterStat = { file: '', content: '' };
      // The same socket: no surplus bytes were left on it to be read as the next response.
      const next = await get('/assets/plain-abc.css', undefined, 'GET', agent);
      expect(next.status).toBe(200);
      expect(next.body.toString()).toBe('body{color:red}');
    } finally {
      race.rewriteAfterStat = { file: '', content: '' };
      agent.destroy();
    }
  });

  it('a file rewritten shorter after its length was read: the response is cut, not left hanging', async () => {
    const before = 'a'.repeat(5000);
    writeFileSync(join(dist, 'assets', 'shrink-abc.css'), before);
    race.rewriteAfterStat = { file: 'shrink-abc.css', content: 'b'.repeat(1000) };
    try {
      const r = await get('/assets/shrink-abc.css');
      expect(r.status).toBe(200);
      expect(Number(r.headers['content-length'])).toBe(before.length);
      expect(r.complete).toBe(false);
      expect(r.body.length).toBeLessThan(before.length);
    } finally {
      race.rewriteAfterStat = { file: '', content: '' };
    }
    expect((await get('/assets/plain-abc.css')).status).toBe(200);
  });

  it('a read that fails after the headers went out cuts the response short, and the host keeps serving', async () => {
    const big = Buffer.alloc(1024 * 1024, 'x'); // several chunks, so the failure comes mid-body
    writeFileSync(join(dist, 'assets', 'big-abc.bin'), big);
    race.failAfterFirstChunk = 'big-abc.bin';
    try {
      const r = await get('/assets/big-abc.bin');
      expect(r.status).toBe(200);
      expect(Number(r.headers['content-length'])).toBe(big.length);
      expect(r.complete).toBe(false);
      expect(r.body.length).toBeLessThan(big.length);
    } finally {
      race.failAfterFirstChunk = '';
    }
    const ok = await get('/assets/index-abc.js');
    expect(ok.status).toBe(200);
    expect(ok.body.toString()).toBe(js);
  });

  it('a compressed copy older than its original is stale: the plain file is served', async () => {
    const fresh = `console.log(${JSON.stringify('new '.repeat(500))});`;
    writeFileSync(join(dist, 'assets', 'stale-abc.js'), fresh);
    writeFileSync(join(dist, 'assets', 'stale-abc.js.br'), brotliCompressSync('console.log("old");'));
    const now = Date.now() / 1000;
    utimesSync(join(dist, 'assets', 'stale-abc.js.br'), now - 60, now - 60);
    const r = await get('/assets/stale-abc.js', 'br');
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.body.toString()).toBe(fresh);
  });
});

describe('missing files', () => {
  it('a missing asset or file is a 404 (an old hashed script after a rebuild), page routes still get the app', async () => {
    for (const path of ['/assets/index-OLDHASH.js', '/assets/nothing', '/favicon.ico']) {
      const r = await get(path, 'br');
      expect(r.status, path).toBe(404);
      expect(r.headers['content-type'], path).toBe('text/plain');
    }
    for (const path of ['/', '/?room=ABCDE', '/somewhere']) {
      const r = await get(path, 'br');
      expect(r.status, path).toBe(200);
      expect(brotliDecompressSync(r.body).toString(), path).toBe(html);
    }
  });
});
