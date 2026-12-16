/*
 * Starts Google Chrome for the browser checks (scripts/e2e.mjs and scripts/e2e-online.mjs).
 *
 * On an Apple Silicon Mac, an Intel build of Node runs under Rosetta, and the Chrome it starts inherits that: the
 * universal binary runs in its Intel slice and every page is several times slower (rendering a game screen took
 * 6-10 s instead of 40 ms, enough to time out checks). Start Chrome natively instead (through `arch -arm64`);
 * E2E_ROSETTA=1 keeps the emulated browser on purpose (a stand-in for a slow machine).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_APP = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** This Node runs under Rosetta (an Intel build on Apple Silicon). */
function translated() {
  if (process.platform !== 'darwin') return false;
  try {
    return execFileSync('/usr/sbin/sysctl', ['-n', 'sysctl.proc_translated'], { encoding: 'utf8' }).trim() === '1';
  } catch {
    return false; // An Intel Mac has no such key.
  }
}

/** Launch headless Chrome, natively when this Node is translated; logs which way it went. */
export function launchChrome(chromium) {
  const rosetta = translated();
  const forceRosetta = /^(1|true|yes)$/i.test(process.env.E2E_ROSETTA ?? '');
  let nativeChrome = null;
  if (rosetta && !forceRosetta && existsSync(CHROME_APP)) {
    // One fixed launcher per user (rewritten each run, so it always matches this script); nothing piles up in tmp.
    nativeChrome = path.join(os.tmpdir(), 'tilewise-e2e-chrome-arm64.sh');
    writeFileSync(nativeChrome, `#!/bin/sh\nexec /usr/bin/arch -arm64 "${CHROME_APP}" "$@"\n`, { mode: 0o755 });
  }
  console.log(nativeChrome ? 'Chrome: native arm64 (this Node runs under Rosetta)' : rosetta ? 'Chrome: under Rosetta (E2E_ROSETTA set, or Chrome not in /Applications)' : 'Chrome: default launch');
  return chromium.launch(nativeChrome ? { executablePath: nativeChrome, headless: true } : { channel: 'chrome', headless: true });
}
