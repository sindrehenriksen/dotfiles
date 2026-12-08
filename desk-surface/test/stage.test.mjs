import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReport, fit, typeahead } from '../lib/stage.mjs';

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
