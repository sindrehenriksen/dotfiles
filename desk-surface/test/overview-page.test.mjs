import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from '../lib/overview.mjs';
import { page } from '../overview-page.mjs';

const script = fileURLToPath(new URL('../overview-page.mjs', import.meta.url));
const now = new Date(2026, 11, 15, 14, 0).getTime();
const json = (rows, more = {}) => JSON.stringify({ written: new Date(now).toISOString(), rows, ...more });
const html = (rows, more = {}) => page({ ...parse(json(rows, more)), mtime: now }, now);
// What shows without a tap: the page with every fold shut.
const open = (h) => h.replace(/(<\/summary>)[\s\S]*?<\/details>/g, '$1</details>');

test('everything from the file is escaped', () => {
  const x = '<img src=x onerror="a()">\'&';
  const h = html([{ state: 'you', title: x, topic: x, product: x, session: x, advice: x, ifNothing: x, waitsFor: x, link: x, from: x }], {});
  assert.ok(!h.includes('<img'));
  assert.ok(h.includes('&lt;img src=x onerror=&quot;a()&quot;&gt;&#39;&amp;'));
  assert.ok(!html([{ state: 'you', title: 't', [x]: 'y' }]).includes('<img'));
});

test('only an http or https link is a link, opened away from the page', () => {
  const h = html([
    { state: 'you', title: 'a', link: 'javascript:alert(1)' },
    { state: 'you', title: 'b', link: 'https://github.com/a/b/pull/1?x=1&y="2"' },
    { state: 'you', title: 'c', link: '~/notes.md' },
  ]);
  const links = h.match(/<a [^>]*>/g);
  assert.deepEqual(links, ['<a href="https://github.com/a/b/pull/1?x=1&amp;y=&quot;2&quot;" target="_blank" rel="noopener noreferrer">']);
  assert.ok(h.includes('Open in GitHub'));
  assert.ok(h.includes('javascript:alert(1)'), 'shown as text');
  assert.ok(h.includes('~/notes.md'));
});

test('the page loads nothing and runs nothing', () => {
  const h = html([{ state: 'you', title: 'a', link: 'https://example.com' }]);
  assert.doesNotMatch(h, /<script|<link|<img|<iframe|\ssrc=|@import|url\(|\son\w+=/i);
  assert.match(h, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(h, /prefers-color-scheme: dark/);
});

test('what is for the owner shows without a tap, and two or more other parts fold', () => {
  const h = html([
    { state: 'you', title: 'Pick a colour', topic: 'Paint', advice: 'Blue', ifNothing: 'it stays grey' },
    { state: 'moving', title: 'Sand the hull', topic: 'Paint' },
    { state: 'live', title: 'Order the paint', topic: 'Paint' },
    { state: 'waiting', title: 'New sails', topic: 'Sails', waitsFor: 'the sailmaker' },
  ]);
  const shut = open(h);
  for (const x of ['Pick a colour', 'Blue', 'If you do nothing: it stays grey', 'New sails', 'Waits for the sailmaker']) assert.ok(shut.includes(x), x);
  assert.ok(!shut.includes('Sand the hull'));
  assert.match(shut, /<summary>2 other parts: 1 moving, 1 live<\/summary>/);
  assert.ok(h.includes('Sand the hull') && h.includes('Order the paint'));
});

test('a heading says its state, and a card with one part marks it once', () => {
  const h = html([
    { state: 'waiting', title: 'New sails', topic: 'Sails' },
    { state: 'live', title: 'Rope' },
  ]);
  assert.ok(h.includes('<h3>Sails</h3>'));
  assert.match(h, /<h3><i class="live" aria-hidden="true"><\/i><span class="sr">live: <\/span>Rope<\/h3>/);
  assert.equal(h.match(/<i class="waiting"/g).length, 2, 'in the top line and on the part');
});

test('the top line counts the parts the page shows', () => {
  const h = html([
    { state: 'you', title: 'a', topic: 'T' },
    { state: 'you', title: 'b', topic: 'T' },
    { state: 'live', title: 'c', topic: 'T' },
  ]);
  assert.match(h, /<b>2<\/b> for you/);
  assert.match(h, /<b>1<\/b> went live/);
});

test('dates are given as dates, since the page may be opened much later', () => {
  const h = html([
    { state: 'you', title: 'a', due: '2026-12-15T18:00' },
    { state: 'you', title: 'b', due: '2026-12-14' },
    { state: 'live', title: 'c' },
  ]);
  assert.ok(h.includes('by Tue 15 Dec 18:00'));
  assert.ok(h.includes('<p class="due over">was due Mon 14 Dec</p>'));
  assert.ok(h.includes('Written Tue 15 Dec 14:00'));
  assert.ok(h.includes('went live Tue 15 Dec'));
  assert.doesNotMatch(h, /today|tomorrow|\bago\b/);
  assert.match(html([], { written: undefined }), /File changed Tue 15 Dec 14:00\. It does not say when it was written\./);
});

test('rows that cannot be used are counted and named', () => {
  const h = html([{ state: 'parked', title: 'Sails' }, { state: 'you', title: 'Kept' }]);
  assert.ok(h.includes('1 thing in the file can&#39;t be used'));
  assert.ok(h.includes('row 1 (&quot;Sails&quot;) has the state'));
  assert.ok(html([]).includes('The file has no rows'));
});

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overview-page-'));
  const put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: dir, env: { ...process.env, DESK_SURFACE_DIR: dir } });
  return { dir, put, run };
}

