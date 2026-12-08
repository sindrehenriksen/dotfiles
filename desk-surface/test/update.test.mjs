import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closure, code, changed, depsCurrent, plan, describe, notice, holderCost, stageDeps, swapDeps, ROOT } from '../lib/update.mjs';

test('each part is its entry and what it imports, followed down', () => {
  const holder = closure(ROOT, ['holder.mjs']);
  assert.deepEqual(holder, ['holder.mjs', 'lib/log.mjs', 'lib/wire.mjs']);
  const server = closure(ROOT, ['server.mjs']);
  for (const f of ['server.mjs', 'lib/claude.mjs', 'lib/restore.mjs', 'lib/launch.mjs', 'lib/wire.mjs']) assert.ok(server.includes(f), f);
  assert.ok(!server.includes('holder.mjs'));
  const win = closure(ROOT, ['app/main.mjs']);
  assert.ok(win.includes('lib/keys.mjs') && win.includes('lib/desk.mjs'));
});

function checkout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-update-test-'));
  const put = (f, text) => (fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }), fs.writeFileSync(path.join(root, f), text));
  put('holder.mjs', "import { send } from './lib/wire.mjs';\n");
  put('lib/wire.mjs', 'export const send = 1;\n');
  put('server.mjs', "import * as w from './lib/wire.mjs';\nimport {\n  a,\n  b,\n} from './lib/claude.mjs';\n");
  put('lib/claude.mjs', 'export const a = 1, b = 2;\n');
  put('app/main.mjs', "import { app } from 'electron';\nimport * as d from '../lib/desk.mjs';\n");
  put('app/preload.cjs', '');
  put('lib/desk.mjs', '');
  put('app/index.html', '<html>');
  put('app/renderer.js', '');
  put('app/style.css', '');
  const lock = { packages: { '': { name: 'x' }, 'node_modules/node-pty': { version: '1.1.0', integrity: 'sha-a' }, 'node_modules/electron': { version: '45.6.0', integrity: 'sha-b' } } };
  put('package-lock.json', JSON.stringify(lock));
  put('node_modules/.package-lock.json', JSON.stringify(lock));
  return { root, put, lock };
}

test('multi-line imports are followed, packages by their pinned version', () => {
  const { root } = checkout();
  const c = code(root, 'server');
  assert.deepEqual(Object.keys(c).sort(), ['lib/claude.mjs', 'lib/wire.mjs', 'npm:@xterm/headless', 'server.mjs']);
  assert.equal(code(root, 'holder')['npm:node-pty'], '1.1.0');
  fs.rmSync(root, { recursive: true });
});

test('a change lands on the parts that load it, and only those', () => {
  const { root, put } = checkout();
  const running = { server: code(root, 'server'), holder: code(root, 'holder'), window: code(root, 'window'), page: code(root, 'page') };
  assert.deepEqual(plan(root, running), { deps: null, server: null, window: null, page: null, holder: null });
  put('lib/claude.mjs', 'export const a = 3, b = 2;\n');
  put('app/renderer.js', '// new');
  const p = plan(root, running);
  assert.deepEqual(p.server, ['lib/claude.mjs']);
  assert.deepEqual(p.page, ['app/renderer.js']);
  assert.equal(p.holder, null);
  assert.equal(p.window, null);
  // A file both load changes both.
  put('lib/wire.mjs', 'export const send = 2;\n');
  const q = plan(root, running);
  assert.deepEqual(q.holder, ['lib/wire.mjs']);
  assert.deepEqual(q.server, ['lib/claude.mjs', 'lib/wire.mjs']);
  const words = describe(q).join('\n');
  assert.match(words, /server: restarts in place/);
  assert.match(words, /holder: changed \(lib\/wire\.mjs\) and left running/);
  assert.match(words, /window: reloads its page/);
  fs.rmSync(root, { recursive: true });
});

test('a holder that did not say what it runs is unknown; one not running is nothing', () => {
  const { root } = checkout();
  assert.equal(plan(root, { holder: undefined }).holder, 'unknown');
  assert.equal(plan(root, { holder: null }).holder, null);
  assert.equal(plan(root, {}).server, null);
  fs.rmSync(root, { recursive: true });
});

