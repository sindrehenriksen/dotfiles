// The driver's side of the server's control socket, and starting the server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect } from './wire.mjs';
import { nodeBinary, login } from './node.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// The state dir when none is given: $DESK_SURFACE_DIR (how the session
// tools are pointed at a scratch desk), else one that outlives a restart,
// so not /tmp.
export function defaultDir(env = process.env) {
  if (env.DESK_SURFACE_DIR) return env.DESK_SURFACE_DIR;
  return path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'desk-surface');
}

// The state dir a test run (a screenshot run, a measure/ script) works on:
// named with --dir, never left to the default, and never the desk in real
// use, which it would drive as its window does, resizing the terminals the
// owner is working in. `live` is the deliberate exception. Throws with why.
export function testDir(given, { live = false, env = process.env } = {}) {
  if (typeof given !== 'string' || !given) throw new Error('a test run needs an explicit --dir; it never falls back to the desk in real use');
  const dir = path.resolve(given);
  const real = (d) => {
    try {
      return fs.realpathSync(d);
    } catch {
      return path.resolve(d);
    }
  };
  const inUse = new Set([defaultDir(env), defaultDir({ ...env, DESK_SURFACE_DIR: '' })].map(real));
  if (!live && inUse.has(real(dir))) throw new Error(`--dir ${dir} is the desk in real use; a test run refuses it (--live says it is meant)`);
  return dir;
}

export async function client(dir) {
  const c = await connect(path.join(dir, 'server.sock'));
  const call = async (msg, timeoutMs) => {
    const r = await c.request(msg, timeoutMs);
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  return { call, close: () => c.close() };
}

// Starts the server detached under node (lib/node.mjs), its output to
// server.out in the state dir, and waits until it answers. Returns the pid
// of the server that answers, how long that took and the node it runs on.
// `ringBytes` caps the holder's ring per pty, for tests.
export async function startServer(dir, { ringBytes } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const t0 = Date.now();
  const node = nodeBinary();
  const nodeMs = Date.now() - t0;
  const out = fs.openSync(path.join(dir, 'server.out'), 'a', 0o600);
  const child = spawn(node, [path.join(root, 'server.mjs'), '--dir', dir, ...(ringBytes ? ['--ring-bytes', String(ringBytes)] : [])], {
    detached: true,
    stdio: ['ignore', out, out],
    env: login.path ? { ...process.env, PATH: login.path } : process.env,
  });
  child.unref();
  for (let i = 0; i < 300; i++) {
    await new Promise((r) => setTimeout(r, 20));
    try {
      const c = await client(dir);
      const r = await c.call({ op: 'ping' }, 2000);
      c.close();
      return { pid: r.pid, upMs: Date.now() - t0, nodeMs, node, attached: r.attached };
    } catch {}
    // A second server refuses to start and says why in server.out.
    if (child.exitCode != null && child.exitCode !== 0) break;
  }
  throw new Error(`server did not come up; see ${path.join(dir, 'server.out')}`);
}
