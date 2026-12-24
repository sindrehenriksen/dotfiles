import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse, topics, arrange, counts, freshness, dueWords, runs, liveLabel, href, source, OLD_MS, agoWords, cantUse, stoppedWords } from '../lib/overview.mjs';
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
  const r = parse(file([{ state: 'you', title: 'Berth', due: 'next week', waitFor: 'x', product: 3, kind: 'ask' }]));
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
  assert.deepEqual(arrange(topics(r.rows, []), 'product').map((g) => g.name), ['Other']);
});

const of = (rows, cards = []) => topics(parse(file(rows)).rows, cards);
const names = (list) => list.map((t) => t.name);

test('rows with one topic are its parts, case ignored; a row without one is a topic by its title', () => {
  const all = of([
    { state: 'moving', title: 'Sand the hull', topic: 'New paint' },
    { state: 'live', title: 'Rope' },
    { state: 'waiting', title: 'Order the paint', topic: 'new paint ' },
  ]);
  assert.deepEqual(names(all), ['New paint', 'Rope']);
  assert.deepEqual(titles(all[0].rest), ['Sand the hull', 'Order the paint']);
  assert.deepEqual(all.map((t) => t.alone), [false, true]);
});

test('names are compared without case or extra spaces, and a row titled as a topic is part of it', () => {
  const all = of([
    { state: 'live', title: 'new  paint', product: 'Boat' },
    { state: 'moving', title: 'Sand the hull', topic: 'New paint', product: 'Big  boat' },
    { state: 'waiting', title: 'Order the paint', topic: 'New   Paint', product: 'big boat' },
  ]);
  assert.deepEqual(names(all), ['New paint']);
  assert.deepEqual(titles(all[0].rest), ['Sand the hull', 'Order the paint', 'new  paint']);
  assert.equal(arrange(of([{ state: 'live', title: 'a', product: 'Big  boat' }, { state: 'live', title: 'b', product: 'big boat' }]), 'product').length, 1);
  assert.equal(of([{ state: 'live', title: 'Deck  rope', topic: 'deck rope' }])[0].alone, true);
  // With no row naming the topic, two alike are two.
  assert.equal(of([{ state: 'live', title: 'Rope' }, { state: 'live', title: 'rope' }]).length, 2);
});

test('a topic and its parts keep their keys when rows are added above them', () => {
  const rows = [
    { state: 'moving', title: 'Sand the hull', topic: 'Paint' },
    { state: 'waiting', title: 'Order', topic: 'Paint' },
    { state: 'waiting', title: 'Order', topic: 'Paint', waitsFor: 'the shop' },
    { state: 'live', title: 'Rope' },
    { state: 'live', title: 'Rope' },
  ];
  const keys = (list) => Object.fromEntries(of(list).map((t) => [t.key, t.rest.map((r) => r.key)]));
  const before = keys(rows);
  const after = keys([{ state: 'you', title: 'Sails' }, { state: 'live', title: 'Varnish', topic: 'Paint' }, ...rows]);
  for (const [topic, parts] of Object.entries(before)) for (const part of parts) assert.ok(after[topic]?.includes(part), part);
  // Two alike still have their own.
  const all = Object.entries(before);
  assert.equal(all.length, 3);
  assert.equal(new Set(all.flatMap(([, parts]) => parts)).size, 5);
  assert.equal(of([{ state: 'live', title: 'x', topic: 'PAINT ' }])[0].key, of(rows)[0].key);
});

test('a topic whose one part repeats its name is said once', () => {
  assert.equal(of([{ state: 'live', title: 'Rope', topic: 'rope' }])[0].alone, true);
  assert.equal(of([{ state: 'live', title: 'Splice it', topic: 'Rope' }])[0].alone, false);
});

test('a topic has one state: for the owner, else moving, else waiting, else live', () => {
  const state = (...states) => of(states.map((s, i) => ({ state: s, title: `${i}`, topic: 'T' })))[0].state;
  assert.equal(state('live', 'waiting', 'moving', 'you'), 'you');
  assert.equal(state('live', 'waiting', 'moving'), 'moving');
  assert.equal(state('live', 'waiting'), 'waiting');
  assert.equal(state('live'), 'live');
});

