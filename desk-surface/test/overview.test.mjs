import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse, topics, arrange, counts, freshness, dueWords, runs, liveLabel, href, source, OLD_MS, agoWords, cantUse, isStill, question, without, headline, blocksTag, blocksWords } from '../lib/overview.mjs';
import { feed, reader } from '../lib/overview-file.mjs';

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
  assert.deepEqual(arrange(topics(r.rows, [])).map((g) => g.name), ['Other']);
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
  assert.equal(arrange(of([{ state: 'live', title: 'a', product: 'Big  boat' }, { state: 'live', title: 'b', product: 'big boat' }])).length, 1);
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
  const groups = arrange(of(rows));
  assert.deepEqual(names(groups), ['Harbour', 'Boat', 'Crew', 'Other']);
  assert.deepEqual(groups.map((g) => names(g.topics)), [['f', 'e'], ['c', 'a', 'g'], ['b'], ['d']]);
});

test('the deadline of what is done, or of others, does not move a topic for the owner', () => {
  const all = of([
    { state: 'you', title: 'a', topic: 'A' },
    { state: 'live', title: 'b', topic: 'A', due: '2026-12-01' },
    { state: 'waiting', title: 'c', topic: 'A', due: '2026-12-16' },
    { state: 'you', title: 'd', topic: 'D', due: '2026-12-18' },
  ]);
  assert.deepEqual(names(arrange(all)[0].topics), ['D', 'A']);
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
  assert.deepEqual(runs('hull', cards), { id: 't1', running: true });
  assert.deepEqual(runs('rig', cards), { id: 't4', running: true });
  assert.deepEqual(runs('keel', cards), { id: null, running: false });
  assert.deepEqual(runs('mast', cards), { id: null, running: false });
  assert.equal(runs('hull', []).running, null);
  // A cloud session has a tab like any other.
  assert.deepEqual(runs('jib', [{ id: 'c1', name: 'jib', kind: 'cloud', state: 'unknown' }]), { id: 'c1', running: true });
});

const card = (name, more = {}) => ({ id: name, name, kind: 'claude', state: 'idle', ...more });

test('a moving part is stopped when its session does not run, known only once the cards are read', () => {
  const cards = [card('rig'), card('hull', { state: 'gone' })];
  const still = (more, list = cards) => isStill({ state: 'moving', ...more }, list);
  assert.equal(still({ session: 'hull' }), true);
  assert.equal(still({ session: 'mast' }), true);
  assert.equal(still({ session: 'rig' }), false);
  assert.equal(still({}), false, 'a part with no session may be moving');
  assert.equal(still({ session: 'hull', state: 'you' }), false);
  assert.equal(still({ session: 'hull' }, []), false);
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

test('an age is said to the nearest hour', () => {
  assert.deepEqual([20000, 59 * 60000, 109 * 60000, 72 * 3600000].map(agoWords), ['just now', '59 min ago', '2 h ago', '3 days ago']);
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

test('the topics view is sent what the file holds when that changes, and again to a page that loads anew', () => {
  const { dir, put } = scratch();
  const sent = [];
  const view = feed({ dir, toPage: (channel, m) => sent.push([channel, m.unset ?? titles(m.data.rows)]) });
  view.check();
  view.check();
  put('settings.json', '{"overview": "work.json"}');
  put('work.json', file([{ state: 'you', title: 'one' }]));
  view.check();
  view.check();
  view.loaded();
  assert.deepEqual(sent, [['topics', true], ['topics', ['one']], ['topics', ['one']]]);
  fs.rmSync(dir, { recursive: true });
});

test('a row for the owner is numbered when its title starts with two numbers and a full stop', () => {
  const of = (title, more = {}) => question({ state: 'you', title, ...more });
  assert.deepEqual(of('2-63. Which berth?'), { id: '2-63', number: '63', title: 'Which berth?' });
  assert.deepEqual(of('12-007.  Sails. And ropes'), { id: '12-007', number: '7', title: 'Sails. And ropes' });
  for (const title of ['63. Which berth?', '2-63 Which berth?', '2-63.5 metres of rope', 'Berth 2-63. Which?', '2-63.']) assert.equal(of(title), null, title);
  assert.equal(of('2-63. Which berth?', { state: 'waiting' }), null);
  assert.equal(of('2-63. Which berth?', { message: 'abc' }), null);
});

test('a numbered part keeps its key when it is reworded or moved, and another is named with its topic', () => {
  const key = (row) => topics([{ state: 'you', n: 0, ...row }], [])[0].yours[0].key;
  assert.equal(key({ title: '2-63. Which berth?', topic: 'Berth' }), key({ title: '2-63. Which berth, north or south?' }));
  assert.notEqual(key({ title: '2-63. Which berth?' }), key({ title: '2-64. Which berth?' }));
  // Two alike in other topics are two, so that neither takes the other's place.
  assert.notEqual(key({ title: 'Reply', topic: 'Alpha' }), key({ title: 'Reply', topic: 'Beta' }));
});

test('a topic without what is listed by itself says what is left of it, or nothing', () => {
  const rows = [
    { state: 'you', title: 'Renew', topic: 'Berth', due: '2026-12-18' },
    { state: 'waiting', title: 'Quote', topic: 'Berth', due: '2026-12-22' },
    { state: 'you', title: 'Paint' },
  ];
  const [berth, paint] = topics(parse(JSON.stringify({ rows })).rows, []);
  assert.equal(without(berth, new Set()), berth);
  const left = without(berth, new Set(berth.yours));
  assert.deepEqual([left.state, left.yours, new Date(left.due.at).getDate(), left.key], ['waiting', [], 22, berth.key]);
  assert.equal(without(paint, new Set(paint.yours)), null);
});

test('a row for the owner says what it blocks, and is headed by its few words', () => {
  const { rows, problems } = parse(JSON.stringify({ rows: [{ state: 'you', title: '2-5. Which berth do we take this winter?', short: 'Which berth?', blocks: 'session', session: 'harbour-main' }] }));
  assert.deepEqual(problems, []);
  const [r] = topics(rows, [])[0].yours;
  assert.deepEqual([headline(r), blocksTag(r), blocksWords(r)], ['Which berth?', 'blocks harbour-main', 'Blocks the whole session harbour-main']);
  const of = (blocks, more = {}) => ({ state: 'you', title: 'Sails', blocks, ...more });
  assert.deepEqual(['session', 'work', 'item', 'nothing', 'all', undefined].map((b) => [blocksTag(of(b)), blocksWords(of(b))]), [
    ['blocks a session', 'Blocks a whole session'],
    ['blocks work', 'Blocks a bigger piece of work'],
    ['', 'Blocks only this'],
    ['', 'Blocks nothing'],
    ['', ''],
    ['', ''],
  ]);
  assert.equal(headline(of('work')), 'Sails');
  // Only what waits on the owner.
  const moving = of('session', { state: 'moving', short: 'Sail' });
  assert.deepEqual([headline(moving), blocksTag(moving), blocksWords(moving)], ['Sails', '', '']);
});
