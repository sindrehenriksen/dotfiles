import { test } from 'node:test';
import assert from 'node:assert/strict';
import { empty, place, focus, step, cardsInOrder,swap, remember, heir, move, toggleOpen, placeOfId, apply, stageId, bellsRung, rang, unmark, dropped, typeId, fromSaved, idAt, isOpen, taking, crowded, stoppedIn, shareLines, heightsDue, tipLines, alone, closed, keepOpen, sent, arrived, focusedId, submitted, panelCards } from '../lib/desk.mjs';

const desk = (ids, stage) => ({ ...place(empty(), ids), ...(stage ? { stage } : {}) });

test('a terminal that goes last takes no place another has left', () => {
  let d = place(empty(), ['a', 'b', 'c']);
  d = place(d, ['a', 'c', 'x', 'y'], [], ['x']);
  assert.deepEqual(d.slots, ['a', 'y', 'c', 'x']);
  assert.equal(d.stage, 'a');
  assert.deepEqual(place(d, ['a', 'y', 'c', 'x'], [], ['x']).slots, d.slots);
});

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

test('Ctrl + N on an empty place only says so: the stage and the card typed into stay', () => {
  const d = apply({ ...empty(), slots: ['a', 'b', null, 'c'], stage: 'a' }, { type: 'type', place: 2 });
  for (const place of [3, 7, 0]) {
    const next = apply(d, { type: 'focus', place });
    assert.equal(next.stage, 'a');
    assert.equal(next.typing, 'b');
    assert.equal(next.said, `nothing in place ${place}`);
  }
});

test('nobody moves when a slot goes on the stage', () => {
  const d = focus(desk(['a', 'b', 'c']), 3);
  assert.deepEqual(d.slots, ['a', 'b', 'c']);
});

test('Ctrl+Tab moves the typing from the stage down the cards, and stages nothing', () => {
  let d = desk(['a', 'b', 'c', 'd'], 'b');
  // From the stage to the first card, place 1, not the one after the staged.
  d = step(d, 1);
  assert.deepEqual([d.stage, d.typing], ['b', 'a']);
  d = step(d, 1);
  assert.deepEqual([d.stage, d.typing], ['b', 'c']);
  d = step(d, 1);
  assert.deepEqual([d.stage, d.typing], ['b', 'd']);
  // Wraps past the last card back to the stage.
  d = step(d, 1);
  assert.deepEqual([d.stage, d.typing], ['b', null]);
  d = step(d, -1);
  assert.deepEqual([d.stage, d.typing], ['b', 'd']);
  assert.deepEqual(d.slots, ['a', 'b', 'c', 'd']);
});

test('the cards go by place, 0 after 9 and then the places past the tenth, without the staged one', () => {
  const ids = Array.from({ length: 12 }, (_, i) => `s${i + 1}`);
  const d = place(desk(ids, 's2'), ids.filter((id) => id !== 's5'));
  assert.deepEqual(cardsInOrder(d).map((id) => placeOfId(d, id)), [1, 3, 4, 6, 7, 8, 9, 0, 11, 12]);
  assert.deepEqual(cardsInOrder(d, ['s1', 's10']).map((id) => placeOfId(d, id)), [3, 4, 6, 7, 8, 9, 11, 12]);
});

test('Ctrl+Tab skips holes, place 0 is in its order after 9, and a terminal that cannot take typing is passed over', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `s${i + 1}`);
  let d = place(desk(ids, 's9'), ids.filter((id) => id !== 's5'));
  assert.equal(step(d, 1).typing, 's1');
  assert.equal(step(d, -1).typing, 's10');
  assert.equal(placeOfId(d, 's10'), 0);
  assert.equal(step(step(d, -1), -1).typing, 's8');
  assert.equal(step(step(focus(d, 4), 1), 1).typing, 's2');
  assert.equal(step(d, -1, ['s10', 's8']).typing, 's7');
  // Nothing else can take it: the stage keeps it.
  assert.equal(step(desk(['a', 'b'], 'a'), 1, ['b']).typing, null);
});

test('place 0 is the tenth, after 9 as on the number row; places past it have no key and count on from 11', () => {
  const ids = Array.from({ length: 12 }, (_, i) => `s${i + 1}`);
  let d = focus(desk(ids), 0);
  assert.equal(d.stage, 's10');
  assert.equal(placeOfId(d, 's10'), 0);
  assert.equal(placeOfId(d, 's11'), 11);
  assert.equal(placeOfId(d, 's9'), 9);
  assert.equal(idAt(d, 10), null);
});

test('move: the first step waits, the slot key trades the staged session\'s place with that one', () => {
  let d = desk(['a', 'b', 'c', 'd', 'e'], 'e');
  d = move(d);
  assert.equal(d.moving, true);
  assert.deepEqual(d.slots, ['a', 'b', 'c', 'd', 'e']);
  d = move(d, 3);
  assert.equal(d.moving, false);
  assert.deepEqual(d.slots, ['a', 'b', 'e', 'd', 'c']);
  assert.equal(d.stage, 'e');
  assert.equal(placeOfId(d, 'e'), 3);
  assert.equal(d.said, 'swapped places 5 and 3');
});

test('a move into an empty place moves the session there', () => {
  let d = place(desk(['a', 'b', 'c']), ['a', 'c']);
  d = move(move(d), 2);
  assert.deepEqual(d.slots, [null, 'a', 'c']);
  assert.equal(d.said, 'moved to place 2');
  d = move(move(d), 5);
  assert.deepEqual(d.slots, [null, null, 'c', null, 'a']);
});

test('a move to its own place moves nothing and says so; one to place 0 goes to the tenth place, and back', () => {
  const d = desk(['a', 'b']);
  const same = move(move(d), 1);
  assert.deepEqual(same.slots, ['a', 'b']);
  assert.equal(same.moving, false);
  assert.equal(same.said, 'already in place 1');
  const zero = move(move(d), 0);
  assert.deepEqual(zero.slots, [null, 'b', null, null, null, null, null, null, null, 'a']);
  assert.equal(zero.said, 'moved to place 0');
  const back = move(move(focus(zero, 2)), 0);
  assert.equal(back.said, 'swapped places 2 and 0');
  assert.deepEqual(back.slots, [null, 'a', null, null, null, null, null, null, null, 'b']);
});

test('any other action ends a waiting move', () => {
  const d = move(desk(['a', 'b']));
  assert.equal(focus(d, 2).moving, false);
  assert.equal(step(d, 1).moving, false);
  assert.equal(apply(d, { type: 'open', place: 2 }).moving, false);
  assert.equal(apply(d, { type: 'focus', place: 0 }).moving, false);
  assert.equal(apply(d, { type: 'focus', place: 9 }).moving, false);
  // A key-up or a held repeat is no action.
  assert.equal(apply(d, { type: 'none' }).moving, true);
});

test('a card opens and closes by its slot, and stays open with its session through a move', () => {
  let d = desk(['a', 'b', 'c']);
  d = toggleOpen(d, 2);
  assert.deepEqual(d.open, ['b']);
  d = move(move({ ...d, typing: 'b' }), 3);
  assert.deepEqual([d.slots, d.open], [['a', 'c', 'b'], ['b']]);
  d = toggleOpen(d, 3);
  assert.deepEqual(d.open, []);
});

test('the staged terminal has no pin: the pin and Caps + Return leave it as it is, and say so', () => {
  const d = desk(['a', 'b', 'c'], 'a');
  const folded = apply(d, { type: 'fold', place: 1 });
  assert.deepEqual([folded.open, folded.stage, folded.typing], [[], 'a', null]);
  assert.match(folded.said, /on the stage/);
  // Caps + Return on the stage opens the terminal staged before, never the staged one.
  const back = apply({ ...d, back: 'c' }, { type: 'pin' });
  assert.deepEqual(back.open, ['c']);
  assert.deepEqual(apply(d, { type: 'pin' }).open, []);
});

