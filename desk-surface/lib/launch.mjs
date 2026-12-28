// How a hosted process is started.
//
// Every place holds a terminal: the login shell, interactive, in a directory.
// A Claude Code session the desk starts (open, restore, restart) runs in
// one the way an interactive shell on this seat runs `claude`: the shell
// runs `claude "$@"`, so the owner's shell profile and any `claude` wrapper
// in it apply exactly as in a terminal (which account and seat, its
// settings file, its environment), and once claude ends, however it ends,
// the terminal carries on as a fresh interactive login shell in that directory,
// as a terminal tab does after `claude` returns. Nothing seat-specific is
// known here: the shell comes from `shell` in <state dir>/launch.json, else
// $SHELL; the seat from the caller or CLAUDE_CONFIG_DIR.
import fs from 'node:fs';
import path from 'node:path';
import { resumeArgs } from './claude.mjs';

// What a hosted process starts from: what the system hands a terminal app
// for its login shell, never the environment of whoever started the server
// (`restore` run inside a Claude Code session, on another seat, after an
// account switch). Who and where the user is, the locale, the agent socket
// and the desktop session are kept from the server's environment; PATH is
// the system's; everything else, the account and its seat included, is the
// login shell's to set, as in a fresh terminal tab.
const KEEP = [/^(HOME|USER|LOGNAME|SHELL|TMPDIR|SSH_AUTH_SOCK|LANG|__CF_USER_TEXT_ENCODING)$/, /^LC_/, /^(DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS)$/];
const SYSTEM_PATH = { darwin: '/usr/bin:/bin:/usr/sbin:/sbin' };

export function loginBase(env = process.env, platform = process.platform) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (KEEP.some((re) => re.test(k))) out[k] = v;
  out.PATH = SYSTEM_PATH[platform] ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  return out;
}

export function baseEnv(env = process.env, platform = process.platform) {
  return Object.assign(loginBase(env, platform), { TERM: 'xterm-256color', COLORTERM: 'truecolor' });
}

// <state dir>/launch.json: `shell`, and optionally `env` (variables every
// hosted process gets, on top of loginBase) and `args` (added to every
// `claude`), which is how a scratch state dir keeps the sessions it opens
// out of the owner's real state.
export function config(dir, env = process.env) {
  let c = {};
  try {
    c = JSON.parse(fs.readFileSync(path.join(dir, 'launch.json'), 'utf8'));
  } catch {}
  return { shell: c.shell || env.SHELL || '/bin/zsh', env: c.env ?? {}, args: c.args ?? [] };
}

const quote = (a) => `'${a.replace(/'/g, `'\\''`)}'`;

// What a session started before terminals stayed ran: claude alone,
// its pty ending with it.
const CLAUDE_ONLY = 'claude "$@"';

// argv for `claude <args>` run by the interactive login shell, which then
// stays as the terminal's shell. "$@" keeps every argument as given; the
// trailing ones (the server adds its plugin) land after the caller's. The
// seat was claude's, not the shell's.
export function viaShell(shell, claudeArgs) {
  return { file: shell, args: ['-l', '-i', '-c', `claude "$@"; unset CLAUDE_CONFIG_DIR; exec ${quote(shell)} -l -i`, 'claude', ...claudeArgs] };
}

const inShell = (args) => args?.[2] === '-c' && args[4] === 'claude';

// The arguments claude itself was given, from a launch's argv.
export const claudeArgsOf = (args) => (inShell(args) ? args.slice(5) : args);

// Whether the terminal outlives what runs in it: a shell, an editor or
// claude in one.
export const isTerminal = (launch) => launch.kind === 'shell' || launch.kind === 'editor' || (inShell(launch.args) && launch.args[3] !== CLAUDE_ONLY);

// argv for an editor on `file` run by the interactive login shell, which
// then stays as the terminal's shell, as after typing `nvim notes.md` at its
// prompt. Without `cmd` the editor is the login shell's $VISUAL, else
// $EDITOR, else vim, split on spaces as a shell splits it ("code -w").
export function editorViaShell(shell, file, cmd = null) {
  const run = cmd ? `${quote(cmd)} "$@"` : `eval "\${VISUAL:-\${EDITOR:-vim}}" '"$@"'`;
  return { file: shell, args: ['-l', '-i', '-c', `${run}; exec ${quote(shell)} -l -i`, 'editor', file] };
}

// What brings a restore record back: a shell as a shell; an editor on its
// file in a fresh shell; a Claude Code session resumed (or started again
// under its id without a transcript) in a fresh shell, also one started
// before terminals stayed; one started as the binary itself (a
// measurement's) as that again.
export function relaunch(rec, hasTranscript) {
  if (rec.kind === 'shell') return { file: rec.file, args: ['-l', '-i'] };
  if (rec.kind === 'editor') return editorViaShell(rec.file, rec.editing.file, rec.editing.cmd);
  const own = resumeArgs(claudeArgsOf(rec.args), hasTranscript);
  return inShell(rec.args) ? viaShell(rec.file, own) : { file: rec.file, args: own };
}

// A Claude Code session on `seat` in `cwd`: resumed by `resume`, else
// started as `sessionId`. `prompt`, its first message, is in the args that
// start it but not in `kept`, the args a restore record keeps, since a
// resume from those would send it again.
export function claudeLaunch({ id, seat, cwd, shell, sessionId, resume, name, prompt, args = [], env = process.env, setEnv = {} }) {
  const own = [...args];
  if (name) own.push('-n', name);
  own.push(...(resume ? ['--resume', resume] : ['--session-id', sessionId]));
  const l = { id, kind: 'claude', ...viaShell(shell, own), cwd, env: { ...baseEnv(env), ...setEnv, CLAUDE_CONFIG_DIR: seat } };
  return prompt ? { ...l, args: [...l.args, prompt], kept: l.args } : l;
}

export function shellLaunch({ id, cwd, shell, env = process.env, setEnv = {} }) {
  return { id, kind: 'shell', file: shell, args: ['-l', '-i'], cwd, env: { ...baseEnv(env), ...setEnv } };
}

// A terminal with an editor on `file` (the notes, on a first start), in the
// file's directory.
export function editorLaunch({ id, file, shell, cmd = null, env = process.env, setEnv = {} }) {
  return { id, kind: 'editor', ...editorViaShell(shell, file, cmd), cwd: path.dirname(file), editing: { cmd, file }, env: { ...baseEnv(env), ...setEnv } };
}

// argv in a systemd scope of its own, as Ghostty gives each tab on Linux, so
// a session that runs away with memory is slowed alone and what the kernel
// kills in one leaves the others (system/README.md, "Claude Code OOM kills").
// `limit` is Ghostty's `linux-cgroup-memory-limit`, in bytes. systemd-run
// becomes the program, so the pid stays the terminal's. It would also expand
// `$` in the arguments, a first prompt among them, unless told not to. As given
// without a limit or a user manager to ask, which is everywhere but Linux.
export function scoped({ file, args }, limit, { env = process.env, exists = fs.existsSync } = {}) {
  if (!/^\d+$/.test(limit ?? '') || !env.XDG_RUNTIME_DIR || !exists(path.join(env.XDG_RUNTIME_DIR, 'systemd', 'private'))) return { file, args };
  return { file: 'systemd-run', args: ['--user', '--scope', '--quiet', '--collect', '--expand-environment=no', `--property=MemoryHigh=${limit}`, '--', file, ...args] };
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
