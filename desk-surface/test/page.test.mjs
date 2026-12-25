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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The desk as `saved`, with one press once every terminal has its size. Gives
// each one's size before the press (`before`), and those resized after it, by
// id, each with every size it was sent (`resized`).
async function pressed(t, saved, press) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-page-'));
  const sizes = new Map(IDS.map((id) => [id, '120x40']));
  const resizes = [];
  const card = (id) => {
    const [cols, rows] = sizes.get(id).split('x').map(Number);
    return { id, kind: 'claude', name: id, pid: 1, state: 'idle', back: null, needsYou: false, now: '', detail: [], last: 'done', tail: [], since: 0, bells: 0, cols, rows };
  };
  const clients = new Set();
  const server = net.createServer((s) => {
    clients.add(s);
    s.on('error', () => {});
    lines(s, (m) => {
      const reply = (x = {}) => send(s, { re: m.seq, ok: true, ...x });
      if (m.op === 'ping') return reply({ root: '/nowhere', compat: COMPAT, code: {} });
      if (m.op === 'cards') return reply({ cards: IDS.map(card), tiles: null, asks: [], account: null, gone: null });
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
  const child = spawn(electron, ['app/main.mjs', '--dir', dir, '--shot', path.join(dir, 'page.png'), '--size', '1512x949', '--screen', '1512x949', '--wait', '2500', '--after', '1500', '--press', press], { cwd: ROOT, stdio: 'ignore' });
  const closed = new Promise((r) => child.on('close', r));
  t.after(async () => {
    child.kill('SIGKILL');
    await closed;
    server.close();
    for (const s of clients) s.destroy();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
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
  const before = {};
  const resized = {};
  for (const r of resizes) {
    if (r.at < at) before[r.id] = r.size;
    else (resized[r.id] ??= []).push(r.size);
  }
  return { before, resized };
}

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