test('a running session\'s card is closed unless typed into or kept open', () => {
  let d = desk(['a', 'b', 'c'], 'a');
  // Whatever its session does: only the typing and the owner open a card.
  assert.equal(isOpen.length, 2);
  assert.equal(isOpen(d, 'b'), false);
  assert.equal(isOpen({ ...d, typing: 'b' }, 'b'), true);
  d = toggleOpen(d, 2);
  assert.equal(isOpen(d, 'b'), true);
  d = toggleOpen(d, 2);
  assert.deepEqual(d.open, []);
  assert.equal(isOpen(d, 'b'), false);
});

test('any number of cards open; opening one moves nothing', () => {
  let d = desk(['a', 'b', 'c', 'd']);
  d = toggleOpen(toggleOpen(toggleOpen(d, 2), 3), 4);
  assert.deepEqual(d.open, ['b', 'c', 'd']);
  assert.deepEqual(d.slots, ['a', 'b', 'c', 'd']);
});

test('Opt + N on the card typed into pins or unpins it, never closing it or moving the typing; a closed card is open while typed into', () => {
  let d = { ...desk(['a', 'b', 'c'], 'a'), typing: 'b' };
  assert.equal(isOpen(d, 'b'), true);
  d = apply(d, { type: 'open', place: 2 });
  assert.deepEqual([d.open, d.typing, d.stage, d.pinNote], [['b'], 'b', 'a', { id: 'b', what: 'pinned' }]);
  d = apply(d, { type: 'open', place: 2 });
  assert.deepEqual([d.open, d.typing, d.stage, d.pinNote], [[], 'b', 'a', { id: 'b', what: 'unpinned' }]);
  assert.equal(isOpen(d, 'b'), true);
  assert.equal(isOpen(apply(d, { type: 'untype' }), 'b'), false);
});

test('Opt + N types into that terminal, its card open while typed into; on the staged one the typing goes to the stage', () => {
  let d = { ...desk(['a', 'b', 'c'], 'a'), typing: 'b' };
  d = apply(d, { type: 'open', place: 3 });
  assert.deepEqual([d.open, d.typing, d.stage, d.pinNote], [[], 'c', 'a', null]);
  assert.equal(isOpen(d, 'c'), true);
  d = apply(d, { type: 'open', place: 1 });
  assert.deepEqual([d.open, d.typing, d.stage], [[], null, 'a']);
  assert.equal(isOpen(d, 'c'), false);
  assert.equal(apply(d, { type: 'open', place: 7 }).said, 'nothing in place 7');
});

test('a pin opens a card not typed into, pinned, or closes it, the typing staying where it is', () => {
  let d = { ...desk(['a', 'b', 'c'], 'a'), typing: 'b' };
  d = apply(d, { type: 'fold', place: 3 });
  assert.deepEqual([d.open, d.typing, d.pinNote], [['c'], 'b', { id: 'c', what: 'pinned' }]);
  assert.equal(isOpen(d, 'c'), true);
  d = apply(d, { type: 'fold', place: 3 });
  assert.deepEqual([d.open, d.typing, d.pinNote], [[], 'b', { id: 'c', what: 'closed' }]);
  assert.equal(isOpen(d, 'c'), false);
  // What was said goes with the next action.
  assert.equal(apply(d, { type: 'strip' }).pinNote, null);
});

test('Caps + Return pins the card typed into; on a pinned one it unpins, the typing stays, and the card closes once the typing leaves', () => {
  let d = { ...desk(['a', 'b', 'c'], 'a'), typing: 'b', heights: { b: 1 } };
  d = apply(d, { type: 'pin' });
  assert.deepEqual([d.open, d.typing, d.said, d.pinNote], [['b'], 'b', null, { id: 'b', what: 'pinned' }]);
  assert.equal(isOpen(apply(d, { type: 'untype' }), 'b'), true);
  d = apply(d, { type: 'pin' });
  assert.deepEqual([d.open, d.typing, d.stage, d.heights, d.pinNote], [[], 'b', 'a', { b: 1 }, { id: 'b', what: 'unpinned' }]);
  assert.equal(isOpen(d, 'b'), true);
  // The typing moving elsewhere, to another card or the stage, closes it.
  assert.equal(isOpen(apply(d, { type: 'type', place: 3 }), 'b'), false);
  assert.equal(isOpen(apply(d, { type: 'untype' }), 'b'), false);
  // On the stage: the terminal staged before opens, or closes.
  const back = { ...desk(['a', 'b', 'c'], 'a'), back: 'c' };
  assert.deepEqual(apply(back, { type: 'pin' }).open, ['c']);
  assert.deepEqual(apply(apply(back, { type: 'pin' }), { type: 'pin' }).open, []);
  assert.match(keepOpen(desk(['a'], 'a')).said, /neither/);
});

test('the notes review takes the column while its card is typed into, or pinned with no other card typed into', () => {
  // n is the notes' editor with a review open; b and c are pinned too.
  const d = { ...desk(['a', 'b', 'c', 'n'], 'a'), open: ['b', 'c'], reviewing: ['n'] };
  const typedIn = { ...d, typing: 'n' };
  assert.deepEqual(taking(typedIn), ['n']);
  assert.deepEqual(['n', 'b', 'c'].map((id) => isOpen(typedIn, id)), [true, false, false]);
  // Pinned, with the typing on the stage: still the whole column.
  const pinned = { ...d, open: ['b', 'n', 'c'] };
  assert.deepEqual(taking(pinned), ['n']);
  assert.deepEqual(['n', 'b', 'c'].map((id) => isOpen(pinned, id)), [true, false, false]);
  // The typing in another card gives the column back, n keeping its pin.
  const elsewhere = { ...pinned, typing: 'b' };
  assert.equal(taking(elsewhere), null);
  assert.deepEqual(['n', 'b', 'c'].map((id) => isOpen(elsewhere, id)), [true, true, true]);
  // Closed, staged, or with the review ended: nothing changes.
  assert.equal(taking(d), null);
  assert.deepEqual(['b', 'c'].map((id) => isOpen(d, id)), [true, true]);
  assert.equal(taking({ ...typedIn, stage: 'n', typing: null }), null);
  assert.equal(taking({ ...typedIn, reviewing: [] }), null);
  assert.equal(taking({ ...typedIn, reviewing: undefined }), null);
  // A terminal with no place has no card to give it to.
  assert.equal(taking({ ...d, open: ['x'], reviewing: ['x'] }), null);
});

const opens = (d) => d.slots.filter((id) => id != null && id !== d.stage && isOpen(d, id));

test('Cmd + Return makes the card typed into the second stage, alone in the column; again, from either stage, ends it', () => {
  const d = { ...desk(['a', 'b', 'c', 'e'], 'a'), typing: 'b', open: ['c'] };
  const two = apply(d, { type: 'second' });
  assert.deepEqual([two.second, two.typing, two.stage, opens(two)], ['b', 'b', 'a', ['b']]);
  // The pinned card keeps its pin and opens again after.
  assert.deepEqual(two.open, ['c']);
  const onStage = apply(two, { type: 'untype' });
  assert.deepEqual(opens(onStage), ['b']);
  const ended = apply(two, { type: 'second' });
  assert.deepEqual([ended.second, ended.typing, opens(ended)], [null, 'b', ['b', 'c']]);
  assert.deepEqual([apply(onStage, { type: 'second' }).second, opens(apply(onStage, { type: 'second' }))], [null, ['c']]);
});

