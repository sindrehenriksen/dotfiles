import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyData, SHIFT_ENTER, ESCAPE, isTick, wheelRows, wheelAction, shellEscape, dropText, pasteData, openable, isWheelData, clickTarget, cardClick, dragged, landing, strayPress, isMouseReport } from '../lib/input.mjs';

const key = (k, mods = {}) => ({ type: 'keydown', key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods });

test('Shift + Return is a newline and Esc is CSI 27 u in a Claude Code session, both left alone in a shell and an editor', () => {
  assert.equal(keyData(key('Enter', { shiftKey: true }), 'claude'), SHIFT_ENTER);
  assert.equal(keyData(key('Enter', { shiftKey: true }), 'shell'), null);
  assert.equal(keyData(key('Enter', { shiftKey: true }), 'editor'), null);
  assert.equal(keyData(key('Enter'), 'claude'), null);
  assert.equal(keyData(key('Enter', { shiftKey: true, altKey: true }), 'claude'), null);
  assert.equal(keyData(key('Enter', { shiftKey: true, isComposing: true }), 'claude'), null);
  assert.equal(keyData(key('Escape'), 'claude'), ESCAPE);
  assert.equal(keyData(key('Escape'), 'shell'), null);
  assert.equal(keyData(key('Escape'), 'editor'), null);
  assert.equal(keyData(key('Escape', { altKey: true }), 'claude'), null);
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

// Ghostty 1.4's own cases (macos/Tests/NSPasteboardTests.swift), and every
// character Ghostty.Shell.escape escapes.
test('a dropped file is its path escaped as Ghostty escapes it; several are joined by a space', () => {
  assert.equal(shellEscape('/Users/test/document.txt'), '/Users/test/document.txt');
  assert.equal(shellEscape('/Users/test/my file (1).txt'), String.raw`/Users/test/my\ file\ \(1\).txt`);
  assert.equal(shellEscape('\\ ()[]{}<>"\'`!#$&;|*?\t'), String.raw`\\\ \(\)\[\]\{\}\<\>\"\'\`\!\#\$\&\;\|\*\?` + '\\\t');
  // What a shell leaves alone stays as it is: no quotes, no escaped tilde,
  // dash, dot, comma, colon, equals, plus, at or percent.
  assert.equal(shellEscape('/tmp/a-b_c.d,e:f=g+h@i%j~k'), '/tmp/a-b_c.d,e:f=g+h@i%j~k');
  assert.equal(shellEscape('/tmp/Skjermbilde 2026-12-15 kl. 09.14.02.png'), String.raw`/tmp/Skjermbilde\ 2026-12-15\ kl.\ 09.14.02.png`);
  assert.equal(dropText({ paths: ['/Users/test/a.txt', '/Users/test/b c.txt'] }), String.raw`/Users/test/a.txt /Users/test/b\ c.txt`);
  // Dropped text goes in unescaped, as Ghostty pastes a string.
  assert.equal(dropText({ text: 'echo $HOME' }), 'echo $HOME');
  assert.equal(dropText({ paths: ['/x'], text: 'ignored' }), '/x');
  assert.equal(dropText({}), '');
});

test('a drop goes in as a paste: bracketed when the program asked for it, newlines as CR', () => {
  assert.equal(pasteData('/tmp/a\\ b.png', true), '\x1b[200~/tmp/a\\ b.png\x1b[201~');
  assert.equal(pasteData('/tmp/a\\ b.png', false), '/tmp/a\\ b.png');
  assert.equal(pasteData('one\ntwo\r\nthree', false), 'one\rtwo\rthree');
});

test('a link opens only for http, https and mailto, and the log keeps its scheme and host', () => {
  assert.deepEqual(openable('https://example.slack.com/archives/C1/p2?thread_ts=3'), { scheme: 'https', host: 'example.slack.com' });
  assert.deepEqual(openable('http://localhost:5173/x'), { scheme: 'http', host: 'localhost' });
  assert.deepEqual(openable('mailto:Someone@Example.org?subject=hi'), { scheme: 'mailto', host: 'example.org' });
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'vscode://file/x', 'slack://open', 'ssh://host', 'data:text/html,x', 'https://', 'not a url', '']) assert.equal(openable(bad), null, bad);
});

