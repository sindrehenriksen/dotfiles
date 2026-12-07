import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowBounds } from '../lib/placement.mjs';

const laptop = { id: 1, workArea: { x: 0, y: 25, width: 1512, height: 957 } };
const wide = { id: 2, workArea: { x: 1512, y: -400, width: 3440, height: 1410 } };

test('no saved window: the default size, centred on the primary screen', () => {
  assert.deepEqual(windowBounds(null, [laptop, wide], 1, { width: 1200, height: 800 }), { bounds: { x: 156, y: 104, width: 1200, height: 800 }, display: 1, how: 'default' });
});

test('a saved window comes back where it was, on the screen it was on', () => {
  const saved = { bounds: { x: 1600, y: -300, width: 2000, height: 1200 }, display: 2 };
  assert.deepEqual(windowBounds(saved, [laptop, wide], 1), { bounds: saved.bounds, display: 2, how: 'saved' });
});

test('a screen that grew smaller keeps the window inside it', () => {
  const saved = { bounds: { x: 1600, y: -300, width: 3400, height: 1400 }, display: 2 };
  const smaller = { id: 2, workArea: { x: 1512, y: 0, width: 1920, height: 1055 } };
  assert.deepEqual(windowBounds(saved, [laptop, smaller], 1), { bounds: { x: 1512, y: 0, width: 1920, height: 1055 }, display: 2, how: 'saved, fitted to its screen' });
});

test('a screen that is gone: the same size on the primary screen, fitted', () => {
  const saved = { bounds: { x: 1600, y: -300, width: 2000, height: 1200 }, display: 2 };
  assert.deepEqual(windowBounds(saved, [laptop], 1), { bounds: { x: 0, y: 25, width: 1512, height: 957 }, display: 1, how: 'its screen is gone; on the primary screen' });
});

test('a screen known by another id, holding the saved position, takes the window', () => {
  const saved = { bounds: { x: 1600, y: -300, width: 2000, height: 1200 }, display: 9 };
  assert.deepEqual(windowBounds(saved, [laptop, wide], 1), { bounds: saved.bounds, display: 2, how: 'saved' });
});
