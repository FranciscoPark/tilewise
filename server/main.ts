/**
 * Host Tilewise for friends:  npm run host   (or: node server/main.ts after npm run build)
 *   PORT=8080 npm run host   to change the port.
 */
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { startHost } from './app.ts';

const port = Number(process.env.PORT) || 5173;
/** Optional: a fixed pause (ms) before every computer move instead of the human-like 1-3 s think time. The browser check uses it. */
const botDelayMs = Number(process.env.TILEWISE_BOT_DELAY_MS) || undefined;
/** Optional: seconds before an away player's turn passes (default 20). The browser check uses a short one. */
const awayTimeoutSec = Number(process.env.TILEWISE_AWAY_SEC) || undefined;
/** Optional: seconds before the host may hand an idle, connected player's turn to the computer (default 60). The browser check uses a short one. */
const stallSec = Number(process.env.TILEWISE_STALL_SEC) || undefined;
/** Optional: deal every room from this seed (deterministic games for the browser check). */
const seed = process.env.TILEWISE_SEED || undefined;
const distDir = fileURLToPath(new URL('../dist', import.meta.url));
/** Rooms are saved here and survive a restart. TILEWISE_DATA_DIR=off keeps them in memory only. */
const dataEnv = process.env.TILEWISE_DATA_DIR;
const dataDir = dataEnv === 'off' ? undefined : dataEnv || fileURLToPath(new URL('../data', import.meta.url));

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && !name.startsWith('utun') && !name.startsWith('bridge')) out.push(a.address);
    }
  }
  return out;
}

try {
  const lan = lanAddresses();
  const host = await startHost({
    port,
    distDir,
    botDelayMs,
    awayTimeoutSec,
    stallSec,
    seed,
    dataDir,
    lanUrls: lan.map((ip) => `http://${ip}:${port}`),
    log: (l) => console.log(new Date().toISOString().slice(11, 19), l),
  });
  console.log('\nTilewise is hosting.\n');
  console.log(`  This Mac:        http://localhost:${host.port}`);
  for (const ip of lan) console.log(`  Same Wi-Fi:      http://${ip}:${host.port}`);
  if (lan.length === 0) console.log('  Same Wi-Fi:      (no network address found; are you online?)');
  console.log(`  Over the internet: run  cloudflared tunnel --url http://localhost:${host.port}  in another terminal`);
  console.log('                     and share the https://….trycloudflare.com address it prints.\n');
  console.log(`Create a room in the browser, then send friends the room link.`);
  console.log(dataDir ? `Rooms are saved in ${dataDir} and survive a restart (idle rooms expire after 24 h). Ctrl+C stops the server.\n` : 'Rooms live in memory only (TILEWISE_DATA_DIR=off). Ctrl+C stops the server.\n');
  const stop = () => host.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  if (err.code === 'EADDRINUSE') console.error(`Port ${port} is busy. Try:  PORT=${port + 1} npm run host`);
  else console.error(err);
  process.exit(1);
}
