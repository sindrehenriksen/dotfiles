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

export function nodeBinary({ proc = process, ask = askShell } = {}) {
  if (!proc.versions.electron) return stable(proc.execPath);
  const found = ask(proc.env.SHELL || '/bin/zsh');
  if (!found) throw new Error('no node found: the login shell has none on its PATH, and the server, holder and hooks need it');
  return stable(found);
}

// The real binary rather than a version manager's shim, which would pick a
// version by the directory each hook runs in.
export function askShell(shell) {
  try {
    const out = execFileSync(shell, ['-l', '-i', '-c', 'node -p process.execPath'], { cwd: os.homedir(), encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').map((l) => l.trim()).findLast((l) => l.startsWith('/') && fs.existsSync(l)) ?? null;
  } catch {
    return null;
  }
}
