import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyData, SHIFT_ENTER, isTick, wheelRows, wheelAction } from '../lib/input.mjs';

const key = (k, mods = {}) => ({ type: 'keydown', key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods });

test('Shift + Return is a newline in a Claude Code session, and stays Return in a shell and the notes', () => {
  assert.equal(keyData(key('Enter', { shiftKey: true }), 'claude'), SHIFT_ENTER);
  assert.equal(keyData(key('Enter', { shiftKey: true }), 'shell'), null);
  assert.equal(keyData(key('Enter', { shiftKey: true }), 'notes'), null);
  assert.equal(keyData(key('Enter'), 'claude'), null);
  assert.equal(keyData(key('Enter', { shiftKey: true, altKey: true }), 'claude'), null);
  assert.equal(keyData(key('Enter', { shiftKey: true, isComposing: true }), 'claude'), null);
});

// Measured with Electron's own wheel events in xterm.js 6.0.0 at a 16 px
// cell: a 40 px tick sent 0.7 wheel reports, a trackpad's 120 px two.
const cell = 16;
const tick = (dy, ticks = Math.sign(dy)) => ({ deltaY: dy, deltaMode: 0, wheelDeltaY: -ticks * 120 });
const pad = (dy) => ({ deltaY: dy, deltaMode: 0, wheelDeltaY: -Math.round(dy * 3) });
const sum = (events, opts) => {
  let pending = 0;
  let rows = 0;
  for (const e of events) {
    const r = wheelRows(pending, e, { cell, ...opts });
    rows += r.rows;
    pending = r.pending;
  }
  return rows;
};

test('a wheel tick is told from a trackpad by its wheelDeltaY', () => {
  assert.equal(isTick(tick(-4)), true);
  assert.equal(isTick(tick(-120, 1)), true);
  assert.equal(isTick(pad(-6)), false);
  assert.equal(isTick(pad(-7)), false);
  assert.equal(isTick({ deltaY: 3, deltaMode: 1 }), true);
});

test('a wheel tick scrolls three rows as in Ghostty, a slow one too, and faster ticks more', () => {
  assert.equal(sum([tick(-4)]), -3);
  assert.equal(sum([tick(40)]), 3);
  assert.equal(sum(Array(10).fill(tick(-4))), -30);
  assert.equal(sum([tick(-200, -2)]), -15);
  assert.equal(sum([tick(-4)], { scroll: { discrete: 1, precision: 1 } }), -1);
});

test('a trackpad scrolls a row per cell height of travel on a Retina screen, twice that on a 1x one', () => {
  assert.equal(sum(Array(20).fill(pad(-6)), { dpr: 2 }), -7);
  assert.equal(sum(Array(20).fill(pad(6)), { dpr: 2 }), 7);
  assert.equal(sum(Array(20).fill(pad(-6)), { dpr: 1 }), -15);
  // The fraction carries over: four 4 px moves make one row on a Retina screen.
  assert.equal(sum(Array(4).fill(pad(-4)), { dpr: 2 }), -1);
});

test('rows become wheel reports, arrow keys or scrollback, as the program on screen asked', () => {
  assert.deepEqual(wheelAction(-3, { mouse: true, alternate: true }), { reports: 3, up: true });
  assert.deepEqual(wheelAction(2, { mouse: false, alternate: true, appCursor: true }), { keys: '\x1bOB\x1bOB' });
  assert.deepEqual(wheelAction(-1, { mouse: false, alternate: true, appCursor: false }), { keys: '\x1b[A' });
  assert.deepEqual(wheelAction(-3, { mouse: false, alternate: false }), { scroll: -3 });
  assert.equal(wheelAction(0, { mouse: true }), null);
});
