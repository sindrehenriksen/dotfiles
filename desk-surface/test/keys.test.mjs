import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SLOTS, NOTES_KEY, STRIP_KEY, MOVE_KEY, slotOf, action, chord } from '../lib/keys.mjs';

const down = (code, mods = {}) => ({ type: 'keyDown', code, key: '', control: false, alt: false, shift: false, meta: false, isAutoRepeat: false, ...mods });

test('slot keys follow where the digits live on Programmer Dvorak, and the 0 key is the notes\'', () => {
  // The symbol each key types unshifted; Shift on it gives the slot's digit.
  assert.deepEqual(
    SLOTS.map((s) => [s.slot, s.symbol, s.code]),
    [
      [1, '(', 'Digit5'],
      [2, ')', 'Digit8'],
      [3, '}', 'Digit4'],
      [4, '+', 'Digit9'],
      [5, '{', 'Digit3'],
      [6, ']', 'Digit0'],
      [7, '[', 'Digit2'],
      [8, '!', 'Minus'],
      [9, '=', 'Digit6'],
    ],
  );
  assert.deepEqual([NOTES_KEY.slot, NOTES_KEY.symbol, NOTES_KEY.code], [0, '*', 'Digit7']);
});

test('the move key is no slot key and none of the keys beside them', () => {
  assert.equal(slotOf(MOVE_KEY.code), null);
  assert.notEqual(MOVE_KEY.code, STRIP_KEY.code);
  assert.notEqual(MOVE_KEY.code, NOTES_KEY.code);
});

test('every slot key is a distinct physical key; the notes and strip keys are not slots', () => {
  assert.equal(new Set(SLOTS.map((s) => s.code)).size, 9);
  assert.equal(slotOf('Digit7'), null);
  assert.equal(slotOf('Digit1'), null);
  assert.equal(slotOf('Equal'), null);
  assert.equal(slotOf('Backquote'), null);
});

test('Ctrl + a slot key, unshifted, puts that slot on the stage', () => {
  assert.deepEqual(action(down('Digit5', { control: true, key: '(' })), { type: 'focus', slot: 1 });
  assert.deepEqual(action(down('Digit6', { control: true, key: '=' })), { type: 'focus', slot: 9 });
});

test('binding is by position: the character the key types does not matter', () => {
  assert.deepEqual(action(down('Digit5', { control: true, key: '5' })), { type: 'focus', slot: 1 });
  assert.deepEqual(action(down('Digit5', { control: true, key: 'x' })), { type: 'focus', slot: 1 });
});

test('Shift, Cmd or a non-slot key leaves the press to the terminal', () => {
  assert.equal(action(down('Digit5', { control: true, shift: true })), null);
  assert.equal(action(down('Digit5', { control: true, meta: true })), null);
  assert.equal(action(down('Digit5')), null);
  assert.equal(action(down('KeyS', { control: true, key: 's' })), null);
  assert.equal(action(down('Backquote', { control: true })), null);
  assert.equal(action(down('Digit1', { control: true, alt: true })), null);
});

test('the 0 key is the notes\' place: Ctrl stages them, Opt opens their card, a move to it moves nothing', () => {
  assert.deepEqual(action(down('Digit7', { control: true, key: '*' })), { type: 'notes' });
  assert.deepEqual(action(down('Digit7', { alt: true })), { type: 'open', slot: 0 });
  assert.deepEqual(action(down('Digit7', { key: '*' }), { moving: true }), { type: 'move', slot: 0 });
  assert.equal(action(down('Digit7', { control: true, shift: true })), null);
  assert.equal(action(down('Digit7')), null);
});

test('Ctrl + & shows or hides the strip; # is no longer the window\'s', () => {
  assert.deepEqual(action(down('Digit1', { control: true, key: '&' })), { type: 'strip' });
  assert.equal(action(down('Equal', { control: true, key: '#' })), null);
});

test('Cmd + m starts a move; with other modifiers it is not the window\'s', () => {
  assert.deepEqual(action(down('KeyM', { meta: true, key: 'm' })), { type: 'move' });
  assert.equal(action(down('KeyM', { meta: true, shift: true })), null);
  assert.equal(action(down('KeyM', { meta: true, control: true })), null);
  assert.equal(action(down('KeyM', { control: true })), null);
  assert.equal(action(down('KeyM')), null);
});