test('on a column too short for every open card, only the one typed into opens, the others keeping their pins', () => {
  const room = { height: 900, open: 240, closed: 53, gap: 6 };
  // Three open and two closed need 850; four open 1037.
  const d = { ...desk(['a', 'b', 'c', 'e', 'f'], 'a'), open: ['b', 'c', 'e'], room };
  assert.equal(crowded(d), false);
  assert.deepEqual(opens(d), ['b', 'c', 'e']);
  const four = apply(d, { type: 'open', place: 5 });
  assert.deepEqual([four.typing, opens(four), four.open], ['f', ['f'], ['b', 'c', 'e']]);
  // Back on the stage the three fit again; in a shorter column none is open,
  // the one typed into last no different from the rest.
  assert.deepEqual(opens(apply(four, { type: 'untype' })), ['b', 'c', 'e']);
  const short = { ...d, room: { ...room, height: 700 } };
  assert.deepEqual(opens(short), []);
  const typed = remember(short, apply(short, { type: 'open', place: 3 }));
  assert.deepEqual(opens(typed), ['c']);
  assert.deepEqual(opens(remember(typed, apply(typed, { type: 'untype' }))), []);
  // A card pinned from the stage says why it does not open.
  const pinned = apply(short, { type: 'fold', place: 5 });
  assert.deepEqual([opens(pinned), pinned.pinNote.what], [[], 'pinned-crowded']);
  // One open card has what there is, and one that has the column keeps it.
  assert.deepEqual(opens({ ...short, open: ['c'], room: { ...room, height: 100 } }), ['c']);
  assert.deepEqual(opens({ ...short, second: 'e', typing: 'b' }), ['b', 'e']);
});

test('a stopped terminal has no screen to give a height, so its pin keeps no other card closed', () => {
  const room = { height: 700, open: 240, closed: 53, gap: 6 };
  const d = { ...desk(['a', 'b', 'c', 'e', 'f'], 'a'), open: ['b', 'c', 'e'], room };
  assert.equal(crowded(d), true);
  // One live card left has what there is; two fit, three do not.
  assert.deepEqual([crowded({ ...d, stopped: ['c', 'e'] }), isOpen({ ...d, stopped: ['c', 'e'] }, 'b')], [false, true]);
  assert.equal(crowded({ ...d, stopped: ['e'] }), false);
  assert.equal(crowded({ ...d, stopped: ['f'] }), true);
  // One on its way back counts already, so none opens only to close again.
  const card = (id, state, back) => ({ id, state, back });
  assert.deepEqual(stoppedIn([card('a', 'idle'), card('b', 'gone', 'stopped'), card('c', 'gone', 'waiting'), card('e', 'gone', 'coming'), card('f', 'gone', 'failed'), card('g', 'gone', 'elsewhere'), card('h', 'exited')]), ['b', 'f', 'g']);
});

test('the closed cards take new heights when the column changes, while it is hidden, and once left alone five minutes, never for a message', () => {
  const now = 10_000_000;
  const seen = { changed: false, overflows: false, hidden: false, quietSince: null, now };
  assert.equal(heightsDue(seen), false);
  assert.equal(heightsDue({ ...seen, changed: true }), true);
  assert.equal(heightsDue({ ...seen, overflows: true }), true);
  assert.equal(heightsDue({ ...seen, hidden: true }), true);
  // Out of focus and in view: not before the five minutes.
  assert.equal(heightsDue({ ...seen, quietSince: now - 299_000 }), false);
  assert.equal(heightsDue({ ...seen, quietSince: now - 300_000 }), true);
});

test('a cut message has a tip only where one shows more lines than its card, on the side with room for it', () => {
  const at = { top: 400, bottom: 500, height: 900, line: 16 };
  // Below when it holds enough, at least 14 lines or twice the card's.
  assert.deepEqual(tipLines({ ...at, shown: 5 }), { lines: 14, below: true });
  assert.deepEqual(tipLines({ ...at, shown: 10 }), { lines: 20, below: true });
  // Else the side with more room, no more than it holds.
  assert.deepEqual(tipLines({ ...at, top: 700, bottom: 800, shown: 5 }), { lines: 14, below: false });
  assert.deepEqual(tipLines({ ...at, top: 500, bottom: 620, shown: 20 }), { lines: 30, below: false });
  // A card that fills the window has room on neither side.
  assert.equal(tipLines({ ...at, top: 100, bottom: 850, shown: 40 }), null);
  assert.equal(tipLines({ ...at, top: 100, bottom: 850, shown: 5 }), null);
});

test('the lines a column has go to the messages by what each needs, the long ones sharing what the short ones leave', () => {
  const share = (wants, total) => shareLines(wants.map((want) => ({ want })), total);
  // Room for all: each as many as it needs, the rest left over.
  assert.deepEqual(share([1, 4, 2], 20), [1, 4, 2]);
  assert.deepEqual(share([1, 9, 2, 12], 15), [1, 6, 2, 6]);
  // One that needs little less than its share leaves that to the others.
  assert.deepEqual(share([5, 20, 20], 19), [5, 7, 7]);
  // Never none, however short the column.
  assert.deepEqual(share([3, 3, 3], 2), [1, 1, 1]);
  assert.deepEqual(share([3, 3], -4), [1, 1]);
  assert.deepEqual(share([], 10), []);
});

test('lines that do not divide go first to a session that needs the owner, then to those that changed last', () => {
  const cards = [{ since: 10 }, { since: 30 }, { since: 20 }, { since: 5, needsYou: true }, {}].map((c) => ({ want: 9, ...c }));
  assert.deepEqual(shareLines(cards, 11), [2, 2, 2, 3, 2]);
  assert.deepEqual(shareLines(cards, 12), [2, 3, 2, 3, 2]);
  assert.deepEqual(shareLines(cards, 13), [2, 3, 3, 3, 2]);
});

test('Cmd + Return on the stage takes the card typed into last, the typing staying; with none, or one not running, it says so', () => {
  const d = desk(['a', 'b', 'c'], 'a');
  const two = apply(d, { type: 'second', last: 'c' });
  assert.deepEqual([two.second, two.typing], ['c', null]);
  for (const last of [null, 'a', 'gone']) {
    const none = apply(d, { type: 'second', last });
    assert.equal(none.second, null);
    assert.match(none.said, /type into one first/);
  }
  const ended = apply({ ...d, typing: 'b' }, { type: 'second', skip: ['b'] });
  assert.equal(ended.second, null);
  assert.match(ended.said, /not running/);
});

test('with a second stage and no other card pinned, Ctrl + Tab goes between the stages', () => {
  const d = { ...desk(['a', 'b', 'c', 'e'], 'a'), second: 'c' };
  for (const dir of [1, -1]) {
    assert.equal(step(d, dir).typing, 'c');
    assert.equal(step({ ...d, typing: 'c' }, dir).typing, null);
  }
  // One that cannot take typing leaves Ctrl + Tab the other cards.
  assert.equal(step(d, 1, ['c']).typing, 'b');
});

test('with a second stage, Ctrl + Tab goes round the stage and the pinned cards, the second stage staying', () => {
  const d = { ...desk(['a', 'b', 'c', 'e', 'f'], 'a'), second: 'c', open: ['f', 'b', 'a'] };
  const round = (from, dir, skip) => {
    const seen = [];
    for (let x = from, i = 0; i < 5; i++) {
      x = apply(x, { type: 'cycle', dir, skip });
      assert.deepEqual([x.stage, x.second, x.open], ['a', 'c', d.open]);
      // The one typed into is open beside the second stage, no other.
      assert.deepEqual(opens(x), ['b', 'c', 'e', 'f'].filter((id) => id === 'c' || id === x.typing));
      seen.push(x.typing ?? '-');
    }
    return seen;
  };
  assert.deepEqual(round(d, 1), ['b', 'c', 'f', '-', 'b']);
  assert.deepEqual(round(d, -1), ['f', 'c', 'b', '-', 'f']);
  assert.deepEqual(round({ ...d, typing: 'c' }, 1, ['f']), ['-', 'b', 'c', '-', 'b']);
  // From an unpinned card: the next or previous pinned card by place, never the stage.
  assert.deepEqual(round({ ...d, typing: 'e' }, 1), ['f', '-', 'b', 'c', 'f']);
  assert.deepEqual(round({ ...d, typing: 'e' }, -1), ['c', 'b', '-', 'f', 'c']);
  assert.equal(step({ ...d, open: ['b'], typing: 'e' }, 1).typing, 'b');
  // With only the second stage pinned, both go there.
  for (const dir of [1, -1]) assert.equal(step({ ...d, open: [], typing: 'e' }, dir).typing, 'c');
});

