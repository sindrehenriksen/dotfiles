import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { deskReasons, autoBlock, RESTART_MAX_MS, EXIT_WAIT_MS, resumeCommand, writeMarker, noteShown, NOTE_MS, losses, keysOf, unseen, parseLosses, queuedMessages, armText, restartStep, UNREAD_MS } from '../lib/restart.mjs';
import { CMD } from '../lib/mods.mjs';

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
  // A draft taller than its box, which such a session hands over whole.
  assert.equal(autoBlock({ ...s, screenState: 'other', screenCut: true }, rec, opts), null);
  assert.equal(autoBlock({ ...s, screenState: 'other' }, rec, opts), 'not idle (other)');
  // However long it has sat there.
  assert.equal(autoBlock(s, rec, { ...opts, lost: ['[Pasted text #33 +3 lines]'] }), 'unsent and would not come back: [Pasted text #33 +3 lines]');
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
  // One that never sent a message has nothing to resume.
  assert.match(resumeCommand({ cwd: '/w', seat: '/s', flags: '', sessionId: 'u1', hasTranscript: false }), / claude --session-id 'u1'$/);
  // Its editor hands a draft over, and knows the owner's own.
  assert.equal(resumeCommand({ cwd: '/w', seat: '/s', flags: '', sessionId: 'u1', editor: '/d/draft-editor.sh' }), `cd '/w' && __DESK_OWNER_VISUAL="\${__DESK_OWNER_VISUAL:-\${VISUAL:-}}" VISUAL='/d/draft-editor.sh' CLAUDE_CONFIG_DIR='/s' claude --resume 'u1'`);
  // The previews of pasted pictures, on or off for the shell itself.
  const at = (images) => resumeCommand({ cwd: '/w', seat: '/s', flags: '', sessionId: 'u1', images });
  assert.equal(at(true), `cd '/w' && export CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1 CLAUDE_CODE_IMAGE_THUMBNAILS=1 && CLAUDE_CONFIG_DIR='/s' claude --resume 'u1'`);
  assert.equal(at(false), `cd '/w' && unset CLAUDE_CODE_FORCE_TERMINAL_IMAGES CLAUDE_CODE_IMAGE_THUMBNAILS && CLAUDE_CONFIG_DIR='/s' claude --resume 'u1'`);
});

const said = parseLosses(['version: 1 running, 2 installed', 'loses: agents\tagent-a agent-b\t2 subagents active, last write 4s ago (one; two)', 'loses: shell\t42\ta shell command it runs (pid 42)', 'loses: status\tbusy\t', ''].join('\n'));

test('what a restart would lose is named, all of it', () => {
  assert.deepEqual(said.reasons, ['version: 1 running, 2 installed']);
  const all = losses({ state: 'permission', tool: 'Bash', queued: 2, lost: ['[Pasted text #1 +4 lines]'], said: said.said });
  assert.deepEqual(all.map((l) => l.text), ['the turn in progress, at a permission prompt for Bash', '2 queued messages', '2 subagents active, last write 4s ago (one; two)', 'a shell command it runs (pid 42)', '[Pasted text #1 +4 lines] in its draft']);
  assert.deepEqual(losses({ state: 'idle' }), []);
  assert.deepEqual(losses({ state: 'choice' }).map((l) => l.text), ['the question it asks']);
  assert.match(losses({ state: 'other', cut: true })[0].text, /too tall/);
  assert.match(losses({ state: 'other', reason: 'dialog not recognised' })[0].text, /dialog not recognised/);
  // The spinner of a session whose turn is over and whose subagent is not.
  assert.deepEqual(losses({ state: 'waiting', said: said.said }).map((l) => l.text), said.said.filter((x) => x.text).map((x) => x.text));
  assert.deepEqual(losses({ state: 'waiting' }), losses({ state: 'working' }));
  // A status nothing else explains is not passed over.
  assert.match(losses({ state: 'idle', said: [{ kind: 'status', which: 'busy', text: '' }] })[0].text, /busy/);
});