test('while a move waits, a plain slot key finishes it, Esc cancels, and other keys cancel and pass on', () => {
  const moving = { moving: true };
  assert.deepEqual(action(down('Digit8', { key: ')' }), moving), { type: 'move', slot: 2 });
  assert.deepEqual(action(down('Minus', { key: '!' }), moving), { type: 'move', slot: 8 });
  assert.deepEqual(action(down('Escape'), moving), { type: 'cancel' });
  // A slot key with a modifier does what it always does, and the move is off.
  assert.deepEqual(action(down('Digit8', { control: true }), moving), { type: 'focus', slot: 2 });
  assert.deepEqual(action(down('Digit8', { alt: true }), moving), { type: 'open', slot: 2 });
  assert.deepEqual(action(down('Digit8', { shift: true }), moving), { type: 'cancel', pass: true });
  assert.deepEqual(action(down('KeyA', { key: 'a' }), moving), { type: 'cancel', pass: true });
  assert.equal(action(down('MetaLeft', { meta: true }), moving), null);
  assert.equal(action(down('ShiftLeft', { shift: true }), moving), null);
  assert.deepEqual(action({ ...down('Escape'), type: 'keyUp' }, moving), { type: 'none' });
  assert.deepEqual(action({ ...down('KeyM', { meta: true }), type: 'keyUp' }), { type: 'none' });
  assert.equal(action(down('Escape')), null);
  assert.equal(action(down('Digit8')), null);
});

test('Ctrl+Tab and Ctrl+Shift+Tab cycle', () => {
  assert.deepEqual(action(down('Tab', { control: true })), { type: 'cycle', dir: 1 });
  assert.deepEqual(action(down('Tab', { control: true, shift: true })), { type: 'cycle', dir: -1 });
  assert.equal(action(down('Tab')), null);
  assert.equal(action(down('Tab', { shift: true })), null);
  assert.equal(action(down('Tab', { control: true, alt: true })), null);
});

test('Opt + a slot key opens the card; Ctrl+Opt + a slot key is not the window\'s', () => {
  assert.equal(action(down('Digit8', { control: true, alt: true })), null);
  assert.deepEqual(action(down('Digit8', { alt: true })), { type: 'open', slot: 2 });
  assert.equal(action(down('Digit8', { alt: true, shift: true })), null);
});

test('key-up and auto-repeat of a bound chord are swallowed without acting', () => {
  assert.deepEqual(action({ ...down('Digit5', { control: true }), type: 'keyUp' }), { type: 'none' });
  assert.deepEqual(action(down('Tab', { control: true, isAutoRepeat: true })), { type: 'none' });
});

test('chord names a press for the key log as it reads on the keyboard, slot keys by their number', () => {
  assert.equal(chord(down('Digit5', { control: true, alt: true, key: '(' })), 'Ctrl + Opt + 1');
  assert.equal(chord(down('Digit7', { control: true, key: '*' })), 'Ctrl + 0');
  assert.equal(chord(down('Tab', { control: true, shift: true, key: 'Tab' })), 'Ctrl + Shift + Tab');
  assert.equal(chord(down('KeyM', { meta: true, key: 'm' })), 'Cmd + m');
  assert.equal(chord(down('KeyX', { meta: true, key: 'q' })), 'Cmd + q');
  assert.equal(chord(down('KeyS', { control: true, shift: true, key: 'S' })), 'Ctrl + Shift + s');
  assert.equal(chord(down('Escape', { key: 'Escape' })), 'Esc');
  assert.equal(chord(down('Equal', { control: true, key: '#' })), 'Ctrl + #');
});

test('a lone modifier press has no chord, so the key log skips it', () => {
  assert.equal(chord(down('ControlLeft', { control: true, key: 'Control' })), null);
  assert.equal(chord(down('MetaLeft', { meta: true, shift: true, key: 'Meta' })), null);
});

