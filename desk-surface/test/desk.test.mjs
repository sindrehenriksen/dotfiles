import { test } from 'node:test';
import assert from 'node:assert/strict';
import { empty, place, focus, cycle, swap, toggleOpen, slotOfId, apply, notesExited } from '../lib/desk.mjs';

const desk = (ids, stage) => ({ ...place(empty(), ids), ...(stage ? { stage } : {}) });

test('sessions take places in order, and the first goes on the stage', () => {
  const d = place(empty(), ['a', 'b', 'c']);
  assert.deepEqual(d.slots, ['a', 'b', 'c']);
  assert.equal(d.stage, 'a');
});

test('places are kept: a new session takes the first free place, a gone one leaves its place empty', () => {
  let d = desk(['a', 'b', 'c']);
  d = place(d, ['a', 'c']);
  assert.deepEqual(d.slots, ['a', null, 'c']);
  d = place(d, ['a', 'c', 'd', 'e']);
  assert.deepEqual(d.slots, ['a', 'd', 'c', 'e']);
});

test('the stage moves off a session that is gone, to the first place held', () => {
  let d = desk(['a', 'b'], 'b');
  d = place(d, ['a']);
  assert.equal(d.stage, 'a');
  assert.equal(place(d, []).stage, null);
});

test('focus stages the slot asked for; an empty or missing slot changes nothing', () => {
  const d = desk(['a', 'b', 'c']);
  assert.equal(focus(d, 3).stage, 'c');
  const holed = place(d, ['a', 'c']);
  assert.equal(focus(holed, 2), holed);
  assert.equal(focus(d, 9), d);
});

test('nobody moves when a slot goes on the stage', () => {
  const d = focus(desk(['a', 'b', 'c']), 3);
  assert.deepEqual(d.slots, ['a', 'b', 'c']);
});

test('cycling walks the held places, skips holes and wraps both ways', () => {
  let d = place(desk(['a', 'b', 'c']), ['a', 'c']);
  d = cycle(d, 1);
  assert.equal(d.stage, 'c');
  d = cycle(d, 1);
  assert.equal(d.stage, 'a');
  d = cycle(d, -1);
  assert.equal(d.stage, 'c');
});

test('cycling reaches places past ten', () => {
  const ids = Array.from({ length: 12 }, (_, i) => `s${i + 1}`);
  let d = focus(desk(ids), 10);
  d = cycle(d, 1);
  assert.equal(d.stage, 's11');
  assert.equal(slotOfId(d, 's11'), 11);
});

test('swap: the first key arms, the second trades the two places, the stage stays on its session', () => {
  let d = desk(['a', 'b', 'c', 'd', 'e'], 'e');
  d = swap(d, 5);
  assert.equal(d.armed, 5);
  assert.deepEqual(d.slots, ['a', 'b', 'c', 'd', 'e']);
  d = swap(d, 3);
  assert.equal(d.armed, null);
  assert.deepEqual(d.slots, ['a', 'b', 'e', 'd', 'c']);
  assert.equal(d.stage, 'e');
  assert.equal(slotOfId(d, 'e'), 3);
});

test('swap into an empty place moves the session there', () => {
  let d = place(desk(['a', 'b', 'c']), ['a', 'c']);
  d = swap(swap(d, 3), 2);
  assert.deepEqual(d.slots, ['a', 'c']);
  d = swap(swap(d, 1), 4);
  assert.deepEqual(d.slots, [null, 'c', null, 'a']);
});

test('the same swap key twice disarms; any other action disarms too', () => {
  const d = desk(['a', 'b']);
  assert.equal(swap(swap(d, 1), 1).armed, null);
  assert.equal(focus(swap(d, 1), 2).armed, null);
  assert.equal(cycle(swap(d, 1), 1).armed, null);
});

test('swapping two empty places is a no-op that still disarms', () => {
  const d = desk(['a']);
  const r = swap(swap(d, 5), 6);
  assert.deepEqual(r.slots, ['a']);
  assert.equal(r.armed, null);
});

test('a card opens and closes by its slot, and stays open with its session through a swap', () => {
  let d = desk(['a', 'b', 'c']);
  d = toggleOpen(d, 2);
  assert.deepEqual(d.open, ['b']);
  d = swap(swap(d, 2), 3);
  assert.deepEqual(d.open, ['b']);
  d = toggleOpen(d, 3);
  assert.deepEqual(d.open, []);
});

test('apply routes key actions; none and unknown leave the desk as it was', () => {
  const d = desk(['a', 'b']);
  assert.equal(apply(d, { type: 'focus', slot: 2 }).stage, 'b');
  assert.equal(apply(d, { type: 'cycle', dir: -1 }).stage, 'b');
  assert.equal(apply(d, { type: 'none' }), d);
});

test('a swap says what it did, and Esc (cancel) disarms and says so', () => {
  const d = desk(['a', 'b', 'c']);
  const armed = apply(d, { type: 'swap', slot: 1 });
  assert.equal(armed.armed, 1);
  assert.equal(armed.said, null);
  assert.equal(apply(armed, { type: 'swap', slot: 3 }).said, 'swapped places 1 and 3');
  const off = apply(armed, { type: 'cancel' });
  assert.equal(off.armed, null);
  assert.equal(off.said, 'swap cancelled');
  assert.equal(apply(off, { type: 'focus', slot: 2 }).said, null);
  assert.equal(apply(d, { type: 'cancel' }).said, null);
});

test('the notes take no place, can be staged, and stay staged while they exist', () => {
  let d = place(empty(), ['a', 'notes', 'b'], 'notes');
  assert.deepEqual(d.slots, ['a', 'b']);
  assert.equal(d.notes, 'notes');
  d = apply(d, { type: 'notes' });
  assert.equal(d.stage, 'notes');
  d = place(d, ['a', 'b'], 'notes');
  assert.equal(d.stage, 'notes');
  assert.equal(cycle(d, 1).stage, 'a');
  assert.equal(place(d, ['a', 'b'], null).stage, 'a');
  assert.equal(apply(place(empty(), ['a']), { type: 'notes' }).stage, 'a');
});

test('the key strip starts shown and one action flips it', () => {
  const d = place(empty(), ['a']);
  assert.equal(d.strip, true);
  assert.equal(apply(d, { type: 'strip' }).strip, false);
  assert.equal(apply(apply(d, { type: 'strip' }), { type: 'strip' }).strip, true);
});

test('when the notes editor exits, the stage goes back to the session staged before the notes', () => {
  let d = focus(place(empty(), ['a', 'b', 'c', 'notes'], 'notes'), 2);
  d = apply(d, { type: 'notes' });
  assert.equal(d.stage, 'notes');
  assert.equal(notesExited(d).stage, 'b');
  // Notes staged twice in a row still go back to the session before them.
  assert.equal(notesExited(apply(d, { type: 'notes' })).stage, 'b');
  // That session gone meanwhile: the first place held.
  assert.equal(notesExited(place(d, ['a', 'c'], 'notes')).stage, 'a');
  // Notes not on the stage: nothing moves.
  const other = focus(d, 3);
  assert.equal(notesExited(other), other);
});