test('a card typed into opens beside the second stage, and closes once the typing leaves', () => {
  let d = { ...desk(['a', 'b', 'c', 'e'], 'a'), second: 'c' };
  assert.equal(alone(d, 'c'), true);
  d = apply(d, { type: 'open', place: 4 });
  assert.deepEqual([d.second, d.typing, opens(d)], ['c', 'e', ['c', 'e']]);
  assert.equal(alone(d, 'c'), false);
  assert.deepEqual(opens(apply(d, { type: 'untype' })), ['c']);
  // Pinned meanwhile, it says it opens later; Cmd + Return there makes it the second stage.
  const pinned = apply(d, { type: 'pin' });
  assert.deepEqual([pinned.open, pinned.second, pinned.pinNote.what], [['e'], 'c', 'pinned-folded']);
  assert.equal(apply(d, { type: 'fold', place: 2 }).pinNote.what, 'pinned-folded');
  assert.equal(apply(d, { type: 'second' }).second, 'e');
});

test('unpinning the second stage ends it, and its card closes once the typing is elsewhere', () => {
  const d = { ...desk(['a', 'b', 'c'], 'a'), second: 'c', open: ['c', 'b'], typing: 'c' };
  for (const a of [{ type: 'pin' }, { type: 'fold', place: 3 }, { type: 'open', place: 3 }]) {
    const off = apply(d, a);
    assert.deepEqual([off.second, off.open, off.typing, off.pinNote], [null, ['b'], 'c', { id: 'c', what: 'unpinned' }], a.type);
    assert.deepEqual(opens(apply(off, { type: 'untype' })), ['b']);
  }
  // From the stage, by Caps + Return or its pin: closed at once.
  const away = { ...d, typing: null, back: 'b' };
  for (const a of [{ type: 'pin' }, { type: 'fold', place: 3 }]) {
    const off = apply(away, a);
    assert.deepEqual([off.second, off.open, off.pinNote], [null, ['b'], { id: 'c', what: 'closed' }], a.type);
  }
});

test('staging the second stage trades the two; staging another keeps it', () => {
  const d = { ...desk(['a', 'b', 'c'], 'a'), second: 'c' };
  const typed = { ...d, typing: 'c' };
  for (const next of [apply(typed, { type: 'swap' }), apply(d, { type: 'swap' }), apply(d, { type: 'focus', place: 3 }), stageId(d, 'c')]) assert.deepEqual([next.stage, next.second, next.typing], ['c', 'a', null]);
  const twice = apply(apply(typed, { type: 'swap' }), { type: 'swap' });
  assert.deepEqual([twice.stage, twice.second], ['a', 'c']);
  // Not the one staged before, when a press on the stage has a second stage to trade with.
  assert.equal(apply({ ...d, back: 'b' }, { type: 'swap' }).stage, 'c');
  for (const next of [apply(d, { type: 'focus', place: 2 }), apply({ ...d, typing: 'b' }, { type: 'swap' })]) assert.deepEqual([next.stage, next.second], ['b', 'c']);
  assert.equal(apply(d, { type: 'focus', place: 1 }).second, 'c');
});

test('the second stage stays with its terminal through a move, and ends when that closes', () => {
  const d = { ...desk(['a', 'b', 'c'], 'a'), second: 'c', typing: 'c' };
  const moved = apply(apply(d, { type: 'move' }), { type: 'move', place: 2 });
  assert.deepEqual([moved.slots, moved.second], [['a', 'c', 'b'], 'c']);
  assert.deepEqual([closed(d, 'c').second, closed(d, 'c').typing, closed(d, 'c').stage], [null, null, 'a']);
  assert.deepEqual([place(d, ['a', 'b']).second, place(d, ['a', 'b']).typing], [null, null]);
  // The staged one closing goes to another card before the second stage.
  assert.deepEqual([closed(d, 'a').stage, closed(d, 'a').second], ['b', 'c']);
  assert.deepEqual([place(d, ['b', 'c']).stage, place(d, ['b', 'c']).second], ['b', 'c']);
  assert.deepEqual([place(d, ['c']).stage, place(d, ['c']).second], ['c', null]);
});

test('a third card going gives the typing to whichever of the two stages had it last', () => {
  const go = (d, a) => remember(d, apply(d, a));
  const start = remember({}, { ...desk(['a', 'b', 'c', 'e', 'f'], 'a'), second: 'c' });
  const fromSecond = go(start, { type: 'cycle', dir: 1 });
  assert.equal(fromSecond.typing, 'c');
  const all = ['a', 'b', 'c', 'e', 'f'];
  const cases = [
    [fromSecond, 'c'],
    [start, null],
    // Back on the stage before the third card.
    [go(fromSecond, { type: 'untype' }), null],
  ];
  for (const [d, to] of cases) {
    // By way of another card, and by a new terminal of its own.
    const e = go(go(d, { type: 'open', place: 2 }), { type: 'open', place: 4 });
    assert.deepEqual([e.typing, closed(e, 'e').typing, place(e, ['a', 'b', 'c', 'f']).typing], ['e', to, to]);
    const made = remember(d, arrived(place(d, [...all, 'new']), 'new'));
    assert.deepEqual([made.typing, closed(made, 'new').typing, closed(made, 'new').stage], ['new', to, 'a']);
  }
  const e = go(fromSecond, { type: 'open', place: 4 });
  // Unable to take typing, or gone with it, the second stage is passed over.
  assert.equal(closed(e, 'e', ['c']).typing, null);
  assert.equal(place(e, ['a', 'b', 'c'], ['c']).typing, null);
  assert.equal(place(e, ['a', 'b']).typing, null);
  // The second stage itself, and a third card once there is none, give it to the stage.
  assert.equal(closed(fromSecond, 'c').typing, null);
  assert.equal(closed(remember(e, { ...e, second: null }), 'e').typing, null);
  // The kill's own poll can take the card first; the close then changes nothing.
  assert.equal(closed(remember(e, place(e, ['a', 'b', 'c', 'f'])), 'e').typing, 'c');
  // The staged terminal closing leaves the typing where it is.
  assert.equal(closed(e, 'a').typing, 'e');
});

test('a review takes the column from the second stage, which has it again after', () => {
  const d = { ...desk(['a', 'b', 'c', 'n'], 'a'), second: 'c', open: ['n'], reviewing: ['n'] };
  assert.deepEqual(opens({ ...d, typing: 'n' }), ['n']);
  assert.deepEqual(opens(d), ['n']);
  assert.deepEqual(opens({ ...d, typing: 'c' }), ['c']);
  assert.deepEqual(opens({ ...d, reviewing: [] }), ['c']);
});

test('a card with the whole column is not sized; beside another it is', () => {
  const d = { ...desk(['a', 'b', 'c'], 'a'), second: 'c', typing: 'c' };
  const no = apply(d, { type: 'height', dir: 1 });
  assert.equal(no.heights?.c, undefined);
  assert.match(no.said, /whole column/);
  assert.equal(apply({ ...d, typing: 'b' }, { type: 'height', dir: 1 }).heights.b, 1);
});

