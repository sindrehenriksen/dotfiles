// How a hosted process is started.
//
// A Claude Code session starts the way an interactive shell on this seat
// starts `claude`: the login shell, interactive, runs `claude "$@"`, so
// the owner's shell profile and any `claude` wrapper in it apply exactly as
// in a terminal (which account and seat, its settings file, its
// environment). Nothing seat-specific is known here: the shell comes from
// `shell` in <state dir>/launch.json, else $SHELL; the seat from the
// caller or CLAUDE_CONFIG_DIR.
//
// A plain shell is that login shell, interactive, in a directory.
import fs from 'node:fs';
import path from 'node:path';

// Variables a hosted process must not inherit from whatever started the
// server: another session's identity, a terminal it is not in, another
// seat's config, a restart tool's force flag.
export const SCRUB = [/^CLAUDE/, /^__CLAUDE/, /^ANTHROPIC_/, /^DESK_/, /^__DESK/, /^GHOSTTY_/, /^TERM_PROGRAM/, /^TERMINFO$/, /^TMUX/, /^ITERM/, /^RESTARTABLE_/, /^RESTART_SESSION_FORCE$/];

export function scrubbed(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!SCRUB.some((re) => re.test(k))) out[k] = v;
  return out;
}

export function baseEnv(env = process.env) {
  return Object.assign(scrubbed(env), { TERM: 'xterm-256color', COLORTERM: 'truecolor' });
}

// <state dir>/launch.json: `shell`, and optionally `env` (variables every
// hosted process gets, after the scrub) and `args` (added to every
// `claude`), which is how a scratch state dir keeps the sessions it opens
// out of the owner's real state.
export function config(dir, env = process.env) {
  let c = {};
  try {
    c = JSON.parse(fs.readFileSync(path.join(dir, 'launch.json'), 'utf8'));
  } catch {}
  return { shell: c.shell || env.SHELL || '/bin/zsh', env: c.env ?? {}, args: c.args ?? [] };
}

// argv for `claude <args>` run by the interactive login shell. "$@" keeps
// every argument as given; the trailing ones (the server adds its plugin)
// land after the caller's.
export function viaShell(shell, claudeArgs) {
  return { file: shell, args: ['-l', '-i', '-c', 'claude "$@"', 'claude', ...claudeArgs] };
}

// A Claude Code session on `seat` in `cwd`: resumed by `resume`, else
// started as `sessionId`.
export function claudeLaunch({ id, seat, cwd, shell, sessionId, resume, name, args = [], env = process.env, setEnv = {} }) {
  const own = [...args];
  if (name) own.push('-n', name);
  own.push(...(resume ? ['--resume', resume] : ['--session-id', sessionId]));
  return { id, kind: 'claude', ...viaShell(shell, own), cwd, env: { ...baseEnv(env), ...setEnv, CLAUDE_CONFIG_DIR: seat } };
}

export function shellLaunch({ id, cwd, shell, env = process.env, setEnv = {} }) {
  return { id, kind: 'shell', file: shell, args: ['-l', '-i'], cwd, env: { ...baseEnv(env), ...setEnv } };
}

// The directory a process is in now (macOS and Linux, through lsof), or
// null when it cannot be read.
export async function cwdOf(pid, run) {
  try {
    const out = await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']);
    const line = out.split('\n').find((l) => l.startsWith('n'));
    return line ? line.slice(1) : null;
  } catch {
    return null;
  }
}
