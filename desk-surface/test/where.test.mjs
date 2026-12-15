import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { where, comesBack, runningId } from '../lib/restore.mjs';
import { claudeUnder, sessionOfPid } from '../lib/claude.mjs';
import { defaultDir, testDir } from '../lib/client.mjs';

const SID = '11111111-2222-3333-4444-555555555555';

test('where: running in the desk, stopped and restorable, or not the desk\'s', () => {
  const records = {
    c1: { id: 'c1', kind: 'claude', sessionId: SID },
    sh: { id: 'sh', kind: 'shell', sessionId: null },
  };
  assert.deepEqual(where(records, SID, new Set(['c1'])), { id: 'c1', state: 'running' });
  assert.deepEqual(where(records, SID), { id: 'c1', state: 'stopped' });
  assert.equal(where(records, 'other'), null);
  // Ended in the session, or closed from the desk: no longer the desk's.
  assert.equal(where({ c1: { ...records.c1, exited: { exitCode: 0 } } }, SID), null);
  assert.equal(where({ c1: { ...records.c1, closed: 1 } }, SID), null);
  assert.equal(comesBack({ exited: { exitCode: 143 } }), true);
  // An old closed record and a live one on the same session: the live one.
  assert.deepEqual(where({ old: { id: 'old', kind: 'claude', sessionId: SID, closed: 1 }, c2: { id: 'c2', kind: 'claude', sessionId: SID } }, SID, new Set(['c2'])), { id: 'c2', state: 'running' });
});

test('what a session tool acts on: only a session the desk runs now', () => {
  const records = { c1: { id: 'c1', kind: 'claude', sessionId: SID } };
  assert.equal(runningId(records, SID, new Set(['c1'])), 'c1');
  // Stopped (after `stop`, or a crash nobody restored), the session may run
  // in a tab now: the notes jump goes there, never to the dead slot.
  assert.equal(runningId(records, SID, new Set()), null);
  assert.equal(runningId(records, 'other', new Set(['c1'])), null);
});

test('the claude process under a pty, through a wrapper\'s subshell', () => {
  const table = [
    { pid: 10, ppid: 1, comm: '/bin/zsh' },
    { pid: 11, ppid: 10, comm: '/bin/zsh' },
    { pid: 12, ppid: 11, comm: 'claude' },
    { pid: 13, ppid: 12, comm: 'node' },
    { pid: 20, ppid: 1, comm: '/Users/x/.local/bin/claude' },
  ];
  assert.equal(claudeUnder(10, table), 12);
  assert.equal(claudeUnder(13, table), null);
  assert.equal(claudeUnder(99, table), null);
  // Started without a shell, the pty's process is claude itself.
  assert.equal(claudeUnder(20, table), 20);
});

test('the session a claude process is on, from its pid file', () => {
  const seat = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));
  fs.mkdirSync(path.join(seat, 'sessions'));
  fs.writeFileSync(path.join(seat, 'sessions', '12.json'), JSON.stringify({ pid: 12, sessionId: SID }));
  assert.equal(sessionOfPid(seat, 12), SID);
  assert.equal(sessionOfPid(seat, 13), null);
  fs.rmSync(seat, { recursive: true });
});

test('the state dir: $DESK_SURFACE_DIR, else under the XDG state home', () => {
  assert.equal(defaultDir({ DESK_SURFACE_DIR: '/tmp/d' }), '/tmp/d');
  assert.equal(defaultDir({ XDG_STATE_HOME: '/s' }), '/s/desk-surface');
});

test('a test run needs its own --dir, and refuses the desk in real use unless told it is meant', () => {
  const env = { XDG_STATE_HOME: '/s' };
  assert.throws(() => testDir(undefined, { env }), /explicit --dir/);
  assert.throws(() => testDir('', { env }), /explicit --dir/);
  assert.throws(() => testDir('/s/desk-surface', { env }), /in real use/);
  assert.throws(() => testDir('/s/desk-surface/', { env }), /in real use/);
  // The desk in real use is refused when a scratch one is the default too.
  assert.throws(() => testDir('/s/desk-surface', { env: { ...env, DESK_SURFACE_DIR: '/tmp/d' } }), /in real use/);
  assert.equal(testDir('/s/desk-surface', { env, live: true }), '/s/desk-surface');
  assert.equal(testDir('/tmp/scratch-desk', { env }), '/tmp/scratch-desk');
});
