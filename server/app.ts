import { type Stats, createReadStream, fstatSync, statSync } from 'node:fs';
import { type IncomingMessage, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientMsg, PingMsg, PongMsg, ServerMsg } from '../src/net/protocol.ts';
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

/** Files the build wrote compressed copies of (see vite.config.ts), served when the browser accepts them. */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json']);
const ENCODINGS = [
  { name: 'br', ext: '.br' },
  { name: 'gzip', ext: '.gz' },
] as const;

/** The encodings an Accept-Encoding header allows (an explicit q=0 refuses one). */
export function acceptedEncodings(header: string | string[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of String(header ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    if (name && !(q && Number(q.slice(2)) === 0)) out.add(name);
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
      file = join(distDir, 'index.html'); // SPA fallback (/?room=CODE)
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
    let body = file;
    let size = stat.size;
    if (COMPRESSIBLE.has(extname(file))) {
      headers.vary = 'Accept-Encoding';
      const accepted = acceptedEncodings(req.headers['accept-encoding']);
      for (const e of ENCODINGS) {
        const copy = accepted.has(e.name) ? tryStat(file + e.ext) : null;
        if (copy?.isFile()) {
          headers['content-encoding'] = e.name;
          body = file + e.ext;
          size = copy.size;
          break;
        }
      }
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...headers, 'content-length': size }).end();
      return;
    }
    // The file can vanish between the checks above and the read (`npm run build` empties dist while the host serves).
    // Headers go out only once it is open, so a failed open still gets a status; a failure after that cuts the response.
    const stream = createReadStream(body);
    stream.once('open', (fd: number) => {
      let length: number;
      try {
        length = fstatSync(fd).size; // what this open file holds, even if the build replaced the path meanwhile
      } catch {
        length = size;
      }
      res.writeHead(200, { ...headers, 'content-length': length });
      pipeline(stream, res, (err) => {
        if (err && !res.destroyed) res.destroy();
      });
    });
    stream.once('error', (err: NodeJS.ErrnoException) => {
      if (res.headersSent) return; // pipeline's callback ends the response
      opts.log?.(`could not read ${body}: ${err.message}`);
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'content-type': 'text/plain' }).end(err.code === 'ENOENT' ? 'Not found.' : 'Server error.');
    });
    res.once('close', () => stream.destroy());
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
