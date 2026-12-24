import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse, arrange, counts, freshness, dueWords, runs, liveLabel, href, OLD_MS, agoWords, cantUse } from '../lib/overview.mjs';
import { overview, reader, takes } from '../lib/overview-file.mjs';

const now = new Date(2026, 11, 15, 14, 0).getTime();
const clock = (t) => new Date(t).toTimeString().slice(0, 5);
const file = (rows, more = {}) => JSON.stringify({ written: new Date(now).toISOString(), rows, ...more });
const titles = (rows) => rows.map((r) => r.title);

test('a file with only the required fields reads whole, in its order', () => {
  const r = parse(file([{ state: 'moving', title: 'Paint the hull' }, { state: 'you', title: 'Pick a colour' }]));
  assert.equal(r.error, undefined);
  assert.deepEqual(titles(r.rows), ['Paint the hull', 'Pick a colour']);
  assert.deepEqual(r.problems, []);
});

test('a file that is not the format is an error, never an empty overview', () => {
  assert.match(parse('{"rows": [').error, /not JSON/);
  assert.match(parse('').error, /empty/);
  assert.match(parse('[]').error, /rows/);
  assert.match(parse('{"written": "2026-12-15T13:00:00Z"}').error, /rows/);
});

test('a row that cannot be understood is named, and the rest kept', () => {
  const r = parse(file([{ state: 'parked', title: 'Sails' }, { state: 'you' }, 'x', { state: 'you', title: 'Kept' }]));
  assert.deepEqual(titles(r.rows), ['Kept']);
  assert.equal(r.problems.length, 3);
  assert.match(r.problems[0], /row 1.*Sails.*parked/);
  assert.match(r.problems[1], /row 2.*title/);
  assert.match(r.problems[2], /row 3/);
});

test('a field that cannot be used is named, and its row kept', () => {
  const r = parse(file([{ state: 'you', title: 'Berth', due: 'next week', waitFor: 'x', product: 3 }]));
  assert.deepEqual(titles(r.rows), ['Berth']);
  assert.equal(r.rows[0].due, undefined);
  assert.equal(r.problems.length, 3);
  assert.ok(r.problems.some((p) => /next week/.test(p)));
  assert.ok(r.problems.some((p) => /waitFor/.test(p)));
  assert.ok(r.problems.some((p) => /product/.test(p)));
});

test('an empty or null field is a field not given', () => {
  const r = parse(file([{ state: 'you', title: 'Berth', due: null, product: ' ', advice: '' }]));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(arrange(r.rows, 'product').map((g) => g.name), ['Other']);
});

const rows = parse(
  file([
    { state: 'moving', title: 'a', product: 'Boat', kind: 'build', session: 'hull' },
    { state: 'you', title: 'b', product: 'Harbour', kind: 'ask', due: '2026-12-20' },
    { state: 'you', title: 'c', product: 'Boat', kind: 'ask', session: 'rig' },
    { state: 'you', title: 'd', product: 'harbour', due: '2026-12-16T12:00' },
    { state: 'live', title: 'e', session: 'hull' },
    { state: 'waiting', title: 'f', product: 'Crew', waitsFor: 'paint' },
  ]),
).rows;

test('every grouping holds every row, one without a value under Other', () => {
  for (const by of ['product', 'kind', 'session']) {
    const all = arrange(rows, by).flatMap((g) => Object.values(g.cells).flat());
    assert.deepEqual(titles(all).sort(), ['a', 'b', 'c', 'd', 'e', 'f'], by);
    assert.ok(arrange(rows, by).some((g) => g.name === 'Other'), by);
  }
});

test('what is for the owner leads: groups by their soonest deadline, then asks without one, then the file\'s order', () => {
  assert.deepEqual(arrange(rows, 'product').map((g) => g.name), ['Harbour', 'Boat', 'Crew', 'Other']);
  assert.deepEqual(titles(arrange(rows, 'product')[0].cells.you), ['d', 'b']);
  // Rows with no session, a mail say, still lead when they carry the deadline.
  assert.deepEqual(arrange(rows, 'session').map((g) => g.name), ['Other', 'rig', 'hull']);
});

test('a group names its sessions once', () => {
  assert.deepEqual(arrange(rows, 'product').find((g) => g.name === 'Boat').sessions, ['hull', 'rig']);
});

