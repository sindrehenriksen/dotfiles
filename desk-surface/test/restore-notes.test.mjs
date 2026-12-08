import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as restore from '../lib/restore.mjs';
import * as notes from '../lib/notes.mjs';
import { runningOn, processStart } from '../lib/claude.mjs';
import { loginBase } from '../lib/launch.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));

test('a session environment is kept as its difference from the server, and rebuilt from it', () => {
  const base = { PATH: '/bin', HOME: '/h', SECRETISH: 'x' };
  const env = { PATH: '/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/seat' };
  const d = restore.envDelta(env, base);
  assert.deepEqual(d, { set: { CLAUDE_CONFIG_DIR: '/seat' }, unset: ['SECRETISH'] });
  assert.deepEqual(restore.envFrom(d, base), env);
});

test('the restore file round-trips, is private, and leaves no temp file', () => {
  const dir = tmp();
  assert.deepEqual(restore.load(dir), {});
  restore.save(dir, { s1: { id: 's1', unsent: 'half typed' } });
  assert.deepEqual(restore.load(dir), { s1: { id: 's1', unsent: 'half typed' } });
  assert.equal(fs.statSync(path.join(dir, 'restore.json')).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ['restore.json']);
  fs.rmSync(dir, { recursive: true });
});

test('a restored session gets none of the caller\'s environment: its Claude Code identity, API settings or account', () => {
  const server = { PATH: '/usr/bin:/bin', HOME: '/h', USER: 'u' };
  const launched = { ...loginBase(server), TERM: 'xterm-256color', CLAUDE_CONFIG_DIR: '/seat' };
  const rec = { kind: 'claude', seat: '/seat', env: restore.envDelta(launched, loginBase(server)) };
  const caller = { PATH: '/x/bin:/usr/bin', HOME: '/h', USER: 'u', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', ANTHROPIC_BASE_URL: 'http://x', ANTHROPIC_MODEL: 'm', GH_CONFIG_DIR: '/h/.config/gh-work', CLAUDE_WORK_SEAT: '2' };
  assert.deepEqual(restore.sessionEnv(rec, caller), launched);
});

test('what the saved environment set on purpose comes back, Claude Code variables included', () => {
  const launched = { ...loginBase({ HOME: '/h' }), CLAUDE_CONFIG_DIR: '/seat', ANTHROPIC_MODEL: 'haiku', CLAUDE_CODE_NO_FLICKER: '1' };
  const rec = { kind: 'claude', seat: '/seat', env: restore.envDelta(launched, loginBase({ HOME: '/h', CLAUDE_CODE_NO_FLICKER: '1' })) };
  assert.deepEqual(restore.sessionEnv(rec, { HOME: '/h', ANTHROPIC_MODEL: 'opus', CLAUDECODE: '1' }), launched);
});

test('a record saved against the server\'s whole environment still gets its seat, and nothing of the caller\'s', () => {
  const server = { PATH: '/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/seat', CLAUDECODE: '1' };
  const rec = { kind: 'claude', seat: '/seat', env: restore.envDelta({ PATH: '/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/seat' }, server) };
  assert.deepEqual(restore.sessionEnv(rec, server), { ...loginBase(server), CLAUDE_CONFIG_DIR: '/seat' });
});

test('a session runs where a live process has it in its sessions file', () => {
  const seat = tmp();
  fs.mkdirSync(path.join(seat, 'sessions'));
  const put = (pid, rec) => fs.writeFileSync(path.join(seat, 'sessions', `${pid}.json`), JSON.stringify({ pid, ...rec }));
  const starts = { 101: ['Thu Dec 3 11:17:55 2026', 'Thu Dec 3 12:17:55 2026'], 102: ['Mon Dec 7 09:00:00 2026'], 104: ['Thu Dec 3 11:17:55 2026'] };
  const startOf = (pid) => starts[pid] ?? null;
  put(101, { sessionId: 'a', procStart: 'Thu Dec  3 11:17:55 2026' });
  // Left by a process that is gone, and a pid now someone else's.
  put(103, { sessionId: 'a', procStart: 'Thu Dec  3 11:17:55 2026' });
  put(102, { sessionId: 'a', procStart: 'Thu Dec  3 11:17:55 2026' });
  put(104, { sessionId: 'b' });
  fs.writeFileSync(path.join(seat, 'sessions', '105.key'), 'not json');
  assert.deepEqual(runningOn(seat, 'a', startOf), [101]);
  assert.deepEqual(runningOn(seat, 'b', startOf), [104]);
  assert.deepEqual(runningOn(seat, 'c', startOf), []);
  assert.deepEqual(runningOn(path.join(seat, 'none'), 'a', startOf), []);
  fs.rmSync(seat, { recursive: true });
});

test('this process\'s start time reads as ps prints it, and a gone pid has none', () => {
  assert.match(processStart(process.pid)[0], /^\w{3} \w{3} \d+ \d\d:\d\d:\d\d \d{4}$/);
  assert.equal(processStart(99999999), null);
});

test('the notes file comes from the environment, else notes.json, else nowhere', () => {
  const dir = tmp();
  assert.equal(notes.file(dir, {}), null);
  fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify({ file: '/n/notes.md' }));
  assert.equal(notes.file(dir, {}), '/n/notes.md');
  assert.equal(notes.file(dir, { DESK_SURFACE_NOTES: '/e/notes.md' }), '/e/notes.md');
  fs.rmSync(dir, { recursive: true });
});

test('the notes run $VISUAL, then $EDITOR, then vim, in the file\'s directory', () => {
  assert.deepEqual(notes.launch('/n/notes.md', { VISUAL: 'nvim', EDITOR: 'nano' }).file, 'nvim');
  const l = notes.launch('/n/notes.md', { EDITOR: 'code -w' });
  assert.deepEqual([l.file, l.args, l.cwd], ['code', ['-w', '/n/notes.md'], '/n']);
  assert.equal(notes.launch('/n/notes.md', {}).file, 'vim');
});

test('the notes card carries the swap-file question a crash leaves, and nothing otherwise', () => {
  const swap = { lines: ['E325: ATTENTION', 'Found a swap file by the name "x.swp"', '[O]pen Read-Only, (E)dit anyway, (R)ecover, (D)elete it, (Q)uit, (A)bort:'] };
  assert.match(notes.asks(swap), /R recovers/);
  assert.equal(notes.asks({ lines: ['# Notes', '- E325: ATTENTION is a vim message'] }), null);
});

test('the notes card shows the top of the file', () => {
  const dir = tmp();
  const f = path.join(dir, 'notes.md');
  fs.writeFileSync(f, Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n'));
  assert.deepEqual(notes.top(f, 3), ['line 1', 'line 2', 'line 3']);
  assert.equal(notes.top(path.join(dir, 'missing.md')), null);
  fs.rmSync(dir, { recursive: true });
});
