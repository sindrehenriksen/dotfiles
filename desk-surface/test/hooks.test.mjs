import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { hookState, cardState, hooksPlugin, HOOK_EVENTS, HOOK_VERSION, lastHook, sessionOfHooks } from '../lib/claude.mjs';

test('each hook event says what the session is doing, or nothing', () => {
  assert.equal(hookState({ ev: 'UserPromptSubmit' }), 'working');
  assert.equal(hookState({ ev: 'PreToolUse', tool: 'Bash' }), 'working');
  assert.equal(hookState({ ev: 'PreToolUse', tool: 'AskUserQuestion' }), 'choice');
  assert.equal(hookState({ ev: 'PermissionRequest', tool: 'Bash' }), 'permission');
  assert.equal(hookState({ ev: 'PermissionRequest', tool: 'AskUserQuestion' }), 'choice');
  assert.equal(hookState({ ev: 'PostToolUse', tool: 'Bash' }), 'working');
  // Late, and sent for a question's dialog too: PermissionRequest says it.
  assert.equal(hookState({ ev: 'Notification', type: 'permission_prompt' }), null);
  assert.equal(hookState({ ev: 'Notification', type: 'idle_prompt' }), 'idle');
  assert.equal(hookState({ ev: 'Notification', type: 'auth_success' }), null);
  assert.equal(hookState({ ev: 'Stop' }), 'idle');
  assert.equal(hookState({ ev: 'SessionStart' }), 'idle');
  assert.equal(hookState({ ev: 'SessionEnd' }), 'exited');
  assert.equal(hookState({ ev: 'SubagentStop' }), null);
});

test('a subagent stopping, or its tools, never ends the main turn', () => {
  assert.equal(hookState({ ev: 'Stop', agent: 'a1' }), null);
  assert.equal(hookState({ ev: 'PreToolUse', tool: 'Bash', agent: 'a1' }), 'working');
});

const at = (state, since) => ({ state, since });

test('no hook yet: the screen decides', () => {
  assert.deepEqual(cardState(null, at('working', 0), 5000), { state: 'working', from: 'screen' });
});

test('a hook decides, also against a screen that has not caught up', () => {
  assert.deepEqual(cardState({ state: 'permission', t: 1000 }, at('working', 0), 1500), { state: 'permission', from: 'hook' });
  assert.deepEqual(cardState({ state: 'working', t: 1000 }, at('idle', 0), 1200), { state: 'working', from: 'hook' });
  assert.deepEqual(cardState({ state: 'idle', t: 1000 }, at('other', 500), 9000), { state: 'idle', from: 'hook' });
});

test('a prompt answered or a turn interrupted, which no hook reports, goes to the screen once it has held', () => {
  // Answered (or denied, or Esc) on the stage: the box is back and stays.
  assert.deepEqual(cardState({ state: 'permission', t: 1000 }, at('working', 1200), 2000), { state: 'permission', from: 'hook' });
  assert.deepEqual(cardState({ state: 'permission', t: 1000 }, at('working', 1200), 4000), { state: 'working', from: 'screen' });
  assert.deepEqual(cardState({ state: 'choice', t: 1000 }, at('idle', 1100), 4000), { state: 'idle', from: 'screen' });
  // An Esc during a turn: no Stop comes.
  assert.deepEqual(cardState({ state: 'working', t: 1000 }, at('idle', 1100), 4000), { state: 'idle', from: 'screen' });
  // A screen state from before the hook is no correction.
  assert.deepEqual(cardState({ state: 'working', t: 1000 }, at('idle', 500), 9000), { state: 'working', from: 'hook' });
  // An unreadable screen corrects nothing.
  assert.deepEqual(cardState({ state: 'working', t: 1000 }, at('other', 1100), 9000), { state: 'working', from: 'hook' });
});

test('an exit is the holder\'s to say', () => {
  assert.deepEqual(cardState({ state: 'exited', t: 1000 }, at('idle', 0), 2000), { state: 'idle', from: 'screen' });
});

test('the last hook that says something, from the tail of a hook file', () => {
  const text = ['{"t":1,"ev":"UserPromptSubmit"}', '{"t":2,"ev":"PreToolUse","tool":"Bash"}', '{"t":3,"ev":"PermissionRequest","tool":"Bash"}', '{"t":4,"ev":"Notification","type":"auth_success"}', '{"t":5,"ev":"Notif'].join('\n');
  assert.deepEqual(lastHook(text), { state: 'permission', t: 3, ev: 'PermissionRequest', tool: 'Bash' });
  assert.equal(lastHook(''), null);
});

test('a hook line from a hook one version older or newer reads the same', () => {
  // Older: no version. Newer: fields and events this server does not know.
  assert.deepEqual(lastHook('{"t":1,"ev":"Stop"}'), { state: 'idle', t: 1, ev: 'Stop' });
  const newer = ['{"v":1,"t":2,"ev":"PreToolUse","tool":"Bash"}', '{"v":2,"t":3,"ev":"PermissionRequest","tool":"Bash","mode":"x","extra":{"a":1}}', '{"v":2,"t":4,"ev":"SomeNewEvent"}'].join('\n');
  assert.deepEqual(lastHook(newer), { state: 'permission', t: 3, ev: 'PermissionRequest', tool: 'Bash' });
});