test('a pinned card folded by the review is still pinned: the pin closes it, and it opens again once the review ends', () => {
  let d = { ...desk(['a', 'b', 'n'], 'a'), open: ['b'], typing: 'n', reviewing: ['n'] };
  assert.equal(isOpen(d, 'b'), false);
  assert.equal(isOpen({ ...d, reviewing: [] }, 'b'), true);
  d = toggleOpen(d, 2);
  assert.deepEqual([d.open, d.pinNote], [[], { id: 'b', what: 'closed' }]);
});

test('a message sent from a card opens it and keeps it open', () => {
  let d = { ...desk(['a', 'b'], 'a'), typing: 'b' };
  d = sent(d, 'b');
  assert.deepEqual(d.open, ['b']);
  assert.equal(sent(d, 'b'), d);
  assert.equal(isOpen(apply(d, { type: 'untype' }), 'b'), true);
});

test('a new terminal opens as a card typed into; the stage stays', () => {
  const d = arrived(desk(['a', 'b', 'c'], 'a'), 'c');
  assert.deepEqual([d.stage, d.typing, d.open], ['a', 'c', ['c']]);
  assert.equal(arrived(d, 'x'), d);
});

test('place 0\'s card opens and closes by its key', () => {
  let d = move(move(desk(['a', 'notes'])), 0);
  d = toggleOpen(focus(d, 2), 0);
  assert.deepEqual(d.open, ['a']);
  assert.deepEqual(toggleOpen(d, 0).open, []);
  assert.deepEqual(toggleOpen(place(empty(), ['a']), 0).open, []);
});

test('apply routes key actions; none and unknown leave the desk as it was', () => {
  const d = desk(['a', 'b']);
  assert.equal(apply(d, { type: 'focus', place: 2 }).stage, 'b');
  assert.deepEqual([apply(d, { type: 'cycle', dir: -1 }).stage, apply(d, { type: 'cycle', dir: -1 }).typing], ['a', 'b']);
  assert.equal(apply(d, { type: 'none' }), d);
});

test('a move step through apply, and Esc (cancel) ends it and says so', () => {
  const d = desk(['a', 'b', 'c']);
  const waiting = apply(d, { type: 'move' });
  assert.equal(waiting.moving, true);
  assert.equal(waiting.said, null);
  assert.equal(apply(waiting, { type: 'move', place: 3 }).said, 'swapped places 1 and 3');
  const off = apply(waiting, { type: 'cancel' });
  assert.equal(off.moving, false);
  assert.equal(off.said, 'move cancelled');
  assert.equal(apply(off, { type: 'focus', place: 2 }).said, null);
  assert.equal(apply(d, { type: 'cancel' }).said, null);
});

test('the key strip starts shown and one action flips it', () => {
  const d = place(empty(), ['a']);
  assert.equal(d.strip, true);
  assert.equal(apply(d, { type: 'strip' }).strip, false);
  assert.equal(apply(apply(d, { type: 'strip' }), { type: 'strip' }).strip, true);
});

test('a restart or update waits armed until its letter, any other action, or Esc', () => {
  const d = desk(['a', 'b'], 'a');
  const armed = apply(d, { type: 'arm', what: 'restart' });
  assert.equal(armed.armed, 'restart');
  assert.equal(apply(armed, { type: 'restart' }).armed, null);
  assert.equal(apply(armed, { type: 'focus', place: 2 }).armed, null);
  const cancelled = apply(armed, { type: 'cancel' });
  assert.equal(cancelled.armed, null);
  assert.equal(cancelled.said, 'restart cancelled');
  assert.equal(apply(apply(d, { type: 'move' }), { type: 'arm', what: 'update' }).moving, false);
  // The holder's confirmation, armed again after a refusal, starts over on a new arm.
  const holder = apply({ ...apply(d, { type: 'arm', what: 'update' }), armedAgain: true }, { type: 'arm', what: 'holder' });
  assert.deepEqual([holder.armed, holder.armedAgain], ['holder', false]);
  assert.equal(apply(holder, { type: 'holder' }).armed, null);
});

test('a close waits armed for its chord again; the close and a new slot leave the places to the sessions', () => {
  const d = desk(['a', 'b'], 'a');
  const armed = apply(d, { type: 'arm', what: 'close' });
  assert.equal(armed.armed, 'close');
  const closing = apply(armed, { type: 'close' });
  assert.deepEqual([closing.armed, closing.slots, closing.stage], [null, ['a', 'b'], 'a']);
  assert.equal(apply(armed, { type: 'cancel' }).said, 'close cancelled');
  assert.equal(apply(armed, { type: 'new' }).armed, null);
  assert.deepEqual(apply(d, { type: 'new' }).slots, ['a', 'b']);
});

test('a bell counts from what the window first saw; a count that fell (a server restart) is a new start, not a bell', () => {
  const cards = (a, b) => [{ id: 'a', bells: a }, { id: 'b', bells: b }];
  let r = bellsRung(null, cards(2, 0));
  assert.deepEqual(r.ids, []);
  r = bellsRung(r.counts, cards(3, 0));
  assert.deepEqual(r.ids, ['a']);
  r = bellsRung(r.counts, cards(0, 1));
  assert.deepEqual(r.ids, ['b']);
  assert.deepEqual(bellsRung(r.counts, [...cards(0, 1), { id: 'c', bells: 1 }]).ids, ['c']);
});

test('a bell marks a card off the stage until it is staged, and a closed slot takes its mark with it', () => {
  let d = rang(desk(['a', 'b', 'c'], 'a'), ['a', 'b', 'c']);
  assert.deepEqual(d.rung, ['b', 'c']);
  d = unmark(focus(d, 2));
  assert.deepEqual(d.rung, ['c']);
  d = unmark(place(d, ['a', 'b']));
  assert.deepEqual(d.rung, []);
});

test('a mark goes once its card is seen: typed into, or open while the window is focused', () => {
  let d = rang(desk(['a', 'b', 'c', 'e'], 'a'), ['b', 'c', 'e']);
  assert.deepEqual(d.rung, ['b', 'c', 'e']);
  // Typed into, as by a click in its terminal, Caps + h/t/n/s or Opt + N.
  d = unmark(apply(d, { type: 'type', place: 2 }), { focused: true });
  assert.deepEqual(d.rung, ['c', 'e']);
  // Pinned open, it is seen while the window is focused, not while it is away.
  d = { ...d, open: ['c'] };
  assert.deepEqual(unmark(d, { focused: false }).rung, ['c', 'e']);
  assert.deepEqual(unmark(d, { focused: true }).rung, ['e']);
  // Typed into while the window is away (Cmd + Tab to another app), its mark waits for the focus.
  assert.deepEqual(unmark({ ...d, typing: 'e', open: [] }, { focused: false }).rung, ['c', 'e']);
  // A ring on a card the owner sees marks nothing; on one they do not, it does.
  const seenNow = { ...desk(['a', 'b', 'c'], 'a'), typing: 'b' };
  assert.deepEqual(rang(seenNow, ['b'], { focused: true }).rung, []);
  assert.deepEqual(rang(seenNow, ['b'], { focused: false }).rung, ['b']);
});

