import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, splitStep, topicsLayout } from '../lib/layout.mjs';

// Window widths as the window manager places them (hammerspoon/init.lua:
// 10 px from a screen's edge, 5 px from the next column).
test('on the work monitor, a window on its right two thirds gives the stage and the cards a third each', () => {
  assert.deepEqual(layout({ width: 2278, height: 1372, screen: 3440 }), { stage: 1124, cards: 1124, tiles: 290, alerts: 3 });
});

test('a window over the whole screen is split evenly: the work monitor, the laptop, a home monitor', () => {
  assert.deepEqual(layout({ width: 3420, height: 1372, screen: 3440 }), { stage: 1695, cards: 1695, tiles: 290, alerts: 3 });
  assert.deepEqual(layout({ width: 1512, height: 949, screen: 1512 }), { stage: 741, cards: 741, tiles: 228, alerts: 1 });
  assert.deepEqual(layout({ width: 2540, height: 1380, screen: 2560 }), { stage: 1255, cards: 1255, tiles: 290, alerts: 3 });
});

test('a window narrower than two thirds keeps the stage at a third of the screen and gives the cards the rest', () => {
  assert.deepEqual(layout({ width: 1705, height: 1372, screen: 3440 }), { stage: 1124, cards: 551, tiles: 290, alerts: 3 });
  assert.deepEqual(layout({ width: 1265, height: 1380, screen: 2560 }), { stage: 831, cards: 404, tiles: 290, alerts: 3 });
});

test('the stage never takes more than a third, however the width is shared', () => {
  for (const width of [1400, 1800, 2200, 2278]) assert.ok(layout({ width, height: 1372, screen: 3440 }).stage <= 1124, `at ${width}`);
});

test('the card column keeps its minimum: 30% of a window from 760 px, a narrow column under it', () => {
  assert.deepEqual(layout({ width: 1132, height: 1372, screen: 3440 }), { stage: 762, cards: 340, tiles: 290, alerts: 3 });
  assert.deepEqual(layout({ width: 741, height: 911, screen: 1512 }), { stage: 482, cards: 229, tiles: 219, alerts: 1 });
});

test('a very narrow window has no cards, a low one no tiles', () => {
  assert.deepEqual(layout({ width: 500, height: 900, screen: 1512 }), { stage: 480, cards: 0, tiles: 216, alerts: 1 });
  assert.equal(layout({ width: 1512, height: 560, screen: 1512 }).tiles, 0);
});

test('with no screen known the window stands in for it', () => {
  assert.equal(layout({ width: 1512, height: 949 }).stage, 741);
});

test('a split moves the line by a twentieth of the shared width, either way', () => {
  const dims = { width: 2278, height: 1372, screen: 3440 };
  assert.equal(layout({ ...dims, split: 1 }).stage, 1237);
  assert.equal(layout({ ...dims, split: -1 }).stage, 1012);
  assert.equal(layout({ ...dims, split: 1 }).cards + layout({ ...dims, split: 1 }).stage, 2248);
});

test('a split keeps the cards their minimum and the stage 30% of the shared width', () => {
  const dims = { width: 2278, height: 1372, screen: 3440 };
  assert.equal(layout({ ...dims, split: 20 }).cards, 620);
  assert.equal(layout({ ...dims, split: -20 }).stage, Math.round(2248 * 0.3));
  // A window narrower than two thirds: the stage at its third is already at
  // the cards' minimum, so it can only narrow.
  assert.equal(layout({ width: 1132, height: 1372, screen: 3440, split: 3 }).stage, 762);
});

test('a split step stops at a bound, and the first press back moves the line', () => {
  const dims = { width: 2278, height: 1372, screen: 3440 };
  assert.equal(splitStep(dims, 0, 1), 1);
  assert.equal(splitStep(dims, 0, -1), -1);
  let n = 0;
  while (splitStep(dims, n, 1) != null) n = splitStep(dims, n, 1);
  assert.equal(layout({ ...dims, split: n }).cards, 620);
  assert.ok(layout({ ...dims, split: splitStep(dims, 30, -1) }).stage < layout({ ...dims, split: 30 }).stage);
  assert.equal(splitStep({ width: 500, height: 900, screen: 1512 }, 0, 1), null);
});

test('a low window lists one alert, a taller one three', () => {
  assert.equal(layout({ width: 1512, height: 949, screen: 1512 }).alerts, 1);
  assert.equal(layout({ width: 2278, height: 1372, screen: 3440 }).alerts, 3);
});

test('the topics view gives the topics 600 px and the stage the rest', () => {
  assert.deepEqual(topicsLayout({ width: 1512, height: 949 }), { stage: 882, cards: 600, tiles: true, alerts: 1, wide: false });
});

test('on a big screen the stage stops at 150 columns, and the topics take the rest', () => {
  assert.deepEqual(topicsLayout({ width: 2278, height: 1400, cell: 7.8 }), { stage: 1188, cards: 1060, tiles: true, alerts: 1, wide: true });
  assert.equal(topicsLayout({ width: 2278, height: 1400, cell: 8.4 }).stage, 1278);
  assert.equal(topicsLayout({ width: 2278, height: 800 }).wide, false);
});

test('a low window has no tiles in the topics view either', () => {
  assert.equal(topicsLayout({ width: 1512, height: 599 }).tiles, false);
  assert.equal(topicsLayout({ width: 1512, height: 600 }).tiles, true);
});

test('a smaller window narrows the topics, and the narrowest has none', () => {
  for (const [width, cards] of [[1280, 538], [900, 378], [740, 240], [500, 0]]) {
    const l = topicsLayout({ width, height: 800 });
    assert.equal(l.cards, cards, `at ${width}`);
    assert.equal(l.stage, width - (cards ? 30 : 20) - cards);
  }
});
