import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, stopCause, stopMarks, deskHas, queued, quiet, olderText, CRASH_MS, QUIET_MS, hostOf, goneLine } from '../lib/comeback.mjs';
import { sessionKey } from '../lib/restore.mjs';

const boot = 1_000_000;
const rec = (id, over = {}) => ({ id, sessionId: `s-${id}`, seat: '/seat', kind: 'claude', slot: null, ranAt: boot - 60000, stoppedBy: 'restart', ...over });
const records = (...xs) => Object.fromEntries(xs.map((x) => [x.id, x]));
const ids = (xs) => xs.map((x) => x.id);
const hows = (xs) => Object.fromEntries(xs.map((x) => [x.id, [x.how, x.why]]));

test('a restart stopped what last ran before the machine started, unless its holder was lost first', () => {
  assert.equal(stopCause({ ranAt: boot - 1, boot }), 'restart');
  assert.equal(stopCause({ ranAt: boot - 1, boot, lost: true }), 'holder');
  assert.equal(stopCause({ ranAt: boot + 5000, boot }), 'holder');
  assert.equal(stopCause({ ranAt: null, boot }), 'unknown');
});

test('only what a restart stopped comes back by itself', () => {
  const p = plan({ records: records(rec('a'), rec('b', { stoppedBy: 'holder' }), rec('c', { stoppedBy: 'stop' }), rec('d', { stoppedBy: undefined })) });
  assert.deepEqual(hows(p), { a: ['auto', 'restart'], b: ['offered', 'holder'], c: ['offered', 'stop'], d: ['offered', 'unknown'] });
});

test('a stop midway through a comeback leaves nothing that comes back by itself, what waited included', () => {
  const all = records(rec('running', { stoppedBy: null, ranAt: null }), rec('waiting'), rec('closed', { closed: 1 }));
  const marked = stopMarks(all);
  assert.deepEqual(ids(marked), ['running', 'waiting']);
  for (const r of marked) r.stoppedBy = 'stop';
  assert.deepEqual(plan({ records: all }).map((x) => x.how), ['offered', 'offered']);
});

test('one that had ended with an error is offered; one the restart cut off comes back', () => {
  const p = plan({ records: records(rec('failed', { exited: { exitCode: 1 } }), rec('term', { exited: { exitCode: 143 } }), rec('signal', { exited: { exitCode: 0, signal: 1 } })) });
  assert.deepEqual(hows(p), { failed: ['offered', 'exited'], term: ['auto', 'restart'], signal: ['auto', 'restart'] });
});

test('a try the machine did not outlive by five minutes, or that failed, is only offered from then on', () => {
  const ranAt = boot - 60000;
  const p = plan({ records: records(rec('crashed', { autoTried: ranAt - 10000 }), rec('failed', { autoTried: ranAt + 10000 }), rec('ran', { autoTried: ranAt - CRASH_MS })) });
  assert.deepEqual(hows(p), { crashed: ['offered', 'tried'], failed: ['offered', 'tried'], ran: ['auto', 'restart'] });
});

test('of two records on one session only the first comes back, and none beside one that runs', () => {
  const two = records(rec('a', { slot: 2, sessionId: 'x' }), rec('b', { slot: 1, sessionId: 'x' }), rec('other', { slot: 3, sessionId: 'x', seat: '/another' }));
  assert.deepEqual(hows(plan({ records: two })), { b: ['auto', 'restart'], a: ['offered', 'twin'], other: ['auto', 'restart'] });
  assert.deepEqual(hows(plan({ records: two, running: new Set(['a']) })), { b: ['offered', 'twin'], other: ['auto', 'restart'] });
  const shells = records(rec('s1', { kind: 'shell', sessionId: null, seat: null }), rec('s2', { kind: 'shell', sessionId: null, seat: null }));
  assert.deepEqual(plan({ records: shells }).map((x) => x.how), ['auto', 'auto']);
});

