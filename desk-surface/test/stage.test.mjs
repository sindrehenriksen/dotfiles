import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReport, fit, typeahead, ptySize, ringSizes, backlog, ptySizes } from '../lib/stage.mjs';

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

test("a pty takes its card's size while the card shows its screen, and the stage's on the stage", () => {
  const grid = { cols: 140, rows: 60 };
  const card = { cols: 150, rows: 20 };
  assert.deepEqual(ptySize({ id: 'n', stage: 'a', grid, card }), card);
  assert.deepEqual(ptySize({ id: 'n', stage: 'n', grid, card }), grid);
  // A card not measured, or not showing its screen (a session's summary),
  // keeps the stage's size.
  assert.deepEqual(ptySize({ id: 'n', stage: 'a', grid, card: null }), grid);
  assert.equal(ptySize({ id: 'n', stage: 'a', grid: null, card }), null);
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

test('typing while the server is away is held in order, per terminal, and sent once each can take it', () => {
  const b = backlog();
  for (const [id, data, at] of [['a', 'he', 0], ['b', 'x', 10], ['a', 'llo', 20], ['a', '\r', 30]]) assert.deepEqual(b.push(id, data, at), []);
  assert.equal(b.has('a'), true);
  assert.equal(b.has('c'), false);
  // The server back, only 'a' watched again yet: its chunks go, in order; 'b' waits.
  let r = b.take((id) => id === 'a', { now: 1000 });
  assert.deepEqual(r.send.map((x) => x.data), ['he', 'llo', '\r']);
  assert.deepEqual([r.lost, b.size()], [[], 1]);
  // Once the window has watched every terminal, one still not ready is lost, and said.
  r = b.take(() => false, { now: 1100, final: true });
  assert.deepEqual([r.send, r.lost], [[], [{ id: 'b', chars: 1 }]]);
  assert.equal(b.size(), 0);
});

test('held typing is bounded: past the size, what follows is cut off until it is sent; past the age, it is lost', () => {
  const b = backlog({ maxChars: 10, maxMs: 60000 });
  b.push('a', 'abcdefgh', 0);
  b.push('a', 'ijk', 1);
  // Cut off: nothing after the overflow goes ahead of it either.
  b.push('a', 'l', 2);
  let r = b.take(() => true, { now: 3 });
  assert.deepEqual(r.send.map((x) => x.data), ['abcdefgh']);
  assert.deepEqual(r.lost, [{ id: 'a', chars: 4, cut: true }]);
  assert.equal(b.has('a'), false);
  // A minute old by the time it could go: lost, never typed late.
  b.push('a', 'old', 0);
  b.push('b', 'new', 59000);
  r = b.take(() => true, { now: 61000 });
  assert.deepEqual(r.send.map((x) => x.data), ['new']);
  assert.deepEqual(r.lost, [{ id: 'a', chars: 3 }]);
  // Expiry is reported by a push too, so a server that stays away still says it.
  b.push('a', 'x', 0);
  assert.deepEqual(b.push('a', 'y', 70000), [{ id: 'a', chars: 1 }]);
});

// The terminals as their ptys are, with what a step of the window sends them.
function ptys(sizes) {
  const terms = () => Object.entries(sizes).map(([id, s]) => ({ id, ...s }));
  return {
    // The ids whose pty changed size.
    step({ stage, grid, cards = {}, keep = false }) {
      const { send } = ptySizes({ terms: terms(), stage, grid, cards, keep });
      const changed = Object.entries(send).filter(([id, s]) => s.cols !== sizes[id].cols || s.rows !== sizes[id].rows);
      for (const [id, s] of changed) sizes[id] = s;
      return changed.map(([id]) => id);
    },
    size: (id) => sizes[id],
  };
}

test('the topics view resizes the terminal on the stage and leaves the others at their size', () => {
  const cardsGrid = { cols: 91, rows: 39 };
  const topicsGrid = { cols: 111, rows: 49 };
  const open = { cols: 73, rows: 20 };
  const p = ptys({ a: cardsGrid, b: cardsGrid, c: open });
  const topics = (stage, cards) => p.step({ stage, grid: topicsGrid, cards, keep: true });
  const cards = (stage) => p.step({ stage, grid: cardsGrid, cards: { c: open } });
  assert.deepEqual(topics('a'), ['a']);
  // Back and forth: the staged one alone.
  assert.deepEqual(cards('a'), ['a']);
  assert.deepEqual(topics('a'), ['a']);
  // Staging takes one resize, the first time, and none back.
  assert.deepEqual(topics('b'), ['b']);
  assert.deepEqual(topics('a'), []);
  assert.deepEqual(topics('b'), []);
  // A card's size is kept, too, until it is staged.
  assert.deepEqual(p.size('c'), open);
  // The cards view brings those staged meanwhile to its own stage size.
  assert.deepEqual(cards('b').sort(), ['a', 'b']);
});

test('the page is told what size each terminal has, resized or not', () => {
  const grid = { cols: 111, rows: 49 };
  const terms = [{ id: 'a', cols: 91, rows: 39 }, { id: 'b', cols: 120, rows: 40 }, { id: 'c', cols: 91, rows: 39 }];
  const r = ptySizes({ terms, stage: 'a', grid, cards: { c: { cols: 73, rows: 20 } }, keep: true });
  assert.deepEqual(r.send, { a: grid, c: { cols: 73, rows: 20 } });
  assert.deepEqual(r.show, { a: grid, b: { cols: 120, rows: 40 }, c: { cols: 73, rows: 20 } });
});