test('node_modules is current only when it holds what the lockfile pins', () => {
  const { root, put, lock } = checkout();
  assert.deepEqual(depsCurrent(root), { current: true });
  put('package-lock.json', JSON.stringify({ packages: { ...lock.packages, 'node_modules/node-pty': { version: '1.2.0', integrity: 'sha-c' } } }));
  const d = depsCurrent(root);
  assert.equal(d.current, false);
  assert.match(d.why, /node-pty/);
  assert.match(describe(plan(root, {}, d)).join('\n'), /npm ci needed/);
  fs.rmSync(path.join(root, 'node_modules'), { recursive: true });
  assert.match(depsCurrent(root).why, /never installed/);
  fs.rmSync(root, { recursive: true });
});

test('changed: what differs, or null when one side is unknown', () => {
  assert.deepEqual(changed({ a: '1', b: '2' }, { a: '1', b: '3', c: '4' }), ['b', 'c']);
  assert.equal(changed(null, { a: '1' }), null);
});

test('the update line names each part and what taking it in costs; the holder never applies with the rest', () => {
  const none = { deps: null, server: null, window: null, page: null, holder: null };
  assert.equal(notice(none, {}), null);
  const page = notice({ ...none, page: ['app/renderer.js'] }, {});
  assert.match(page.line, /window: reloads · Cmd \+ u, u applies$/);
  assert.deepEqual([page.apply, page.holder], [true, false]);
  assert.match(notice({ ...none, server: ['lib/claude.mjs'] }, {}).line, /server: restarts, sessions keep running/);
  assert.match(notice({ ...none, deps: 'node_modules differs' }, {}).line, /npm ci/);
  const holder = notice({ ...none, holder: ['lib/wire.mjs'] }, { sessions: 5, busy: 2 });
  assert.deepEqual([holder.apply, holder.holder, holder.applies], [false, true, []]);
  assert.match(holder.line, /every session restarts.*2 busy now/);
  assert.match(holder.line, /Cmd \+ u, h/);
  assert.doesNotMatch(holder.line, /u, u applies/);
  assert.match(holderCost({ sessions: 5, busy: 2 }), /every session \(5\) restarts through restore, 2 busy now: history and drafts kept, a turn in progress or a pending prompt lost/);
  const cc = notice(none, { outdated: 3, installed: '2.1.330' });
  assert.match(cc.line, /Claude Code 2\.1\.330: 3 sessions out of date, each restarts on its own when idle/);
  assert.equal(cc.apply, false);
  assert.match(notice(none, { outdated: 1, autoRestart: false }).line, /Cmd \+ r, r/);
});

test('this checkout installed with npm ci counts as current', { skip: !fs.existsSync(path.join(ROOT, 'node_modules', '.package-lock.json')) }, () => {
  assert.deepEqual(depsCurrent(ROOT), { current: true });
});

test('npm ci runs beside the node_modules in use, which a failure leaves as it was', () => {
  const { root, put } = checkout();
  put('package.json', '{}');
  put('node_modules/marker', 'old');
  const calls = [];
  const failing = (cmd, args, cwd) => (calls.push([cmd, args, path.relative(root, cwd)]), { status: 1, stderr: 'npm error network\nnpm error fetch failed\n' });
  assert.deepEqual(stageDeps(root, failing), { ok: false, why: 'npm error fetch failed' });
  assert.deepEqual(calls, [['npm', ['ci'], '.node_modules-next']]);
  assert.equal(fs.readFileSync(path.join(root, 'node_modules', 'marker'), 'utf8'), 'old');
  assert.ok(!fs.existsSync(path.join(root, '.node_modules-next')));

  const installing = (cmd, args, cwd) => {
    fs.mkdirSync(path.join(cwd, 'node_modules'));
    fs.writeFileSync(path.join(cwd, 'node_modules', 'marker'), 'new');
    return { status: 0, stderr: '' };
  };
  assert.deepEqual(stageDeps(root, installing), { ok: true });
  // Nothing in use changes until the swap.
  assert.equal(fs.readFileSync(path.join(root, 'node_modules', 'marker'), 'utf8'), 'old');
  swapDeps(root);
  assert.equal(fs.readFileSync(path.join(root, 'node_modules', 'marker'), 'utf8'), 'new');
  assert.deepEqual(fs.readdirSync(root).filter((f) => f.startsWith('.node_modules')), []);
  fs.rmSync(root, { recursive: true });
});
