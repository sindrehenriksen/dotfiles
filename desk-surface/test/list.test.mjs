import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listTyping, G_MS, STILL_MS, AGAIN_MS, readTyping } from '../lib/list.mjs';
import { readKey, typedText } from '../lib/keys.mjs';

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
  assert.equal(l.again({ code: 'Escape' }, AGAIN_MS - 1), 'again');
  assert.equal(l.again({ code: 'Escape', isAutoRepeat: true }, 9 * AGAIN_MS), 'again');
  assert.equal(l.again({ code: 'Escape' }, 9 * AGAIN_MS), false);
  left('Escape');
  assert.equal(l.again({ code: 'KeyA' }, 10), false);
  assert.equal(l.again({ code: 'Escape' }, 20), false);
  left('KeyG');
  assert.equal(l.again({ code: 'KeyG', isAutoRepeat: true }, 600), 'again');
  assert.equal(l.again({ code: 'KeyG' }, 700), false, 'a letter is a word\'s');
  // Left by something else: a click, a chord.
  l.press({ key: 'open', code: 'Enter' }, 0);
  l.stayed();
  l.leave(10);
  assert.equal(l.again({ code: 'Enter' }, 11), false);
});

test('the Return of a sentence typed by mistake is stray however late, once', () => {
  const l = listTyping();
  l.press({ key: null, types: true }, 0);
  assert.equal(l.press({ key: 'open' }, 5000), 'stray');
  assert.equal(l.press({ key: 'open' }, 5000 + STILL_MS), 'open');
  l.press({ key: null, types: true }, 9000);
  assert.equal(l.press({ key: 'down' }, 10000), 'down');
  assert.equal(l.press({ key: 'open' }, 10001), 'open', 'a key of the list in between starts afresh');
});

test('a word that g began, typed slowly, reaches nothing where g went', () => {
  const l = listTyping();
  const go = () => {
    l.press({ key: 'go', code: 'KeyG', types: true }, 0);
    assert.equal(l.due(), true);
    l.leave(G_MS);
  };
  go();
  assert.equal(l.again({ code: 'KeyO', types: true }, 400), 'word');
  assert.equal(l.again({ code: 'KeyD', types: true }, 1000), 'word');
  assert.equal(l.again({ code: 'Enter', types: true }, 1600), 'word');
  assert.equal(l.again({ code: 'KeyO', types: true }, 1600 + STILL_MS), false);
  go();
  assert.equal(l.again({ code: 'KeyO', types: true }, STILL_MS), false, 'typed once there');
  go();
  assert.equal(l.again({ code: 'Digit1' }, 400), false, 'a chord');
});

test('a sentence typed with a finished message open is told from its keys', () => {
  // What of `text`, a letter each `every` ms, would do something.
  const acts = (text, every, opts) => {
    const reader = readTyping();
    return [...text].filter((c, i) => {
      const input = { code: { '\n': 'Enter', ' ': 'Space' }[c] ?? `Key${c.toUpperCase()}`, key: c === '\n' ? 'Enter' : c, shift: c !== c.toLowerCase() };
      const key = readKey(input, opts);
      return !reader.stray({ key, code: input.code, types: typedText(input) != null }, 1000 + i * every) && key;
    }).join('');
  };
  for (const every of [0, 60, 250, 600]) assert.equal(acts('make it shorter please\n', every), '', String(every));
  assert.equal(acts('give it time\n', 100), 'g');
  assert.equal(acts('time is it\n', 100), '');
  assert.equal(acts('t', 100, { unknown: true }), 't');
  assert.equal(acts('jji', 0), 'jji');
  assert.equal(acts('ggGoi', 400), 'ggGoi');
  // The sentence's own Return comes to nothing after a stop too.
  const reader = readTyping();
  assert.equal(reader.stray({ key: null, code: 'KeyM', types: true }, 0), true);
  assert.equal(reader.stray({ key: 'open', code: 'Enter', types: true }, 5000), true);
  assert.equal(reader.stray({ key: 'open', code: 'Enter', types: true }, 6000), false);
});

test('Esc closes what is open before it leaves, but leaves at once in the middle of a sentence', () => {
  const l = listTyping();
  const esc = (open, now) => l.press({ key: 'leave', code: 'Escape', open }, now);
  assert.equal(esc(true, 0), 'close');
  assert.equal(esc(false, 10), 'leave');
  assert.equal(l.press({ key: null, types: true }, 100), 'stray');
  assert.equal(esc(true, 200), 'leave');
  assert.equal(l.press({ key: null, types: true }, 1000), 'stray');
  assert.equal(esc(true, 1000 + STILL_MS), 'close', 'once the hand has been still');
});

test('g and then h or l at once is a word', () => {
  for (const key of ['left', 'right']) {
    const l = listTyping();
    assert.equal(l.press({ key: 'go', types: true }, 0), 'wait');
    assert.equal(l.press({ key, types: true }, 100), 'stray');
    assert.equal(l.due(), false);
  }
});