test('Cmd + r and Cmd + u arm a restart and an update by the letter typed; the letter alone then acts', () => {
  // On Dvorak, physical KeyO types r and KeyF types u: the letter decides.
  assert.deepEqual(action(down('KeyO', { meta: true, key: 'r' })), { type: 'arm', what: 'restart' });
  assert.deepEqual(action(down('KeyF', { meta: true, key: 'u' })), { type: 'arm', what: 'update' });
  assert.equal(action(down('KeyO', { meta: true, shift: true, key: 'R' })), null);
  assert.equal(action(down('KeyO', { key: 'r' })), null);
  assert.deepEqual(action(down('KeyO', { key: 'r' }), { armed: 'restart' }), { type: 'restart' });
  assert.deepEqual(action(down('KeyF', { key: 'u' }), { armed: 'update' }), { type: 'update' });
  // The other letter, or any other key, cancels and goes on to the stage.
  assert.deepEqual(action(down('KeyF', { key: 'u' }), { armed: 'restart' }), { type: 'cancel', pass: true });
  assert.deepEqual(action(down('Escape', { key: 'Escape' }), { armed: 'update' }), { type: 'cancel' });
  assert.equal(action(down('ShiftLeft', { shift: true, key: 'Shift' }), { armed: 'restart' }), null);
});

test('the holder restarts only by its own letter, confirmed: Cmd + u, h, then h', () => {
  assert.deepEqual(action(down('KeyJ', { key: 'h' }), { armed: 'update' }), { type: 'arm', what: 'holder' });
  assert.deepEqual(action(down('KeyJ', { key: 'h' }), { armed: 'holder' }), { type: 'holder' });
  // The update's own letter never reaches the holder.
  assert.deepEqual(action(down('KeyF', { key: 'u' }), { armed: 'holder' }), { type: 'cancel', pass: true });
  assert.deepEqual(action(down('KeyJ', { key: 'h' }), { armed: 'restart' }), { type: 'cancel', pass: true });
  assert.equal(action(down('KeyJ', { key: 'h' })), null);
  assert.deepEqual(action(down('Escape', { key: 'Escape' }), { armed: 'holder' }), { type: 'cancel' });
});

test('Cmd + t opens a new slot, by the letter typed', () => {
  // On Dvorak, physical KeyK types t.
  assert.deepEqual(action(down('KeyK', { meta: true, key: 't' })), { type: 'new' });
  assert.equal(action(down('KeyK', { meta: true, shift: true, key: 'T' })), null);
  assert.equal(action(down('KeyK', { key: 't' })), null);
});

test('Cmd + w closes the staged slot on its second press; any other key cancels and goes on', () => {
  // On Dvorak, physical Comma types w.
  assert.deepEqual(action(down('Comma', { meta: true, key: 'w' })), { type: 'arm', what: 'close' });
  assert.deepEqual(action(down('Comma', { meta: true, key: 'w' }), { armed: 'close' }), { type: 'close' });
  // The letter alone is typing, not a second press.
  assert.deepEqual(action(down('Comma', { key: 'w' }), { armed: 'close' }), { type: 'cancel', pass: true });
  assert.deepEqual(action(down('KeyC', { control: true, key: 'c' }), { armed: 'close' }), { type: 'cancel', pass: true });
  assert.deepEqual(action(down('Escape', { key: 'Escape' }), { armed: 'close' }), { type: 'cancel' });
  assert.equal(action(down('MetaLeft', { meta: true, key: 'Meta' }), { armed: 'close' }), null);
  // Releasing the first press arms nothing more.
  assert.deepEqual(action({ ...down('Comma', { meta: true, key: 'w' }), type: 'keyUp' }, { armed: 'close' }), { type: 'none' });
  // Another restart or update chord does its own thing instead.
  assert.deepEqual(action(down('KeyO', { meta: true, key: 'r' }), { armed: 'close' }), { type: 'arm', what: 'restart' });
});

test('Ctrl + c, and Cmd + c and Cmd + v, are never the window\'s: the stage gets them', () => {
  for (const code of ['KeyC', 'KeyI']) assert.equal(action(down(code, { control: true, key: 'c' })), null);
  assert.equal(action(down('KeyI', { meta: true, key: 'c' })), null);
  assert.equal(action(down('Period', { meta: true, key: 'v' })), null);
  // Not even while a move waits, though it cancels the move.
  assert.deepEqual(action(down('KeyI', { control: true, key: 'c' }), { moving: true }), { type: 'cancel', pass: true });
});
