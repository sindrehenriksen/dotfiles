import { test } from 'node:test';
import assert from 'node:assert/strict';
import { empty, place } from '../lib/desk.mjs';
import { goTarget } from '../lib/spatial.mjs';

// Place 1 holds 'a' on the stage; the column draws b, c, d (place order here).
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

test('the stage is the west, top and bottom edge', () => {
  for (const dir of ['west', 'north', 'south']) assert.equal(goTarget(desk(), dir), null, dir);
});

test('east from the stage is an edge with no card to type into, or no column shown', () => {
  assert.equal(goTarget(place(empty(), ['a']), 'east'), null);
  assert.equal(goTarget(desk(), 'east', { skip: ['b', 'c', 'd'] }), null);
  assert.equal(goTarget(desk(), 'east', { shown: false }), null);
});

test('in the column, north and south step through the cards as drawn, and stop at its ends', () => {
  const column = ['a', 'd', 'b', 'c'];
  assert.equal(goTarget(desk({ typing: 'd' }), 'south', { column }), 'b');
  assert.equal(goTarget(desk({ typing: 'b' }), 'north', { column }), 'd');
  assert.equal(goTarget(desk({ typing: 'd' }), 'north', { column }), null);
  assert.equal(goTarget(desk({ typing: 'c' }), 'south', { column }), null);
});

test('the staged entry and the cards that cannot take typing are passed over', () => {
  const column = ['b', 'a', 'c', 'd'];
  assert.equal(goTarget(desk({ typing: 'b' }), 'south', { column }), 'c');
  assert.equal(goTarget(desk({ typing: 'b' }), 'south', { column, skip: ['c'] }), 'd');
});

test('west from a card is the stage; east from a card is an edge', () => {
  assert.equal(goTarget(desk({ typing: 'c' }), 'west'), 'a');
  assert.equal(goTarget(desk({ typing: 'c' }), 'east'), null);
});
