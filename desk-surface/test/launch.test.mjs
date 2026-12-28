import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as launch from '../lib/launch.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));

test('a hosted process starts from what a fresh login shell gets, never from whoever started the server', () => {
  // As `restore` run from inside a Claude Code session on a work seat sees it.
  const starter = {
    HOME: '/h', USER: 'u', LOGNAME: 'u', SHELL: '/bin/zsh', TMPDIR: '/t/', LANG: 'en_US.UTF-8', LC_CTYPE: 'UTF-8', SSH_AUTH_SOCK: '/s/agent', __CF_USER_TEXT_ENCODING: '0x1F5:0x0:0x0',
    PATH: '/h/.local/bin:/opt/homebrew/bin:/usr/bin:/bin', CLAUDE_CONFIG_DIR: '/h/.claude-work', CLAUDECODE: '1', GH_CONFIG_DIR: '/h/.config/gh-work', DESK_CONFIG: '/c', __DESK_SWITCHED_CONFIG: '/c',
    GHOSTTY_RESOURCES_DIR: '/g', TERM_PROGRAM: 'ghostty', TERM: 'xterm-ghostty', __CLAUDE_FN_SHELL: '1', RESTART_SESSION_FORCE: '1', SOME_EXPORT: 'x',
  };
  const who = { HOME: '/h', USER: 'u', LOGNAME: 'u', SHELL: '/bin/zsh', TMPDIR: '/t/', LANG: 'en_US.UTF-8', LC_CTYPE: 'UTF-8', SSH_AUTH_SOCK: '/s/agent', __CF_USER_TEXT_ENCODING: '0x1F5:0x0:0x0' };
  assert.deepEqual(launch.baseEnv(starter, 'darwin'), { ...who, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'xterm-256color', COLORTERM: 'truecolor' });
  // On Linux the desktop session's own variables stay too.
  const linux = launch.loginBase({ ...starter, DISPLAY: ':0', XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }, 'linux');
  assert.deepEqual([linux.DISPLAY, linux.XDG_RUNTIME_DIR, linux.DBUS_SESSION_BUS_ADDRESS, linux.GH_CONFIG_DIR], [':0', '/run/user/1000', 'unix:path=/run/user/1000/bus', undefined]);
  assert.equal(linux.PATH, '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin');
});

test('a Claude Code session runs `claude` in the interactive login shell, on its seat', () => {
  const l = launch.claudeLaunch({ id: 's1', seat: '/seat', cwd: '/w', shell: '/bin/zsh', sessionId: 'u1', env: { PATH: '/bin' } });
  assert.equal(l.file, '/bin/zsh');
  assert.deepEqual(l.args, ['-l', '-i', '-c', `claude "$@"; unset CLAUDE_CONFIG_DIR; exec '/bin/zsh' -l -i`, 'claude', '--session-id', 'u1']);
  assert.equal(l.env.CLAUDE_CONFIG_DIR, '/seat');
  assert.equal(l.kind, 'claude');
  assert.equal(launch.isTerminal(l), true);
  assert.deepEqual(launch.claudeArgsOf(launch.claudeLaunch({ id: 's1', seat: '/seat', cwd: '/w', shell: '/bin/zsh', resume: 'u2', name: 'n' }).args), ['-n', 'n', '--resume', 'u2']);
});

test('a first prompt starts the session but is not kept, so a restore does not send it again', () => {
  const l = launch.claudeLaunch({ id: 's1', seat: '/seat', cwd: '/w', shell: '/bin/zsh', sessionId: 'u1', name: 'n', prompt: 'look at this' });
  assert.deepEqual(launch.claudeArgsOf(l.args), ['-n', 'n', '--session-id', 'u1', 'look at this']);
  assert.deepEqual(launch.claudeArgsOf(l.kept), ['-n', 'n', '--session-id', 'u1']);
  assert.deepEqual(launch.claudeArgsOf(launch.relaunch({ kind: 'claude', file: l.file, args: l.kept }, true).args), ['--resume', 'u1']);
});

