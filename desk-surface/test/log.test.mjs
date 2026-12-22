import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logger, tail, format, pageNote } from '../lib/log.mjs';
import { stable, nodeBinary, login } from '../lib/node.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));

test('the log keeps one older file past its cap, and its tail reads across both', () => {
  const dir = tmp();
  const file = path.join(dir, 'events.log');
  const log = logger(file, 'server', 400);
  for (let i = 0; i < 20; i++) log('tick', { i });
  assert.ok(fs.statSync(file).size <= 400);
  assert.ok(fs.existsSync(`${file}.1`));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['events.log', 'events.log.1']);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const last = tail(file, 5);
  assert.deepEqual(last.map((e) => e.i), [15, 16, 17, 18, 19]);
  assert.ok(tail(file, 100).length > 5);
  fs.rmSync(dir, { recursive: true });
});

test('a log that cannot be written is dropped, never thrown', () => {
  assert.doesNotThrow(() => logger('/nonexistent/dir/events.log', 'server')('x'));
});

test('an event reads as time, source, name and fields', () => {
  const line = format({ t: '2026-12-08T09:05:03.042Z', src: 'server', event: 'act', id: 's1', outcome: 'refused', reason: 'on the stage' });
  assert.match(line, /^\d\d:\d\d:\d\d\.042 server act id=s1 outcome=refused reason="on the stage"$/);
});

test('node is named by its upgrade-proof link, and asked of the login shell under Electron', () => {
  assert.equal(stable('/opt/homebrew/Cellar/node/26.1.0/bin/node', () => true), '/opt/homebrew/bin/node');
  assert.equal(stable('/opt/homebrew/Cellar/node/26.1.0/bin/node', () => false), '/opt/homebrew/Cellar/node/26.1.0/bin/node');
  assert.equal(stable('/usr/local/bin/node'), '/usr/local/bin/node');
  assert.equal(nodeBinary({ proc: { versions: {}, execPath: '/x/node', env: {} }, ask: () => assert.fail('asked') }), '/x/node');
  const electron = { versions: { electron: '45' }, execPath: '/Apps/Electron', env: { SHELL: '/bin/zsh' } };
  assert.equal(nodeBinary({ proc: electron, ask: (shell) => (assert.equal(shell, '/bin/zsh'), '/y/node') }), '/y/node');
  assert.throws(() => nodeBinary({ proc: electron, ask: () => null }), /no node found/);
  // The shell's PATH comes back with it, for the tools the server runs.
  assert.equal(nodeBinary({ proc: electron, ask: () => ({ node: '/z/node', path: '/opt/bin:/usr/bin' }) }), '/z/node');
  assert.equal(login.path, '/opt/bin:/usr/bin');
});

test('a page note keeps the fields asked for, and never a screen\'s text', () => {
  const blank = { id: 'cmx1', why: 'hidden', hold: true, size: '136x13', want: '136x13', buffer: 'alternate', text: 0, drawn: 0, paused: true, row: 'secret text on screen', viewportY: 3 };
  assert.deepEqual(pageNote('card-blank', blank), { id: 'cmx1', why: 'hidden', size: '136x13', want: '136x13', buffer: 'alternate', viewportY: 3, text: 0, drawn: 0, paused: true, hold: true });
  assert.deepEqual(pageNote('card-shown', { id: 'cmx1', why: 'hidden', text: 'x' }), { id: 'cmx1', why: 'hidden' });
  assert.deepEqual(pageNote('card-blank', { id: 'a line of text with spaces', text: 2 }), { text: 2 });
  assert.deepEqual(pageNote('wheel', { as: 'reports', rows: 4, id: 'x' }), { rows: 4, as: 'reports' });
  assert.equal(pageNote('screen', { text: 'x' }), null);
});
