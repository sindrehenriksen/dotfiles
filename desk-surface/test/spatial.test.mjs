import { test } from 'node:test';
import assert from 'node:assert/strict';
import { empty, place } from '../lib/desk.mjs';
import { goTarget, LIST } from '../lib/spatial.mjs';

// Place 1 holds 'a' on the stage; the cards are b, c, d.
const desk = (over = {}) => ({ ...place(empty(), ['a', 'b', 'c', 'd']), ...over });

test('from the stage, east types into the card typed into last, else the one level with the stage, else the first', () => {
  assert.equal(goTarget(desk(), 'east', { last: 'c', level: 'd' }), 'c');
  assert.equal(goTarget(desk(), 'east', { level: 'd' }), 'd');
  assert.equal(goTarget(desk(), 'east'), 'b');
});

test('the card typed into last counts only while it is a card that takes typing', () => {
  assert.equal(goTarget(desk({ stage: 'c' }), 'east', { last: 'c' }), 'a');
  assert.equal(goTarget(desk(), 'east', { last: 'c', skip: ['c'], level: 'd' }), 'd');
  assert.equal(goTarget(desk(), 'east', { last: 'gone' }), 'b');
});

test('with a second stage, east from the stage goes there, and its neighbours are still a step away', () => {
  assert.equal(goTarget(desk({ second: 'c' }), 'east', { last: 'b', level: 'd' }), 'c');
  assert.equal(goTarget(desk({ second: 'c' }), 'east', { last: 'b', skip: ['c'] }), 'b');
  assert.equal(goTarget(desk({ second: 'c', typing: 'c' }), 'south'), 'd');
  assert.equal(goTarget(desk({ second: 'c', typing: 'c' }), 'north'), 'b');
});

test('the stage is the west, top and bottom edge', () => {
  for (const dir of ['west', 'north', 'south']) assert.equal(goTarget(desk(), dir), null, dir);
});

test('east from the stage is an edge with no card to type into, or no column shown', () => {
  assert.equal(goTarget(place(empty(), ['a']), 'east'), null);
  assert.equal(goTarget(desk(), 'east', { skip: ['b', 'c', 'd'] }), null);
  assert.equal(goTarget(desk(), 'east', { shown: false }), null);
});

test('in the column, north and south step through the cards by place, and stop at its ends', () => {
  assert.equal(goTarget(desk({ typing: 'b' }), 'south'), 'c');
  assert.equal(goTarget(desk({ typing: 'd' }), 'north'), 'c');
  assert.equal(goTarget(desk({ typing: 'b' }), 'north'), null);
  assert.equal(goTarget(desk({ typing: 'd' }), 'south'), null);
});

test('the staged entry and the cards that cannot take typing are passed over', () => {
  assert.equal(goTarget(desk({ stage: 'b', typing: 'a' }), 'south'), 'c');
  assert.equal(goTarget(desk({ typing: 'b' }), 'south', { skip: ['c'] }), 'd');
});

test('west from a card is the stage; east from a card is an edge', () => {
  assert.equal(goTarget(desk({ typing: 'c' }), 'west'), 'a');
  assert.equal(goTarget(desk({ typing: 'c' }), 'east'), null);
});

test('in the topics view only a card that is shown can be gone to', () => {
  assert.equal(goTarget(desk({ view: 'topics', open: ['b'] }), 'east', { last: 'b', level: 'b' }), null);
  assert.equal(goTarget(desk({ view: 'topics', second: 'c' }), 'east', { last: 'b' }), 'c');
  assert.equal(goTarget(desk({ view: 'topics', second: 'c', typing: 'c' }), 'west'), 'a');
  assert.equal(goTarget(desk({ view: 'topics', second: 'c', typing: 'c' }), 'south'), null);
});

test('in the topics view with nothing beside the stage, east goes into the list, while it has a row', () => {
  const topics = (over) => desk({ view: 'topics', ...over });
  assert.equal(goTarget(topics(), 'east', { list: true }), LIST);
  assert.equal(goTarget(topics(), 'east', { list: false }), null);
  assert.equal(goTarget(topics({ second: 'c' }), 'east', { list: true }), 'c');
  // One beside the stage that takes no typing has the list's place all the same.
  assert.equal(goTarget(topics({ second: 'c' }), 'east', { list: true, skip: ['c'] }), null);
  assert.equal(goTarget(desk(), 'east', { list: true, skip: ['b', 'c', 'd'] }), null);
});

test('from the list, west is the stage, east an edge, and north and south its rows', () => {
  const at = (dir) => goTarget(desk({ view: 'topics', list: true }), dir, { list: true });
  assert.deepEqual([at('west'), at('east'), at('north'), at('south')], ['a', null, LIST, LIST]);
});
