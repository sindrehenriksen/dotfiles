import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout } from '../lib/layout.mjs';

// Window widths as the window manager places them (hammerspoon/init.lua:
// 10 px from a screen's edge, 5 px from the next column).
test('on the work monitor, a window on its right two thirds gives the stage and the cards a third each', () => {
  assert.deepEqual(layout({ width: 2278, height: 1372, screen: 3440 }), { stage: 1124, cards: 1124, tiles: 220 });
});

test('a window over the whole screen is split evenly: the work monitor, the laptop, a home monitor', () => {
  assert.deepEqual(layout({ width: 3420, height: 1372, screen: 3440 }), { stage: 1695, cards: 1695, tiles: 220 });
  assert.deepEqual(layout({ width: 1512, height: 949, screen: 1512 }), { stage: 741, cards: 741, tiles: 171 });
  assert.deepEqual(layout({ width: 2540, height: 1380, screen: 2560 }), { stage: 1255, cards: 1255, tiles: 220 });
});

test('a window narrower than two thirds keeps the stage at a third of the screen and gives the cards the rest', () => {
  assert.deepEqual(layout({ width: 1705, height: 1372, screen: 3440 }), { stage: 1124, cards: 551, tiles: 220 });
  assert.deepEqual(layout({ width: 1265, height: 1380, screen: 2560 }), { stage: 831, cards: 404, tiles: 220 });
});

test('the stage never takes more than a third, however the width is shared', () => {
  for (const width of [1400, 1800, 2200, 2278]) assert.ok(layout({ width, height: 1372, screen: 3440 }).stage <= 1124, `at ${width}`);
});

test('the card column keeps its minimum: 30% of a window from 760 px, a narrow column under it', () => {
  assert.deepEqual(layout({ width: 1132, height: 1372, screen: 3440 }), { stage: 762, cards: 340, tiles: 220 });
  assert.deepEqual(layout({ width: 741, height: 911, screen: 1512 }), { stage: 482, cards: 229, tiles: 164 });
});

test('a very narrow window has no cards, a low one no tiles', () => {
  assert.deepEqual(layout({ width: 500, height: 900, screen: 1512 }), { stage: 480, cards: 0, tiles: 162 });
  assert.equal(layout({ width: 1512, height: 560, screen: 1512 }).tiles, 0);
});

test('with no screen known the window stands in for it', () => {
  assert.equal(layout({ width: 1512, height: 949 }).stage, 741);
});
