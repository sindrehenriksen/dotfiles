// Which node runs the server, the holder and the hooks. Never Electron:
// Electron given a script starts an app that stays up until it quits, so a
// hook run by it never exits and each one waits out its timeout. Under node
// it is this node; under the window's Electron, the node a terminal's
// `node cli.mjs` would run: the login shell's. Started from the Dock the
// window has no shell PATH, so it is asked, once per server start.
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

// The hooks outlive the server, so node is named by a path that survives
// an upgrade: Homebrew's link rather than the versioned one.
export function stable(node, exists = fs.existsSync) {
  const m = /^(.*)\/Cellar\/node(?:@\d+)?\/[^/]+\/bin\/node$/.exec(node);
  return m && exists(`${m[1]}/bin/node`) ? `${m[1]}/bin/node` : node;
}

// The login shell's PATH, once asked: what the server hands the tools it
// runs (jq, the session scripts), which a window started from the Dock
// does not have.
export const login = { path: null };

export function nodeBinary({ proc = process, ask = askShell } = {}) {
  if (!proc.versions.electron) return stable(proc.execPath);
  const found = ask(proc.env.SHELL || '/bin/zsh');
  const node = typeof found === 'string' ? found : found?.node;
  if (!node) throw new Error('no node found: the login shell has none on its PATH, and the server, holder and hooks need it');
  if (found?.path) login.path = found.path;
  return stable(node);
}

// The real binary rather than a version manager's shim, which would pick a
// version by the directory each hook runs in. Returns { node, path }.
export function askShell(shell) {
  try {
    const out = execFileSync(shell, ['-l', '-i', '-c', 'node -e "console.log(process.execPath); console.log(process.env.PATH)"'], { cwd: os.homedir(), encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] });
    const lines = out.split('\n').map((l) => l.trim());
    const i = lines.findLastIndex((l) => l.startsWith('/') && !l.includes(':') && fs.existsSync(l));
    return i < 0 ? null : { node: lines[i], path: lines[i + 1] || null };
  } catch {
    return null;
  }
}
