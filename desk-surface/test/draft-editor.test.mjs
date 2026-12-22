import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const script = new URL('../draft-editor.sh', import.meta.url).pathname;

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'orders'));
  const own = path.join(root, 'own editor.sh');
  fs.writeFileSync(own, '#!/bin/bash\nprintf "%s\\n" "$@" "visual=${VISUAL-}" "owner=${__DESK_OWNER_VISUAL-unset}" > "$(dirname "$0")/opened"\nexit 3\n', { mode: 0o755 });
  const file = path.join(root, 'claude-prompt-1.md');
  fs.writeFileSync(file, 'the draft\n\n  as is');
  const order = path.join(root, 'orders', 'c1');
  const run = (f = file, env = {}) => {
    fs.rmSync(path.join(root, 'opened'), { force: true });
    return spawnSync(script, ['+3', f], { env: { PATH: '/usr/bin:/bin', DESK_SURFACE_HOOKS: path.join(root, 'hooks'), DESK_SURFACE_ID: 'c1', VISUAL: script, __DESK_OWNER_VISUAL: `'${own}' -f`, ...env }, encoding: 'utf8', timeout: 10000 }).status;
  };
  const opened = () => (fs.existsSync(path.join(root, 'opened')) ? fs.readFileSync(path.join(root, 'opened'), 'utf8').split('\n').slice(0, -1) : null);
  return { root, file, order, own, run, opened };
}

test('an order to read copies the draft out, once', (t) => {
  const x = setup(t);
  fs.writeFileSync(x.order, 'read\n');
  assert.equal(x.run(), 0);
  assert.equal(x.opened(), null);
  assert.equal(fs.readFileSync(`${x.order}.done`, 'utf8'), 'the draft\n\n  as is');
  assert.equal(fs.statSync(`${x.order}.done`).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(x.order)), ['c1.done']);
  // The next time it is the owner who asks.
  assert.equal(x.run(), 3);
  assert.deepEqual(x.opened(), ['-f', '+3', x.file, `visual='${x.own}' -f`, 'owner=unset']);
});

test('an order to write puts its text in, byte for byte, and one taken too late does nothing', (t) => {
  const x = setup(t);
  fs.writeFileSync(x.order, 'write\n\nread\n  $HOME `x` \\n æ\n\n');
  assert.equal(x.run(), 0);
  assert.equal(fs.readFileSync(x.file, 'utf8'), '\nread\n  $HOME `x` \\n æ\n\n');
  assert.equal(fs.readFileSync(`${x.order}.done`, 'utf8'), '');
  fs.rmSync(`${x.order}.done`);
  fs.writeFileSync(x.order, 'nothing\n');
  assert.equal(x.run(), 0);
  assert.deepEqual([fs.readdirSync(path.dirname(x.order)), x.opened()], [[], null]);
});

test('anything but the prompt is the owner\'s editor, an order waiting or not', (t) => {
  const x = setup(t);
  fs.writeFileSync(x.order, 'write\ngone');
  const commit = path.join(x.root, 'COMMIT_EDITMSG');
  fs.writeFileSync(commit, 'mine');
  assert.equal(x.run(commit), 3);
  assert.equal(x.opened()[2], commit);
  assert.equal(fs.readFileSync(commit, 'utf8'), 'mine');
  assert.ok(fs.existsSync(x.order));
  // Another terminal's order, and none of ours.
  assert.equal(x.run(x.file, { DESK_SURFACE_ID: 'c2' }), 3);
});

test('with no editor of the owner\'s in VISUAL it is EDITOR, and never itself', (t) => {
  const x = setup(t);
  for (const owner of ['', script]) {
    assert.equal(x.run(x.file, { __DESK_OWNER_VISUAL: owner, EDITOR: `'${x.own}'` }), 3);
    assert.deepEqual(x.opened(), ['+3', x.file, 'visual=', 'owner=unset']);
  }
});
