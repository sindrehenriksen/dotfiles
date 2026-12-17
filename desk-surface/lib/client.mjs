// The driver's side of the server's control socket, and starting the server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect } from './ndjson.mjs';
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

// A server between its start and its socket answering: it attaches to
// every terminal the holder has before it listens, which takes seconds.
// Its pid is in `server.starting` meanwhile, so a second start (the window
// reconnecting while an update starts one) refuses at once rather than
// attaching to every terminal again beside it, and whoever waits for a
// server knows one is on its way. A pid that is gone, or a file older than
// any start takes, is left from a start that died.
const STARTING = 'server.starting';
const STARTING_MAX_MS = 120000;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

// The pid of a server starting on `dir`, else null.
export function starting(dir, now = Date.now()) {
  const file = path.join(dir, STARTING);
  try {
    const pid = Number(fs.readFileSync(file, 'utf8'));
    return pid > 0 && alive(pid) && now - fs.statSync(file).mtimeMs < STARTING_MAX_MS ? pid : null;
  } catch {
    return null;
  }
}

// Claims the start for `pid`: { ok: true, release } once it is this one's,
// else { ok: false, pid } with the server already starting. `release`
// removes the claim when it is still this one's.
export function claimStart(dir, pid = process.pid) {
  const file = path.join(dir, STARTING);
  const release = () => {
    try {
      if (fs.readFileSync(file, 'utf8') === String(pid)) fs.unlinkSync(file);
    } catch {}
  };
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(file, String(pid), { flag: 'wx', mode: 0o600 });
      return { ok: true, release };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    const other = starting(dir);
    if (other && other !== pid) return { ok: false, pid: other };
    fs.rmSync(file, { force: true });
  }
  return { ok: false, pid: starting(dir) };
}

// How long a start is waited for: attaching takes seconds with many
// terminals, and a start that gives up on a server still attaching leaves
// an update half done and what is typed meanwhile with nowhere to go.
export const SERVER_UP_MS = 60000;

// Waits for a server to answer `ping()`, for as long as one is on its way:
// the one this start spawned while it runs (`exited()` false), or another
// start's (`starting()`). `onWait` is called once, after `saidMs`, for a
// line saying it waits. Returns the ping's answer, or { error } with why
// none came.
export async function waitUp({ ping, exited, starting: other, timeoutMs = SERVER_UP_MS, everyMs = 50, saidMs = 2000, onWait, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const t0 = now();
  let said = false;
  for (;;) {
    const r = await ping().catch(() => null);
    if (r) return r;
    if (exited() && !other()) {
      // A start refused because another had just come up: it answers now.
      const last = await ping().catch(() => null);
      return last ?? { error: 'it ended before it answered' };
    }
    const waited = now() - t0;
    if (waited >= timeoutMs) return { error: `it did not answer in ${Math.round(timeoutMs / 1000)} s` };
    if (!said && waited >= saidMs) {
      said = true;
      onWait?.();
    }
    await sleep(everyMs);
  }
}

// Starts the server detached under node (lib/node.mjs), its output to
// server.out in the state dir, and waits until it answers (waitUp). Returns
// the pid of the server that answers, how long that took and the node it
// runs on. `ringBytes` caps the holder's ring per pty, for tests; `onWait`
// is called once a start has taken a while.
export async function startServer(dir, { ringBytes, onWait } = {}) {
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
  const ping = async () => {
    const c = await client(dir);
    try {
      return await c.call({ op: 'ping' }, 2000);
    } finally {
      c.close();
    }
  };
  const r = await waitUp({ ping, exited: () => child.exitCode != null || child.signalCode != null, starting: () => starting(dir), onWait });
  if (r.error) throw new Error(`server did not come up: ${r.error}; see ${path.join(dir, 'server.out')}`);
  return { pid: r.pid, upMs: Date.now() - t0, nodeMs, node, attached: r.attached };
}
