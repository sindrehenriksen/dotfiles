import { test } from 'node:test';
import assert from 'node:assert/strict';
import { account, goneLine, lostOf } from '../lib/restore.mjs';

const recs = {
  s1: { id: 's1', name: 'ferry', slot: 1, state: 'idle' },
  s2: { id: 's2', name: 'tides', slot: 2, state: 'permission', stateTool: 'Bash' },
  s3: { id: 's3', slot: 3, state: 'working' },
  s4: { id: 's4', name: 'berth', slot: 4, state: 'choice' },
  sh: { id: 'sh', kind: 'shell', slot: 5, cwd: '/w/harbour' },
};

test('what a session loses with its process, from the state it was last in', () => {
  assert.equal(lostOf(recs.s1), null);
  assert.equal(lostOf(recs.s2), 'a permission prompt for Bash');
  assert.equal(lostOf(recs.s3), 'a turn in progress');
  assert.equal(lostOf(recs.s4), 'a question it asked');
  assert.equal(lostOf(recs.sh), 'what ran in it');
});

test('the account of a restore: what came back where, what did not and why, and what was lost', () => {
  const results = [
    { id: 's1', how: 'resumed', restored: true },
    { id: 's2', how: 'resumed', restored: null },
    { id: 's3', how: 'started again (no transcript)', restored: false, reason: 'never reached an idle prompt box' },
    { id: 's4', refused: 'still running as pid 412' },
    { id: 'sh', how: 'started again in /w/harbour' },
  ];
  assert.equal(
    account(results, recs),
    'back: ferry in 1 (text put back), tides in 2, s3 in 3, shell in 5 (harbour) · not back: berth (still running as pid 412) · lost: tides: a permission prompt for Bash; s3: a turn in progress and unsent text, kept on its card; shell: what ran in it',
  );
});

test('a restore with nothing to bring back says so', () => {
  assert.equal(account([], recs), 'nothing to bring back');
  assert.equal(account([{ id: 's1', skipped: 'running' }], recs), 'nothing to bring back: ferry was running');
});

test('with the holder gone the window says plainly what is lost and what comes back', () => {
  const gone = [recs.s1, { ...recs.s2, unsent: 'half typed' }, recs.s3];
  assert.equal(
    goneLine(gone, 'node cli.mjs restore'),
    '3 terminals stopped with the holder. Lost: tides: a permission prompt for Bash; s3: a turn in progress. Unsent text is saved for tides and goes back. node cli.mjs restore brings them back.',
  );
  assert.equal(goneLine([recs.s1], 'R'), '1 terminal stopped with the holder. Nothing lost. R brings it back.');
});
