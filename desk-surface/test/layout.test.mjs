import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, splitStep } from '../lib/layout.mjs';

const LAPTOP = { width: 1512, height: 949 };
const MONITOR = { width: 2278, height: 1400 };

test('the column beside the stage takes 600 px and the stage the rest', () => {
  assert.deepEqual(layout(LAPTOP), { stage: 882, cards: 600, tiles: 228, alerts: 1, wide: false });
});

test('on a big screen the stage stops at 150 columns, and the column takes the rest', () => {
  assert.deepEqual(layout({ ...MONITOR, cell: 7.8 }), { stage: 1188, cards: 1060, tiles: 290, alerts: 3, wide: true });
  assert.equal(layout({ ...MONITOR, cell: 8.4 }).stage, 1278);
  assert.equal(layout({ ...MONITOR, height: 800 }).wide, false);
});

test('a smaller window narrows the column, and the narrowest has none', () => {
  for (const [width, cards] of [[1280, 538], [900, 378], [740, 240], [500, 0]]) {
    const l = layout({ width, height: 800 });
    assert.equal(l.cards, cards, `at ${width}`);
    assert.equal(l.stage, width - (cards ? 30 : 20) - cards);
  }
});

test('a low window has no tiles, and lists one alert', () => {
  assert.equal(layout({ width: 1512, height: 599 }).tiles, 0);
  assert.equal(layout({ width: 1512, height: 600 }).tiles, 150);
  assert.equal(layout(LAPTOP).alerts, 1);
  assert.equal(layout(MONITOR).alerts, 3);
});

test('a split moves the line by a twentieth of the shared width, either way', () => {
  assert.equal(layout({ ...LAPTOP, split: 1 }).stage, 956);
  assert.equal(layout({ ...LAPTOP, split: -1 }).stage, 808);
  assert.equal(layout({ ...LAPTOP, split: 1 }).cards + layout({ ...LAPTOP, split: 1 }).stage, 1482);
});

test('a split keeps the column its minimum, and the stage 30% of the shared width and at most 150 columns', () => {
  assert.equal(layout({ ...LAPTOP, split: 20 }).cards, 454);
  assert.equal(layout({ ...LAPTOP, split: -20 }).stage, Math.round(1482 * 0.3));
  assert.equal(layout({ ...MONITOR, split: 20 }).stage, layout(MONITOR).stage);
  assert.equal(layout({ width: 740, height: 800, split: 20 }).cards, 200);
});

test('a split that is no whole number counts as none', () => {
  for (const split of [null, undefined, 1.5, '2']) assert.equal(layout({ ...LAPTOP, split }).stage, 882);
});

test('a split step stops at a bound, and the first press back moves the line', () => {
  assert.equal(splitStep(LAPTOP, 0, 1), 1);
  assert.equal(splitStep(LAPTOP, 0, -1), -1);
  let n = 0;
  while (splitStep(LAPTOP, n, 1) != null) n = splitStep(LAPTOP, n, 1);
  assert.equal(layout({ ...LAPTOP, split: n }).cards, 454);
  assert.ok(layout({ ...LAPTOP, split: splitStep(LAPTOP, 30, -1) }).stage < layout({ ...LAPTOP, split: 30 }).stage);
  assert.equal(splitStep(MONITOR, 0, 1), null, 'at its most columns from the start');
  assert.equal(splitStep({ width: 500, height: 900 }, 0, 1), null);
});
