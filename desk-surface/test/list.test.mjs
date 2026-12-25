import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listTyping, G_MS, STILL_MS, AGAIN_MS } from '../lib/list.mjs';

const LETTERS = { j: 'down', k: 'up', g: 'go', c: 'comment', G: 'last', '\n': 'open' };
// Each press of `text`, `every` ms apart, and what it came to; g acts when it
// has stood alone.
function typed(text, every, l = listTyping(), t = 1000) {
  const did = [];
  for (const c of text) {
    const r = l.press({ key: LETTERS[c] ?? null, code: c, types: true }, t);
    if (every > G_MS && r === 'wait') did.push(l.due() ? 'go' : null);
    else did.push(r);
    t += every;
  }
  return did;
}

test('a letter with no meaning, or one after g, makes all that follows stray', () => {
  assert.deepEqual(typed('jax\n', 30), ['down', 'stray', 'stray', 'stray']);
  assert.deepEqual(typed('go\n', 80), ['wait', 'stray', 'stray']);
  assert.deepEqual(typed('gj', 80), ['wait', 'stray']);
  assert.deepEqual(typed('g\n', 80), ['wait', 'stray']);
});

test('g acts once it has stood alone, and gg is a key of its own', () => {
  assert.deepEqual(typed('gj', G_MS + 1), ['go', 'down']);
  assert.deepEqual(typed('ggj', 50), ['wait', 'first', 'down']);
  const l = listTyping();
  l.press({ key: 'go' }, 0);
  l.reset();
  assert.equal(l.due(), false, 'a chord in between takes it back');
});

test('moving, Return and a comment wait for nothing', () => {
  assert.deepEqual(typed('jjk\nc', 30), ['down', 'down', 'up', 'open', 'comment']);
});

test('stray typing ends when the hand has been still, counted from the last press', () => {
  const l = listTyping();
  assert.equal(l.press({ key: null, types: true }, 0), 'stray');
  assert.equal(l.press({ key: 'down' }, STILL_MS - 1), 'stray');
  assert.equal(l.press({ key: 'down' }, 2 * STILL_MS - 2), 'stray');
  assert.equal(l.press({ key: 'down' }, 3 * STILL_MS), 'down');
  l.refused(5000);
  assert.equal(l.press({ key: 'open' }, 5001), 'stray');
  assert.equal(l.press({ key: 'leave' }, 5002), 'leave');
  assert.equal(l.straying(5003), false);
});

test('a key held, or one that types nothing, is not typing', () => {
  const l = listTyping();
  assert.equal(l.press({ key: null, types: true, held: true }, 0), null);
  assert.equal(l.press({ key: null }, 1), null);
  assert.equal(l.press({ key: 'down' }, 2), 'down');
});

test('with nothing in the list every press but Esc is stray', () => {
  const l = listTyping();
  assert.equal(l.press({ key: 'open', empty: true }, 0), 'stray');
  assert.equal(l.press({ key: 'leave', empty: true }, 1), 'leave');
});

test('the Esc or Return that left is the list\'s for a second or until another key, and any key while held', () => {
  const l = listTyping();
  const left = (code) => (l.press({ key: 'leave', code }, 0), l.leave(0));
  left('Escape');
  assert.equal(l.again({ code: 'Escape' }, AGAIN_MS - 1), true);
  assert.equal(l.again({ code: 'Escape', isAutoRepeat: true }, 9 * AGAIN_MS), true);
  assert.equal(l.again({ code: 'Escape' }, 9 * AGAIN_MS), false);
  left('Escape');
  assert.equal(l.again({ code: 'KeyA' }, 10), false);
  assert.equal(l.again({ code: 'Escape' }, 20), false);
  left('KeyG');
  assert.equal(l.again({ code: 'KeyG', isAutoRepeat: true }, 600), true);
  assert.equal(l.again({ code: 'KeyG' }, 700), false, 'a letter is a word\'s');
  // Left by something else: a click, a chord.
  l.press({ key: 'open', code: 'Enter' }, 0);
  l.stayed();
  l.leave(10);
  assert.equal(l.again({ code: 'Enter' }, 11), false);
});
