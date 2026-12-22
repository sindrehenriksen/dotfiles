import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { deskReasons, autoBlock, RESTART_MAX_MS, EXIT_WAIT_MS, resumeCommand, writeMarker, noteShown, NOTE_MS } from '../lib/restart.mjs';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-')));
const HOUR = 3600000;

test('a restart in the desk is for a new version or another account, never a changed shell file', () => {
  assert.deepEqual(deskReasons(['version: 2.1.300 running, 2.1.318 installed', 'shell: ~/.zshrc changed since it started', 'account: its connectors are another account\'s']), ['version: 2.1.300 running, 2.1.318 installed', 'account: its connectors are another account\'s']);
  assert.deepEqual(deskReasons(['shell: ~/.zshrc changed since it started']), []);
});

test('an automatic restart takes a session idle for the idle time, off the stage, not typed into and untouched', () => {
  const now = 10 * HOUR;
  const s = { id: 'c1', cardState: 'idle', screenState: 'idle', cardSince: now - 2 * HOUR, meta: { startedAt: 0 } };
  const rec = { unsentAt: now - 3 * HOUR };
  const opts = { staged: null, now, idleMs: HOUR };
  assert.equal(autoBlock(s, rec, opts), null);
  assert.equal(autoBlock(s, rec, { ...opts, staged: 'c1' }), 'on the stage');
  assert.equal(autoBlock(s, rec, { ...opts, typing: 'c1' }), 'typed into from its card');
  assert.equal(autoBlock({ ...s, cardState: 'working' }, rec, opts), 'not idle (working)');
  assert.equal(autoBlock({ ...s, typedAt: now - 60000 }, rec, opts), 'used within the idle time');
  assert.equal(autoBlock(s, { unsentAt: now - 60000 }, opts), 'used within the idle time');
  // However long it has sat there: the restart puts back letters only.
  for (const unsent of ['see [Image #70] here', 'see [Image\n#70]', '[Pasted text #33 +3 lines]']) assert.equal(autoBlock(s, { ...rec, unsent }, opts), 'an image or a long paste is unsent');
  assert.equal(autoBlock(s, { ...rec, unsent: 'the image is fine' }, opts), null);
});

test('the last look before the signal: picked up after the pass chose it, it is left alone', () => {
  const pickedAt = 10 * HOUR;
  const s = { id: 'c1', cardState: 'idle', screenState: 'idle', cardSince: pickedAt - 2 * HOUR, meta: { startedAt: 0 } };
  const rec = { unsentAt: pickedAt - 3 * HOUR };
  const now = pickedAt + 4000;
  const opts = { staged: null, now, idleMs: HOUR, pickedAt };
  assert.equal(autoBlock(s, rec, opts), null);
  // Staged, typed in or its box changed during the seconds the checks took.
  assert.equal(autoBlock(s, rec, { ...opts, staged: 'c1' }), 'on the stage');
  assert.equal(autoBlock(s, rec, { ...opts, typing: 'c1' }), 'typed into from its card');
  assert.equal(autoBlock({ ...s, typedAt: pickedAt + 1500 }, rec, opts), 'typed in since it was picked');
  assert.equal(autoBlock(s, { unsentAt: pickedAt + 1500 }, opts), 'typed in since it was picked');
});

test('a graceful exit waits out the longest restart', () => {
  assert.ok(EXIT_WAIT_MS > RESTART_MAX_MS);
});

test('the resume runs in its directory, on its seat, with the flags it carries', () => {
  assert.equal(resumeCommand({ cwd: "/w/it's", seat: '/h/.claude-work', flags: "--model 'haiku'", sessionId: 'u1' }), `cd '/w/it'\\''s' && CLAUDE_CONFIG_DIR='/h/.claude-work' claude --model 'haiku' --resume 'u1'`);
  assert.equal(resumeCommand({ cwd: '/w', seat: '/s', flags: '', sessionId: 'u1' }), `cd '/w' && CLAUDE_CONFIG_DIR='/s' claude --resume 'u1'`);
});

