import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLACES, STRIP_KEY, MOVE_KEY, placeOf, action, chord, typedText, editKey } from '../lib/keys.mjs';

const down = (code, mods = {}) => ({ type: 'keyDown', code, key: '', control: false, alt: false, shift: false, meta: false, isAutoRepeat: false, ...mods });

test('place keys follow where the digits live on Programmer Dvorak, 0 the tenth', () => {
  // The symbol each key types unshifted; Shift on it gives the place's digit.
  assert.deepEqual(
    PLACES.map((s) => [s.place, s.symbol, s.code]),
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
      [0, '*', 'Digit7'],
    ],
  );
});

test('the move key is no place key and none of the keys beside them', () => {
  assert.equal(placeOf(MOVE_KEY.code), null);
  assert.notEqual(MOVE_KEY.code, STRIP_KEY.code);
});

test('every place key is a distinct physical key; the strip key is no place', () => {
  assert.equal(new Set(PLACES.map((s) => s.code)).size, 10);
  assert.equal(placeOf('Digit1'), null);
  assert.equal(placeOf('Equal'), null);
  assert.equal(placeOf('Backquote'), null);
});

test('Ctrl + a place key, unshifted, puts that place\'s terminal on the stage', () => {
  assert.deepEqual(action(down('Digit5', { control: true, key: '(' })), { type: 'focus', place: 1 });
  assert.deepEqual(action(down('Digit6', { control: true, key: '=' })), { type: 'focus', place: 9 });
});

test('binding is by position: the character the key types does not matter', () => {
  assert.deepEqual(action(down('Digit5', { control: true, key: '5' })), { type: 'focus', place: 1 });
  assert.deepEqual(action(down('Digit5', { control: true, key: 'x' })), { type: 'focus', place: 1 });
});

test('Shift, Cmd or a non-place key leaves the press to the terminal', () => {
  assert.equal(action(down('Digit5', { control: true, shift: true })), null);
  assert.equal(action(down('Digit5', { control: true, meta: true })), null);
  assert.equal(action(down('Digit5')), null);
  assert.equal(action(down('KeyS', { control: true, key: 's' })), null);
  assert.equal(action(down('Backquote', { control: true })), null);
  assert.equal(action(down('Digit1', { control: true, alt: true })), null);
});

test('the 0 key is an ordinary place: Ctrl stages it, Opt opens its card, a move goes there', () => {
  assert.deepEqual(action(down('Digit7', { control: true, key: '*' })), { type: 'focus', place: 0 });
  assert.deepEqual(action(down('Digit7', { alt: true })), { type: 'open', place: 0 });
  assert.deepEqual(action(down('Digit7', { key: '*' }), { moving: true }), { type: 'move', place: 0 });
  assert.equal(action(down('Digit7', { control: true, shift: true })), null);
  assert.equal(action(down('Digit7')), null);
});

test('Ctrl + & shows or hides the strip; # is no longer the window\'s', () => {
  assert.deepEqual(action(down('Digit1', { control: true, key: '&' })), { type: 'strip' });
  assert.equal(action(down('Equal', { control: true, key: '#' })), null);
});

test('Cmd + o changes view; with other modifiers it is not the window\'s', () => {
  assert.deepEqual(action(down('KeyS', { meta: true, key: 'o' })), { type: 'view' });
  assert.equal(action(down('KeyS', { meta: true, shift: true, key: 'O' })), null);
  assert.equal(action(down('KeyS', { control: true, key: 'o' })), null);
});

test('Cmd + m starts a move; with other modifiers it is not the window\'s', () => {
  assert.deepEqual(action(down('KeyM', { meta: true, key: 'm' })), { type: 'move' });
  assert.equal(action(down('KeyM', { meta: true, shift: true })), null);
  assert.equal(action(down('KeyM', { meta: true, control: true })), null);
  assert.equal(action(down('KeyM', { control: true })), null);
  assert.equal(action(down('KeyM')), null);
});

test('while a move waits, a plain place key finishes it, Esc cancels, and other keys cancel and pass on', () => {
  const moving = { moving: true };
  assert.deepEqual(action(down('Digit8', { key: ')' }), moving), { type: 'move', place: 2 });
  assert.deepEqual(action(down('Minus', { key: '!' }), moving), { type: 'move', place: 8 });
  assert.deepEqual(action(down('Escape'), moving), { type: 'cancel' });
  // A place key with a modifier does what it always does, and the move is off.
  assert.deepEqual(action(down('Digit8', { control: true }), moving), { type: 'focus', place: 2 });
  assert.deepEqual(action(down('Digit8', { alt: true }), moving), { type: 'open', place: 2 });
  assert.deepEqual(action(down('Digit8', { shift: true }), moving), { type: 'cancel', pass: true });
  assert.deepEqual(action(down('KeyA', { key: 'a' }), moving), { type: 'cancel', pass: true });
  assert.equal(action(down('MetaLeft', { meta: true }), moving), null);
  assert.equal(action(down('ShiftLeft', { shift: true }), moving), null);
  assert.deepEqual(action({ ...down('Escape'), type: 'keyUp' }, moving), { type: 'none' });
  assert.deepEqual(action({ ...down('KeyM', { meta: true }), type: 'keyUp' }), { type: 'none' });
  assert.equal(action(down('Escape')), null);
  assert.equal(action(down('Digit8')), null);
});

