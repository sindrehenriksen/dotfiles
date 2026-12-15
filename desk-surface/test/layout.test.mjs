import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout } from '../lib/layout.mjs';

test('a laptop window over the whole screen: the stage is half the screen, the cards the rest, tiles under the stage', () => {
  assert.deepEqual(layout({ width: 1512, height: 949, screen: 1512 }), { stage: 756, cards: 726, tiles: 171 });
});

test('half a laptop is narrow: a narrow card column, the stage what is left', () => {
  assert.deepEqual(layout({ width: 756, height: 949, screen: 1512 }), { stage: 526, cards: 200, tiles: 171 });
});

test('on the work monitor, a window of half the screen keeps the stage it had; one over all of it caps the stage at half', () => {
  assert.deepEqual(layout({ width: 1705, height: 1400, screen: 3440 }), { stage: 1163, cards: 512, tiles: 220 });
  assert.deepEqual(layout({ width: 3440, height: 1410, screen: 3440 }), { stage: 1720, cards: 1690, tiles: 220 });
});

test('a home monitor, whole and half', () => {
  assert.deepEqual(layout({ width: 2560, height: 1415, screen: 2560 }), { stage: 1280, cards: 1250, tiles: 220 });
  assert.deepEqual(layout({ width: 1280, height: 1415, screen: 2560 }), { stage: 866, cards: 384, tiles: 220 });
});

test('a very narrow window has no cards, a low one no tiles', () => {
  assert.deepEqual(layout({ width: 500, height: 900, screen: 1512 }), { stage: 480, cards: 0, tiles: 162 });
  assert.equal(layout({ width: 1512, height: 560, screen: 1512 }).tiles, 0);
});

test('with no screen known the window stands in for it', () => {
  assert.equal(layout({ width: 1512, height: 949 }).stage, 756);
});