test('what is for the owner is kept apart from the rest, each by its deadline, the rest then by state', () => {
  const [t] = of([
    { state: 'live', title: 'a', topic: 'T' },
    { state: 'waiting', title: 'b', topic: 'T' },
    { state: 'you', title: 'c', topic: 'T' },
    { state: 'moving', title: 'd', topic: 'T' },
    { state: 'waiting', title: 'e', topic: 'T', due: '2026-12-20' },
    { state: 'you', title: 'f', topic: 'T', due: '2026-12-21' },
  ]);
  assert.deepEqual(titles(t.yours), ['f', 'c']);
  assert.deepEqual(titles(t.rest), ['e', 'd', 'b', 'a']);
});

test('a topic goes under the product its parts for the owner name, else the first named', () => {
  const product = (...rows) => of(rows.map((r) => ({ title: 't', topic: 'T', ...r })))[0].product;
  assert.equal(product({ state: 'live', product: 'Boat' }, { state: 'you', product: 'Harbour' }), 'Harbour');
  assert.equal(product({ state: 'live', product: 'Boat' }, { state: 'you' }), 'Boat');
  assert.equal(product({ state: 'live' }, { state: 'moving', product: 'Crew' }, { state: 'live', product: 'Boat' }), 'Crew');
  assert.equal(product({ state: 'live' }), undefined);
});

const rows = [
  { state: 'moving', title: 'a', product: 'Boat', session: 'hull' },
  { state: 'live', title: 'b', product: 'Crew' },
  { state: 'you', title: 'c', product: 'Boat', due: '2026-12-20' },
  { state: 'waiting', title: 'd', due: '2026-12-15' },
  { state: 'you', title: 'e', product: 'Harbour' },
  { state: 'you', title: 'f', product: 'harbour', due: '2026-12-16T12:00' },
  { state: 'waiting', title: 'g', product: 'Boat' },
];

test('under products, those asking the owner lead by their soonest deadline, then the file\'s order, Other last', () => {
  const groups = arrange(of(rows), 'product');
  assert.deepEqual(names(groups), ['Harbour', 'Boat', 'Crew', 'Other']);
  assert.deepEqual(groups.map((g) => names(g.topics)), [['f', 'e'], ['c', 'a', 'g'], ['b'], ['d']]);
});

test('alone, topics go by their soonest deadline, those for the owner first', () => {
  const groups = arrange(of(rows), 'deadline');
  assert.equal(groups.length, 1);
  assert.deepEqual(names(groups[0].topics), ['f', 'c', 'e', 'd', 'a', 'g', 'b']);
});

test('the deadline of what is done, or of others, does not move a topic for the owner', () => {
  const all = of([
    { state: 'you', title: 'a', topic: 'A' },
    { state: 'live', title: 'b', topic: 'A', due: '2026-12-01' },
    { state: 'waiting', title: 'c', topic: 'A', due: '2026-12-16' },
    { state: 'you', title: 'd', topic: 'D', due: '2026-12-18' },
  ]);
  assert.deepEqual(names(arrange(all, 'deadline')[0].topics), ['D', 'A']);
});