test('Caps + b puts the 🔔 on the terminal typed in until taken off or a line is sent there; seeing it never takes it off', () => {
  let d = { ...desk(['a', 'b', 'c'], 'a'), typing: 'b' };
  d = unmark(apply(d, { type: 'mark' }), { focused: true });
  assert.deepEqual([d.rung, d.bellHand], [['b'], { b: true }]);
  assert.match(d.said, /place 2/);
  // Still in it: the mark stays, though the card is open and seen.
  d = unmark(apply(d, { type: 'strip' }), { focused: true });
  assert.deepEqual(d.rung, ['b']);
  // Left for another card, the stage, staged, and typed into again: it stays.
  d = unmark({ ...apply(d, { type: 'type', place: 3 }), open: ['b'] }, { focused: true });
  d = unmark(apply(d, { type: 'untype' }), { focused: true });
  d = unmark(focus(d, 2), { focused: true });
  d = unmark(focus(d, 1), { focused: true });
  d = unmark(apply(d, { type: 'type', place: 2 }), { focused: true });
  assert.deepEqual([d.rung, d.bellHand], [['b'], { b: true }]);
  // A line sent into another terminal leaves it; one sent into its own takes it off.
  assert.equal(submitted(d, 'c'), d);
  d = unmark(submitted(d, 'b'), { focused: true });
  assert.deepEqual([d.rung, d.bellHand], [[], {}]);
  // Pressed again while marked: taken off.
  d = apply(d, { type: 'mark' });
  assert.deepEqual(apply(d, { type: 'mark' }).rung, []);
  // A bell the terminal rang still goes once seen, and a line sent takes off no mark it did not put.
  let r = rang(desk(['a', 'b'], 'a'), ['b']);
  assert.equal(submitted(r, 'b'), r);
  r = unmark(apply(r, { type: 'type', place: 2 }), { focused: true });
  assert.deepEqual(r.rung, []);
  // On the stage it marks the staged terminal, kept through leaving and coming back.
  let s = unmark(apply(desk(['a', 'b'], 'a'), { type: 'mark' }), { focused: true });
  s = unmark(apply(s, { type: 'type', place: 2 }), { focused: true });
  s = unmark(apply(s, { type: 'untype' }), { focused: true });
  assert.deepEqual(s.rung, ['a']);
  // A desk saved before keeps its hand-put marks.
  assert.deepEqual(unmark({ ...desk(['a', 'b'], 'a'), rung: ['a'], bellHand: { a: 'set' } }, { focused: true }).rung, ['a']);
});

test('a session is staged by id only when it holds a place', () => {
  const d = desk(['a', 'b'], 'a');
  assert.equal(stageId(d, 'b').stage, 'b');
  assert.equal(stageId(d, 'zz'), d);
});

test('a card typed into takes the typing and the stage keeps its session; clicking the stage gives it back', () => {
  let d = desk(['a', 'b', 'notes'], 'a');
  d = apply(d, { type: 'type', place: 2 });
  assert.equal(d.typing, 'b');
  assert.equal(d.stage, 'a');
  assert.equal(apply(d, { type: 'untype' }).typing, null);
  // Another card, or the one on place 3, takes it over.
  assert.equal(apply(d, { type: 'type', place: 3 }).typing, 'notes');
  // The staged session's card and an empty place have nothing to type into.
  assert.equal(apply(d, { type: 'type', place: 1 }).typing, null);
  assert.equal(apply(d, { type: 'type', place: 7 }).typing, null);
});

test('typing into the card typed into again keeps the typing there, as a click on the stage keeps it on the stage', () => {
  // Place 1 staged, the card typed into below its entry, and the cards under
  // that, which took its room when a click in its screen used to end the
  // typing.
  let d = { ...empty(), slots: ['central', 'bench', 'assist', 'docs', null, null, null, null, null, 'notes'], stage: 'central' };
  d = apply(d, { type: 'type', place: 2 });
  for (let i = 0; i < 3; i++) d = apply(d, { type: 'type', place: 2 });
  assert.deepEqual([d.stage, d.typing], ['central', 'bench']);
  assert.equal(apply(d, { type: 'type', place: 3 }).typing, 'assist');
  assert.equal(apply(d, { type: 'type', place: 0 }).typing, 'notes');
  assert.equal(apply(d, { type: 'type', place: 1 }).typing, null);
});

test('typing into a card ends with anything that stages, and lasts through the keys that stage nothing', () => {
  const d = apply(desk(['a', 'b', 'c', 'notes'], 'a'), { type: 'type', place: 2 });
  for (const a of [{ type: 'focus', place: 3 }, { type: 'focus', place: 2 }]) assert.equal(apply(d, a).typing, null, a.type);
  assert.equal(apply(d, { type: 'cycle', dir: 1 }).typing, 'c');
  assert.equal(stageId(d, 'c').typing, null);
  for (const a of [{ type: 'fold', place: 3 }, { type: 'strip' }, { type: 'arm', what: 'restart' }, { type: 'move' }]) assert.equal(apply(d, a).typing, 'b', a.type);
  // A move trades the staged session's place; the card typed into stays it.
  assert.equal(apply(apply(d, { type: 'move' }), { type: 'move', place: 2 }).typing, 'b');
});

test('the card typed into goes with its session', () => {
  const d = apply(desk(['a', 'b'], 'a'), { type: 'type', place: 2 });
  assert.equal(place(d, ['a']).typing, null);
  assert.equal(place(d, ['a', 'b']).typing, 'b');
});

test('a drop into a card it is not typed into is said on the card until it is typed into or staged', () => {
  let d = desk(['a', 'b', 'c', 'notes'], 'a');
  d = dropped(dropped(d, 'b', { files: 2 }), 'b', { text: true });
  d = dropped(d, 'notes', { files: 1 });
  assert.deepEqual(unmark(d).drops, { b: { files: 2, texts: 1 }, notes: { files: 1, texts: 0 } });
  assert.deepEqual(Object.keys(unmark(apply(d, { type: 'type', place: 2 })).drops), ['notes']);
  assert.deepEqual(Object.keys(unmark(focus(d, 2)).drops), ['notes']);
  assert.deepEqual(Object.keys(unmark(apply(d, { type: 'type', place: 4 })).drops), ['b']);
  assert.deepEqual(Object.keys(unmark(place(d, ['a', 'c', 'notes'])).drops), ['notes']);
});

test('the card typed into comes back by id after a window restart, unless its session is staged or gone', () => {
  const d = desk(['a', 'b', 'notes'], 'a');
  assert.equal(typeId(d, 'b').typing, 'b');
  assert.equal(typeId(d, 'notes').typing, 'notes');
  assert.equal(typeId(d, 'a').typing, null);
  assert.equal(typeId(d, 'zz').typing, null);
});

test('a desk saved before the notes were a terminal puts them on place 0, where they were, when it is free', () => {
  const old = { slots: ['a', 'b'], stage: 'a' };
  assert.deepEqual(fromSaved(old, 'notes').slots, ['a', 'b', null, null, null, null, null, null, null, 'notes']);
  // Where a window of that time put them, once the server called them a terminal.
  assert.deepEqual(fromSaved({ slots: ['a', 'notes', 'b'] }, 'notes').slots, ['a', null, 'b', null, null, null, null, null, null, 'notes']);
  // Place 0 held: left as saved, and the notes take the first free place.
  const full = { slots: Array.from({ length: 10 }, (_, i) => `s${i}`) };
  assert.equal(fromSaved(full, 'notes'), full);
  // Saved since: as it is.
  const now = { v: 4, slots: ['notes', 'a'], open: ['a'] };
  assert.equal(fromSaved(now, 'notes'), now);
  // No notes terminal: place 0 empties on the first poll.
  assert.deepEqual(place({ ...empty(), ...fromSaved(old, 'notes') }, ['a', 'b']).slots, ['a', 'b']);
});

test('a desk saved with secondary and collapsed cards comes back with the secondary open, and the rest closed', () => {
  assert.deepEqual(fromSaved({ v: 3, slots: ['a', 'b', 'c', 'notes'], open: ['b'], collapsed: ['notes', 'c'], secondary: 'a' }, 'notes'), { v: 3, slots: ['a', 'b', 'c', 'notes'], open: ['a'] });
  assert.deepEqual(fromSaved({ v: 3, slots: ['a'], open: [], collapsed: ['a'], secondary: 'a' }, 'notes'), { v: 3, slots: ['a'], open: [] });
});

