// The window itself, offscreen (--shot), over a stand-in server with invented
// sessions: what only the page and the main process together decide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { COMPAT } from '../lib/compat.mjs';
import { lines, send } from '../lib/ndjson.mjs';
import { store } from '../lib/messages-file.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = (() => {
  try {
    return createRequire(import.meta.url)('electron');
  } catch {
    return null;
  }
})();
const skip = !electron && 'electron is not installed';

// The terminals' text at 13 px on either system, which the sizes here are for.
const linux = process.platform === 'linux';
const POINTS = linux ? 9.75 : 13;

const IDS = ['s1', 's2', 's3', 's4', 's5', 's6'];
const READING_MS = 1600;
const ROWS = [{ state: 'moving', title: 'Splice the halyard', topic: 'Sails' }];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The desk as `saved` in the window, run by `entry` with `args`. The ids in
// `asking` have a question; `resizes` has each size a terminal was sent.
// `feed.readings` are the tile area's (server.mjs, readTiles), `feed.at` the one
// the server gives now. `messages`: those waiting when it opens; `edits` has the
// message editors asked for. `names`: sessions' names by id, else the id, read
// with each poll.
async function opened(t, saved, entry, args, feed = { readings: [null], at: 0 }, rows = ROWS, messages = [], names = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-page-'));
  for (const m of messages) store(dir).put(m, {});
  const edits = [];
  const sizes = new Map(IDS.map((id) => [id, '120x40']));
  const resizes = [];
  const asking = new Set();
  const typed = [];
  const refuses = { why: null };
  // The cloud sessions' rows as the server gives them with a poll.
  const cloud = { value: null };
  const card = (id) => {
    const [cols, rows] = sizes.get(id).split('x').map(Number);
    const asks = asking.has(id);
    return { id, kind: 'claude', name: names[id] ?? id, pid: 1, state: asks ? 'choice' : 'idle', back: null, needsYou: asks, now: asks ? 'asks: which?' : '', detail: [], last: 'done', tail: [], since: 0, bells: 0, cols, rows };
  };
  const clients = new Set();
  const server = net.createServer((s) => {
    clients.add(s);
    s.on('error', () => {});
    lines(s, (m) => {
      const reply = (x = {}) => send(s, { re: m.seq, ok: true, ...x });
      if (m.op === 'ping') return reply({ root: '/nowhere', compat: COMPAT, code: {} });
      if (m.op === 'cards') return reply({ cards: IDS.map(card), tiles: feed.readings[feed.at] && m.tilesSeen !== feed.at + 1 ? { version: feed.at + 1, ...feed.readings[feed.at] } : null, asks: [], account: null, gone: null, cloud: cloud.value });
      if (m.op === 'watch') send(s, { ev: 'ring', id: m.id, cols: 120, rows: 40, data: m.id });
      if (m.op === 'message-edit') {
        edits.push(m);
        return reply({ result: { pty: `message-${m.id}` } });
      }
      if (m.op === 'message-ready') return setTimeout(() => reply({ result: { ready: true, gone: false } }), 300);
      if (m.op === 'message-done') return reply({ result: {} });
      if (m.op === 'resize' && IDS.includes(m.id)) {
        const size = `${m.cols}x${m.rows}`;
        if (sizes.get(m.id) === size) return reply({ same: true });
        sizes.set(m.id, size);
        resizes.push({ at: Date.now(), id: m.id, size });
        // The redraw a program makes at its new size.
        send(s, { ev: 'data', id: m.id, data: '.' });
      }
      // What a terminal is typed, and a comment put in one, in the order they
      // come.
      if (m.op === 'keys' && !/^\x1b\[[IO]$/.test(m.data)) typed.push(`${m.id} ${m.data}`);
      if (m.op === 'comment') {
        if (refuses.why) return setTimeout(() => reply({ result: { refused: refuses.why } }), 200);
        return setTimeout(() => (typed.push(`${m.id} [${m.text}]`), reply({ result: { ok: true } })), 200);
      }
      reply();
    });
  });
  await new Promise((r) => server.listen(path.join(dir, 'server.sock'), r));
  fs.writeFileSync(path.join(dir, 'desk.json'), JSON.stringify({ v: 4, slots: IDS, stage: 's1', open: [], strip: false, ...saved }));
  const work = { written: new Date().toISOString(), rows };
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ overview: 'work.json', fontSize: POINTS }));
  fs.writeFileSync(path.join(dir, 'work.json'), JSON.stringify(work));
  const child = spawn(electron, [entry, '--dir', dir, '--shot', path.join(dir, 'page.png'), '--size', '1512x949', ...args], { cwd: ROOT, stdio: 'ignore' });
  const closed = new Promise((r) => child.on('close', r));
  t.after(async () => {
    child.kill('SIGKILL');
    await closed;
    server.close();
    for (const s of clients) s.destroy();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { dir, resizes, asking, typed, refuses, edits, names, cloud };
}

// The desk as `saved`, with one press once every terminal has its size. Gives
// each one's size before the press (`before`), and those resized after it, by
// id, each with every size it was sent (`resized`). `readings`: the tile
// area's, the first from the start and the rest one by one after the press;
// `perReading`: the "id size" resized after each of those.
async function pressed(t, saved, press, readings = [null], size, messages = []) {
  const feed = { readings, at: 0 };
  const after = String(1500 + READING_MS * (readings.length - 1));
  const { dir, resizes, edits } = await opened(t, saved, 'app/main.mjs', ['--wait', '2500', '--after', after, '--press', press, ...(size ? ['--size', size] : [])], feed, ROWS, messages);
  const keyAt = () => {
    const log = fs.existsSync(path.join(dir, 'events.log')) ? fs.readFileSync(path.join(dir, 'events.log'), 'utf8') : '';
    const key = log.split('\n').find((l) => l.includes('"event":"key"'));
    return key ? Date.parse(JSON.parse(key).t) : null;
  };
  const until = Date.now() + 40000;
  while (keyAt() == null) {
    if (Date.now() > until) throw new Error('the window took no press in 40 s');
    await sleep(100);
  }
  await sleep(1200);
  const at = keyAt();
  const perReading = [];
  while (feed.at < readings.length - 1) {
    const from = resizes.length;
    feed.at++;
    await sleep(READING_MS);
    perReading.push(resizes.slice(from).map((r) => `${r.id} ${r.size}`));
  }
  const before = {};
  const resized = {};
  for (const r of resizes) {
    if (r.at < at) before[r.id] = r.size;
    else (resized[r.id] ??= []).push(r.size);
  }
  return { before, resized, perReading, edits };
}

// Drives a window run by test/fixtures/drive.mjs: `drive` sends it one thing and
// gives its answer, `until` waits for a page expression to hold.
function driver(dir) {
  const ask = (sock, m) =>
    new Promise((done) => {
      const s = net.connect(path.join(dir, sock));
      s.on('error', () => done(null));
      lines(s, (r) => (s.end(), done(r)));
      send(s, m);
    });
  const drive = async (m) => (await ask('drive.sock', m))?.value;
  const until = async (js, what) => {
    const end = Date.now() + 20000;
    for (;;) {
      const value = await drive({ js });
      if (value) return value;
      assert.ok(Date.now() < end, what);
      await sleep(100);
    }
  };
  return { drive, until, caps: (m) => ask('window.sock', m) };
}

// The tile area's readings, with a dashboard in it.
const HOUR = 3600000;
const last = Math.floor(Date.now() / HOUR) * HOUR - HOUR;
const reading = ({ count = 3, status = 'ok', open = 0, usage = true, ...more } = {}) => {
  const hours = Array.from({ length: 24 }, (_, i) => ({ hour: last - (23 - i) * HOUR, count, earlier: 2 }));
  const newest = Array.from({ length: Math.min(3, open) }, () => ({ at: last, title: 'A pump stopped, and the one beside it is slow to start again', status: 'open', endUsersAffected: true, impact: null, url: null }));
  const series = ['crossings', 'berths'].map((name) => ({ name, hours, last: hours.at(-1), total: 24 * count, unknown: 0, old: false, earlier: { label: 'last week', total: 48, change: count / 2 - 1 } }));
  return {
    source: '/opt/harbour', error: null, keys: null, seats: [`w1 3h:${count}%`],
    data: {
      health: { title: 'harbour', status, summary: 'Pumps', at: last, old: false, url: null, parts: [{ name: 'pumps', status, level: status, at: last, old: false }] },
      alerts: { title: 'alerts', open, openLabel: 'open', oldest: '2 h', advisories: 0, newest, known: true, url: null },
      ...(usage ? { usage: { title: 'usage', url: null, series } } : {}),
    },
    ...more,
  };
};
const READING = reading();

// Ctrl + place 2 (lib/keys.mjs, PLACES).
const PLACE_2 = 'Ctrl+Digit8';

test('cards view: staging an open card resizes it and the card sharing its column, once each', { skip }, async (t) => {
  const { before, resized } = await pressed(t, { view: 'cards', open: ['s2', 's3'] }, PLACE_2);
  assert.deepEqual(Object.keys(resized).sort(), ['s2', 's3']);
  assert.deepEqual(resized.s2, [before.s1], 'it takes the stage\'s size');
  assert.equal(resized.s3.length, 1);
});

test('topics view: staging the card beside the stage resizes the two that trade places, once each', { skip }, async (t) => {
  const { before, resized } = await pressed(t, { view: 'topics', second: 's2' }, PLACE_2);
  assert.deepEqual(Object.keys(before).sort(), ['s1', 's2'], 'those not shown keep their size');
  assert.deepEqual(resized, { s2: [before.s1], s1: [before.s2] });
});

for (const size of ['1512x949', '2278x1400']) {
  test(`Cmd + o resizes no terminal, at ${size}`, { skip }, async (t) => {
    for (const view of ['topics', 'cards']) {
      const { before, resized } = await pressed(t, { view, split: -2 }, 'Cmd+KeyO', [READING], size);
      assert.deepEqual([Object.keys(before), resized], [['s1'], {}], `from the ${view} view`);
    }
  });
}

test('a warning that comes in the cards view, or no tiles at all, leaves nothing for Cmd + o to resize', { skip }, async (t) => {
  const feed = { readings: [reading(), reading({ keys: 'The Caps keys do nothing' })], at: 0 };
  const run = await opened(t, { view: 'cards' }, 'test/fixtures/drive.mjs', ['--wait', '60000'], feed);
  const { drive, until } = driver(run.dir);
  await until(`!!grid && !!document.querySelector('.chart')`, 'no tiles');
  await sleep(1000);
  feed.at = 1;
  await until(`!!document.querySelector('.warnings')`, 'no warning');
  await sleep(500);
  const from = run.resizes.length;
  for (const view of ['topics', 'cards']) {
    await drive({ keys: ['Cmd+o'] });
    await until(`d.view === '${view}'`, 'no change of view');
    await sleep(500);
  }
  assert.deepEqual(run.resizes.slice(from), []);
  const low = await pressed(t, { view: 'topics' }, 'Cmd+KeyO', [READING], '1512x580');
  assert.deepEqual(low.resized, {});
  assert.deepEqual((await pressed(t, { view: 'topics' }, 'Cmd+KeyO')).resized, {}, 'with no source');
});

test('topics view: with the pointer over the panel, an open topic closes again, and a question asked again is not left faded', { skip }, async (t) => {
  const { dir, asking } = await opened(t, { view: 'topics' }, 'test/fixtures/drive.mjs', ['--wait', '60000']);
  const { drive, until } = driver(dir);
  const middle = (sel) => until(`(() => { const r = document.querySelector('${sel}')?.getBoundingClientRect(); return r?.width && [Math.round(r.x + 10), Math.round(r.y + r.height / 2)]; })()`, `no ${sel}`);
  const shows = (sel) => until(`!!document.querySelector('${sel}')`, `no ${sel}`);
  const gone = (sel) => until(`!document.querySelector('${sel}')`, `${sel} stays`);
  const stage = [300, 300];

  await drive({ click: await middle('#topics .qt') });
  await shows('#topics .qtopic.here');
  await drive({ click: await middle('#topics .qt') });
  await gone('#topics .qtopic.here');

  await drive({ move: stage });
  asking.add('s2');
  const bar = await middle('#topics-asks .ask-bar');
  await drive({ move: bar });
  asking.delete('s2');
  await shows('#topics-asks .ask-bar.done');
  asking.add('s2');
  await gone('#topics-asks .ask-bar.done');
});

test('topics view: only a warning, or a source set or taken away, resizes the stage, and once', { skip }, async (t) => {
  const warned = { keys: 'The Caps keys do nothing' };
  const { before, perReading } = await pressed(t, { view: 'topics' }, 'Cmd+KeyM', [
    reading(),
    reading({ count: 1234567, status: 'down', open: 5 }),
    reading({ count: 0, usage: false }),
    reading({ data: null, error: 'gone' }),
    reading({ ...warned, count: 8, status: 'degraded' }),
    reading(),
    { source: null, data: null, error: null, keys: null, seats: [] },
  ]);
  const [figures, noUsage, warning, otherWarning, warningGone, noSource] = perReading;
  assert.deepEqual([figures, noUsage], [[], []]);
  assert.equal(warning.length, 1);
  assert.deepEqual(otherWarning, []);
  assert.deepEqual(warningGone, [`s1 ${before.s1}`]);
  assert.equal(noSource.length, 1);
});

const TOPICS = [
  { state: 'you', title: 'Order the rope', topic: 'Berth', session: 's3', link: 'https://example.com/1' },
  { state: 'you', title: 'Pick a colour', topic: 'Trim' },
  { state: 'moving', title: 'Splice the halyard', topic: 'Sails', session: 's4' },
  { state: 'waiting', title: 'Quote', topic: 'Sails', waitsFor: 'the sailmaker', link: 'BOAT-12' },
  { state: 'moving', title: 'Tide tables', topic: 'Tides' },
];
async function listOf(t, { size = '1512x949', saved = {}, messages = [], names } = {}) {
  const run = await opened(t, { view: 'topics', ...saved }, 'test/fixtures/drive.mjs', ['--wait', '120000', '--size', size], undefined, TOPICS, messages, names);
  const { drive, until, caps } = driver(run.dir);
  const words = (sel) => `document.querySelector('${sel}')?.innerText.replace(/\\s+/g, ' ').trim()`;
  const list = {
    ...run, drive, until, caps,
    keys: (...keys) => drive({ keys }),
    // A sentence as a hand types it, and what comes after it.
    types: (text, every) => drive({ keys: [...text].map((c) => ({ ' ': 'Space', '\n': 'Enter' })[c] ?? c), every }),
    file: (rows) => fs.writeFileSync(path.join(run.dir, 'work.json'), JSON.stringify({ written: new Date().toISOString(), rows })),
    note: () => drive({ js: `document.getElementById('topics-note')?.innerText ?? ''` }),
    log: () => fs.readFileSync(path.join(run.dir, 'events.log'), 'utf8'),
    // Down to the row that starts with `text`.
    to: async (text) => {
      await caps(EAST);
      await until(`d.list && document.querySelector('#topics .marked')`, 'no row is marked');
      const passed = [];
      for (let i = 0; i < 12; i++) {
        const at = await drive({ js: words('#topics .marked') });
        if (at.startsWith(text)) return;
        passed.push(at);
        await drive({ keys: ['j'] });
        await until(`${words('#topics .marked')} !== ${JSON.stringify(at)}`, `the mark stays on ${at}`);
      }
      assert.fail(`the mark is not on ${text}, but passed ${passed.join(' | ')}`);
    },
    reads: () => until(`openMessage.typing() && !d.list && document.activeElement.closest('#message')`, 'the typing is not in the message'),
    at: (text) => until(`${words('#topics .marked')}?.startsWith(${JSON.stringify(text)})`, `the mark is not on ${text}`),
    left: () => until(`!d.list && document.activeElement === terms.get(d.typing ?? d.stage)?.term.textarea`, 'the typing is not back'),
    hint: () => drive({ js: `[...document.querySelectorAll('#topics-keys > .key')].filter((x) => x.offsetWidth).map((x) => x.innerText).join(' · ')` }),
    // What reached the terminals since the last look.
    typed: async (n) => {
      for (const end = Date.now() + 5000; run.typed.length < n && Date.now() < end; ) await sleep(30);
      await sleep(150);
      return run.typed.splice(0).map((x) => x);
    },
  };
  await until(`!!document.querySelector('#topics .qt') && cards.size === 6 && !!grid`, 'no topics');
  await sleep(1000);
  return list;
}
const EAST = { key: 'go', dir: 'east' };
const WEST = { key: 'go', dir: 'west' };

test('the topics\' list: Caps + s marks a row, and the keys go through all it shows and act there', { skip }, async (t) => {
  const l = await listOf(t);
  l.asking.add('s2');
  await l.until(`!!document.querySelector('#topics-asks .ask-bar')`, 'no question');
  assert.deepEqual(await l.caps(EAST), { ok: true, done: true });
  await l.at('2 s2');
  assert.equal(await l.hint(), 'Return go to s2 · c comment to s1 · Esc back');
  await l.keys('j');
  await l.at('Berth');
  assert.equal(await l.hint(), 'Return open · g session · c comment to s1 · Esc back');
  await l.keys('Down');
  await l.at('Order the rope');
  assert.equal(await l.hint(), 'Return open · g session · c comment to s1 · Esc back');
  await l.caps({ key: 'go', dir: 'south' });
  await l.caps({ key: 'go', dir: 'south' });
  await l.at('Pick a colour');
  assert.equal(await l.hint(), 'Return open · c comment to s1 · Esc back');
  await l.keys('j');
  await l.at('Sails');
  await l.keys('Enter');
  await l.until(`!!document.querySelector('.qtopic.here')`, 'not opened');
  assert.match(await l.hint(), /^Return close/);
  // Its parts, then the name after it.
  await l.keys('j');
  await l.at('Splice');
  await l.keys('j');
  await l.at('Quote');
  await l.keys('j', 'j', 'j');
  await l.at('Tides');
  // The focus is the row's, and one row takes a Tab.
  assert.equal(await l.drive({ js: `document.activeElement === document.querySelector('.qt.marked') && [...document.querySelectorAll('#topics [tabindex="0"]')].length` }), 1);
  // Nothing of all this, nor a letter with no meaning, reached a terminal.
  await l.keys('x', 'Space', '7', 'Backspace');
  assert.deepEqual(await l.typed(0), []);
  await sleep(900);
  // To the ends, and half of what is shown at a time.
  await l.keys('g', 'g');
  await l.at('2 s2');
  await l.keys('Shift+G');
  await l.at('Tides');
  await l.keys('Ctrl+u');
  await l.at('2 s2');
  await l.keys('Ctrl+d');
  await l.at('Tides');
  // The next window, as from the edge.
  assert.deepEqual(await l.caps(EAST), { ok: true, edge: true });
  // Back where it was left.
  await l.keys('Escape', 'Escape');
  await l.left();
  await l.caps(EAST);
  await l.at('Tides');
  // Its session is off the desk: said.
  await l.keys('g');
  await l.until(`/no session in the desk/.test(document.getElementById('topics-note').innerText)`, 'not said');
  assert.equal(await l.drive({ js: `document.getElementById('line-note').innerText` }), '', 'said once');
});

test('the topics\' list: whatever leaves it, what is typed at once goes where the typing went', { skip }, async (t) => {
  const l = await listOf(t);
  const enter = async () => (await l.caps(EAST), await l.until(`d.list && document.activeElement.closest('#topics')`, 'not in the list'));
  await enter();
  await l.keys('Escape', 'a', 'b', 'c');
  assert.deepEqual(await l.typed(3), ['s1 a', 's1 b', 's1 c']);
  await enter();
  await l.caps(WEST);
  await l.keys('j', 'k');
  assert.deepEqual(await l.typed(2), ['s1 j', 's1 k']);
  await enter();
  await l.keys('Tab', 'g');
  assert.deepEqual(await l.typed(1), ['s1 g']);
  // To another terminal: its place's key, and the list's own.
  await enter();
  await l.keys('Ctrl+8', 'a', 'b');
  assert.deepEqual(await l.typed(2), ['s2 a', 's2 b']);
  await enter();
  await l.keys('g');
  await l.until(`d.stage === 's3'`, 'did not go');
  // A slow word that g began ends nowhere; once the hand has been still, typing lands.
  await l.keys('o', 'd', 'Enter');
  await l.until(`/right after g/.test(document.body.innerText)`, 'not said');
  await new Promise((r) => setTimeout(r, 800));
  await l.keys('j', 'c', 'x');
  assert.deepEqual(await l.typed(3), ['s3 j', 's3 c', 's3 x']);
  await l.left();
  await enter();
  await l.keys('Cmd+o', 'a');
  assert.deepEqual(await l.typed(1), ['s3 a']);
});

test('the topics\' list: a comment goes in the prompt box on the stage, and what is typed after it follows', { skip }, async (t) => {
  const l = await listOf(t);
  await l.caps(EAST);
  await l.at('Berth');
  await l.keys('j', 'c', 'h', 'i');
  assert.deepEqual(await l.typed(3), ['s1 [About "Order the rope" (part of "Berth" in my desk\'s topics list; waits for me; session s3; https://example.com/1): ]', 's1 h', 's1 i']);
  await l.left();
  // Refused by the server: the list has the typing again, and what was typed
  // reaches nothing.
  l.refuses.why = 'it asks something first';
  await l.caps(EAST);
  await l.at('Order the rope');
  await l.keys('c', '1');
  await l.until(`d.list && /no comment put in: it asks something first/.test(d.said)`, 'not said');
  assert.deepEqual(await l.typed(0), []);
  // One the window can tell itself.
  l.asking.add('s1');
  await l.until(`cards.get('s1').needsYou`, 'does not ask');
  await sleep(800);
  await l.keys('k', 'j');
  await l.at('Order the rope');
  assert.equal(await l.hint(), 'Return open · g session · Esc back');
  await sleep(800);
  await l.keys('c', '1');
  await l.until(`/s1 asks you something/.test(d.said)`, 'not said');
  assert.deepEqual(await l.typed(0), []);
});

test('the topics\' list: the mark stays with its row through a new file, and goes to the nearest when that is gone', { skip }, async (t) => {
  const l = await listOf(t);
  const { file } = l;
  await l.caps(EAST);
  await l.keys('j', 'j', 'j');
  await l.at('Pick a colour');
  const top = `document.querySelector('#topics .marked').getBoundingClientRect().top`;
  const before = await l.drive({ js: top });
  file([{ state: 'you', title: 'Sign it', topic: 'Lease', due: '2099-01-01' }, ...TOPICS]);
  await sleep(2500);
  assert.equal(await l.drive({ js: top }), before, 'nothing moves under it');
  await l.keys('Escape');
  await l.until(`document.querySelector('#topics .name').innerText === 'Lease'`, 'not drawn once left');
  await l.caps(EAST);
  await l.at('Pick a colour');
  await l.keys('Escape');
  file(TOPICS.filter((r) => r.topic !== 'Trim'));
  await l.until(`!document.querySelector('#topics').innerText.includes('Trim')`, 'still drawn');
  await l.caps(EAST);
  await l.at('Sails');
});

test('the topics\' list: a numbered question opens in place, its link a line the keys reach, and stays open through a new file', { skip }, async (t) => {
  const l = await listOf(t);
  const asked = (advice) => [{ state: 'you', title: '2-63. Which berth?', session: 's3', link: 'https://example.com/2', advice, ifNothing: 'the berth goes' }, ...TOPICS];
  const shown = () => l.drive({ js: `[document.querySelector('.top .inplace .no')?.innerText, document.querySelector('.top .inplace .body')?.innerText.replace(/\\s+/g, ' '), !!document.querySelector('.inplace.here'), !!document.querySelector('.top .inplace > .at[data-link]')]` });
  l.file(asked('Yes, the north one.'));
  await l.until(`!!document.querySelector('.top .inplace')`, 'no question row');
  assert.deepEqual(await shown(), ['63', '63. Which berth? Advice: yes, the north one', false, true]);
  await l.caps(EAST);
  await l.at('63 63. Which berth?');
  assert.equal(await l.hint(), 'Return open · g session · c comment to s1 · Esc back');
  await l.keys('Enter');
  await l.until(`!!document.querySelector('.inplace.here')`, 'not opened');
  assert.deepEqual(await shown(), ['63', '63. Which berth? Advice: Yes, the north one. If you do nothing: the berth goes Open on example.com ↗', true, false]);
  assert.match(await l.hint(), /^Return close/);
  await l.keys('j');
  await l.at('Open on example.com');
  assert.equal(await l.hint(), 'Return open link · g session · c comment to s1 · Esc close · Caps + h stage');
  // A new file: it stays open, shows the new words, and the mark stays.
  await l.caps(WEST);
  l.file(asked('No, the south one.'));
  await l.until(`document.querySelector('.top .inplace .body').innerText.includes('south')`, 'not drawn');
  assert.equal((await shown())[2], true);
  await l.caps(EAST);
  await l.at('Open on example.com');
  await l.keys('c');
  assert.deepEqual(await l.typed(1), ['s1 [About "2-63. Which berth?" (in my desk\'s topics list; waits for me; session s3; https://example.com/2): ]']);
  await l.caps(EAST);
  await l.keys('k');
  await l.at('63 63. Which berth?');
  await l.keys('Enter');
  await l.until(`!document.querySelector('.inplace.here')`, 'not closed');
  // Gone from the file, its mark goes to the nearest row.
  await l.keys('Escape');
  l.file(TOPICS);
  await l.until(`!document.querySelector('.top .inplace')`, 'still drawn');
  await l.caps(EAST);
  await l.at('Berth');
});

test('the topics\' list: a row says what it blocks at the end of its few words, and whole once open', { skip }, async (t) => {
  const l = await listOf(t);
  const long = 'harbour-winter-berth-planning';
  const title = '2-63. Which berth do we take for the winter, the north one or the one by the crane that floods?';
  l.file([{ state: 'you', title, short: 'Which berth for the whole winter?', blocks: 'session', session: long, due: '2020-01-01' }, { state: 'you', title: 'Paint the whole hull and the rail before the frost comes in the yard this year', blocks: 'work', session: 's2', due: '2020-01-02' }, ...TOPICS]);
  await l.until(`!!document.querySelector('.top .inplace')`, 'no question row');
  const rows = () => l.drive({ js: `[...document.querySelectorAll('.headline')].map((h) => { const [t, due, b] = h.children; return [b.innerText, due.scrollWidth <= due.clientWidth && b.scrollWidth <= b.clientWidth, b.getBoundingClientRect().right <= h.getBoundingClientRect().right + 1, h.offsetHeight < 24]; })` });
  assert.deepEqual(await rows(), [[`blocks ${long}`, true, true, true], ['blocks work', true, true, true]]);
  assert.equal(await l.drive({ js: `document.querySelector('.top .inplace .row-title').innerText` }), 'Which berth for the whole winter?');
  await l.caps(EAST);
  await l.at('63 63. Which berth for');
  await l.keys('Enter');
  await l.until(`!!document.querySelector('.inplace.here')`, 'not opened');
  const open = await l.drive({ js: `document.querySelector('.top .inplace .body').innerText.replace(/\\s+/g, ' ')` });
  assert.ok(open.startsWith(title.slice(2)) && open.endsWith(`Blocks the whole session ${long}`), open);
  await l.keys('c');
  assert.match((await l.typed(1))[0], /^s1 \[About "2-63\. Which berth do we take/);
});

test('the topics\' list: a row above the topics with no number opens in place, and a link that is not one is shown and passed over', { skip }, async (t) => {
  const l = await listOf(t);
  l.file([{ state: 'you', title: 'Call the yard about the crane', short: 'Call the yard', advice: 'Ask for Friday', link: 'BOAT-7', due: '2020-01-01' }, ...TOPICS]);
  await l.until(`!!document.querySelector('.top .inplace')`, 'no row');
  const body = () => l.drive({ js: `document.querySelector('.top .inplace .body').innerText.replace(/\\s+/g, ' ')` });
  assert.match(await body(), /^Call the yard was due .* Advice: Ask for Friday$/);
  await l.caps(EAST);
  await l.at('Call the yard');
  await l.keys('Enter');
  await l.until(`!!document.querySelector('.inplace.here')`, 'not opened');
  assert.match(await body(), /^Call the yard about the crane was due .* Advice: Ask for Friday BOAT-7$/);
  assert.equal(await l.drive({ js: `document.querySelectorAll('.top .inplace button').length` }), 1);
  await l.keys('j');
  await l.at('Berth');
});

test('the topics\' list: a row that is all its topic and has few words opens too, and an open topic\'s rows are whole', { skip }, async (t) => {
  const l = await listOf(t);
  l.file([{ state: 'you', title: 'Renew the mooring before the list closes', short: 'Renew' }, { state: 'you', title: 'Sand the rail down to bare wood', short: 'Sand', topic: 'Rail', blocks: 'item' }, { state: 'moving', title: 'Oil', topic: 'Rail' }]);
  await l.until(`!!document.querySelector('.alone .inplace')`, 'no row');
  const words = () => l.drive({ js: `document.querySelector('#topics-scroll').innerText.replace(/\\s+/g, ' ')` });
  assert.ok(!(await words()).includes('before the list closes'));
  await l.caps(EAST);
  await l.at('Renew');
  await l.keys('Enter');
  await l.until(`!!document.querySelector('.inplace.here')`, 'not opened');
  assert.ok((await words()).includes('Renew the mooring before the list closes'));
  await l.keys('j', 'Enter');
  await l.until(`!!document.querySelector('.row.here')`, 'topic not open');
  assert.match(await words(), /Sand the rail down to bare wood Blocks only this/);
});

test('the topics\' list: markup in a row\'s words is shown as written', { skip }, async (t) => {
  const l = await listOf(t);
  const x = '<img src=x onerror="a()">';
  l.file([{ state: 'you', title: `2-1. ${x} title`, short: `${x} short`, advice: `${x} advice`, ifNothing: x, session: x, blocks: 'session' }, ...TOPICS]);
  await l.until(`!!document.querySelector('.top .inplace')`, 'no row');
  const seen = () => l.drive({ js: `[document.querySelectorAll('#topics img').length, document.querySelector('.top .inplace .body').innerText.replace(/\\s+/g, ' ')]` });
  const closed = await seen();
  assert.equal(closed[0], 0);
  assert.ok([`${x} short`, `${x} advice`, `blocks ${x}`].every((s) => closed[1].includes(s)), closed[1]);
  await l.caps(EAST);
  await l.at(`1 1. ${x}`);
  await l.keys('Enter');
  await l.until(`!!document.querySelector('.inplace.here')`, 'not opened');
  const open = await seen();
  assert.equal(open[0], 0);
  assert.ok([`${x} title`, `If you do nothing: ${x}`].every((s) => open[1].includes(s)), open[1]);
});

test('the topics\' list on a big screen: rows above the topics have their advice whole', { skip }, async (t) => {
  const l = await listOf(t, { size: '2278x1400' });
  const advice = 'Ask the yard for a price first, and take the older one if the new costs twice as much, since the rail is small.';
  l.file([{ state: 'you', title: '2-1. Which varnish?', advice, blocks: 'work' }, ...TOPICS]);
  await l.until(`!!document.querySelector('.top .inplace')`, 'no row');
  assert.deepEqual(await l.drive({ js: `[document.querySelector('main').classList.contains('wide'), !!document.querySelector('.top .inplace .said.one'), document.querySelector('.top .inplace .said').innerText, document.querySelector('.top .inplace .headline .blocks').innerText]` }), [true, false, `Advice: ${advice}`, 'blocks work']);
});

test('the topics\' list: the count below is of rows, those above the topics each by itself', { skip }, async (t) => {
  const l = await listOf(t, { size: '1512x580' });
  l.file(Array.from({ length: 30 }, (_, i) => ({ state: 'you', title: `2-${i + 1}. Berth ${i + 1}?` })));
  await l.until(`document.querySelectorAll('.top .inplace').length === 30`, 'not drawn');
  const [said, below] = await l.drive({ js: `(() => { const end = document.getElementById('topics-scroll').getBoundingClientRect().bottom; return [document.getElementById('topics-more').innerText, [...document.querySelectorAll('.top .inplace')].filter((x) => x.getBoundingClientRect().top + 12 > end).length]; })()` });
  assert.ok(below > 5 && below < 30, String(below));
  assert.equal(said, `+${below} more below`);
});

test('the topics\' list: every row for the owner opens where it stands, under a topic and alone, and g still goes to its session', { skip }, async (t) => {
  const l = await listOf(t);
  const long = 'Sand the whole rail down to bare wood on both sides before the frost comes this year, and then oil it twice';
  l.file([
    { state: 'you', title: 'Sand the rail', topic: 'Rail', session: 's3', link: 'https://example.com/r', advice: 'Start at the bow' },
    { state: 'you', title: 'Buy brushes', topic: 'Rail', session: 's3' },
    { state: 'you', title: long, blocks: 'work' },
  ]);
  await l.until(`document.querySelectorAll('.inplace').length === 3`, 'not drawn');
  const body = (i) => l.drive({ js: `document.querySelectorAll('.inplace .body')[${i}].innerText.replace(/\\s+/g, ' ')` });
  const open = () => l.drive({ js: `[...document.querySelectorAll('.inplace.here .row-title')].map((x) => x.innerText)` });
  assert.equal(await body(0), 'Sand the rail Advice: Start at the bow');
  await l.caps(EAST);
  await l.at('Rail');
  await l.keys('j', 'Enter');
  await l.until(`!!document.querySelector('.inplace.here')`, 'a row under a topic does not open');
  assert.deepEqual(await open(), ['Sand the rail']);
  assert.match(await body(0), /Open on example\.com ↗$/);
  assert.equal(await l.drive({ js: 'd.stage' }), 's1');
  await l.keys('g');
  await l.until(`d.stage === 's3'`, 'g did not go');
  // A row of an open topic opens within it.
  await l.caps(EAST);
  await l.keys('g', 'g', 'Enter');
  await l.until(`!!document.querySelector('.row.here') && !document.querySelector('.inplace.here')`, 'topic not open');
  await l.keys('j', 'j', 'Enter');
  await l.until(`!!document.querySelector('.row.here .inplace.here')`, 'not opened within its topic');
  assert.deepEqual(await open(), ['Buy brushes']);
  // A lone row whose title is cut.
  await l.keys('j', 'Enter');
  await l.until(`!!document.querySelector('.alone .inplace.here')`, 'a lone row does not open');
  assert.deepEqual(await open(), [long]);
  assert.equal(await l.drive({ js: `!!document.querySelector('.row.here')` }), false);
});

test('the topics\' list: the marked row stays where it is while the list has the typing, whatever comes in above', { skip }, async (t) => {
  const l = await listOf(t, { size: '1512x580' });
  l.file(QUESTIONS);
  await l.until(`document.querySelectorAll('.inplace').length === 30`, 'not drawn');
  await l.caps(EAST);
  await l.at('1 1. Berth 1?');
  await l.keys('j', 'Enter');
  await l.until(`!!document.querySelector('.inplace.here')`, 'not opened');
  assert.equal(await scrolled(l), 0);
  const at = `document.querySelector('#topics .marked').getBoundingClientRect().top`;
  const before = await l.drive({ js: at });
  l.file([...Array.from({ length: 8 }, (_, i) => ({ state: 'you', title: `Pump ${i + 1}`, due: '2020-01-01' })), ...QUESTIONS]);
  // Longer than the keys hold the list.
  await sleep(11000);
  assert.equal(await l.drive({ js: `document.querySelectorAll('.inplace').length` }), 38);
  assert.equal(await l.drive({ js: at }), before);
  await l.at('2 2. Berth 2?');
});

for (const [then, does, back] of [
  ['it goes back there once left', async () => {}, true],
  ['one the owner scrolled stays', (l) => l.drive({ js: `(document.getElementById('topics-scroll').scrollTop += 120)` }), false],
  ['one whose mark was moved stays', (l) => l.keys('j'), false],
]) {
  test(`the topics' list: rows that come in above the marked row of a list at its top: ${then}`, { skip }, async (t) => {
    const l = await listOf(t, { size: '1512x580' });
    l.file(QUESTIONS);
    await l.until(`document.querySelectorAll('.inplace').length === 30`, 'not drawn');
    await l.caps(EAST);
    await l.at('1 1. Berth 1?');
    await l.keys('j');
    await l.at('2 2. Berth 2?');
    l.file([URGENT[0], { state: 'you', title: 'Stuck', blocks: 'session' }, ...QUESTIONS]);
    // Longer than the keys hold the list.
    await l.until(`document.querySelectorAll('.inplace').length === 32`, 'still held');
    assert.ok((await scrolled(l)) > 12, 'the marked row is not held');
    await does(l);
    const at = await scrolled(l);
    await l.caps(WEST);
    await l.left();
    await sleep(1500);
    assert.equal(await scrolled(l), back ? 0 : at);
  });
}

test('the topics\' list: closing a row that has come to stand above the topics leaves its topic open', { skip }, async (t) => {
  const l = await listOf(t);
  const rows = (more) => [{ state: 'you', title: 'Buy brushes', topic: 'Rail', ...more }, { state: 'you', title: 'Sand it', topic: 'Rail' }];
  l.file(rows());
  await l.until(`document.querySelector('#topics-scroll').innerText.includes('Sand it')`, 'not drawn');
  const press = async (sel) => (await l.drive({ js: `void document.querySelector('${sel}').click()` }), sleep(700));
  await press('.row .name[data-open]');
  await press('.row.here [data-inplace]');
  // Due now, it is lifted out of its topic, still open.
  l.file(rows({ due: '2020-01-01' }));
  await l.until(`!!document.querySelector('.top .inplace.here')`, 'not lifted');
  await press('.top [data-inplace]');
  assert.deepEqual(await l.drive({ js: `[!!document.querySelector('.inplace.here'), !!document.querySelector('.row.here')]` }), [false, true]);
});

test('the topics\' list on a big screen: a lone row\'s words stay where they are when it opens', { skip }, async (t) => {
  const l = await listOf(t, { size: '2278x1400' });
  l.file([{ state: 'you', title: 'Renew the mooring', advice: 'Yes.' }]);
  await l.until(`!!document.querySelector('.alone .inplace')`, 'no row');
  const at = () => l.drive({ js: `(() => { const r = document.querySelector('.alone .row-title').getBoundingClientRect(); return [r.x, r.y]; })()` });
  const closed = await at();
  await l.caps(EAST);
  await l.at('Renew');
  await l.keys('Enter');
  await l.until(`!!document.querySelector('.inplace.here')`, 'not opened');
  assert.deepEqual(await at(), closed);
});

const scrolled = (l) => l.drive({ js: `document.getElementById('topics-scroll').scrollTop` });
const QUESTIONS = Array.from({ length: 30 }, (_, i) => ({ state: 'you', title: `2-${i + 1}. Berth ${i + 1}?`, advice: 'Yes.', link: 'https://example.com/b' }));
const URGENT = [
  { state: 'you', title: 'Pump the bilge', due: '2020-01-01' },
  { state: 'you', title: 'Call the crane', due: '2020-01-02' },
];

test('the topics\' list: a row opened by keys from the top leaves the list there, and what then comes in above is seen', { skip }, async (t) => {
  const l = await listOf(t, { size: '1512x580' });
  l.file(QUESTIONS);
  await l.until(`document.querySelectorAll('.top .inplace').length === 30`, 'not drawn');
  await l.caps(EAST);
  await l.at('1 1. Berth 1?');
  await l.keys('j', 'Enter');
  await l.until(`!!document.querySelector('.inplace.here')`, 'not opened');
  assert.equal(await scrolled(l), 0);
  await l.caps(WEST);
  await l.left();
  l.file([...URGENT, ...QUESTIONS]);
  await l.until(`document.querySelectorAll('.top .inplace').length === 32`, 'not drawn');
  assert.equal(await scrolled(l), 0);
});

test('the topics\' list: a few px from its top it goes there for what comes in above, and further down it keeps what is read', { skip }, async (t) => {
  const l = await listOf(t, { size: '1512x580' });
  l.file(QUESTIONS);
  await l.until(`document.querySelectorAll('.top .inplace').length === 30`, 'not drawn');
  const to = (y) => l.drive({ js: `(document.getElementById('topics-scroll').scrollTop = ${y})` });
  const first = `document.querySelector('#topics .top .inplace .row-title').innerText`;
  await to(6);
  l.file([...URGENT, ...QUESTIONS]);
  await l.until(`${first} === 'Pump the bilge'`, 'not drawn');
  assert.equal(await scrolled(l), 0);
  // What the sessions ask comes in over the list, and moves it down.
  await to(6);
  l.asking.add('s2');
  await l.until(`!!document.querySelector('#topics-asks .ask-bar')`, 'no question');
  assert.equal(await scrolled(l), 0);
  await to(200);
  const top = `[...document.querySelectorAll('#topics .top .inplace')].find((x) => x.innerText.includes('Berth 12?')).getBoundingClientRect().top`;
  const before = await l.drive({ js: top });
  l.file(QUESTIONS);
  await l.until(`${first} === 'Berth 1?'`, 'not drawn');
  assert.equal(await l.drive({ js: top }), before);
});

test('the topics\' list: typing in a terminal ends the pointer\'s hold on it, until the pointer moves there again', { skip }, async (t) => {
  const l = await listOf(t);
  const [a, b, c] = QUESTIONS;
  l.file([a, b, c]);
  await l.until(`document.querySelectorAll('.top .inplace').length === 3`, 'not drawn');
  const over = await l.drive({ js: `(() => { const r = document.querySelector('#topics .top .inplace').getBoundingClientRect(); return [Math.round(r.x + 100), Math.round(r.y + 8)]; })()` });
  const count = () => l.drive({ js: `document.querySelectorAll('.top .inplace').length` });
  await l.drive({ move: over });
  l.file([b, c]);
  await sleep(2000);
  assert.equal(await count(), 3, 'held under the pointer');
  await l.keys('y');
  await l.until(`document.querySelectorAll('.top .inplace').length === 2`, 'still held');
  assert.deepEqual(await l.typed(1), ['s1 y']);
  await l.drive({ move: [over[0] + 5, over[1]] });
  l.file([c]);
  await sleep(2000);
  assert.equal(await count(), 2, 'held again');
});

test('the topics\' list: a row\'s mark opens it, and a number of three digits is clear of its words', { skip }, async (t) => {
  const l = await listOf(t);
  l.file([{ state: 'you', title: '2-163. Which berth?', advice: 'Yes.' }, { state: 'you', title: 'Pump the bilge', due: '2020-01-01' }]);
  await l.until(`document.querySelectorAll('.top .inplace').length === 2`, 'not drawn');
  const gap = await l.drive({ js: `(() => { const no = document.querySelector('#topics .no'); const range = document.createRange(); range.selectNodeContents(no); return document.querySelector('#topics .no + .body .what').getBoundingClientRect().left - range.getBoundingClientRect().right; })()` });
  assert.ok(gap >= 5, `${gap} px`);
  // A short title and its date share a line.
  assert.equal(await l.drive({ js: `(() => { const due = document.querySelector('#topics .top .inplace .due'); return due.previousElementSibling.getBoundingClientRect().top === due.getBoundingClientRect().top; })()` }), true);
  for (const mark of ['.top .inplace > .no', '.top .inplace > i.you']) {
    const at = await l.drive({ js: `(() => { const r = document.querySelector('${mark}').getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + 8)]; })()` });
    for (const open of [true, false]) {
      await l.drive({ click: at });
      await l.until(`!!document.querySelector('${mark} ~ .body [aria-expanded="${open}"]')`, `${mark} does not ${open ? 'open' : 'close'}`);
      await sleep(600);
    }
  }
});

test('the topics\' list: its keys\' line moves no row and fits the narrowest column', { skip }, async (t) => {
  const l = await listOf(t, { size: '740x420', saved: { split: 20 } });
  const rows = `JSON.stringify([...document.querySelectorAll('#topics [data-row]')].map((x) => Math.round(x.getBoundingClientRect().top)))`;
  const before = await l.drive({ js: rows });
  await l.caps(EAST);
  await l.at('Berth');
  assert.equal(await l.drive({ js: rows }), before);
  assert.equal(await l.hint(), 'Return open · Esc back');
  // The last row is in sight over the line, and stays where it is after.
  await l.keys(...Array(12).fill('j'));
  await l.at('Tides');
  const under = await l.drive({ js: `document.querySelector('.marked').getBoundingClientRect().bottom <= document.getElementById('topics-keys').getBoundingClientRect().top` });
  assert.equal(under, true);
  const end = await l.drive({ js: rows });
  await l.keys('Escape');
  await l.left();
  assert.equal(await l.drive({ js: rows }), end);
});

const STRAY = 'your typing is in the topics · Esc goes back';
const SENTENCES = ['great, just check it once more and go on\n', 'just give it a good name\n', 'go\n', 'kjenner du til det?\n', 'j g ok\n'];
for (const every of [30, 80]) {
  test(`the topics' list: a sentence typed there by mistake acts nowhere, at ${every} ms a key`, { skip }, async (t) => {
    const l = await listOf(t);
    for (const text of SENTENCES) {
      await l.caps(EAST);
      await l.until('!!d.list', 'not in the list');
      await l.types(text, every);
      await sleep(100);
      assert.equal(await l.note(), STRAY, text);
      assert.deepEqual(await l.typed(0), [], text);
      assert.deepEqual(await l.drive({ js: `[d.stage, !!d.list, document.querySelectorAll('.qtopic.here, .row.here').length]` }), ['s1', true, 0], text);
      await sleep(900);
      assert.equal(await l.note(), '', 'the note goes with the typing');
      await l.keys('Escape', 'x');
      assert.deepEqual(await l.typed(1), ['s1 x']);
    }
  });

  test(`the topics' list: a comment refused at once or late takes none of its words anywhere, at ${every} ms a key`, { skip }, async (t) => {
    const l = await listOf(t);
    const refusedOf = async (why) => {
      await l.caps(EAST);
      await l.until('!!d.list', 'not in the list');
      await l.types('can you go over it, just once\n', every);
      await sleep(100);
      const note = await l.note();
      assert.ok(note.startsWith(STRAY) && note.includes(why), note);
      assert.deepEqual(await l.typed(0), []);
      assert.deepEqual(await l.drive({ js: `[d.stage, !!d.list]` }), ['s1', true]);
      await sleep(900);
      await l.keys('Escape');
    };
    l.refuses.why = 'it asks something first';
    await refusedOf('it asks something first');
    l.refuses.why = null;
    l.asking.add('s1');
    l.asking.add('s2');
    await l.until(`cards.get('s1').needsYou && !!document.querySelector('#topics-asks .ask-bar')`, 'do not ask');
    await refusedOf('s1 asks you something');
  });
}

test('the topics\' list: Right and l open, Left, h and Esc close the row before its topic, and Up from a part is its name', { skip }, async (t) => {
  const l = await listOf(t);
  const shown = `[...document.querySelectorAll('.qtopic.here > .qt, .row.here > .name, .inplace.here .row-title')].map((x) => x.firstChild.textContent.trim())`;
  const open = () => l.drive({ js: shown });
  const is = async (what, mark) => {
    await l.at(mark);
    // The mark can stand there before the key has opened or closed anything.
    await l.until(`JSON.stringify(${shown}) === ${JSON.stringify(JSON.stringify(what))}`, `open is not ${what}`);
  };
  await l.caps(EAST);
  await l.keys('j', 'j', 'j', 'j');
  await l.at('Sails');
  await l.keys('Right');
  await is(['Sails'], 'Sails');
  assert.equal(await l.hint(), 'Return close · g session · c comment to s1 · Esc close · Caps + h stage');
  await l.keys('l', 'Down');
  await l.at('Splice');
  await l.keys('Up');
  await is(['Sails'], 'Sails');
  await l.keys('j', 'j', 'Left');
  await is([], 'Sails');
  // Nothing to close: the list keeps the typing.
  await l.keys('h');
  await l.keys('l', 'j', 'Escape');
  await is([], 'Sails');
  assert.equal(await l.drive({ js: '!!d.list' }), true);
  // A row in a topic: the row first, then the topic.
  await l.keys('g', 'g', 'l', 'j', 'l');
  await is(['Berth', 'Order the rope'], 'Order the rope');
  await l.keys('j', 'Escape');
  await is(['Berth'], 'Order the rope');
  await l.keys('Escape');
  await is([], 'Berth');
  // Twice as fast as the page draws, and a third leaves.
  await l.keys('l', 'j', 'l', 'Escape', 'Escape', 'Escape');
  await l.left();
  assert.deepEqual(await open(), []);
  assert.deepEqual(await l.typed(0), []);
  // Caps + h leaves it open.
  await l.caps(EAST);
  await l.keys('l');
  await l.caps(WEST);
  await l.left();
  assert.deepEqual(await open(), ['Berth']);
});

test('the topics\' list: keys after an Esc the page is too busy to answer reach no terminal', { skip }, async (t) => {
  const l = await listOf(t);
  await l.caps(EAST);
  await l.keys('l');
  await l.until(`!!document.querySelector('.row.here')`, 'not opened');
  const busy = l.drive({ js: `(() => { const end = Date.now() + 1800; while (Date.now() < end); })()` });
  await sleep(60);
  await l.keys('Escape', 'j', 'j', 'Enter');
  await busy;
  await l.left();
  await sleep(300);
  assert.deepEqual(await l.typed(0), []);
});

test('the topics\' list: Return after moving, and a comment, are at once', { skip }, async (t) => {
  const l = await listOf(t);
  await l.caps(EAST);
  await l.keys('j', 'j', 'j', 'j', 'Enter');
  await l.until(`!!document.querySelector('.qtopic.here')`, 'not opened');
  await l.types('call me first\n', 30);
  assert.equal((await l.typed(13)).join('').replaceAll('s1 ', '').replace(/\[.*\]/, ''), 'all me first\r');
});

test('the topics\' list: the Esc that leaves it answers nothing on the stage, pressed again or held', { skip }, async (t) => {
  const l = await listOf(t);
  await l.caps(EAST);
  await l.keys('Escape', 'Escape');
  assert.deepEqual(await l.typed(0), []);
  await l.caps(EAST);
  await l.drive({ keys: ['Escape', ...Array(30).fill('held Escape')], every: 40 });
  assert.deepEqual(await l.typed(0), []);
  // Another key, and Esc is the terminal's again.
  await l.keys('a', 'Escape');
  assert.deepEqual(await l.typed(2), ['s1 a', 's1 \x1b[27u']);
  await l.caps(EAST);
  await l.keys('Escape');
  await sleep(1200);
  await l.keys('Escape');
  assert.deepEqual(await l.typed(1), ['s1 \x1b[27u']);
});

test('the topics\' list: a key held that went to a session is not typed there', { skip }, async (t) => {
  const l = await listOf(t);
  l.asking.add('s2');
  await l.until(`!!document.querySelector('#topics-asks .ask-bar')`, 'no question');
  await l.caps(EAST);
  await l.drive({ keys: ['Enter', ...Array(8).fill('held Enter')], every: 40 });
  await l.until(`d.stage === 's2' && !d.list`, 'did not go');
  await l.keys('Enter');
  assert.deepEqual(await l.typed(0), []);
});

test('the topics\' list: left with no rows it keeps the keys until Esc', { skip }, async (t) => {
  const l = await listOf(t);
  await l.caps(EAST);
  await l.at('Berth');
  l.file([]);
  await l.until(`/no rows/.test(document.getElementById('topics').innerText)`, 'not drawn');
  await sleep(300);
  await l.types('go on\n', 30);
  assert.deepEqual(await l.typed(0), []);
  assert.equal(await l.drive({ js: '!!d.list' }), true);
  await sleep(900);
  assert.match(await l.hint(), /list is empty.*Esc back/);
  l.file(TOPICS);
  await l.at('Berth');
  await l.keys('Escape', 'a');
  assert.deepEqual(await l.typed(1), ['s1 a']);
});

test('the topics\' list: what was typed on the stage just before a switch stays there, once the list was left to it', { skip }, async (t) => {
  const l = await listOf(t);
  await l.caps(EAST);
  await l.until('!!d.list', 'not in the list');
  await l.caps(WEST);
  await l.left();
  // As the page has them on their way when the switch comes.
  await l.drive({ js: `(window.desk.click(1 + 1, 'stage'), window.desk.input('s1', 'late'))` });
  assert.deepEqual(await l.typed(1), ['s1 late']);
});

test('the topics\' list: what a marked row says can be read, and it is a control to a screen reader', { skip }, async (t) => {
  const l = await listOf(t, { messages: TWO });
  l.asking.add('s2');
  await l.until(`!!document.querySelector('#topics-asks .ask-bar')`, 'no question');
  await l.caps(EAST);
  await l.at('2 s2');
  assert.equal(await l.drive({ js: `document.getElementById(document.getElementById('topics').getAttribute('aria-describedby')).innerText.length > 0` }), true);
  const low = `(() => {
    const lum = (c) => { const [r, g, b] = c.match(/[\\d.]+/g).slice(0, 3).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const m = document.querySelector('#topics .marked');
    const bg = lum(getComputedStyle(m).backgroundColor);
    const of = (x) => { const f = lum(getComputedStyle(x).color); return (Math.max(f, bg) + 0.05) / (Math.min(f, bg) + 0.05); };
    const own = (x) => x.offsetWidth > 1 && !x.closest('.sl') && [...x.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    return [m, ...m.querySelectorAll('*')].filter(own).filter((x) => of(x) < 4.5).map((x) => x.className + ' ' + x.innerText + ' ' + of(x).toFixed(1));
  })()`;
  for (let i = 0; i < 11; i++) {
    if (await l.drive({ js: `!!document.querySelector('.qt.marked')` })) await l.keys('Enter');
    assert.deepEqual(await l.drive({ js: low }), []);
    assert.equal(await l.drive({ js: `document.activeElement.matches('button, [role]')` }), true);
    await l.keys('j');
    await sleep(100);
  }
});

test('the topics\' list: with a search open, Caps + s takes the typing from its box, and a click there takes it back', { skip }, async (t) => {
  const l = await listOf(t);
  await l.keys('Cmd+f');
  await l.until(`document.activeElement.id === 'find-q'`, 'no search');
  await l.caps(EAST);
  await l.until(`document.activeElement.closest('#topics')`, 'the search has the focus');
  await l.drive({ click: await l.drive({ js: `(() => { const r = document.getElementById('find-q').getBoundingClientRect(); return [Math.round(r.x + 20), Math.round(r.y + r.height / 2)]; })()` }) });
  await l.until(`!d.list && document.activeElement.id === 'find-q'`, 'the list keeps the typing');
});

const MESSAGE = { via: 'slack', title: 'Tell the crew', by: 's2', me: 'Kari Vik', channel: { id: 'C1', name: 'north-pontoon' }, text: 'The boat is lifted out on Monday.' };

for (const [name, saved] of Object.entries({
  'topics view': { view: 'topics' },
  'topics view, a card beside the stage': { view: 'topics', second: 's2' },
  'cards view': { view: 'cards', open: ['s2', 's3'] },
}))
  test(`${name}: opening a message and editing it resizes no session's terminal`, { skip }, async (t) => {
    const { resized, edits } = await pressed(t, saved, 'Cmd+KeyN,KeyI', [null], undefined, [MESSAGE]);
    assert.deepEqual(resized, {});
    assert.equal(edits.length, 1, 'its editor started');
    assert.ok(edits[0].cols >= 60 && edits[0].rows >= 10, `${edits[0].cols}x${edits[0].rows}`);
  });

const TWO = [MESSAGE, { ...MESSAGE, title: 'Answer the yard', topic: 'Berth', text: 'Yes.' }];

test('the topics\' list: a message is a row like the rest, and Return opens it with the typing in it', { skip }, async (t) => {
  const l = await listOf(t, { messages: TWO });
  await l.to('Answer the yard');
  assert.equal(await l.hint(), 'Return open message · g session · c comment to s1 · Esc back');
  await l.keys('k');
  await l.at('Order the rope');
  await l.keys('j', 'Enter');
  await l.reads();
  // Its keys, not the list's nor a terminal's.
  await l.keys('j', 'g', 'c', 'x');
  assert.deepEqual(await l.typed(0), []);
  assert.deepEqual(await l.drive({ js: `[d.stage, !!openMessage.shown(), openMessage.editor()]` }), ['s1', true, null]);
  // Esc closes it, and held does no more; the mark is where it was.
  await l.drive({ keys: ['Escape', ...Array(20).fill('held Escape')], every: 30 });
  await l.at('Answer the yard');
  assert.deepEqual(await l.drive({ js: `[!!d.list, openMessage.shown()]` }), [true, false]);
  // The session that wrote it, and what a comment says of it.
  await l.keys('c');
  const [said] = await l.typed(1);
  assert.match(said, /^s1 \[About "Answer the yard" \(part of "Berth" in my desk's topics list; waits for me; session s2; message [a-z0-9]{12} in the desk\): \]$/);
  await l.caps(EAST);
  await l.at('Answer the yard');
  await l.keys('g');
  await l.until(`d.stage === 's2'`, 'did not go');
});

test('the topics\' list: a message opened from it gets what is typed at once, and nothing else does', { skip }, async (t) => {
  const l = await listOf(t, { messages: TWO });
  const id = await l.drive({ js: `openMessage.rows().find((r) => r.title === 'Answer the yard').message` });
  await l.to('Answer the yard');
  await l.keys('Enter', 'i', 'h', 'e', 'Escape', 'k');
  assert.deepEqual(await l.typed(4), ['h', 'e', '\x1b[27u', 'k'].map((x) => `message-${id} ${x}`));
  await l.keys('Cmd+s');
  await l.until(`!openMessage.editor()`, 'still edited');
  await sleep(1100);
  await l.keys('Escape');
  await l.at('Answer the yard');
  // Return held opens it, and does no more.
  await l.drive({ keys: ['Enter', ...Array(20).fill('held Enter')], every: 30 });
  await l.reads();
  assert.deepEqual([await l.typed(0), await l.drive({ js: `openMessage.editor()` })], [[], null]);
});

test('the topics\' list: a sentence typed there opens no message, and Cmd + n does', { skip }, async (t) => {
  const l = await listOf(t, { messages: TWO });
  await l.to('Answer the yard');
  await l.types('great, go on\n', 30);
  await l.keys('Cmd+n');
  await sleep(200);
  assert.deepEqual(await l.drive({ js: `[!!d.list, openMessage.shown()]` }), [true, false]);
  await sleep(900);
  await l.keys('Cmd+n');
  await l.reads();
  assert.deepEqual(await l.typed(0), []);
  // Discarded, then taken off the list, which closes it.
  await l.keys('Cmd+Backspace');
  await l.until(`openMessage.ended().length === 1`, 'not discarded');
  await l.keys('Cmd+Backspace');
  await l.until(`!!d.list && !openMessage.shown() && !openMessage.ended().length && document.activeElement.closest('#topics')`, 'not back in the list');
});

test('a message closed gives the typing back to the terminal it came from, and the Esc that did does nothing there', { skip }, async (t) => {
  const l = await listOf(t, { messages: TWO });
  const nothing = async (from) => {
    await l.keys('Cmd+n');
    await l.reads();
    await l.drive({ keys: ['Escape', ...Array(10).fill('held Escape')], every: 30 });
    await l.keys('Escape');
    assert.deepEqual(await l.typed(0), []);
    await l.keys('Cmd+n');
    await l.reads();
    await l.keys('Escape', 'a', 'b');
    assert.deepEqual(await l.typed(2), [`${from} a`, `${from} b`]);
  };
  await nothing('s1');
  await l.keys('Ctrl+8', 'Cmd+Enter');
  await l.until(`d.second === 's1'`, 'no second stage');
  await l.caps(EAST);
  await l.until(`d.typing === 's1'`, 'not in the second stage');
  await nothing('s1');
});

test('on a big screen an open message lies between the stage and the topics\' list', { skip }, async (t) => {
  const l = await listOf(t, { messages: TWO, size: '2278x1400' });
  await l.to('Answer the yard');
  await l.keys('Enter');
  await l.reads();
  await l.caps(EAST);
  await l.at('Answer the yard');
  assert.equal(await l.drive({ js: `openMessage.shown() && !openMessage.typing()` }), true);
  await l.caps(WEST);
  await l.reads();
  await l.caps(WEST);
  await l.left();
  await l.caps(EAST);
  await l.reads();
  await l.keys('Escape');
  await l.left();
});

test('a sentence typed by mistake with a finished message open changes nothing and says so', { skip }, async (t) => {
  const l = await listOf(t, { messages: TWO });
  await l.keys('Cmd+n');
  await l.reads();
  const top = () => l.drive({ js: `document.getElementById('m-top').innerText` });
  // Cmd + Backspace, to erase the line as in a prompt, discards nothing.
  await l.drive({ keys: [...'make it shorter please'].map((c) => (c === ' ' ? 'Space' : c)).concat('Cmd+Backspace', 'Enter'), every: 40 });
  assert.match(await top(), /your typing is in the message · Esc closes it/);
  assert.equal(await l.drive({ js: `openMessage.editor()` }), null);
  await sleep(900);
  assert.doesNotMatch(await top(), /your typing/);
  // From the list too, before the page has followed.
  await l.keys('Escape');
  await l.to('Answer the yard');
  await l.types('\nmake it\n', 0);
  await l.reads();
  assert.equal(await l.drive({ js: `openMessage.editor()` }), null);
  await sleep(900);
  // i held starts the edit and types no more of itself; what follows does.
  await l.drive({ keys: ['i', ...Array(12).fill('held i'), 'h', 'i'], every: 30 });
  assert.deepEqual((await l.typed(2)).map((x) => x.split(' ')[1]), ['h', 'i']);
});

test('Cmd + n from a search closes it, and what is typed is the message\'s', { skip }, async (t) => {
  const l = await listOf(t, { messages: TWO });
  for (const [key, box] of [['Cmd+Shift+s', 'all'], ['Cmd+f', 'find']]) {
    await l.keys(key);
    await l.until(`document.activeElement.id === '${box}-q'`, 'no search');
    await l.keys('Cmd+n');
    await l.reads();
    assert.equal(await l.drive({ js: `document.getElementById('${box}').hidden` }), true);
    await l.keys('i', 'h');
    assert.match((await l.typed(1))[0], /^message-\w+ h$/);
    await l.keys('Cmd+s');
    await sleep(1200);
    await l.keys('Escape');
    await l.left();
  }
});

test('hideNamePrefix shortens the names drawn, and only those', { skip }, async (t) => {
  const messages = [{ ...MESSAGE, by: 'harbour-log' }];
  const l = await listOf(t, { messages, names: { s1: 'harbour-main', s2: 'harbour-log', s3: 'harbour-berths' } });
  const settings = (hideNamePrefix) => fs.writeFileSync(path.join(l.dir, 'settings.json'), JSON.stringify({ overview: 'work.json', fontSize: POINTS, hideNamePrefix }));
  const line = `[...document.querySelectorAll('#names .s .n')].slice(0, 3).map((x) => x.innerText).join()`;
  const reads = (names) => l.until(`${line} === '${names}'`, `the line does not read ${names}`);
  const text = (sel) => l.drive({ js: `document.querySelector('${sel}').textContent.replace(/\\s+/g, ' ')` });
  l.file([{ state: 'you', title: 'Order the rope', topic: 'Berth', session: 'harbour-berths', blocks: 'session' }, { state: 'you', title: 'Sign the lease', topic: 'Berth', session: 'harbour-gone', blocks: 'session' }]);
  await l.until(`document.querySelectorAll('.blocks').length === 2`, 'no rows');
  await reads('harbour-main,harbour-log,harbour-berths');

  settings('harbour-');
  await reads('main,log,berths');
  assert.match(await text('#stage-head'), /main/);
  assert.doesNotMatch(await text('#stage-head'), /harbour-/);
  // Rows, tips and what a screen reader hears, the closed session's too.
  await l.until(`!document.querySelector('#topics').innerHTML.includes('harbour-')`, 'a whole name stays in the topics');
  assert.match(await text('#topics'), /blocks berths.*berths to the stage.*blocks gone/);

  await l.caps(EAST);
  await l.at('Order the rope');
  assert.equal(await l.hint(), 'Return open · g session · c comment to main · Esc back');
  await l.keys('c');
  assert.match((await l.typed(1))[0], /^s1 \[About "Order the rope" .*; session harbour-berths\): \]$/);
  await l.left();
  // A question's comment names the session whole, and Cmd + w's reads short.
  l.asking.add('s2');
  await l.until(`!!document.querySelector('#topics-asks .ask-bar')`, 'no question');
  await l.caps(EAST);
  await l.keys('g', 'g');
  await l.at('2 log');
  await l.keys('c');
  assert.deepEqual(await l.typed(1), ['s1 [About what the session "harbour-log" asks me, "which?": ]']);
  await l.left();
  l.asking.delete('s2');
  await l.keys('Cmd+w');
  await l.until(`d.armed === 'close'`, 'no question before closing');
  assert.match(await text('#bar-say'), /close main ·/);
  await l.keys('Escape');
  await l.until(`!d.armed`, 'still armed');

  await l.keys('Cmd+n');
  await l.until(`openMessage.shown() && /log wrote it/.test(document.getElementById('m-head').textContent)`, 'the message does not name log');
  // A session renamed to read as another: both whole, the message's writer too.
  l.names.s3 = 'log';
  await reads('main,harbour-log,log');
  await l.until(`/harbour-log wrote it/.test(document.getElementById('m-head').textContent)`, 'the message keeps the short name');
  l.names.s3 = 'harbour-berths';
  await reads('main,log,berths');

  settings(7);
  await reads('harbour-main,harbour-log,harbour-berths');
});

// Cloud sessions as the server gives them, one in each state.
function cloudRows(now = Date.now()) {
  const read = { readAt: now, triedAt: now, lastAt: now, messageAt: now };
  return {
    rows: [
      { id: 'session_a', name: 'harbour-sails', ...read, state: 'working', message: 'Cutting the new jib.' },
      { id: 'session_b', name: 'harbour-hull', ...read, state: 'idle', message: `Done. <img src="x">\n${'The hull is sanded and oiled. '.repeat(20)}` },
      { id: 'session_c', name: 'harbour-rig', ...read, readAt: now - 20 * 60000, state: 'working', failedAt: now, why: 'no answer in 45 s', message: 'Splicing.' },
      { id: 'session_d', name: 'harbour-new' },
    ],
    problems: [],
  };
}
const CLOUD = `[...document.querySelectorAll('#topics-cloud .cloud')].map((x) => [x.querySelector('.cloud-name').innerText, x.querySelector('.cloud-state').innerText.replace(/\\d\\d?[:.]\\d\\d( [AP]M)?/g, 'T'), x.querySelector('.dot').className, Math.round(x.getBoundingClientRect().height)])`;
const LIST_HEIGHT = `document.getElementById('topics-scroll').clientHeight`;

test('cloud sessions: a row each at the panel\'s foot, saying no more than is known, at one height', { skip }, async (t) => {
  const l = await listOf(t);
  fs.writeFileSync(path.join(l.dir, 'settings.json'), JSON.stringify({ overview: 'work.json', fontSize: POINTS, hideNamePrefix: 'harbour-' }));
  const block = () => l.drive({ js: `document.getElementById('topics-cloud').offsetHeight` });
  assert.equal(await block(), 0, 'none configured, no block');
  l.cloud.value = cloudRows();
  await l.until(`document.querySelectorAll('#topics-cloud .cloud').length === 4 && document.querySelector('#topics-cloud .cloud-name').innerText === 'sails'`, 'no rows');
  const rows = await l.drive({ js: CLOUD });
  assert.deepEqual(rows.map((r) => r.slice(0, 3)), [
    ['sails', 'working · T', 'dot works'],
    ['hull', 'idle · T', 'dot'],
    ['rig', 'not read since T · was working', 'dot unknown'],
    ['new', 'not read yet', 'dot unknown'],
  ]);
  assert.equal(new Set(rows.map((r) => r[3])).size, 1, `rows of one height: ${rows.map((r) => r[3])}`);
  assert.deepEqual(await l.drive({ js: `(() => { const x = document.getElementById('topics-cloud'); return [x.getAttribute('role'), x.firstChild.textContent]; })()` }), ['group', 'Cloud']);
  // The message is one line, cut, and much longer on hover; markup is text.
  const said = await l.drive({ js: `(() => { const x = document.querySelectorAll('#topics-cloud .cloud')[1]; const s = x.querySelector('.cloud-said'); return [s.scrollWidth > s.clientWidth, x.dataset.tip.length, s.innerText, document.querySelectorAll('#topics-cloud img').length]; })()` });
  assert.deepEqual([said[0], said[1] > 500, said[2].startsWith('Done. <img src="x"> The hull'), said[3]], [true, true, true, 0]);
  const height = await l.drive({ js: LIST_HEIGHT });
  l.cloud.value = { rows: cloudRows().rows.map(({ id, name }) => ({ id, name, triedAt: 1, failedAt: 1, why: 'could not be started' })), problems: [] };
  await l.until(`document.querySelector('#topics-cloud .cloud-state').innerText === 'could not be read'`, 'not drawn anew');
  assert.equal(await l.drive({ js: LIST_HEIGHT }), height, 'the list above moved');
  l.cloud.value = { rows: cloudRows().rows.slice(0, 2).map((r) => ({ ...r, unseenAt: r.readAt })).concat(cloudRows().rows.slice(2).map(({ id, name }) => ({ id, name, triedAt: 1, unseenAt: 1 }))), problems: [] };
  await l.until(`document.querySelector('#topics-cloud .cloud-state').innerText.startsWith('not known now')`, 'not said as unknown');
  assert.deepEqual((await l.drive({ js: CLOUD })).map((r) => r.slice(1, 3)), [
    ['not known now · was working at T', 'dot unknown'],
    ['not known now · was idle at T', 'dot unknown'],
    ['not known now', 'dot unknown'],
    ['not known now', 'dot unknown'],
  ]);
  l.cloud.value = { rows: [], problems: ['entry 1: has no name'] };
  await l.until(`document.getElementById('topics-cloud').innerText.replace(/\\s+/g, ' ') === 'Cloud A cloud session in settings.json is left out'`, 'the entry is not said');
  l.cloud.value = null;
  await l.until(`document.getElementById('topics-cloud').offsetHeight === 0`, 'the block stays');
});

test('cloud sessions: the list\'s keys reach their rows, Return and a click open claude.ai, and a comment has the name alone', { skip }, async (t) => {
  const l = await listOf(t);
  l.cloud.value = cloudRows();
  await l.until(`document.querySelectorAll('#topics-cloud .cloud').length === 4`, 'no rows');
  const opened = () => l.log().split('\n').filter((x) => x.includes('"link-open"')).map((x) => JSON.parse(x)).map((x) => `${x.kind} ${x.host}`);
  await l.caps(EAST);
  await l.keys('Shift+G');
  await l.at('harbour-new');
  await l.keys('k', 'k', 'k');
  await l.at('harbour-sails');
  assert.match(await l.hint(), /^Return open link · c comment to s1/);
  await l.keys('k');
  await l.at('Tides');
  await l.keys('j');
  await l.at('harbour-sails');
  // Drawn anew, the mark is on the same row still.
  l.cloud.value = { ...l.cloud.value, rows: l.cloud.value.rows.map((r) => ({ ...r, message: 'Changed.' })) };
  await l.until(`document.querySelector('#topics-cloud .marked .cloud-said')?.innerText === 'Changed.'`, 'the mark is lost');
  await l.keys('Enter');
  for (const end = Date.now() + 5000; !opened().length && Date.now() < end; ) await sleep(50);
  assert.deepEqual(opened(), ['topics claude.ai']);
  await l.keys('c');
  assert.deepEqual(await l.typed(1), ['s1 [About "harbour-sails" (in my desk\'s topics list; https://claude.ai/code/session_a): ]']);
  const at = await l.drive({ js: `(() => { const r = document.querySelectorAll('#topics-cloud .cloud')[1].getBoundingClientRect(); return [Math.round(r.x + 40), Math.round(r.y + 8)]; })()` });
  await l.drive({ click: at });
  for (const end = Date.now() + 5000; opened().length < 2 && Date.now() < end; ) await sleep(50);
  assert.deepEqual(opened(), ['topics claude.ai', 'topics claude.ai']);
});

test('on Linux, marked text is copied each time, as is what a program copies, and the keys have their names there', { skip: skip || (!linux && 'Linux only') }, async (t) => {
  const l = await listOf(t);
  const copies = async (n, what) => {
    const end = Date.now() + 5000;
    for (;;) {
      const all = l.log().split('\n').filter((x) => x.includes('"event":"copy"')).map((x) => JSON.parse(x).chars);
      if (all.length >= n) return all;
      assert.ok(Date.now() < end, what);
      await sleep(50);
    }
  };
  await l.drive({ js: 'look.copyOnSelect = true' });
  const [x, y, cell] = await l.drive({ js: `(() => { const { term } = terms.get('s1'); const r = term.element.querySelector('.xterm-screen').getBoundingClientRect(); const c = cellSize(term); return [Math.round(r.x + 1), Math.round(r.y + c.height / 2), c.width]; })()` });
  const mark = () => l.drive({ drag: [x, y, Math.round(x + 2 * cell)] });
  await mark();
  await copies(1, 'not copied');
  await sleep(700);
  await mark();
  await copies(2, 'the same cells marked again are not copied');
  // What Super + c takes, from a clipboard of the test's own, and whether
  // xterm.js's own copy is kept out.
  const superC = () => l.drive({ js: `(() => { const data = new DataTransfer(); const e = new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }); terms.get('s1').term.textarea.dispatchEvent(e); return [data.getData('text/plain'), e.defaultPrevented]; })()` });
  assert.deepEqual(await superC(), ['s1', true]);
  const osc = (text) => l.drive({ js: `terms.get('s1').term.write('\\x1b]52;c;${text}\\x07')` });
  await osc('?');
  await osc(Buffer.from('røpe').toString('base64'));
  assert.deepEqual(await copies(3, 'a program\'s copy is not taken'), [2, 2, 4]);
  assert.equal(await l.drive({ js: `terms.get('s1').term.hasSelection()` }), false);
  assert.deepEqual(await superC(), ['', true], 'nothing is marked any more');
  const other = (shown) => l.drive({ js: `(() => { const t = terms.get('s2') ?? termFor('s2'); t.term.write('old', () => t.term.select(0, 0, 3)); Object.defineProperty(t.el, 'offsetWidth', { value: ${shown ? 100 : 0}, configurable: true }); })()` });
  await other(true);
  await copies(4, 'marked in a card');
  assert.equal((await superC())[0].length, 3, 'marked in a terminal on screen');
  await other(false);
  assert.deepEqual(await superC(), ['', true], 'marked in one out of sight');
  // A program that takes the mouse: Shift marks, and a plain drag is its own.
  await l.drive({ js: `new Promise((r) => terms.get('s1').term.write('\\x1b[?1000h', r))` });
  const before = (await copies(4)).length;
  for (const n of [1, 2]) {
    await sleep(700);
    await l.drive({ drag: [x, y, Math.round(x + 2 * cell)], shift: true });
    await copies(before + n, `marked with Shift, time ${n}, not copied`);
  }
  await sleep(700);
  await mark();
  await sleep(300);
  assert.equal((await copies(1)).length, before + 2);
  assert.match(await l.drive({ js: `document.getElementById('view-key').innerText` }), /Super \+ o/);
});
