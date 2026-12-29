import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { closure, code, changed, depsCurrent, plan, describe, notice, holderCost, lockDeps, stageDeps, swapDeps, auto, doneHides, DONE_SHOWN_MS, ROOT, diskCompat, contract, mismatch } from '../lib/update.mjs';
import { COMPAT, PACKAGES as COMPAT_PACKAGES } from '../lib/compat.mjs';
import { CMD } from '../lib/mods.mjs';

test('each part is its entry and what it imports, followed down', () => {
  const holder = closure(ROOT, ['holder.mjs']);
  assert.deepEqual(holder, ['holder.mjs', 'lib/log.mjs', 'lib/wire.mjs']);
  const server = closure(ROOT, ['server.mjs']);
  for (const f of ['server.mjs', 'lib/claude.mjs', 'lib/restore.mjs', 'lib/launch.mjs', 'lib/wire.mjs']) assert.ok(server.includes(f), f);
  assert.ok(!server.includes('holder.mjs'));
  // Not imported by the server, which starts it.
  assert.ok(code(ROOT, 'server')['cloud-view.mjs'] && closure(ROOT, ['cloud-view.mjs']).includes('lib/cloud.mjs'));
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
  put('cloud-view.mjs', '');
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
  assert.deepEqual(Object.keys(c).sort(), ['cloud-view.mjs', 'lib/claude.mjs', 'lib/wire.mjs', 'npm:@xterm/addon-unicode-graphemes', 'npm:@xterm/headless', 'server.mjs']);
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
  assert.match(page.line, /window: reloads · (?:Cmd|Super) \+ u, u applies$/);
  assert.deepEqual([page.apply, page.holder], [true, false]);
  assert.match(notice({ ...none, server: ['lib/claude.mjs'] }, {}).line, /server: restarts, sessions keep running/);
  assert.match(notice({ ...none, deps: 'node_modules differs' }, {}).line, /npm ci/);
  const holder = notice({ ...none, holder: ['lib/wire.mjs'] }, { sessions: 5, busy: 2 });
  assert.deepEqual([holder.apply, holder.holder, holder.applies], [false, true, []]);
  assert.match(holder.line, /every session restarts.*2 busy now/);
  assert.match(holder.line, /(?:Cmd|Super) \+ u, h/);
  assert.doesNotMatch(holder.line, /u, u applies/);
  assert.match(holderCost({ sessions: 5, busy: 2 }), /every session \(5\) restarts through restore, 2 busy now: history and drafts kept, a turn in progress or a pending prompt lost/);
  const cc = notice(none, { outdated: 3, installed: '2.1.330' });
  assert.match(cc.line, /Claude Code 2\.1\.330: 3 sessions out of date, restart on their own when idle/);
  assert.match(notice(none, { outdated: 1, installed: '2.1.352' }).line, /Claude Code 2\.1\.352: 1 session out of date, restarts on its own when idle/);
  assert.equal(cc.apply, false);
  assert.match(notice(none, { outdated: 1, autoRestart: false }).line, /restart it with (?:Cmd|Super) \+ r, r/);
});

test('this checkout installed with npm ci counts as current', { skip: !fs.existsSync(path.join(ROOT, 'node_modules', '.package-lock.json')) }, () => {
  assert.deepEqual(depsCurrent(ROOT), { current: true });
});

test('one install at a time: a second is told whose is running, and a dead one is taken over', () => {
  const { root } = checkout();
  const lock = path.join(root, '.node_modules-lock');
  assert.equal(lockDeps(root), null);
  assert.equal(lockDeps(root, 1), process.pid);
  fs.writeFileSync(lock, String(spawnSync('true').pid));
  assert.equal(lockDeps(root), null);
  assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));
  fs.rmSync(root, { recursive: true });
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

const MIN = 60000;
const none = { deps: null, server: null, window: null, page: null, holder: null };
const set = { autoUpdate: true, quietMs: 5 * MIN, settleMs: MIN };
// Left alone: the window open, not focused, last used ten minutes ago, the
// code committed and in the checkout for two minutes.
const away = { now: 100 * MIN, windowUp: true, focused: false, usedAt: 90 * MIN, seenAt: 98 * MIN, clean: true };

test('new code applies on its own only while the window is left alone, committed and settled', () => {
  const p = { ...none, server: ['lib/claude.mjs'], page: ['app/renderer.js'] };
  assert.deepEqual(auto(p, away, set), { apply: ['server', 'page'], waits: null });
  const why = (at, s = set, q = p) => auto(q, { ...away, ...at }, s).why;
  assert.equal(why({ focused: true }), 'focused');
  assert.equal(why({ usedAt: 97 * MIN }), 'used');
  assert.match(auto(p, { ...away, usedAt: 97 * MIN }, set).words, /used 180 s ago/);
  assert.equal(why({ clean: false }), 'uncommitted');
  assert.equal(why({ seenAt: 99.5 * MIN }), 'settling');
  assert.equal(why({}, { ...set, autoUpdate: false }), 'off');
  assert.equal(why({}, set, { ...p, deps: 'node_modules differs' }), 'deps');
  // Never used since the window started, or no window at all: left alone.
  assert.deepEqual(auto(p, { ...away, usedAt: null }, set).apply, ['server', 'page']);
  // A window that is not open is neither focused nor reloaded.
  assert.deepEqual(auto(p, { ...away, windowUp: false, focused: true }, set).apply, ['server']);
});