test('a desk saved with running sessions the owner closed comes back without them, its kept cards open', () => {
  const old = { v: 4, slots: ['a', 'b', 'c'], stage: 'a', open: ['c'], closed: ['b'] };
  const d = { ...empty(), ...fromSaved(old, 'notes') };
  assert.equal('closed' in d, false);
  assert.deepEqual(d.open, ['c']);
  assert.deepEqual([isOpen(d, 'b'), isOpen(d, 'c')], [false, true]);
});

test('a desk saved before Opt + N collapsed cards comes back with none opened, since open then also meant more room', () => {
  assert.deepEqual(fromSaved({ v: 2, slots: ['a', 'notes'], open: ['notes', 'a'] }, 'notes'), { v: 2, slots: ['a', 'notes'], open: [] });
  const none = { v: 2, slots: ['a'], open: [] };
  assert.equal(fromSaved(none, 'notes'), none);
  assert.deepEqual(fromSaved({ slots: ['a'], open: ['a'] }, 'notes'), { slots: ['a', null, null, null, null, null, null, null, null, 'notes'], open: [] });
});

test('the stage key stages the card typed into, typing and all; again, the one staged before comes back', () => {
  let d = { ...desk(['a', 'b', 'c'], 'a'), typing: 'c' };
  let next = remember(d, apply(d, { type: 'swap' }));
  assert.deepEqual([next.stage, next.typing, next.back], ['c', null, 'a']);
  d = next;
  next = remember(d, apply(d, { type: 'swap' }));
  assert.deepEqual([next.stage, next.typing, next.back], ['a', null, 'c']);
  // Staged by its key, the stage before is the one it brings back.
  d = remember(next, apply(next, { type: 'focus', place: 2 }));
  assert.equal(apply(d, { type: 'swap' }).stage, 'a');
});

test('the stage key on the stage with nothing staged before, or that one closed, says so and moves nothing', () => {
  const d = desk(['a', 'b'], 'a');
  assert.equal(swap(d).stage, 'a');
  assert.match(swap(d).said, /nothing was on the stage before/);
  const gone = { ...place({ ...d, back: 'b' }, ['a']), back: 'b' };
  assert.equal(swap(gone).stage, 'a');
});

test('a move takes the card typed into, not the staged one, and the typing stays with it', () => {
  const d = { ...desk(['a', 'b', 'c']), typing: 'c' };
  assert.equal(focusedId(d), 'c');
  const next = apply(apply(d, { type: 'move' }), { type: 'move', place: 1 });
  assert.deepEqual(next.slots, ['c', 'b', 'a']);
  assert.equal(next.stage, 'a');
  assert.equal(next.typing, 'c');
  assert.equal(next.said, 'swapped places 3 and 1');
});

test('with no card typed into, the terminal typed in is the staged one', () => {
  assert.equal(focusedId(desk(['a', 'b'], 'b')), 'b');
});

test('a card typed into takes a step more or less height, kept by terminal, within bounds', () => {
  let d = { ...desk(['a', 'b', 'c']), typing: 'b' };
  d = apply(apply(d, { type: 'height', dir: 1 }), { type: 'height', dir: 1 });
  assert.deepEqual(d.heights, { b: 2 });
  d = apply({ ...d, typing: 'c' }, { type: 'height', dir: -1 });
  assert.deepEqual(d.heights, { b: 2, c: -1 });
  d = apply(d, { type: 'height', dir: 1 });
  assert.deepEqual(d.heights, { b: 2 });
  for (let i = 0; i < 3; i++) d = apply({ ...d, typing: 'b' }, { type: 'height', dir: 1 });
  assert.equal(d.heights.b, 3);
  assert.equal(d.said, 'as tall as a card goes');
});

test('a height needs a card typed into, and goes when the card closes or its terminal does', () => {
  const d = desk(['a', 'b', 'c']);
  assert.match(apply(d, { type: 'height', dir: 1 }).said, /type into one first/);
  const sized = { ...d, heights: { b: 2, c: 1 } };
  assert.deepEqual(toggleOpen({ ...sized, open: ['b'] }, 2).heights, { c: 1 });
  // Unpinning the card typed into leaves it open, and its height with it.
  assert.deepEqual(toggleOpen({ ...sized, typing: 'b', open: ['b'] }, 2).heights, { b: 2, c: 1 });
  assert.deepEqual(place(sized, ['a', 'b']).heights, { b: 2 });
});

test('a split is kept as given, and one that goes no further says so', () => {
  const d = desk(['a', 'b']);
  assert.equal(apply(d, { type: 'split', dir: 1, to: 2 }).split, 2);
  assert.equal(apply(d, { type: 'split', dir: 1, to: null }).said, 'the stage is as wide as it goes');
  assert.equal(apply(d, { type: 'split', dir: -1, to: null }).said, 'the cards are as wide as they go');
  // The one width is both views'.
  const t = { ...d, view: 'topics' };
  assert.equal(apply(apply(t, { type: 'split', dir: -1, to: -2 }), { type: 'view' }).split, -2);
  assert.equal(apply(t, { type: 'split', dir: -1, to: null }).said, 'the topics are as wide as they go');
  assert.equal(apply({ ...t, second: t.slots.find((id) => id != null && id !== t.stage) }, { type: 'split', dir: -1, to: null }).said, 'the second stage is as wide as it goes');
});

test('the staged terminal closing gives the stage to place 1, else the lowest place left', () => {
  const d = { ...desk(['a', null, 'c', 'd']), stage: 'd' };
  assert.equal(heir(d, 'd'), 'a');
  assert.equal(heir({ ...d, stage: 'a' }, 'a'), 'c');
  const ten = desk(['a', null, null, null, null, null, null, null, null, 'z', 'k']);
  assert.equal(heir(ten, 'a'), 'z');
  assert.equal(heir(desk(['a']), 'a'), null);
});

test('a card is closed however warm, rung or lately typed into, unless opened', () => {
  let d = { ...desk(['a', 'b']), rung: ['b'] };
  assert.equal(isOpen(d, 'b'), false);
  // Typed into, it is open; once the typing leaves, closed again.
  d = apply(d, { type: 'type', place: 2 });
  assert.equal(isOpen(d, 'b'), true);
  d = apply(d, { type: 'untype' });
  assert.equal(isOpen(d, 'b'), false);
  // Opened by the owner, it stays open.
  assert.equal(isOpen(apply(d, { type: 'fold', place: 2 }), 'b'), true);
});

test('a move of a named terminal, as a drag makes, swaps it wherever the typing is, and leaves the stage and the typing', () => {
  const d = { ...desk(['a', 'b', 'c'], 'a'), typing: 'b', moving: true };
  const moved = apply(d, { type: 'move', id: 'c', place: 1 });
  assert.deepEqual(moved.slots, ['c', 'b', 'a']);
  assert.equal(moved.stage, 'a');
  assert.equal(moved.typing, 'b');
  assert.equal(moved.moving, false);
  assert.equal(moved.said, 'swapped places 3 and 1');
  // One gone meanwhile moves nothing.
  assert.deepEqual(apply(d, { type: 'move', id: 'z', place: 1 }).slots, ['a', 'b', 'c']);
});

// The topics view shows the stage and no cards, but for a card typed into or
// the second stage, which take the topics' place.
const topics = (over = {}) => ({ ...place(empty(), ['a', 'b', 'c', 'd']), view: 'topics', ...over });
const press = (d, type, more = {}) => remember(d, apply(d, { type, ...more }));
const shownOf = (d) => [d.stage, d.typing];

