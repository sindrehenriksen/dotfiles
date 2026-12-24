import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watch, missing, apps, AFTER_MS, LINE } from '../lib/hammerspoon.mjs';

test('the line shows once it has been gone a while, and goes when it is back', async () => {
  let gone = false;
  let t = 1000;
  const w = watch({ gone: async () => gone, now: () => t });
  await w.check();
  assert.equal(w.line(), null);
  gone = true;
  await w.check();
  t += AFTER_MS - 1;
  await w.check();
  assert.equal(w.line(), null, 'a restart is a short gap');
  t += 1;
  assert.equal(w.line(), LINE);
  gone = false;
  await w.check();
  assert.equal(w.line(), null);
  // Gone again: the wait starts over.
  gone = true;
  await w.check();
  assert.equal(w.line(), null);
});

test('the line says what is dead and how to start it', () => {
  assert.match(LINE, /Caps/);
  assert.match(LINE, /open -g -a Hammerspoon$/);
});

test('looked for on a Mac only, or as the stand-in a test names', () => {
  assert.deepEqual(apps({ env: { HOME: '/h' }, platform: 'linux' }), []);
  assert.deepEqual(apps({ env: { HOME: '/h' }, platform: 'darwin' }), ['/Applications/Hammerspoon.app', '/h/Applications/Hammerspoon.app']);
  assert.deepEqual(apps({ env: { HOME: '/h', DESK_SURFACE_HAMMERSPOON: '/x/Fake.app' }, platform: 'darwin' }), ['/x/Fake.app']);
});

test('gone only where it is installed and no process has its name', { skip: !fs.existsSync('/usr/bin/pgrep') }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = (name) => {
    const dir = path.join(root, `${name}.app`);
    fs.mkdirSync(dir);
    return dir;
  };
  assert.equal(await missing([path.join(root, 'nowhere.app')]), false, 'not installed');
  assert.equal(await missing([app('NoSuchProc')]), true);
  const child = spawn('sleep', ['30']);
  t.after(() => child.kill());
  await once(child, 'spawn');
  assert.equal(await missing([app('sleep')]), false, 'a process by that name runs');
});

test('a look that cannot be made says nothing', async () => {
  const failing = async () => {
    throw Object.assign(new Error('no pgrep'), { code: 'ENOENT' });
  };
  assert.equal(await missing([os.tmpdir()], failing), false);
});