test('the marker is private, and never written into a directory others can enter', () => {
  const root = tmp();
  const dir = path.join(root, 'claude-restart');
  const file = writeMarker({ dir, shellPid: 42, claudePid: 43, sessionId: 'u1', command: 'claude --resume u1' });
  assert.equal(file, path.join(dir, '42'));
  assert.equal(fs.readFileSync(file, 'utf8'), '43\nu1\nclaude --resume u1\n');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  fs.chmodSync(dir, 0o755);
  assert.throws(() => writeMarker({ dir, shellPid: 42, claudePid: 43, sessionId: 'u1', command: 'x' }), /not private/);
  fs.rmSync(root, { recursive: true });
});

// The owner's `claude` function, from this checkout's .shellrc, with HOME a
// temp dir (no machine-local files read) and `claude` a stub: the first run
// says which shell started it and waits to be ended; every run prints its
// arguments, seat and an exported variable.
test('a restart ends claude alone: its shell resumes it, with its exported variables and background jobs', { skip: !fs.existsSync('/bin/zsh') && 'no zsh' }, async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const markers = path.join(root, 'markers');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  fs.mkdirSync(markers, { mode: 0o700 });
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/bash
n=$(cat "${root}/count" 2> /dev/null || echo 0); echo $((n + 1)) > "${root}/count"
echo "ran $* seat=$CLAUDE_CONFIG_DIR foo=$FOO"
if [ "$n" = 0 ]; then
	trap 'exit 143' TERM
	echo "$$ $__CLAUDE_FN_SHELL" > "${root}/started"
	while :; do sleep 0.05; done
fi
`,
    { mode: 0o755 },
  );
  const shellrc = new URL('../../.shellrc', import.meta.url).pathname;
  const script = `. '${shellrc}' > /dev/null 2>&1; export FOO=kept; sleep 30 & claude --model x; echo "rc=$? foo=$FOO bg=$(kill -0 $! 2> /dev/null && echo alive)"; kill $!`;
  const sh = spawn('/bin/zsh', ['-c', script], { cwd: root, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TERM: 'dumb', CLAUDE_RESTART_DIR: markers }, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  sh.stdout.on('data', (d) => (out += d));
  const done = new Promise((r) => sh.on('exit', r));
  let started = null;
  for (let i = 0; i < 100 && !started; i++) {
    await new Promise((r) => setTimeout(r, 50));
    try {
      started = fs.readFileSync(path.join(root, 'started'), 'utf8').trim().split(' ').map(Number);
    } catch {}
  }
  assert.ok(started, `claude never started: ${out}`);
  const [claudePid, shellPid] = started;
  assert.equal(shellPid, sh.pid);
  const seat = path.join(home, '.claude');
  writeMarker({ dir: markers, shellPid, claudePid, sessionId: 'u1', command: resumeCommand({ cwd: root, seat, flags: "--model 'x'", sessionId: 'u1' }) });
  process.kill(claudePid, 'SIGTERM');
  await done;
  assert.equal(out, [`ran --model x seat=${seat} foo=kept`, `ran --model x --resume u1 seat=${seat} foo=kept`, 'rc=0 foo=kept bg=alive', ''].join('\n'));
  assert.deepEqual(fs.readdirSync(markers), []);
});

test('what a restart did shows on its card for an hour, then goes', () => {
  const at = 10 * HOUR;
  const note = { at, reason: 'version: 2.1.347 running, 2.1.348 installed' };
  assert.equal(NOTE_MS, HOUR);
  assert.equal(noteShown(note, at + 59 * 60000), note);
  assert.equal(noteShown(note, at + HOUR), null);
  assert.equal(noteShown({ at, why: 'refused' }, at + 2 * HOUR), null);
  assert.equal(noteShown(null, at), null);
});
