import { type Stats, statSync } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientMsg, PingMsg, PongMsg, ServerMsg } from '../src/net/protocol.ts';
import { isCompressible } from './compress.ts';
import { type Conn, type ManagerOptions, type Room, type RoomOptions, RoomManager } from './room.ts';

export interface HostOptions extends Partial<RoomOptions>, ManagerOptions {
  port?: number;
  host?: string;
  /** Built client to serve; nothing is served (only /ws) when it does not exist. */
  distDir?: string;
  /** Close sockets that miss a heartbeat for this long (ms). */
  heartbeatMs?: number;
  /** Base URLs friends on the LAN can use (shown in the lobby when the host opened localhost). */
  lanUrls?: string[];
}

export interface Host {
  port: number;
  server: Server;
  rooms: RoomManager;
  close(): Promise<void>;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

const MSG_TYPES = new Set(['create', 'join', 'config', 'start', 'working', 'endTurn', 'draw', 'botSeat', 'removeSeat', 'nextRound', 'ready', 'reclaim', 'react', 'hint', 'review', 'leave', 'watch', 'sit', 'removeWatcher']);

/** Compressed copies the build writes next to each text file (see vite.config.ts), best first. */
const ENCODINGS = [
  { name: 'br', ext: '.br' },
  { name: 'gzip', ext: '.gz' },
] as const;

/**
 * The encodings an Accept-Encoding header allows: an explicit q=0 refuses one, a missing or malformed q counts as 1.
 * The client's q order is not honoured (brotli is always tried first), and `*` is not expanded: a browser that
 * only says `*` gets the plain file, which is always acceptable.
 */
export function acceptedEncodings(header: string | string[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of String(header ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const weight = q === undefined || q.slice(2).trim() === '' ? 1 : Number(q.slice(2));
    if (name && weight !== 0) out.add(name);
  }
  return out;
}

/** A file's stats, or null when it is missing or unreadable (the build may be rewriting dist while the host serves). */
function tryStat(file: string): Stats | null {
  try {
    return statSync(file, { throwIfNoEntry: false }) ?? null;
  } catch {
    return null;
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * The client's address for rate limits. Behind a local tunnel (cloudflared)
 * every socket comes from loopback, so only then the forwarded headers are
 * trusted; a direct LAN client cannot spoof its address that way.
 */
export function clientIp(req: IncomingMessage): string {
  const remote = req.socket.remoteAddress ?? 'unknown';
  if (!LOOPBACK.has(remote)) return remote;
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf) return cf.trim();
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  return remote;
}

function parse(raw: string): ClientMsg | null {
  try {
    const m = JSON.parse(raw);
    return m && typeof m === 'object' && typeof m.t === 'string' && MSG_TYPES.has(m.t) ? (m as ClientMsg) : null;
  } catch {
    return null;
  }
}

/** A keep-alive ping (answered straight away, outside any room), or null. */
function keepAlive(raw: string): PingMsg | null {
  if (raw.length > 64 || !raw.includes('"ping"')) return null;
  try {
    const m = JSON.parse(raw);
    return m?.t === 'ping' ? { t: 'ping', n: Number.isFinite(m.n) ? m.n : 0 } : null;
  } catch {
    return null;
  }
}

/**
 * Sends the first variant that can still be opened. The build may be rewriting dist while the host serves
 * (`npm run build` empties it first), so a variant that has vanished since it was picked falls through to the
 * next one, and only a missing plain file is a 404. The length is the open file's, and exactly that many bytes
 * are sent: a file that grows meanwhile is cut at that length, one that shrinks ends the response unfinished
 * (the connection is dropped instead of leaving the client waiting for bytes that never come).
 */
async function sendFile(variants: { path: string; encoding?: string }[], headers: Record<string, string | number>, head: boolean, res: ServerResponse) {
  let fh: FileHandle | null = null;
  let length = 0;
  let encoding: string | undefined;
  for (const v of variants) {
    try {
      fh = await open(v.path, 'r');
      const st = await fh.stat();
      if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'ENOENT' });
      length = st.size;
      encoding = v.encoding;
      break;
    } catch (e) {
      await fh?.close().catch(() => {});
      fh = null;
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  if (!fh) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found.');
    return;
  }
  res.writeHead(200, { ...headers, ...(encoding ? { 'content-encoding': encoding } : {}), 'content-length': length });
  if (head || length === 0) {
    await fh.close();
    res.end();
    return;
  }
  let sent = 0;
  const exact = new Transform({
    transform(chunk: Buffer, _enc, done) {
      sent += chunk.length;
      done(null, chunk);
    },
    flush(done) {
      done(sent === length ? null : new Error(`file shrank while being sent (${sent} of ${length} bytes)`));
    },
  });
  // One pipeline owns the file and the response: it closes the file when done, failed or abandoned by the client.
  await pipeline(fh.createReadStream({ start: 0, end: length - 1 }), exact, res).catch(() => {
    if (!res.destroyed) res.destroy();
  });
}

export function startHost(opts: HostOptions = {}): Promise<Host> {
  const distDir = resolve(opts.distDir ?? 'dist');
  const rooms = new RoomManager(opts, opts);

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return;
    }
    if (url.pathname === '/info') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ lan: opts.lanUrls ?? [] }));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    let file = normalize(join(distDir, pathname));
    if (!file.startsWith(distDir + sep) && file !== distDir) {
      res.writeHead(403).end();
      return;
    }
    let stat = tryStat(file);
    if (!stat || stat.isDirectory()) {
      // A missing asset or file (an old hashed script after a rebuild, a typo) is a 404: answering HTML for a
      // script would break a tab left open silently. Page routes (/, /?room=CODE) get the app.
      if (pathname.startsWith('/assets/') || extname(pathname)) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found.');
        return;
      }
      file = join(distDir, 'index.html');
      stat = tryStat(file);
    }
    if (!stat?.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Client not built: run `npm run build` (or `npm run host`).');
      return;
    }
    const hashed = file.includes(`${sep}assets${sep}`);
    const headers: Record<string, string | number> = {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    };
    // What to try, best first, ending with the file itself. A copy older than its original is stale (a partial
    // build, a hand edit) and skipped.
    const variants: { path: string; encoding?: string }[] = [];
    if (isCompressible(file)) {
      headers.vary = 'Accept-Encoding';
      const accepted = acceptedEncodings(req.headers['accept-encoding']);
      for (const e of ENCODINGS) {
        const copy = accepted.has(e.name) ? tryStat(file + e.ext) : null;
        if (copy?.isFile() && copy.mtimeMs >= stat.mtimeMs) variants.push({ path: file + e.ext, encoding: e.name });
      }
    }
    variants.push({ path: file });
    void sendFile(variants, headers, req.method === 'HEAD', res).catch((e: Error) => {
      opts.log?.(`could not serve ${file}: ${e.message}`);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' }).end('Server error.');
      else res.destroy();
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const alive = new WeakMap<WebSocket, boolean>();
  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    let room: Room | null = null;
    alive.set(ws, true);
    const send = (msg: ServerMsg | PongMsg) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };
    const conn: Conn = { ip: clientIp(req), send };
    ws.on('pong', () => alive.set(ws, true));
    ws.on('message', (data) => {
      const raw = data.toString();
      const ping = keepAlive(raw);
      if (ping) return send({ t: 'pong', n: ping.n });
      const msg = parse(raw);
      if (!msg) return conn.send({ t: 'error', message: 'Bad message.', code: 'bad' });
      try {
        room = rooms.dispatch(conn, room, msg);
      } catch (e) {
        opts.log?.(`error handling ${msg.t}: ${(e as Error).stack}`);
        conn.send({ t: 'error', message: 'Server error.', code: 'bad' });
      }
    });
    ws.on('close', () => room?.disconnect(conn));
  });

  // Heartbeat: a laptop that sleeps or a phone that drops Wi-Fi never sends "close".
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.get(ws)) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, opts.heartbeatMs ?? 15000);
  heartbeat.unref();

  return new Promise((resolveHost, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 5173, opts.host ?? '0.0.0.0', () => {
      const port = (server.address() as AddressInfo).port;
      resolveHost({
        port,
        server,
        rooms,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(heartbeat);
            rooms.dispose();
            for (const ws of wss.clients) ws.terminate();
            wss.close();
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}
