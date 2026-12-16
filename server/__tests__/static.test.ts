import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Host, acceptedEncodings, startHost } from '../app.ts';

/* The built client: compressed copies by Accept-Encoding, with the cache headers kept. */

/*
 * The build rewriting dist while the host serves: `unlinkBeforeRead` deletes a file in the gap between the host's
 * checks and its read, and `failAfterFirstChunk` makes a read fail after the response has started.
 */
const race = vi.hoisted(() => ({ unlinkBeforeRead: '', failAfterFirstChunk: '' }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const createReadStream = ((path: string, ...rest: unknown[]) => {
    if (race.unlinkBeforeRead && String(path).endsWith(race.unlinkBeforeRead)) fs.unlinkSync(path);
    const stream = (fs.createReadStream as (...a: unknown[]) => import('node:fs').ReadStream)(path, ...rest);
    if (race.failAfterFirstChunk && String(path).endsWith(race.failAfterFirstChunk)) {
      const push = stream.push.bind(stream);
      let chunks = 0;
      stream.push = (chunk: unknown) => {
        if (chunk !== null && ++chunks === 2) process.nextTick(() => stream.destroy(Object.assign(new Error('read failed'), { code: 'EIO' })));
        return push(chunk);
      };
    }
    return stream;
  }) as typeof fs.createReadStream;
  return { ...fs, default: { ...fs, createReadStream }, createReadStream };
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
function get(path: string, encoding?: string, method = 'GET'): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; complete: boolean }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: host.port, path, method, headers: encoding === undefined ? {} : { 'accept-encoding': encoding } }, (res) => {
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
  });
});

describe('a file that changes under the host (npm run build while it serves)', () => {
  it('a file deleted between the check and the read gets a 404, and the host keeps serving', async () => {
    writeFileSync(join(dist, 'assets', 'gone-abc.js'), js);
    race.unlinkBeforeRead = 'gone-abc.js';
    try {
      const r = await get('/assets/gone-abc.js');
      expect(r.status).toBe(404);
      expect(r.headers['cache-control']).toBeUndefined();
    } finally {
      race.unlinkBeforeRead = '';
    }
    // The compressed copy disappearing is the same case.
    writeFileSync(join(dist, 'assets', 'gone2-abc.js'), js);
    writeFileSync(join(dist, 'assets', 'gone2-abc.js.br'), brotliCompressSync(js));
    race.unlinkBeforeRead = 'gone2-abc.js.br';
    try {
      expect((await get('/assets/gone2-abc.js', 'br')).status).toBe(404);
    } finally {
      race.unlinkBeforeRead = '';
    }
    const ok = await get('/assets/index-abc.js', 'br');
    expect(ok.status).toBe(200);
    expect(brotliDecompressSync(ok.body).toString()).toBe(js);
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
});