test('which session the hooks are about: the last one named, with where its start said it runs', () => {
  const start = (sid, seat) => JSON.stringify({ t: 1, ev: 'SessionStart', sid, seat, cwd: '/w', transcript: `/t/${sid}` });
  assert.equal(sessionOfHooks(''), null);
  assert.deepEqual(sessionOfHooks([start('a', '/seat'), '{"t":2,"ev":"Stop","sid":"a"}'].join('\n')), { sid: 'a', ended: false, seat: '/seat', cwd: '/w', transcript: '/t/a', shell: null, restartDir: null, handsDraft: false });
  // Its start among lines read before: the session alone.
  assert.deepEqual(sessionOfHooks('{"t":2,"ev":"Stop","sid":"a"}'), { sid: 'a', ended: false, seat: null, cwd: null, transcript: null, shell: null, restartDir: null, handsDraft: null });
  assert.equal(sessionOfHooks([start('a', '/seat'), '{"t":3,"ev":"SessionEnd","sid":"a"}'].join('\n')).ended, true);
  // /clear: the old one ends and a new one starts.
  assert.equal(sessionOfHooks([start('a', '/s'), '{"t":3,"ev":"SessionEnd","sid":"a"}', start('b', '/s')].join('\n')).sid, 'b');
});

test('the plugin names every event with one command, and the hook script records a line and prints nothing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));
  const script = new URL('../hook.mjs', import.meta.url).pathname;
  const dir = hooksPlugin(root, [process.execPath, script]);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'desk-surface');
  const hooks = JSON.parse(fs.readFileSync(path.join(dir, 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.deepEqual(Object.keys(hooks).sort(), [...HOOK_EVENTS].sort());
  const command = hooks.Stop[0].hooks[0].command;

  const hookDir = path.join(root, 'hooks');
  fs.mkdirSync(hookDir);
  const out = execFileSync('/bin/sh', ['-c', command], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'secret stays out' }, session_id: 'sid-1' }),
    env: { ...process.env, DESK_SURFACE_HOOKS: hookDir, DESK_SURFACE_ID: 's1' },
    encoding: 'utf8',
  });
  assert.equal(out, '');
  const line = JSON.parse(fs.readFileSync(path.join(hookDir, 's1.ndjson'), 'utf8'));
  assert.equal(line.v, HOOK_VERSION);
  assert.equal(line.ev, 'PreToolUse');
  assert.equal(line.tool, 'Bash');
  assert.equal(line.sid, 'sid-1');
  assert.equal(typeof line.t, 'number');
  assert.ok(!JSON.stringify(line).includes('secret'));
  assert.equal(fs.statSync(path.join(hookDir, 's1.ndjson')).mode & 0o777, 0o600);

  // A session's start says where it runs and on which seat: how the server
  // learns of a `claude` typed in a slot.
  execFileSync('/bin/sh', ['-c', command], {
    input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'sid-2', cwd: '/w', transcript_path: '/seat/projects/-w/sid-2.jsonl' }),
    env: { ...process.env, DESK_SURFACE_HOOKS: hookDir, DESK_SURFACE_ID: 's1', CLAUDE_CONFIG_DIR: '/seat', __CLAUDE_FN_SHELL: '4242', VISUAL: '', CLAUDE_RESTART_DIR: '', XDG_RUNTIME_DIR: '/run/u' },
  });
  const start = JSON.parse(fs.readFileSync(path.join(hookDir, 's1.ndjson'), 'utf8').trim().split('\n').pop());
  assert.deepEqual([start.seat, start.cwd, start.transcript, start.why], ['/seat', '/w', '/seat/projects/-w/sid-2.jsonl', 'startup']);
  // ...and, started through the owner's `claude` function, which shell
  // resumes it after a restart and where that shell looks for the marker.
  assert.deepEqual([start.shell, start.restartDir], [4242, '/run/u/claude-restart']);
  assert.deepEqual(sessionOfHooks(JSON.stringify(start)), { sid: 'sid-2', ended: false, seat: '/seat', cwd: '/w', transcript: '/seat/projects/-w/sid-2.jsonl', shell: 4242, restartDir: '/run/u/claude-restart', handsDraft: false });

  // Outside a desk session (no id) it does nothing and still succeeds.
  execFileSync('/bin/sh', ['-c', command], { input: '{}', env: { ...process.env, DESK_SURFACE_HOOKS: hookDir, DESK_SURFACE_ID: '' } });
  // A broken payload never fails Claude Code's hook.
  execFileSync('/bin/sh', ['-c', command], { input: 'not json', env: { ...process.env, DESK_SURFACE_HOOKS: hookDir, DESK_SURFACE_ID: 's2' } });
  assert.deepEqual(fs.readdirSync(hookDir), ['s1.ndjson']);
  const errors = fs.readFileSync(path.join(root, 'events.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(errors.map((e) => [e.event, e.id]), [['hook-error', ''], ['hook-error', 's2']]);
  fs.rmSync(root, { recursive: true });
});

test('the hook exits as soon as it has written, and within a second when its input never ends', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));
  const hookDir = path.join(root, 'hooks');
  fs.mkdirSync(hookDir);
  const script = new URL('../hook.mjs', import.meta.url).pathname;
  const run = (input) =>
    new Promise((resolve) => {
      const t0 = Date.now();
      const p = spawn(process.execPath, [script], { env: { ...process.env, DESK_SURFACE_HOOKS: hookDir, DESK_SURFACE_ID: 's1' }, stdio: ['pipe', 'ignore', 'ignore'] });
      p.on('exit', (code) => resolve({ code, ms: Date.now() - t0 }));
      if (input != null) p.stdin.end(input);
    });
  const written = await run(JSON.stringify({ hook_event_name: 'Stop' }));
  assert.equal(written.code, 0);
  assert.ok(written.ms < 800, `took ${written.ms} ms`);
  const held = await run(null);
  assert.equal(held.code, 0);
  assert.ok(held.ms >= 900 && held.ms < 2500, `took ${held.ms} ms`);
  fs.rmSync(root, { recursive: true });
});