test('a second press restarts over what the first named, and nothing else', () => {
  const turn = losses({ state: 'working' });
  assert.deepEqual(unseen(turn, []), turn);
  assert.deepEqual(unseen(turn, keysOf(turn)), []);
  assert.deepEqual(unseen(losses({ state: 'idle' }), keysOf(turn)), []);
  // The turn stops at a prompt, starts another agent, or gets a message.
  for (const now of [{ state: 'permission' }, { state: 'choice' }, { state: 'working', queued: 1 }, { state: 'working', said: said.said }]) assert.equal(unseen(losses(now), keysOf(turn)).length, 1, JSON.stringify(now));
  // Its next shell command is the same turn's; one with no turn on is new.
  const shell = [{ kind: 'shell', which: '7', text: 'x' }];
  assert.deepEqual(unseen(losses({ state: 'working', said: shell }), keysOf(turn)), []);
  assert.equal(unseen(losses({ state: 'idle', said: shell }), keysOf(turn)).length, 1);
});

test('the first press words the key and the losses first', () => {
  const all = losses({ state: 'working' });
  assert.equal(armText({ name: 'notes', reasons: said.reasons }), 'Restart notes? r restarts, its draft kept · Esc cancels · version: 1 running, 2 installed');
  assert.equal(armText({ name: 'notes', losses: all }), `Restart notes? ${CMD} + r again restarts anyway, losing the turn in progress · Esc cancels · nothing in it is stale`);
  assert.match(armText({ name: 'notes', losses: all, fresh: all }), /^Not restarted: notes would now lose the turn in progress · (?:Cmd|Super) \+ r restarts anyway · Esc cancels$/);
  assert.equal(armText({ name: 'notes', losses: all, blocked: true }), `Not restarted: notes would lose the turn in progress · ${CMD} + r restarts anyway · Esc cancels`);
  const more = losses({ state: 'working', queued: 1 });
  assert.match(armText({ name: 'notes', losses: more, fresh: unseen(more, keysOf(all)) }), /would now lose 1 queued message · (?:Cmd|Super) \+ r restarts anyway, losing the turn in progress too · Esc/);
  assert.equal(armText({ name: 'notes', refused: 'why' }), 'Not restarting notes: why · r checks again · Esc cancels');
});

test('r restarts only where nothing is lost, Cmd + r again over what was shown', () => {
  const all = losses({ state: 'working' });
  const shown = { id: 'a', ready: true, refused: false, losses: [], shownAt: 1000 };
  const now = 1000 + UNREAD_MS;
  const step = (key, arm, at = now, id = 'a') => restartStep({ key, arm: arm && { ...shown, ...arm }, id, now: at });
  const both = (...rest) => [step('letter', ...rest), step('chord', ...rest)];
  assert.deepEqual(both({}), ['restart', 'restart']);
  assert.deepEqual(both({ losses: all }), ['blocked', 'restart']);
  // Not answers yet: the words just up (something new to lose included), or
  // the check still running.
  assert.deepEqual(both({}, now - 1), ['wait', 'wait']);
  assert.deepEqual(both({ losses: all }, now - 1), ['wait', 'wait']);
  assert.deepEqual(both({ ready: false, shownAt: undefined }), ['wait', 'wait']);
  // Never forced: refused, another terminal, no check at all.
  assert.deepEqual(both({ ready: false, refused: true }), ['check', 'check']);
  assert.deepEqual(both({ losses: all }, now, 'b'), ['check', 'check']);
  assert.deepEqual(both(null), ['check', 'check']);
});

test('messages queued behind a turn are counted from the transcript, this process\'s only', () => {
  const op = (operation, content, t = 20) => JSON.stringify({ type: 'queue-operation', operation, content, timestamp: new Date(t).toISOString() });
  const text = ['cut"queue-operation"', op('enqueue', 'old', 5), op('enqueue', 'a'), op('enqueue', 'b'), op('enqueue', '<task-notification>x'), op('remove', 'b')];
  assert.equal(queuedMessages(text.join('\n'), 10), 1);
  assert.equal(queuedMessages([...text, op('dequeue')].join('\n'), 10), 0);
  assert.equal(queuedMessages([...text, op('popAll')].join('\n'), 10), 0);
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