test('in the topics view only the card typed into and the second stage are open, pins and all', () => {
  const d = topics({ open: ['b', 'c'] });
  assert.deepEqual(['b', 'c', 'd'].filter((id) => isOpen(d, id)), []);
  assert.deepEqual(panelCards(d), []);
  assert.deepEqual(panelCards(topics({ second: 'c' })), ['c']);
  assert.deepEqual(panelCards(topics({ second: 'c', typing: 'c' })), ['c']);
  assert.deepEqual(panelCards(topics({ second: 'c', typing: 'b' })), ['c', 'b']);
  assert.equal(panelCards({ ...d, view: 'cards' }), null);
  // A pinned card is not seen there, so its bell stays.
  assert.deepEqual(rang(d, ['b'], { focused: true }).rung, ['b']);
});

test('changing view keeps the typing with its terminal, which takes the stage where its card is not shown', () => {
  assert.equal(press(topics(), 'view').view, 'cards');
  assert.equal(press(topics({ view: 'cards' }), 'view').view, 'topics');
  const away = press(topics({ view: 'cards', typing: 'b' }), 'view');
  assert.deepEqual(shownOf(away), ['b', null]);
  // Back in the cards view it is in its card again, unless another was
  // staged meanwhile.
  assert.deepEqual(shownOf(press(away, 'view')), ['a', 'b']);
  assert.deepEqual(shownOf(press(press(away, 'focus', { place: 3 }), 'view')), ['c', null]);
  const round = press(press(away, 'focus', { place: 3 }), 'focus', { place: 2 });
  assert.deepEqual(shownOf(press(round, 'view')), ['b', null]);
  assert.deepEqual(shownOf(press(topics({ view: 'cards', typing: 'b', second: 'b' }), 'view')), ['a', 'b']);
  assert.deepEqual(shownOf(press(topics({ view: 'cards', typing: 'b', reviewing: ['b'] }), 'view')), ['a', 'b']);
  assert.deepEqual(shownOf(press(topics({ typing: 'b', second: 'b' }), 'view')), ['a', 'b']);
  // The pins are the cards view's, kept while in the other.
  assert.deepEqual(press(topics({ open: ['c'] }), 'view').open, ['c']);
});

test('the typing goes back to its card only while its terminal is still on the stage', () => {
  // A new terminal, a jump by id and a close change the stage on their own.
  const away = press(topics({ view: 'cards', typing: 'b', stage: 'c' }), 'view');
  const made = remember(away, arrived(place(away, ['a', 'b', 'c', 'd', 'e']), 'e'));
  assert.deepEqual(shownOf(press(made, 'view')), ['e', null]);
  assert.deepEqual(shownOf(press(remember(away, stageId(away, 'd')), 'view')), ['d', null]);
  const shut = place(remember(away, closed(away, 'b')), ['a', 'c', 'd']);
  assert.deepEqual(shownOf(press(shut, 'view')), ['a', null]);
});

test('Cmd + o leaves a second stage made in the topics view, not giving its terminal the stage back', () => {
  const two = press(press(topics({ view: 'cards', typing: 'b' }), 'view'), 'second');
  assert.deepEqual([two.stage, two.second], ['b', 'a']);
  const back = press(two, 'view');
  assert.deepEqual([back.stage, back.second, back.typing], ['b', 'a', null]);
  assert.equal(press(press(back, 'view'), 'view').second, 'a');
});

test('in the topics view Opt + N stages a terminal not shown, and types into the second stage', () => {
  assert.deepEqual(shownOf(press(topics(), 'open', { place: 3 })), ['c', null]);
  assert.deepEqual(shownOf(press(topics({ second: 'c' }), 'open', { place: 3 })), ['a', 'c']);
  assert.deepEqual(shownOf(press(topics({ second: 'c', typing: 'c' }), 'open', { place: 2 })), ['b', null]);
  assert.deepEqual(shownOf(press(topics({ second: 'c', typing: 'c' }), 'open', { place: 1 })), ['a', null]);
  // On the second stage typed into, it unpins, which ends it, as on a card.
  assert.equal(press(topics({ second: 'c', typing: 'c' }), 'open', { place: 3 }).second, null);
});

test('in the topics view Ctrl + Tab stages the next or previous terminal by place', () => {
  let d = topics();
  d = press(d, 'cycle', { dir: 1 });
  assert.deepEqual(shownOf(d), ['b', null]);
  d = press(d, 'cycle', { dir: -1 });
  d = press(d, 'cycle', { dir: -1 });
  assert.deepEqual(shownOf(d), ['d', null]);
  assert.deepEqual(shownOf(press(topics(), 'cycle', { dir: 1, skip: ['b'] })), ['c', null]);
});

test('with a second stage in the topics view, Ctrl + Tab goes between the two', () => {
  const d = topics({ second: 'c', open: ['b'] });
  const one = press(d, 'cycle', { dir: 1 });
  assert.deepEqual(shownOf(one), ['a', 'c']);
  assert.deepEqual(shownOf(press(one, 'cycle', { dir: 1 })), ['a', null]);
  assert.deepEqual(shownOf(press(d, 'cycle', { dir: -1 })), ['a', 'c']);
});

test('in the topics view Cmd + Return puts the terminal staged before beside the stage', () => {
  const on = press(press(topics(), 'focus', { place: 2 }), 'second', { last: 'd' });
  assert.deepEqual([on.stage, on.second, on.typing], ['b', 'a', null]);
  assert.match(on.said, /goes between the two/);
  assert.doesNotMatch(on.said, /pinned/);
  // With none staged before, the card typed into last; with neither, it says.
  assert.equal(press(topics(), 'second', { last: 'd' }).second, 'd');
  const none = press(topics(), 'second');
  assert.equal(none.second, null);
  assert.match(none.said, /stage/);
  // Ending it leaves no card behind, from either stage.
  for (const typing of [null, 'a']) {
    const off = press({ ...on, typing }, 'second');
    assert.deepEqual([off.second, off.typing], [null, null]);
    assert.deepEqual(panelCards(off), []);
  }
});

test('in the topics view a pin on the stage says whose pins are, and the cards view keeps what it had', () => {
  const d = topics({ back: 'b' });
  const next = press(d, 'pin');
  assert.deepEqual(next.open, []);
  assert.match(next.said, /cards view/);
  assert.equal(press(topics({ second: 'c' }), 'pin').second, null);
  // On a card shown there, it pins, and says where that shows.
  const pinned = press(topics({ typing: 'b', reviewing: ['b'] }), 'pin');
  assert.deepEqual(pinned.open, ['b']);
  assert.equal(pinned.pinNote.what, 'pinned-cards');
});

test('in the topics view heights stay as they are, and it says so', () => {
  const tall = press(topics({ typing: 'b', second: 'b' }), 'height', { dir: 1 });
  assert.equal(tall.heights, undefined);
  assert.match(tall.said, /cards view/);
});

test('in the topics view a new terminal takes the stage, pinned for the cards view', () => {
  const next = arrived(topics({ typing: 'c', second: 'c' }), 'd');
  assert.deepEqual([next.stage, next.typing, next.second, next.open], ['d', null, 'c', ['d']]);
});

test('the topics\' list takes the typing where it is shown, and gives it up to anything that goes to a terminal', () => {
  const d = press(topics(), 'list');
  assert.equal(d.list, true);
  for (const [type, more] of [['untype'], ['focus', { place: 1 }], ['focus', { place: 3 }], ['cycle', { dir: 1 }], ['view'], ['second', { last: 'b' }], ['swap'], ['move'], ['arm', { what: 'restart' }], ['new']]) assert.equal(press(d, type, more).list, false, type);
  assert.equal(stageId(d, 'b').list, false);
  // What only changes how the desk looks leaves it there.
  for (const [type, more] of [['split', { dir: -1, to: -1 }], ['height', { dir: 1 }], ['strip'], ['mark']]) assert.equal(press(d, type, more).list, true, type);
  assert.equal(press(topics({ second: 'b' }), 'list').list, false);
  assert.equal(press(topics({ view: 'cards' }), 'list').list, false);
});