test('what the wheel may send a card it scrolls: wheel reports and up and down arrows, nothing else', () => {
  assert.ok(isWheelData('\x1b[<64;10;5M\x1b[<64;10;5M'));
  assert.ok(isWheelData('\x1b[<65;1;1M'));
  assert.ok(isWheelData('\x1b[<80;3;4M'));
  assert.ok(isWheelData('\x1b[M`!!'));
  assert.ok(isWheelData('\x1b[A\x1b[A\x1bOB'));
  assert.ok(!isWheelData('\x1b[<0;10;5M'));
  assert.ok(!isWheelData('\x1b[<64;10;5Mrm -rf ~\r'));
  assert.ok(!isWheelData('\r'));
  assert.ok(!isWheelData('\x1b[C'));
  assert.ok(!isWheelData(''));
});

test('a click acts on the card its press started on; the second of a double click on none', () => {
  const down = { id: 'a', fold: false, href: null };
  assert.equal(clickTarget({ down, detail: 1 }), down);
  assert.equal(clickTarget({ down, detail: 2 }), null);
  assert.equal(clickTarget({ down, detail: 3 }), null);
  assert.equal(clickTarget({ down: null, detail: 1 }), null);
});

test('a mouse report in any encoding is one; typing, keys and pastes are not', () => {
  for (const r of ['\x1b[<0;10;5M', '\x1b[<0;10;5m', '\x1b[<32;11;5M', '\x1b[32;10;5M', '\x1b[M #%']) assert.ok(isMouseReport(r), JSON.stringify(r));
  for (const r of ['a', '\r', '\x1b[A', '\x1b[<0;10;5Mrm -rf ~\r', '\x1b[200~text\x1b[201~', '']) assert.ok(!isMouseReport(r), JSON.stringify(r));
});

test('a click on a card puts it on the stage, but for its pin and the terminal an open card shows', () => {
  const at = (x) => cardClick({ pin: false, head: false, open: false, ...x });
  assert.equal(at({}), 'stage');
  assert.equal(at({ head: true }), 'stage');
  assert.equal(at({ open: true, head: true }), 'stage');
  assert.equal(at({ open: true }), 'type');
  assert.equal(at({ pin: true, head: true }), 'fold');
  assert.equal(at({ pin: true, head: true, open: true }), 'fold');
});

test('the second press of a double click reaches nothing once the first has moved the cards', () => {
  const at = (last, id = 'a', detail = 2) => strayPress({ detail, last, id });
  assert.equal(at({ id: 'a', kind: 'stage' }), true);
  assert.equal(at({ id: 'a', kind: 'stage' }, 'b'), true);
  assert.equal(at({ id: 'a', kind: 'fold' }, 'b', 3), true);
  // Typed into a card's terminal, the same card is pressed again to select there.
  assert.equal(at({ id: 'a', kind: 'type' }), false);
  assert.equal(at({ id: 'a', kind: 'type' }, 'b'), true);
  // A session staged from the overview, which is gone: whatever is there now.
  assert.equal(at({ id: 'a', kind: 'view' }), true);
  assert.equal(at({ id: 'a', kind: 'view' }, null), true);
  // A first press, or one after a press that clicked nothing.
  assert.equal(at({ id: 'a', kind: 'stage' }, 'a', 1), false);
  assert.equal(at(null), false);
});

test('a jitter in a press is no drag', () => {
  const down = { x: 100, y: 100 };
  assert.equal(dragged(down, { x: 100, y: 100 }), false);
  assert.equal(dragged(down, { x: 102, y: 101 }), false);
  assert.equal(dragged(down, { x: 104, y: 100 }), true);
  assert.equal(dragged(down, { x: 97, y: 99 }), true);
  // On a head, a drag swaps the card's place, so a sloppier click stays one.
  const head = { ...down, head: true };
  assert.equal(dragged(head, { x: 106, y: 103 }), false);
  assert.equal(dragged(head, { x: 110, y: 100 }), true);
});

test('a dragged card lands on another place, not its own and not outside the cards', () => {
  assert.equal(landing(2, 5), 5);
  assert.equal(landing(2, 0), 0);
  assert.equal(landing(2, 2), null);
  assert.equal(landing(2, null), null);
});