test('a due day lasts to its end, a due time to the minute', () => {
  const due = (s) => dueWords(parse(file([{ state: 'you', title: 't', due: s }])).rows[0].due, now, clock);
  assert.deepEqual(due('2026-12-15'), { words: 'today', over: false });
  assert.deepEqual(due('2026-12-15T18:00'), { words: 'today 18:00', over: false });
  assert.deepEqual(due('2026-12-16T09:30'), { words: 'tomorrow 09:30', over: false });
  assert.deepEqual(due('2026-12-18T09:30'), { words: 'Fri 09:30', over: false });
  assert.deepEqual(due('2026-12-28'), { words: 'Mon 28 Dec', over: false });
  assert.deepEqual(due('2026-12-15T13:00'), { words: 'today 13:00', over: true });
  assert.deepEqual(due('2026-12-14'), { words: 'Mon 14 Dec', over: true });
  assert.equal(parse(file([{ state: 'you', title: 't', due: '2026-02-31' }])).problems.length, 1);
});

test('the file is old after its limit, by what it says or, without that, by when it changed', () => {
  const iso = (ms) => new Date(now - ms).toISOString();
  assert.equal(freshness({ written: iso(60000), mtime: now }, now).old, false);
  assert.equal(freshness({ written: iso(OLD_MS + 1), mtime: now }, now).old, true);
  assert.deepEqual(freshness({ written: null, mtime: now - 5000 }, now), { at: now - 5000, old: false, said: 'none' });
  // A time later than the file itself was typed, not read off a clock.
  assert.deepEqual(freshness({ written: iso(-3600000), mtime: now - OLD_MS - 1 }, now), { at: now - OLD_MS - 1, old: true, said: 'ahead' });
});

test('live today is said of the day the file was written', () => {
  assert.equal(liveLabel(now, now), 'live today');
  assert.equal(liveLabel(now - 86400000, now), 'live Mon 14 Dec');
});

test('a session runs only where the desk shows its claude running; unknown before the cards are read', () => {
  const cards = [
    { id: 't1', name: 'hull', kind: 'claude', state: 'working' },
    { id: 't2', name: 'rig', kind: 'claude', state: 'gone' },
    { id: 't3', name: 'keel', kind: 'shell', state: 'shell' },
    { id: 't4', name: 'rig', kind: 'claude', state: 'permission', needsYou: true },
  ];
  assert.deepEqual(runs('hull', cards), { id: 't1', running: true, asking: false });
  assert.deepEqual(runs('rig', cards), { id: 't4', running: true, asking: true });
  assert.deepEqual(runs('keel', cards), { id: null, running: false, asking: false });
  assert.deepEqual(runs('mast', cards), { id: null, running: false, asking: false });
  assert.equal(runs('hull', []).running, null);
});

test('a moving row whose session is not running is not counted as moving', () => {
  const cards = [{ id: 't2', name: 'rig', kind: 'claude', state: 'idle' }];
  assert.deepEqual(counts(rows, cards), { you: 3, waiting: 1, moving: 0, live: 1, still: 1 });
  assert.equal(counts(rows, []).moving, 1);
});

test('only http and https links open', () => {
  assert.equal(href('https://example.com/x'), 'https://example.com/x');
  for (const x of ['/Users/me/a.md', 'file:///a', 'slack://x', 'mailto:a@b.c', 'javascript:alert(1)', undefined]) assert.equal(href(x), null);
});

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overview-'));
  const put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  return { dir, put };
}

test('the reader says what is not set, takes a change, and holds the last good rows under an error', () => {
  const { dir, put } = scratch();
  const read = reader(dir);
  assert.equal(read().unset, true);
  put('settings.json', '{"overview": 4}');
  assert.match(read().error, /overview/);
  put('settings.json', '{"overview": "work.json"}');
  assert.match(read().error, /no file/);
  put('work.json', file([{ state: 'you', title: 'one' }]));
  assert.deepEqual(titles(read().data.rows), ['one']);
  put('work.json', file([{ state: 'you', title: 'two' }, { state: 'you', title: 'three' }]));
  assert.deepEqual(titles(read().data.rows), ['two', 'three']);
  // Read part way through a write: said only if the next read fails too.
  put('work.json', '{"rows": [{');
  assert.equal(read().error, undefined);
  const broken = read();
  assert.match(broken.error, /not JSON/);
  assert.deepEqual(titles(broken.data.rows), ['two', 'three']);
  put('settings.json', '{');
  assert.match(read().error, /settings\.json/);
  fs.rmSync(dir, { recursive: true });
});