test('with no arguments it takes the file the settings name and writes beside it', () => {
  const { dir, put, run } = scratch();
  fs.mkdirSync(path.join(dir, 'data'));
  put('settings.json', '{"overview": "data/work.json"}');
  put('data/work.json', json([{ state: 'you', title: 'one' }]));
  const out = path.join(dir, 'data', 'topics.html');
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `${out}\n`);
  assert.match(fs.readFileSync(out, 'utf8'), /one/);
  assert.equal(run('data/work.json', 'phone.html').status, 0);
  assert.ok(fs.existsSync(path.join(dir, 'phone.html')));
  fs.rmSync(dir, { recursive: true });
});

test('what cannot be read is said plainly, and nothing is written', () => {
  const { dir, put, run } = scratch();
  const says = (r, re) => {
    assert.equal(r.status, 1);
    assert.match(r.stderr, re);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
    assert.equal(r.stdout, '');
  };
  says(run(), /No overview file is set/);
  put('settings.json', '{');
  says(run(), /^settings\.json can't be read: (?!.*can't be read)/);
  fs.rmSync(path.join(dir, 'settings.json'));
  says(run('gone.json'), /gone\.json.*no file/);
  put('bad.json', '{');
  says(run('bad.json'), /not JSON/);
  says(run('bad.json', 'a', 'b'), /Usage/);
  assert.ok(!fs.existsSync(path.join(dir, 'topics.html')));
  fs.rmSync(dir, { recursive: true });
});

test('a write that fails leaves no copy behind', () => {
  const { dir, put, run } = scratch();
  put('work.json', json([{ state: 'you', title: 'one' }]));
  fs.mkdirSync(path.join(dir, 'out.html'));
  assert.equal(run('work.json', 'out.html').status, 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['out.html', 'work.json']);
  fs.rmSync(dir, { recursive: true });
});

// Runs a refusal, taking away whatever a broken guard wrote before it is judged.
function refused(r, out) {
  const wrote = fs.existsSync(out);
  if (wrote) fs.rmSync(out);
  assert.equal(r.status, 1, out);
  assert.match(r.stderr, /inside the dotfiles repo/);
  assert.equal(wrote, false, out);
}

test('it never writes inside this repo, by any path to it, nor over its input', () => {
  const { dir, put, run } = scratch();
  put('work.json', json([{ state: 'you', title: 'one' }]));
  const repo = path.resolve(path.dirname(script), '..');
  fs.symlinkSync(repo, path.join(dir, 'way-in'));
  fs.symlinkSync(path.join(repo, 'desk-surface'), path.join(dir, 'sub'));
  for (const out of [
    path.join(repo, 'topics-test.html'),
    path.join(repo, 'desk-surface', 'topics-test.html'),
    path.join(dir, 'way-in', 'topics-test.html'),
    path.join(dir, 'sub', 'topics-test.html'),
  ]) refused(run('work.json', out), out);
  assert.equal(run('work.json', 'work.json').status, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'work.json'), 'utf8')).rows.length, 1);
  fs.rmSync(dir, { recursive: true });
});

test('another worktree of its repo is refused, another repo is not', () => {
  const { dir, put } = scratch();
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env, stdio: 'pipe' });
  const [one, two, other] = ['one', 'two', 'other'].map((n) => path.join(dir, n));
  fs.mkdirSync(one);
  fs.mkdirSync(other);
  git(one, 'init', '-q');
  git(other, 'init', '-q');
  const here = path.dirname(script);
  fs.cpSync(path.join(here, 'lib'), path.join(one, 'lib'), { recursive: true });
  fs.copyFileSync(script, path.join(one, 'overview-page.mjs'));
  git(one, 'add', '.');
  git(one, 'commit', '-q', '-m', 'x');
  git(one, 'worktree', 'add', '-q', two);
  put('work.json', json([{ state: 'you', title: 'one' }]));
  const run = (out) => spawnSync(process.execPath, [path.join(one, 'overview-page.mjs'), path.join(dir, 'work.json'), out], { encoding: 'utf8', env });
  for (const out of [path.join(two, 'x.html'), path.join(two, 'new', 'x.html'), path.join(one, '.git', 'x.html')]) refused(run(out), out);
  const r = run(path.join(other, 'x.html'));
  assert.equal(r.status, 0, r.stderr);
  fs.rmSync(dir, { recursive: true });
});

test('a row for the owner says what it blocks, under its whole title', () => {
  const h = html([{ state: 'you', title: 'Which berth this winter?', short: 'Which berth?', blocks: 'session', session: 'harbour-main' }, { state: 'you', title: 'Sails', blocks: 'item' }]);
  assert.ok(h.includes('<p class="due">Blocks the whole session harbour-main</p>'), h);
  assert.ok(h.includes('<p class="dim">Blocks only this</p>'));
  assert.ok(h.includes('Which berth this winter?') && !h.includes('Which berth?<'));
  assert.ok(!html([{ state: 'you', title: 'Sails' }]).includes('Blocks'));
});
