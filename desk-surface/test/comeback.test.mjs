import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, hostOf, goneLine } from '../lib/comeback.mjs';

const boot = 1_000_000;
const rec = (id, over = {}) => ({ id, sessionId: `s-${id}`, kind: 'claude', slot: null, ranAt: boot - 60000, ...over });
const records = (...xs) => Object.fromEntries(xs.map((x) => [x.id, x]));
const ids = (xs) => xs.map((x) => x.id);
const hows = (xs) => Object.fromEntries(xs.map((x) => [x.id, [x.how, x.why]]));

test('what last ran before the machine started comes back by itself; what stopped since is offered', () => {
  const p = plan({ records: records(rec('a'), rec('b', { ranAt: boot + 5000 }), rec('c', { ranAt: null })), boot });
  assert.deepEqual(hows(p), { a: ['auto', 'restart'], b: ['offered', 'holder'], c: ['offered', 'unknown'] });
});

test('what the desk stopped on purpose is offered, after a restart too', () => {
  const p = plan({ records: records(rec('a', { stoppedBy: 'stop' })), boot });
  assert.deepEqual(hows(p), { a: ['offered', 'stop'] });
});

test('one automatic try per start of the machine: tried since is offered, tried before comes back', () => {
  const p = plan({ records: records(rec('a', { autoTried: boot + 1000 }), rec('b', { autoTried: boot - 1000 })), boot });
  assert.deepEqual(hows(p), { a: ['offered', 'tried'], b: ['auto', 'restart'] });
});

test('one running elsewhere is never started', () => {
  const p = plan({ records: records(rec('a'), rec('b')), boot, elsewhere: new Set(['a']) });
  assert.deepEqual(hows(p), { a: ['elsewhere', 'elsewhere'], b: ['auto', 'restart'] });
});

test('only what is stopped: not the running, the closed or the ended', () => {
  const p = plan({ records: records(rec('run'), rec('closed', { closed: 5 }), rec('ended', { exited: { exitCode: 0 } }), rec('logout', { exited: { exitCode: 143 } })), boot, running: new Set(['run']) });
  assert.deepEqual(ids(p), ['logout']);
});

test('the staged one first, then the one typed into, then pinned, then by place with 0 after 9', () => {
  const all = records(rec('p0', { slot: 0 }), rec('p11', { slot: 11 }), rec('p2', { slot: 2 }), rec('p1', { slot: 1 }), rec('pin', { slot: 9 }), rec('typed', { slot: 7 }), rec('stage', { slot: 8 }), rec('pin2', { slot: 5 }), rec('none'));
  const p = plan({ records: all, boot, stage: 'stage', typing: 'typed', pinned: ['pin', 'pin2'] });
  assert.deepEqual(ids(p), ['stage', 'typed', 'pin2', 'pin', 'p1', 'p2', 'p0', 'p11', 'none']);
});

test('the program a process runs in is named only where its parents say so', () => {
  const table = [
    { pid: 1, ppid: 0, comm: '/sbin/launchd' },
    { pid: 10, ppid: 1, comm: '/Applications/Ghostty.app/Contents/MacOS/ghostty' },
    { pid: 11, ppid: 10, comm: '/usr/bin/login' },
    { pid: 12, ppid: 11, comm: '-/bin/zsh' },
    { pid: 13, ppid: 12, comm: 'claude' },
    { pid: 20, ppid: 1, comm: 'claude' },
    { pid: 30, ppid: 31, comm: 'claude' },
    { pid: 31, ppid: 30, comm: 'sh' },
  ];
  assert.equal(hostOf(13, table), 'Ghostty');
  assert.equal(hostOf(20, table), null);
  assert.equal(hostOf(30, table), null);
  assert.equal(hostOf(99, table), null);
});

test('the line says what is coming, or what was lost and how to bring it back, never a command', () => {
  const x = (name, back, over = {}) => ({ rec: rec(name, { name, ...over }), back });
  assert.equal(goneLine([x('a', 'coming'), x('b', 'waiting')]), 'Bringing back 2 terminals that stopped…');
  const offered = goneLine([x('a', 'stopped', { state: 'working' }), x('b', 'stopped', { unsent: 'hi' })]);
  assert.equal(offered, '2 terminals stopped. Lost: a: a turn in progress. Unsent text is saved for b and goes back. Click here, or Cmd + r on a stopped one, to bring them back.');
  assert.equal(goneLine([{ ...x('c', 'elsewhere'), host: 'Ghostty' }]), 'c is running in Ghostty; once it has ended there, click its card to bring it back.');
  assert.equal(goneLine([{ ...x('c', 'elsewhere'), host: null }]), 'c is running outside the desk; once it has ended there, click its card to bring it back.');
  assert.equal(goneLine([]), null);
});
