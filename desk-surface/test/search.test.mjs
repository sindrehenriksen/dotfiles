import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logicalLines, matches, snippet } from '../lib/search.mjs';

test("a wrapped row joins the line above it, which keeps its first row", () => {
  const rows = [{ text: 'one' }, { text: 'two that wr' }, { text: 'aps on', wrapped: true }, { text: 'three' }];
  assert.deepEqual(logicalLines(rows), [
    { row: 0, text: 'one' },
    { row: 1, text: 'two that wraps on' },
    { row: 3, text: 'three' },
  ]);
});

test('matches top to bottom, ignoring case, each occurrence on a line, a match across a wrap included', () => {
  const lines = logicalLines([{ text: 'PR 1171 and pr 1171' }, { text: 'nothing' }, { text: 'see 11' }, { text: '71 here', wrapped: true }]);
  assert.deepEqual(
    matches(lines, '1171').map(({ row, at }) => [row, at]),
    [[0, 3], [0, 15], [2, 4]],
  );
  assert.deepEqual(matches(lines, 'pr').length, 2);
  assert.deepEqual(matches(lines, 'pr', 1).length, 1);
  assert.deepEqual(matches(lines, ''), []);
});

test('a snippet keeps the match whole and some of what is around it', () => {
  assert.deepEqual(snippet('  short   line here ', 10, 4), { before: 'short ', hit: 'line', after: ' here' });
  const long = `${'a'.repeat(200)}FIND${'b'.repeat(200)}`;
  const s = snippet(long, 200, 4, 40);
  assert.equal(s.hit, 'FIND');
  assert.ok(s.before.startsWith('…') && s.after.endsWith('…'));
  assert.ok(s.before.length + s.hit.length + s.after.length <= 40);
});
