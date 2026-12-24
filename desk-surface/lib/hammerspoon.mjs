// Whether to say that Hammerspoon is not running. Caps is mapped to F18 and
// only Hammerspoon turns it into a key, so without it Esc is dead with nothing
// saying why. The process is looked for, never asked: an `hs -c` call is one
// of the things that can crash it.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const LINE = 'Hammerspoon is not running, so Caps (as Esc and held), the Ctrl and Shift taps and the window layouts do nothing. To start it: open -g -a Hammerspoon';
// A restart leaves a few seconds with no process.
export const AFTER_MS = 15000;

// Where the app is looked for. A test names a stand-in in the environment.
export function apps({ env = process.env, platform = process.platform } = {}) {
  if (env.DESK_SURFACE_HAMMERSPOON) return [env.DESK_SURFACE_HAMMERSPOON];
  return platform === 'darwin' ? ['/Applications/Hammerspoon.app', path.join(env.HOME, 'Applications', 'Hammerspoon.app')] : [];
}

// True when it is installed and no process has its name. -a: macOS leaves
// pgrep's own ancestors out without it.
export async function missing(at, run = promisify(execFile)) {
  const app = at.find((p) => fs.existsSync(p));
  if (!app) return false;
  try {
    await run('/usr/bin/pgrep', ['-a', '-x', path.basename(app, '.app')]);
    return false;
  } catch (e) {
    // 1 is pgrep's "no match"; anything else is no answer.
    return e.code === 1;
  }
}

export function watch({ gone = () => missing(apps()), now = Date.now } = {}) {
  let since = null;
  return {
    async check() {
      if (await gone()) since ??= now();
      else since = null;
    },
    line: () => (since != null && now() - since >= AFTER_MS ? LINE : null),
  };
}
