import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as restore from '../lib/restore.mjs';
import * as notes from '../lib/notes.mjs';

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

test('no process runs with a session id nobody started', () => {
  assert.deepEqual(restore.runningWith('00000000-0000-4000-8000-desk-surface-test'), []);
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