test('once claude ends, the slot is a fresh interactive login shell, without claude\'s seat', () => {
  const home = tmp();
  // Each interactive shell's startup file says it started and with what seat.
  fs.writeFileSync(path.join(home, '.zshrc'), 'echo "shell:${CLAUDE_CONFIG_DIR-none}"\nclaude() { echo "claude:$*"; }\n');
  const l = launch.claudeLaunch({ id: 's1', seat: '/seat', cwd: home, shell: '/bin/zsh', sessionId: 'u1', env: { PATH: '/usr/bin:/bin' } });
  const out = execFileSync(l.file, l.args, { cwd: home, env: { ...l.env, HOME: home, ZDOTDIR: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  assert.equal(out, 'shell:/seat\nclaude:--session-id u1\nshell:none\n');
  fs.rmSync(home, { recursive: true });
});

test('a slot comes back as what ran in it: a shell as a shell, Claude Code resumed in a fresh shell', () => {
  const shell = { kind: 'shell', file: '/bin/zsh', args: ['-l', '-i'] };
  assert.deepEqual(launch.relaunch(shell), { file: '/bin/zsh', args: ['-l', '-i'] });
  const inShell = { kind: 'claude', file: '/bin/zsh', args: launch.viaShell('/bin/zsh', ['--settings', '/f', '--session-id', 'u1']).args };
  assert.deepEqual(launch.relaunch(inShell, true), launch.viaShell('/bin/zsh', ['--settings', '/f', '--resume', 'u1']));
  assert.deepEqual(launch.relaunch(inShell, false), launch.viaShell('/bin/zsh', ['--settings', '/f', '--session-id', 'u1']));
  // Started before slots were terminals: its pty ended with claude, and it
  // comes back in a shell that stays.
  const old = { kind: 'claude', file: '/bin/zsh', args: ['-l', '-i', '-c', 'claude "$@"', 'claude', '--resume', 'u1'] };
  assert.equal(launch.isTerminal(old), false);
  assert.deepEqual(launch.relaunch(old, true), launch.viaShell('/bin/zsh', ['--resume', 'u1']));
  // The binary itself, as a measurement starts one, comes back as itself.
  const direct = { kind: 'claude', file: '/bin/claude', args: ['--model', 'haiku', '--session-id', 'u1'] };
  assert.equal(launch.isTerminal(direct), false);
  assert.deepEqual(launch.relaunch(direct, true), { file: '/bin/claude', args: ['--model', 'haiku', '--resume', 'u1'] });
  assert.equal(launch.isTerminal(launch.shellLaunch({ id: 'x', cwd: '/', shell: '/bin/zsh' })), true);
});

test('the shell comes from launch.json, else $SHELL', () => {
  const dir = tmp();
  assert.equal(launch.config(dir, { SHELL: '/bin/bash' }).shell, '/bin/bash');
  fs.writeFileSync(path.join(dir, 'launch.json'), JSON.stringify({ shell: '/opt/fish' }));
  assert.equal(launch.config(dir, { SHELL: '/bin/bash' }).shell, '/opt/fish');
  fs.rmSync(dir, { recursive: true });
});

test('launch.json variables and arguments reach every hosted process, on top of the login base', () => {
  const dir = tmp();
  assert.deepEqual(launch.config(dir, {}), { shell: '/bin/zsh', env: {}, args: [] });
  fs.writeFileSync(path.join(dir, 'launch.json'), JSON.stringify({ env: { CLAUDE_SESSION_STORE: '/s', XDG_STATE_HOME: '/x' }, args: ['--settings', '/f'] }));
  const c = launch.config(dir, {});
  const l = launch.claudeLaunch({ id: 's1', seat: '/seat', cwd: '/w', shell: '/bin/zsh', sessionId: 'u1', args: c.args, env: { PATH: '/bin', CLAUDECODE: '1' }, setEnv: c.env });
  assert.deepEqual(launch.claudeArgsOf(l.args), ['--settings', '/f', '--session-id', 'u1']);
  assert.deepEqual(l.env, { ...launch.baseEnv({}), CLAUDE_SESSION_STORE: '/s', XDG_STATE_HOME: '/x', CLAUDE_CONFIG_DIR: '/seat' });
  assert.equal(launch.shellLaunch({ id: 'sh', cwd: '/w', shell: '/bin/zsh', env: { PATH: '/bin' }, setEnv: c.env }).env.XDG_STATE_HOME, '/x');
  fs.rmSync(dir, { recursive: true });
});

test('the shell finds `claude` as an interactive shell would, and every argument arrives as given', () => {
  const home = tmp();
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  // An interactive shell's own startup file defines the wrapper, as the
  // owner's profile does; the binary is never reached directly.
  fs.writeFileSync(path.join(home, '.zshrc'), 'claude() { printf "%s|" wrapped "$@"; }\n');
  const l = launch.viaShell('/bin/zsh', ['--settings', 'a b', '--session-id', 'u1']);
  const out = execFileSync(l.file, l.args, { env: { HOME: home, ZDOTDIR: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  assert.equal(out, 'wrapped|--settings|a b|--session-id|u1|');
  fs.rmSync(home, { recursive: true });
});

test('on Linux a terminal runs in a scope with Ghostty\'s memory limit, and elsewhere as it is', () => {
  const l = { file: '/bin/zsh', args: ['-l', '-i'] };
  const user = { env: { XDG_RUNTIME_DIR: '/run/user/1' }, exists: (p) => p === '/run/user/1/systemd/private' };
  assert.deepEqual(launch.scoped(l, '6442450944', user), { file: 'systemd-run', args: ['--user', '--scope', '--quiet', '--collect', '--expand-environment=no', '--property=MemoryHigh=6442450944', '--', '/bin/zsh', '-l', '-i'] });
  assert.deepEqual(launch.scoped(l, null, user), l);
  assert.deepEqual(launch.scoped(l, '6442450944', { ...user, exists: () => false }), l);
  assert.deepEqual(launch.scoped(l, '6442450944', { ...user, env: {} }), l);
});

test('a $ in a prompt reaches the program in its scope as written', (t) => {
  const text = 'echo ${HOME} $HOME $$';
  const l = launch.scoped({ file: 'printf', args: ['%s', text] }, '6442450944');
  if (l.file !== 'systemd-run') return t.skip('no systemd user manager');
  try {
    execFileSync('systemd-run', ['--version'], { stdio: 'ignore' });
  } catch {
    return t.skip('no systemd-run');
  }
  assert.equal(execFileSync(l.file, l.args, { encoding: 'utf8' }), text);
});

test('a process\'s directory is read with lsof, and an unreadable one is null', async () => {
  const run = async (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' });
  assert.equal(await launch.cwdOf(process.pid, run), fs.realpathSync(process.cwd()));
  assert.equal(await launch.cwdOf(999999, run), null);
});
