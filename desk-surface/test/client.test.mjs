import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { waitUp, claimStart, starting, SERVER_UP_MS } from '../lib/client.mjs';
import { lines } from '../lib/ndjson.mjs';

// A clock that moves only when the wait sleeps.
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => void (t += ms) };
}

test('a start waits for a server that is slow to attach, and says it waits once', async () => {
  const c = clock();
  let said = 0;
  // Attaching takes 11 s, as a desk with nine full rings did.
  const r = await waitUp({ ping: async () => (c.now() >= 11000 ? { pid: 7 } : null), exited: () => false, starting: () => null, onWait: () => said++, ...c });
  assert.deepEqual([r.pid, said], [7, 1]);
  assert.ok(SERVER_UP_MS >= 60000);
});

test('a start refused because another is attaching waits for that one', async () => {
  const c = clock();
  const r = await waitUp({ ping: async () => (c.now() >= 9000 ? { pid: 8 } : null), exited: () => true, starting: () => (c.now() < 9000 ? 42 : null), ...c });
  assert.equal(r.pid, 8);
});

test('a start gives up only when no server is on its way, or past its bound', async () => {
  let c = clock();
  let r = await waitUp({ ping: async () => null, exited: () => c.now() >= 300, starting: () => null, ...c });
  assert.match(r.error, /ended before it answered/);
  assert.ok(c.now() < 1000);
  c = clock();
  r = await waitUp({ ping: async () => null, exited: () => false, starting: () => null, ...c });
  assert.match(r.error, /did not answer in 60 s/);
  assert.equal(c.now(), SERVER_UP_MS);
});

test('one start claims a state dir at a time; a claim left by a start that died is taken over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-claim-'));
  try {
    const mine = claimStart(dir, process.pid);
    assert.equal(mine.ok, true);
    assert.equal(starting(dir), process.pid);
    assert.deepEqual(claimStart(dir, 999999999), { ok: false, pid: process.pid });
    mine.release();
    assert.equal(starting(dir), null);
    // A pid that is gone.
    fs.writeFileSync(path.join(dir, 'server.starting'), '999999999');
    assert.equal(starting(dir), null);
    assert.equal(claimStart(dir, process.pid).ok, true);
    // A file older than any start takes.
    assert.equal(starting(dir, Date.now() + 10 * 60000), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a line split over many reads, and several lines in one read, each come whole', () => {
  const sock = Object.assign(new EventEmitter(), { setEncoding() {} });
  const got = [];
  lines(sock, (m) => got.push(m));
  const big = JSON.stringify({ ring: '\x1b[1;1Hx'.repeat(50000) });
  for (let i = 0; i < big.length; i += 8192) sock.emit('data', big.slice(i, i + 8192));
  sock.emit('data', '\n{"a":1}\n\n{"b"');
  sock.emit('data', ':2}\nnot json\n');
  assert.equal(got.length, 3);
  assert.equal(got[0].ring.length, 50000 * 7);
  assert.deepEqual(got.slice(1), [{ a: 1 }, { b: 2 }]);
});