test('a window that would start again waits for the key, its page with it; the server goes on its own', () => {
  const p = { ...none, server: ['lib/wire.mjs'], window: ['lib/wire.mjs'], page: ['app/renderer.js'] };
  const r = auto(p, away, set);
  assert.deepEqual(r.apply, ['server']);
  assert.match(r.waits, /come in front/);
  const w = auto({ ...none, window: ['app/main.mjs'] }, away, set);
  assert.deepEqual([w.apply, w.why], [[], 'window']);
  // Closed, it has nothing to start again.
  assert.equal(auto({ ...none, window: ['app/main.mjs'] }, { ...away, windowUp: false }, set), null);
});

test('nothing to apply, or only the holder, is nothing for the automatic update', () => {
  assert.equal(auto(none, away, set), null);
  assert.equal(auto({ ...none, holder: ['holder.mjs'] }, away, set), null);
});

test('the update line says when new code applies on its own', () => {
  assert.match(notice({ ...none, server: ['x'] }, { autoUpdate: true }).line, /u, u applies, or on its own once the window is left alone/);
  assert.doesNotMatch(notice({ ...none, window: ['app/main.mjs'] }, { autoUpdate: true }).line, /on its own/);
  assert.doesNotMatch(notice({ ...none, server: ['x'] }, { autoUpdate: false }).line, /on its own/);
});

test('what an update did hides after a while or at a key, unless it failed or a part waits for the key', () => {
  const done = { at: 1, did: ['server restarted'], failed: null, waiting: null };
  const shownAt = 1000;
  assert.equal(doneHides(done, { shownAt, now: shownAt + DONE_SHOWN_MS - 1 }), false);
  assert.equal(doneHides(done, { shownAt, now: shownAt + DONE_SHOWN_MS }), true);
  assert.equal(doneHides(done, { shownAt, now: shownAt + 10, typedAt: shownAt + 5 }), true);
  // A key before it showed is not one for it.
  assert.equal(doneHides(done, { shownAt, now: shownAt + 10, typedAt: shownAt - 5 }), false);
  assert.equal(doneHides({ ...done, failed: 'npm ci failed' }, { shownAt, now: shownAt + DONE_SHOWN_MS * 10, typedAt: shownAt + 5 }), false);
  assert.equal(doneHides({ ...done, waiting: 'the window starts again on Cmd + u, u' }, { shownAt, now: shownAt + DONE_SHOWN_MS * 10 }), false);
  assert.equal(doneHides(null, { shownAt, now: shownAt + DONE_SHOWN_MS }), false);
});

test('the server and the page both load what they must agree on; the checkout declares the COMPAT this code has', () => {
  assert.ok(code(ROOT, 'server')['lib/compat.mjs']);
  assert.ok(code(ROOT, 'page')['lib/compat.mjs']);
  assert.equal(diskCompat(ROOT), COMPAT);
  const { root } = checkout();
  assert.equal(diskCompat(root), null);
  fs.rmSync(root, { recursive: true });
});

test('a width package moved in the lockfile needs COMPAT up and lib/compat.mjs set anew', () => {
  assert.deepEqual(contract(ROOT), COMPAT_PACKAGES, 'the packages that decide character widths moved: bump COMPAT in lib/compat.mjs and record their versions there');
});

test('the server goes without the page only to code the running page declares it can follow', () => {
  const p = { ...none, server: ['server.mjs'] };
  const same = { ...away, pageCompat: 3, diskCompat: 3 };
  assert.deepEqual(auto(p, same, set), { apply: ['server'], waits: null });
  const ahead = auto(p, { ...same, diskCompat: 4 }, set);
  assert.deepEqual([ahead.apply, ahead.why], [[], 'compat']);
  assert.match(ahead.words, /compatibility 4, the page's 3/);
  // A page that has not said, as one older than COMPAT, cannot follow.
  assert.equal(auto(p, { ...same, pageCompat: null }, set).why, 'compat');
  // With the page reloaded in the same go, both move together.
  assert.deepEqual(auto({ ...p, page: ['lib/compat.mjs'] }, { ...same, diskCompat: 4 }, set).apply, ['server', 'page']);
  // A window that starts again holds its page, and so the server, for the key.
  const held = auto({ ...p, window: ['app/main.mjs'], page: ['lib/compat.mjs'] }, { ...same, diskCompat: 4 }, set);
  assert.deepEqual([held.apply, held.why], [[], 'compat']);
  assert.match(held.words, /waits for the key/);
  // Unchanged COMPAT: the server goes on its own, as before.
  assert.deepEqual(auto({ ...p, window: ['app/main.mjs'] }, same, set).apply, ['server']);
  // No window: the next one loads the checkout's page.
  assert.deepEqual(auto(p, { ...same, windowUp: false, diskCompat: 4 }, set).apply, ['server']);
});

test('a page and a server at different COMPATs say which needs the key, until they agree', () => {
  assert.equal(mismatch({ server: 2, page: 2 }), null);
  assert.equal(mismatch({ server: 2, page: null }), null);
  assert.equal(mismatch({ server: 2, page: 1 }).line, `the window needs ${CMD} + u, u to match the server`);
  assert.equal(mismatch({ server: 1, page: 2 }).line, `the server needs ${CMD} + u, u to match the window`);
  // A server from before COMPAT declares none.
  assert.equal(mismatch({ server: undefined, page: 1 }).line, `the server needs ${CMD} + u, u to match the window`);
  assert.match(mismatch({ server: 2, page: 1 }).title, /drawn wrong/);
});