test('the desk has a session from its start on, by the claim and then by the terminal that runs it', () => {
  const all = records(rec('a', { sessionId: 'x' }), rec('b', { sessionId: 'x', seat: '/seat/' }));
  const key = sessionKey(all.b);
  const has = (over) => deskHas({ key, id: 'b', records: all, live: [], claims: new Map(), ...over });
  assert.equal(has({}), null);
  assert.equal(has({ claims: new Map([[key, 'a']]) }), 'a');
  assert.equal(has({ claims: new Map([[key, 'b']]) }), null);
  assert.equal(has({ live: ['a', 'b'] }), 'a');
  assert.equal(has({ live: ['b'] }), null);
  assert.equal(has({ key: null, live: ['a'] }), null);
});

test('the queue keeps its order, takes nothing twice, and lets one asked for alone go first', () => {
  const q = queued([], ['a', 'b', 'c'], { auto: true });
  assert.deepEqual(q, [{ id: 'a', auto: true }, { id: 'b', auto: true }, { id: 'c', auto: true }]);
  assert.deepEqual(ids(queued(q, ['c'])), ['c', 'a', 'b']);
  assert.deepEqual(ids(queued(q, ['d'])), ['d', 'a', 'b', 'c']);
  assert.deepEqual(ids(queued(q, ['c', 'e'])), ['a', 'b', 'c', 'e']);
  assert.deepEqual(ids(queued(q, ['d'], { busy: (id) => id === 'd' })), ['a', 'b', 'c']);
});

test('typing reaches a question only after a second without a key', () => {
  assert.equal(quiet({}, 5000, 5000 + QUIET_MS - 1), false);
  assert.equal(quiet({}, 5000, 5000 + QUIET_MS), true);
  assert.equal(quiet({ typedAt: 5900 }, 5000, 5000 + QUIET_MS), false);
  assert.equal(quiet({ typedAt: 5900 }, 5000, 5900 + QUIET_MS), true);
  assert.equal(quiet({ typedAt: 100 }, 5000, 5100), false);
});

test('one running elsewhere is never started', () => {
  const p = plan({ records: records(rec('a'), rec('b')), elsewhere: new Set(['a']) });
  assert.deepEqual(hows(p), { a: ['elsewhere', 'elsewhere'], b: ['auto', 'restart'] });
});

test('only what is stopped: not the running, the closed or the ended', () => {
  const p = plan({ records: records(rec('run'), rec('closed', { closed: 5 }), rec('ended', { exited: { exitCode: 0 } }), rec('logout', { exited: { exitCode: 143 } })), running: new Set(['run']) });
  assert.deepEqual(ids(p), ['logout']);
});

test('the staged one first, then the one typed into, then pinned, then by place with 0 after 9', () => {
  const all = records(rec('p0', { slot: 0 }), rec('p11', { slot: 11 }), rec('p2', { slot: 2 }), rec('p1', { slot: 1 }), rec('pin', { slot: 9 }), rec('typed', { slot: 7 }), rec('stage', { slot: 8 }), rec('pin2', { slot: 5 }), rec('none'));
  const p = plan({ records: all, stage: 'stage', typing: 'typed', pinned: ['pin', 'pin2'] });
  assert.deepEqual(ids(p), ['stage', 'typed', 'pin2', 'pin', 'p1', 'p2', 'p0', 'p11', 'none']);
});

test('text kept from an earlier restore stays beside the draft, once', () => {
  assert.equal(olderText({ unsent: 'new', unrestored: 'old' }), 'old');
  assert.equal(olderText({ unsent: 'new', unrestored: 'old\n\nnew' }), 'old');
  assert.equal(olderText({ unsent: 'new', unrestored: 'new' }), null);
  assert.equal(olderText({ unsent: '', unrestored: 'old' }), null);
  assert.equal(olderText({ unsent: 'new', unrestored: null }), null);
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
  assert.equal(offered, '2 terminals stopped. Lost: a: a turn in progress. Unsent text is saved for b and goes back. Click here to bring them all back; going to one by its number or a click brings back that one.');
  assert.equal(goneLine([{ ...x('c', 'elsewhere'), host: 'Ghostty' }]), 'c is running in Ghostty; once it has ended there, click it to bring it back.');
  assert.equal(goneLine([{ ...x('c', 'elsewhere'), host: null }]), 'c is running outside the desk; once it has ended there, click it to bring it back.');
  assert.equal(goneLine([]), null);
});
