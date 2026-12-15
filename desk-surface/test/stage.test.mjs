import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReport, fit, typeahead, ptySize, resizes, ringSizes, strayed } from '../lib/stage.mjs';

test('answers the stage terminal gives to terminal queries are reports', () => {
  for (const r of [
    '\x1b[12;40R', // cursor position
    '\x1b[?1;2c', // primary device attributes
    '\x1b[>0;276;0c', // secondary device attributes
    '\x1b]10;rgb:ffff/ffff/ffff\x1b\\', // foreground colour
    '\x1b]11;rgb:0000/0000/0000\x07', // background colour
    '\x1b[?2004;1$y', // mode report
    '\x1bP>|xterm.js(5.5.0)\x1b\\', // version
    '\x1bP1$r0m\x1b\\', // setting report
    '\x1b[8;40;120t', // text area size
  ]) {
    assert.equal(isReport(r), true, JSON.stringify(r));
  }
});

test('typing, pastes, focus and mouse reports are not', () => {
  for (const r of ['a', '\r', '\x1b', '\x13', '\x1b[A', '\x1b[200~hello\x1b[201~', '\x1b[I', '\x1b[O', '\x1b[<0;10;5M', '\x1b[13;2u']) {
    assert.equal(isReport(r), false, JSON.stringify(r));
  }
});

test('fit: whole cells that fit the stage, never below a floor', () => {
  assert.deepEqual(fit({ width: 1210, height: 805 }, { width: 8, height: 17 }), { cols: 151, rows: 47 });
  assert.deepEqual(fit({ width: 10, height: 10 }, { width: 8, height: 17 }), { cols: 20, rows: 5 });
});

test('typing between Cmd + t and the new slot is held for the new slot, in order', () => {
  const t = typeahead();
  assert.equal(t.hold('l'), false);
  t.start();
  assert.equal(t.hold('l'), true);
  assert.equal(t.hold('s\r'), true);
  assert.deepEqual(t.end(), ['l', 's\r']);
  assert.equal(t.hold('x'), false);
  assert.deepEqual(t.end(), []);
});

test("an editor's or a shell's pty takes its card's size off the stage, and the stage's on it", () => {
  const grid = { cols: 140, rows: 60 };
  const card = { cols: 150, rows: 20 };
  for (const kind of ['editor', 'shell']) {
    assert.deepEqual(ptySize({ id: 'n', kind, stage: 'a', typing: null, grid, card }), card, kind);
    assert.deepEqual(ptySize({ id: 'n', kind, stage: 'a', typing: 'n', grid, card }), card, `${kind} typed into`);
    assert.deepEqual(ptySize({ id: 'n', kind, stage: 'n', typing: null, grid, card }), grid, `${kind} staged`);
  }
  // A card not measured yet keeps the stage's size.
  assert.deepEqual(ptySize({ id: 'n', kind: 'editor', stage: 'a', typing: null, grid, card: null }), grid);
});

test("a Claude Code session's pty takes its card's size only while its card is typed into", () => {
  const grid = { cols: 140, rows: 60 };
  const card = { cols: 150, rows: 20 };
  assert.deepEqual(ptySize({ id: 'c', kind: 'claude', stage: 'a', typing: 'c', grid, card }), card);
  assert.deepEqual(ptySize({ id: 'c', kind: 'claude', stage: 'a', typing: null, grid, card }), grid);
  assert.deepEqual(ptySize({ id: 'c', kind: 'claude', stage: 'a', typing: 'other', grid, card }), grid);
});

test('one resize per pty per change: an unchanged size sends nothing', () => {
  const applied = new Map([['a', { cols: 140, rows: 60 }], ['n', { cols: 140, rows: 60 }]]);
  const sizes = { a: { cols: 140, rows: 60 }, n: { cols: 150, rows: 20 } };
  const first = resizes(['a', 'n'], applied, (id) => sizes[id]);
  assert.deepEqual(first, [['n', { cols: 150, rows: 20 }]]);
  for (const [id, size] of first) applied.set(id, size);
  assert.deepEqual(resizes(['a', 'n'], applied, (id) => sizes[id]), []);
  // Nothing is known of the stage yet: nothing is sent.
  assert.deepEqual(resizes(['x'], new Map(), () => null), []);
});

test("on what the window does, a pty is compared with its size on the server, not the window's cache", () => {
  const applied = new Map([['a', { cols: 140, rows: 60 }], ['n', { cols: 140, rows: 60 }]]);
  const actual = new Map([['a', { cols: 71, rows: 53 }], ['n', { cols: 140, rows: 60 }]]);
  const want = () => ({ cols: 140, rows: 60 });
  assert.deepEqual(resizes(['a', 'n'], applied, want), []);
  assert.deepEqual(resizes(['a', 'n'], applied, want, actual), [['a', { cols: 140, rows: 60 }]]);
  // One the server has not said a size for yet is compared with the cache.
  assert.deepEqual(resizes(['a', 'x'], new Map([['x', { cols: 1, rows: 1 }]]), want, new Map([['a', { cols: 140, rows: 60 }]])), [['x', { cols: 140, rows: 60 }]]);
});

test("a ring replays at the sizes it was written at, as far as the server's record of them reaches", () => {
  const known = [{ at: 100, cols: 120, rows: 40 }, { at: 500, cols: 80, rows: 20 }, { at: 900, cols: 120, rows: 40 }];
  // The ring holds output 300 to 1000: it starts at 120x40, then two changes.
  assert.deepEqual(ringSizes(known, 1000, 700), [{ at: 0, cols: 120, rows: 40 }, { at: 200, cols: 80, rows: 20 }, { at: 600, cols: 120, rows: 40 }]);
  // A ring older than the record starts at the size first recorded.
  assert.deepEqual(ringSizes(known, 1000, 1000), [{ at: 100, cols: 120, rows: 40 }, { at: 500, cols: 80, rows: 20 }, { at: 900, cols: 120, rows: 40 }]);
  // Output after the last resize the record knows of.
  assert.deepEqual(ringSizes(known, 1500, 400), [{ at: 0, cols: 120, rows: 40 }]);
});

test('a pty another window resized is given its size again once the difference has held for two polls', () => {
  const applied = new Map([['notes', { cols: 144, rows: 66 }], ['c', { cols: 144, rows: 66 }]]);
  const cards = [{ id: 'notes', cols: 71, rows: 53 }, { id: 'c', cols: 144, rows: 66 }];
  const first = strayed(cards, applied, new Map());
  assert.deepEqual(first.heal, []);
  const second = strayed(cards, applied, first.seen);
  assert.deepEqual(second.heal, [['notes', '71x53']]);
  // A redraw nudge, there and back between two polls, is left alone.
  const nudged = strayed([{ id: 'c', cols: 143, rows: 66 }], applied, new Map());
  assert.deepEqual(strayed([{ id: 'c', cols: 144, rows: 66 }], applied, nudged.seen).heal, []);
  // A pty this window has not sized is not its to heal.
  assert.deepEqual(strayed([{ id: 'x', cols: 10, rows: 5 }], applied, new Map([['x', '10x5']])).heal, []);
});