test('while the view is up a plain key goes nowhere, but for those that move in it', () => {
  const key = (code, mods = {}) => ({ type: 'keyDown', code, key: code, ...mods });
  assert.equal(takes(key('KeyA'), true), true);
  assert.equal(takes(key('KeyC', { control: true }), true), true);
  assert.equal(takes(key('Enter'), false), true, 'before the page has the focus');
  assert.equal(takes(key('Enter'), true), false);
  assert.equal(takes(key('Tab', { shift: true }), true), false);
  assert.equal(takes(key('KeyC', { meta: true }), true), false);
});

test('an age is said to the nearest hour', () => {
  assert.deepEqual([20000, 59 * 60000, 109 * 60000, 72 * 3600000].map(agoWords), ['just now', '59 min ago', '2 h ago', '3 days ago']);
});

test('Esc closes the view, and held down does not reach the terminal behind it', () => {
  const { dir } = scratch();
  const sent = [];
  let closed = 0;
  const view = overview({ dir, toPage: (_c, m) => sent.push(m.up), log: () => {}, closed: () => closed++ });
  const esc = (type, isAutoRepeat = false) => view.key({ type, code: 'Escape', isAutoRepeat });
  assert.equal(esc('keyDown'), false);
  view.toggle();
  assert.equal(esc('keyDown'), true);
  assert.equal(view.up, false);
  assert.equal(esc('keyDown', true), true);
  esc('keyUp');
  assert.equal(esc('keyDown'), false);
  assert.deepEqual([sent, closed], [[true, false], 1]);
  fs.rmSync(dir, { recursive: true });
});

test('Enter or Space held past the view does not reach the terminal behind it', () => {
  const { dir } = scratch();
  const view = overview({ dir, toPage: () => {}, log: () => {}, closed: () => {} });
  const key = (code, type = 'keyDown', isAutoRepeat = false) => view.key({ type, code, isAutoRepeat });
  for (const code of ['Enter', 'Space']) {
    view.toggle();
    view.focused();
    assert.equal(key(code), false, `${code} reaches the view`);
    // Enter would press again; Space presses on release, so its repeats pass.
    assert.equal(key(code, 'keyDown', true), code === 'Enter');
    // The press staged a session and the view went: the terminal gets nothing.
    view.close();
    assert.equal(key(code, 'keyDown', true), true);
    assert.equal(key(code, 'keyUp'), false);
    assert.equal(key(code), false, 'the next press is the terminal\'s');
    assert.equal(key(code, 'keyDown', true), false);
  }
  view.toggle();
  view.focused();
  assert.equal(key('ArrowDown', 'keyDown', true), false, 'what moves in the view repeats');
  view.close();
  fs.rmSync(dir, { recursive: true });
});

test('the footer is offered the view only once a file is set', () => {
  const { dir, put } = scratch();
  let last;
  const view = overview({ dir, toPage: (_c, m) => (last = m), log: () => {}, closed: () => {} });
  view.loaded();
  assert.equal(last.offered, false);
  put('settings.json', '{"overview": "work.json"}');
  view.check();
  assert.equal(last.offered, true);
  fs.rmSync(dir, { recursive: true });
});

test('what is not a regular file is not read; a link to a file is', () => {
  const { dir, put } = scratch();
  const read = reader(dir);
  const set = (name) => put('settings.json', JSON.stringify({ overview: name }));
  // Opening a pipe nothing writes to would never return.
  execFileSync('mkfifo', [path.join(dir, 'pipe.json')]);
  set('pipe.json');
  assert.match(read().error, /not a regular file/);
  fs.mkdirSync(path.join(dir, 'folder.json'));
  set('folder.json');
  assert.match(read().error, /not a regular file/);
  put('work.json', file([{ state: 'you', title: 'one' }]));
  fs.symlinkSync('work.json', path.join(dir, 'link.json'));
  set('link.json');
  assert.deepEqual(titles(read().data.rows), ['one']);
  fs.rmSync(dir, { recursive: true });
});

test('things that cannot be used are counted in one line', () => {
  assert.equal(cantUse(1), "1 thing in the file can't be used");
  assert.equal(cantUse(3), "3 things in the file can't be used");
});

test('the grouping chosen is there the next time', () => {
  const { dir } = scratch();
  const make = () => {
    let last;
    const view = overview({ dir, toPage: (_c, m) => (last = m), log: () => {}, closed: () => {} });
    view.loaded();
    return { view, by: () => last.by };
  };
  const one = make();
  assert.equal(one.by(), 'product');
  one.view.group('kind');
  one.view.group('nonsense');
  assert.equal(make().by(), 'kind');
  fs.rmSync(dir, { recursive: true });
});
