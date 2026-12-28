// A headless Claude Code run the desk's server starts for a mod of its own: the
// environment it gets and the run itself, which is stopped when it takes too
// long. Its answer is a file the mod writes, not what it prints.
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const KILL_MS = 3000;

// The account's config dir as Claude Code finds its login: the default one
// is found by the variable not being set.
export function environment(seat, env, more) {
  const out = { ...env, MCP_CONNECTION_NONBLOCKING: 'false', ...more };
  for (const k of Object.keys(out)) if (/^(CLAUDECODE|CLAUDE_CODE_|DESK_SURFACE_)/.test(k)) delete out[k];
  if (seat === path.join(os.homedir(), '.claude')) delete out.CLAUDE_CONFIG_DIR;
  else out.CLAUDE_CONFIG_DIR = seat;
  return out;
}

// Resolves once it has ended, with { code, timedOut, error }; rejects only
// where it could not be started at all. Stdin is closed. `signal` aborted kills
// it at once; without one it outlives this process.
export function run(bin, args, { cwd, env, runMs, signal }) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env, stdio: 'ignore', signal, killSignal: 'SIGKILL' });
    let timedOut = false;
    const timers = [setTimeout(() => ((timedOut = true), child.kill('SIGTERM')), runMs), setTimeout(() => child.kill('SIGKILL'), runMs + KILL_MS)];
    const done = (code, error) => (timers.forEach(clearTimeout), resolve({ code, timedOut, error }));
    child.on('error', (e) => done(null, e));
    child.on('exit', (code) => done(code));
  });
}