test('Ctrl+Tab and Ctrl+Shift+Tab step the typing on and back', () => {
  assert.deepEqual(action(down('Tab', { control: true })), { type: 'cycle', dir: 1 });
  assert.deepEqual(action(down('Tab', { control: true, shift: true })), { type: 'cycle', dir: -1 });
  assert.equal(action(down('Tab')), null);
  assert.equal(action(down('Tab', { shift: true })), null);
  assert.equal(action(down('Tab', { control: true, alt: true })), null);
});

test('Opt + a place key opens the card; Ctrl+Opt + a place key is not the window\'s', () => {
  assert.equal(action(down('Digit8', { control: true, alt: true })), null);
  assert.deepEqual(action(down('Digit8', { alt: true })), { type: 'open', place: 2 });
  assert.equal(action(down('Digit8', { alt: true, shift: true })), null);
});

test('key-up and auto-repeat of a bound chord are swallowed without acting', () => {
  assert.deepEqual(action({ ...down('Digit5', { control: true }), type: 'keyUp' }), { type: 'none' });
  assert.deepEqual(action(down('Tab', { control: true, isAutoRepeat: true })), { type: 'none' });
});

test('chord names a press for the key log as it reads on the keyboard, place keys by their number', () => {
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

test('Cmd + t opens a new terminal, by the letter typed', () => {
  // On Dvorak, physical KeyK types t.
  assert.deepEqual(action(down('KeyK', { meta: true, key: 't' })), { type: 'new' });
  assert.equal(action(down('KeyK', { meta: true, shift: true, key: 'T' })), null);
  assert.equal(action(down('KeyK', { key: 't' })), null);
});

test('Cmd + w closes the staged terminal on its second press; any other key cancels and goes on', () => {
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

test('Cmd + Return is the second stage\'s key, and ends a waiting move or armed key', () => {
  const second = down('Enter', { meta: true, key: 'Enter' });
  assert.deepEqual(action(second), { type: 'second' });
  assert.deepEqual(action(second, { moving: true }), { type: 'second' });
  assert.deepEqual(action(second, { armed: 'close' }), { type: 'second' });
  assert.deepEqual(action({ ...second, type: 'keyUp' }), { type: 'none' });
  assert.deepEqual(action({ ...second, isAutoRepeat: true }), { type: 'none' });
  assert.equal(chord(second), 'Cmd + Return');
});

test('Cmd + Shift + Return is the stage key', () => {
  const stage = down('Enter', { meta: true, shift: true, key: 'Enter' });
  assert.deepEqual(action(stage), { type: 'swap' });
  assert.deepEqual(action({ ...stage, type: 'keyUp' }), { type: 'none' });
  assert.equal(action(down('Enter', { meta: true, shift: true, control: true, key: 'Enter' })), null);
  assert.equal(chord(stage), 'Shift + Cmd + Return');
});

test('Return, plain or with other modifiers, reaches the terminal', () => {
  assert.equal(action(down('Enter', { key: 'Enter' })), null);
  assert.equal(action(down('Enter', { control: true, key: 'Enter' })), null);
  assert.equal(action(down('Enter', { control: true, shift: true, key: 'Enter' })), null);
  assert.equal(action(down('Enter', { shift: true, key: 'Enter' })), null);
  assert.equal(action(down('Enter', { meta: true, alt: true, key: 'Enter' })), null);
  assert.equal(action(down('Enter', { control: true, shift: true, alt: true, key: 'Enter' })), null);
});

test('while the topics\' list has the typing, its keys are its own and no other reaches a terminal', () => {
  const list = (code, more = {}) => action(down(code, more), { list: true });
  const keys = [['KeyC', 'j', 'down'], ['ArrowDown', 'ArrowDown', 'down'], ['KeyV', 'k', 'up'], ['ArrowUp', 'ArrowUp', 'up'], ['Enter', 'Enter', 'open'], ['KeyU', 'g', 'go'], ['KeyI', 'c', 'comment'], ['Escape', 'Escape', 'leave'], ['Tab', 'Tab', 'out'], ['ArrowLeft', 'ArrowLeft', 'left'], ['ArrowRight', 'ArrowRight', 'right'], ['KeyD', 'h', 'left'], ['KeyP', 'l', 'right']];
  for (const [code, key, what] of keys) assert.deepEqual(list(code, { key }), { type: 'list', key: what }, code);
  assert.deepEqual(list('Tab', { key: 'Tab', shift: true }), { type: 'list', key: 'out' });
  assert.deepEqual(list('KeyU', { key: 'G', shift: true }), { type: 'list', key: 'last' });
  assert.deepEqual(list('KeyH', { key: 'd', control: true }), { type: 'list', key: 'halfdown' });
  assert.deepEqual(list('KeyF', { key: 'u', control: true }), { type: 'list', key: 'halfup' });
  // One with no meaning there, a letter with a modifier among them.
  for (const [code, more] of [['KeyA', { key: 'a' }], ['Space', { key: ' ' }], ['Backspace', { key: 'Backspace' }], ['KeyI', { key: 'c', control: true }], ['KeyC', { key: 'J', shift: true }], ['Enter', { key: 'Enter', shift: true }]]) assert.deepEqual(list(code, more), { type: 'list', key: null }, code);
  assert.deepEqual(action({ ...down('KeyA', { key: 'a' }), type: 'keyUp' }, { list: true }), { type: 'none' });
});

test('held down, a key of the list goes on up or down, and acts once', () => {
  const held = (code, key) => action(down(code, { key, isAutoRepeat: true }), { list: true });
  assert.equal(held('ArrowDown', 'ArrowDown').key, 'down');
  assert.deepEqual([held('ArrowRight', 'ArrowRight').key, held('KeyD', 'h').key], [null, null]);
  assert.equal(held('KeyI', 'c').key, null);
  assert.equal(held('Enter', 'Enter').key, null);
});

test('the window\'s keys and the menus\' stay theirs from the list, and a search takes the typing from it', () => {
  const list = (code, more) => action(down(code, more), { list: true });
  assert.deepEqual(list('Digit5', { control: true, key: '(' }), { type: 'focus', place: 1 });
  assert.deepEqual(list('KeyS', { meta: true, key: 'o' }), { type: 'view' });
  assert.equal(list('KeyI', { meta: true, key: 'c' }), null);
  assert.equal(list('ShiftLeft', { shift: true, key: 'Shift' }), null);
  assert.deepEqual(list('KeyY', { meta: true, key: 'f' }), { type: 'untype', pass: true });
  assert.deepEqual(list('Semicolon', { meta: true, shift: true, key: 'S' }), { type: 'untype', pass: true });
});

test('what a press types: its character, or Return or Delete', () => {
  assert.equal(typedText(down('KeyA', { key: 'a' })), 'a');
  assert.equal(typedText(down('KeyA', { key: 'Å', shift: true })), 'Å');
  assert.equal(typedText(down('Enter', { key: 'Enter' })), '\r');
  assert.equal(typedText(down('Backspace', { key: 'Backspace' })), '\x7f');
  for (const x of [down('ArrowUp', { key: 'ArrowUp' }), down('KeyA', { key: 'a', control: true }), down('KeyA', { key: 'a', meta: true })]) assert.equal(typedText(x), null);
});

test('Cmd + n opens a message from anywhere; its own keys work only with the typing in it', () => {
  const next = { type: 'message', what: 'next' };
  const n = down('KeyL', { key: 'n', meta: true });
  assert.deepEqual([action(n), action(n, { message: 'read' }), action(n, { message: 'edit' })], [next, next, next]);
  const keys = [
    [down('KeyG', { key: 'i' }), 'edit'],
    [down('KeyS', { key: 'o' }), 'gone'],
    [down('Escape', { key: 'Escape' }), 'close'],
    [down('KeyH', { key: 'd', meta: true }), 'place'],
    [down('Slash', { key: 'z', meta: true }), 'back'],
    [down('Slash', { key: 'Z', meta: true, shift: true }), 'forward'],
    [down('Backspace', { key: 'Backspace', meta: true }), 'discard'],
  ];
  for (const [k, what] of keys) {
    assert.deepEqual(action(k, { message: 'read' }), { type: 'message', what });
    assert.notEqual(action(k)?.type, 'message', `${what} with no message`);
    assert.notEqual(action(k, { message: 'edit' })?.type, 'message', `${what} is the editor's while it is edited`);
  }
});

test('Cmd + s shows an edited message finished, and does nothing twice', () => {
  const s = down('Semicolon', { key: 's', meta: true });
  assert.deepEqual(action(s, { message: 'edit' }), { type: 'message', what: 'done' });
  assert.notEqual(action(s, { message: 'read' })?.type, 'message');
  assert.notEqual(action(s)?.type, 'message');
});

test('the Edit menu\'s keys go by what the layout types, and Ctrl + c is never one', () => {
  const cmd = (code, key, more) => editKey(down(code, { key, meta: true, ...more }));
  assert.deepEqual([cmd('KeyI', 'c'), cmd('Period', 'v'), cmd('KeyB', 'x'), cmd('KeyA', 'a'), cmd('Slash', 'z'), cmd('Slash', 'Z', { shift: true })], ['copy', 'paste', 'cut', 'selectAll', 'undo', 'redo']);
  assert.equal(editKey(down('KeyI', { key: 'c', control: true })), null);
  assert.equal(cmd('KeyI', 'C', { shift: true }), null);
  assert.equal(cmd('KeyI', 'c', { type: 'keyUp' }), null);
});