test('where a part lives: what it says, else its link, else its session', () => {
  const at = (r) => source({ title: 't', state: 'you', ...r });
  assert.deepEqual(at({ from: 'slack', link: 'https://github.com/a/b/pull/1', session: 's' }), { kind: 'slack', name: 'Slack' });
  assert.deepEqual(at({ from: 'mail' }), { kind: 'mail', name: 'Mail' });
  assert.deepEqual(at({ from: 'Gmail' }), { kind: 'mail', name: 'Mail' });
  assert.deepEqual(at({ from: 'the harbour office', link: 'https://github.com/a' }), { kind: 'other', name: 'the harbour office' });
  assert.equal(at({ link: 'https://github.com/a/b/pull/1', session: 's' }).kind, 'github');
  assert.equal(at({ link: 'https://team.slack.com/archives/C1/p2' }).kind, 'slack');
  assert.equal(at({ link: 'https://team.enterprise.slack.com/archives/C1/p2' }).kind, 'slack');
  assert.equal(at({ link: 'https://mail.google.com/mail/u/0/#inbox/1' }).kind, 'mail');
  assert.equal(at({ link: 'https://jira.example.com/browse/BOAT-1' }).kind, 'jira');
  assert.deepEqual(at({ link: 'https://jira.example.com/wiki/spaces/X' }), { kind: 'link', name: 'jira.example.com' });
  assert.deepEqual(at({ link: 'https://notgithub.com/x' }), { kind: 'link', name: 'notgithub.com' });
  assert.deepEqual(at({ link: '~/notes.md', session: 'hull' }), { kind: 'session', name: 'hull' });
  assert.equal(at({}), null);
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

test('went live today is said of the day the file was written', () => {
  assert.equal(liveLabel(now, now), 'went live today');
  assert.equal(liveLabel(now - 86400000, now), 'went live Mon 14 Dec');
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

const card = (name, more = {}) => ({ id: name, name, kind: 'claude', state: 'idle', ...more });

test('a moving topic is stopped only when nothing that moves it runs', () => {
  const cards = [card('rig'), card('hull', { state: 'gone' })];
  const still = (...sessions) => of(sessions.map((session, i) => ({ state: 'moving', title: `${i}`, topic: 'T', ...(session && { session }) })), cards)[0].still;
  assert.equal(still('hull', 'mast'), true);
  assert.equal(still('hull', 'rig'), false);
  assert.equal(still('hull', null), false, 'a part with no session may be moving');
  const mixed = (state) => of([{ state: 'moving', title: 'a', topic: 'T', session: 'hull' }, { state, title: 'b', topic: 'T', session: 'rig' }], cards)[0].still;
  assert.equal(mixed('live'), true, 'the session of a part that is done moves nothing');
  assert.equal(mixed('you'), false, 'only a moving topic stops');
  assert.equal(of([{ state: 'moving', title: 'a', session: 'hull' }], [])[0].still, false, 'unknown before the cards are read');
});

test('a stopped part leads those that move, so the short line never hides it behind them', () => {
  const [t] = of(['rig', 'rig', 'hull'].map((session, i) => ({ state: 'moving', title: `${i}`, topic: 'T', session })), [card('rig')]);
  assert.deepEqual(titles(t.rest), ['2', '0', '1']);
});

test('a stopped part leads the rest whatever else has a deadline, which stays the topic\'s', () => {
  const [t] = of(
    [
      { state: 'waiting', title: 'a', topic: 'T', due: '2026-12-16' },
      { state: 'moving', title: 'b', topic: 'T', session: 'hull' },
      { state: 'live', title: 'c', topic: 'T', due: '2026-12-01' },
    ],
    [card('rig')],
  );
  assert.deepEqual(titles(t.rest), ['b', 'a', 'c']);
  assert.equal(t.due.at, new Date(2026, 11, 16, 23, 59, 59).getTime());
});

test('the stopped are counted apart, in a topic for the owner too', () => {
  const cards = [card('rig')];
  const all = of(
    [
      { state: 'you', title: 'a', topic: 'A' },
      { state: 'moving', title: 'b', topic: 'A', session: 'hull' },
      { state: 'moving', title: 'c', topic: 'C', session: 'hull' },
      { state: 'moving', title: 'd', topic: 'C', session: 'rig' },
      { state: 'moving', title: 'e', topic: 'E', session: 'hull' },
      { state: 'moving', title: 'f', topic: 'E', session: 'mast' },
    ],
    cards,
  );
  assert.deepEqual(counts(all), { you: 1, moving: 1, waiting: 0, live: 0, stopped: 4 });
  assert.equal(stoppedWords(1), '1 part stopped');
  assert.equal(stoppedWords(4), '4 parts stopped');
});

test('a session that asks marks each topic it has a part in, once', () => {
  const all = of(
    [
      { state: 'moving', title: 'a', topic: 'A', session: 'rig' },
      { state: 'waiting', title: 'b', topic: 'A', session: 'rig' },
      { state: 'live', title: 'c', session: 'hull' },
    ],
    [card('rig', { needsYou: true }), card('hull')],
  );
  assert.deepEqual(all.map((t) => t.asking), [['rig'], []]);
});

test('the states are counted by part, a stopped one not among the moving', () => {
  const cards = [card('rig')];
  assert.deepEqual(counts(of(rows, cards)), { you: 3, moving: 0, waiting: 2, live: 1, stopped: 1 });
  assert.equal(counts(of(rows)).moving, 1);
  assert.deepEqual(counts(of([{ state: 'you', title: 'a', topic: 'T' }, { state: 'live', title: 'b', topic: 't' }, { state: 'you', title: 'c', topic: 'T' }])), { you: 2, moving: 0, waiting: 0, live: 1, stopped: 0 });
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
  one.view.group('deadline');
  one.view.group('nonsense');
  assert.equal(make().by(), 'deadline');
  // A grouping there no longer is.
  fs.writeFileSync(path.join(dir, 'overview-view.json'), '{"by":"kind"}');
  assert.equal(make().by(), 'product');
  fs.rmSync(dir, { recursive: true });
});
