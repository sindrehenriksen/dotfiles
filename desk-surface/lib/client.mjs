// The driver's side of the server's control socket, and starting the server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect } from './wire.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// The state dir when none is given: it must outlive a restart, so not /tmp.
export function defaultDir(env = process.env) {
  return path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'desk-surface');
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

// Starts the server detached, its output to server.out in the state dir, and
// waits until it answers. Returns the server's pid and how long that took.
export async function startServer(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const out = fs.openSync(path.join(dir, 'server.out'), 'a', 0o600);
  const t0 = Date.now();
  const child = spawn(process.execPath, [path.join(root, 'server.mjs'), '--dir', dir], {
    detached: true,
    stdio: ['ignore', out, out],
  });
  child.unref();
  for (let i = 0; i < 300; i++) {
    await new Promise((r) => setTimeout(r, 20));
    try {
      const c = await client(dir);
      const r = await c.call({ op: 'ping' }, 2000);
      c.close();
      return { pid: child.pid, upMs: Date.now() - t0, attached: r.attached };
    } catch {}
  }
  throw new Error('server did not come up; see server.out');
}
