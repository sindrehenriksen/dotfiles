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

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = (() => {
  try {
    return createRequire(import.meta.url)('electron');
  } catch {
    return null;
  }
})();
const skip = !electron && 'electron is not installed';

const IDS = ['s1', 's2', 's3', 's4', 's5', 's6'];
const READING_MS = 1600;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The desk as `saved` in the window, run by `entry` with `args`. The ids in
// `asking` have a question; `resizes` has each size a terminal was sent.
// `feed.readings` are the tile area's (server.mjs, readTiles), `feed.at` the one
// the server gives now.
async function opened(t, saved, entry, args, feed = { readings: [null], at: 0 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-page-'));
  const sizes = new Map(IDS.map((id) => [id, '120x40']));
  const resizes = [];
  const asking = new Set();
  const card = (id) => {
    const [cols, rows] = sizes.get(id).split('x').map(Number);
    const asks = asking.has(id);
    return { id, kind: 'claude', name: id, pid: 1, state: asks ? 'choice' : 'idle', back: null, needsYou: asks, now: asks ? 'asks: which?' : '', detail: [], last: 'done', tail: [], since: 0, bells: 0, cols, rows };
  };
  const clients = new Set();
  const server = net.createServer((s) => {
    clients.add(s);
    s.on('error', () => {});
    lines(s, (m) => {
      const reply = (x = {}) => send(s, { re: m.seq, ok: true, ...x });
      if (m.op === 'ping') return reply({ root: '/nowhere', compat: COMPAT, code: {} });
      if (m.op === 'cards') return reply({ cards: IDS.map(card), tiles: feed.readings[feed.at] && m.tilesSeen !== feed.at + 1 ? { version: feed.at + 1, ...feed.readings[feed.at] } : null, asks: [], account: null, gone: null });
      if (m.op === 'watch') send(s, { ev: 'ring', id: m.id, cols: 120, rows: 40, data: m.id });
      if (m.op === 'resize') {
        const size = `${m.cols}x${m.rows}`;
        if (sizes.get(m.id) === size) return reply({ same: true });
        sizes.set(m.id, size);
        resizes.push({ at: Date.now(), id: m.id, size });
        // The redraw a program makes at its new size.
        send(s, { ev: 'data', id: m.id, data: '.' });
      }
      reply();
    });
  });
  await new Promise((r) => server.listen(path.join(dir, 'server.sock'), r));
  fs.writeFileSync(path.join(dir, 'desk.json'), JSON.stringify({ v: 4, slots: IDS, stage: 's1', open: [], strip: false, ...saved }));
  const work = { written: new Date().toISOString(), rows: [{ state: 'moving', title: 'Splice the halyard', topic: 'Sails' }] };
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ overview: 'work.json' }));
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
  return { dir, resizes, asking };
}

// The desk as `saved`, with one press once every terminal has its size. Gives
// each one's size before the press (`before`), and those resized after it, by
// id, each with every size it was sent (`resized`). `readings`: the tile
// area's, the first from the start and the rest one by one after the press;
// `perReading`: the "id size" resized after each of those.
async function pressed(t, saved, press, readings = [null], size) {
  const feed = { readings, at: 0 };
  const after = String(1500 + READING_MS * (readings.length - 1));
  const { dir, resizes } = await opened(t, saved, 'app/main.mjs', ['--wait', '2500', '--after', after, '--press', press, ...(size ? ['--size', size] : [])], feed);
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
  return { before, resized, perReading };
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

test('topics view: with the pointer over the panel, an open topic closes again, and a question asked again is not left faded', { skip }, async (t) => {
  const { dir, asking } = await opened(t, { view: 'topics' }, 'test/fixtures/drive.mjs', ['--wait', '60000']);
  const drive = (m) =>
    new Promise((done) => {
      const s = net.connect(path.join(dir, 'drive.sock'));
      s.on('error', () => done(null));
      lines(s, (r) => (s.end(), done(r.value)));
      send(s, m);
    });
  const until = async (js, what) => {
    const end = Date.now() + 20000;
    for (;;) {
      const value = await drive({ js });
      if (value) return value;
      assert.ok(Date.now() < end, what);
      await sleep(100);
    }
  };
  const middle = (sel) => until(`(() => { const r = document.querySelector('${sel}')?.getBoundingClientRect(); return r?.width && [Math.round(r.x + 10), Math.round(r.y + r.height / 2)]; })()`, `no ${sel}`);
  const shows = (sel) => until(`!!document.querySelector('${sel}')`, `no ${sel}`);
  const gone = (sel) => until(`!document.querySelector('${sel}')`, `${sel} stays`);
  const stage = [300, 300];

  await drive({ click: await middle('#topics .qt') });
  await shows('#topics .opened');
  await drive({ click: await middle('#topics .qt') });
  await gone('#topics .opened');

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
