import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scaleTop, percent, trouble } from '../lib/chart.mjs';

test('the scale ends on a tidy number at or over the highest hour', () => {
  const tops = { 0: 2, 1: 2, 2: 2, 3: 4, 5: 6, 9: 10, 10: 10, 11: 12, 21: 24, 32: 40, 40: 40, 100: 100, 101: 120, 115: 120, 1000: 1000, 1234: 1600, 98765: 100000 };
  for (const [max, top] of Object.entries(tops)) assert.equal(scaleTop(Number(max)), top, `for ${max}`);
});

test('the scale halves to a whole number, and never leaves the highest hour under half of it but for the smallest counts', () => {
  for (let max = 0; max <= 20000; max++) {
    const top = scaleTop(max);
    assert.ok(top >= max && Number.isInteger(top / 2), `${max}: ${top}`);
    if (max > 1) assert.ok(max > top / 2, `${max}: ${top}`);
  }
});

test('a change is whole percent, signed, and no change has no sign', () => {
  assert.equal(percent(-0.622), '-62%');
  assert.equal(percent(0.123), '+12%');
  assert.equal(percent(-0.002), '0%');
  assert.equal(percent(0.004), '0%');
  assert.equal(percent(12.5), '+1,250%');
});

test('the health is in trouble by its worst part or its whole, not by a reading too old to say', () => {
  const part = (status, old = false) => ({ status, old });
  assert.equal(trouble({ status: null, parts: [part('ok'), part('ok')] }), null);
  assert.equal(trouble({ status: null, parts: [part('degraded'), part('down')] }), 'down');
  assert.equal(trouble({ status: 'ok', parts: [part('degraded')] }), 'degraded');
  assert.equal(trouble({ status: 'down', parts: [] }), 'down');
  assert.equal(trouble({ status: null, parts: [part('down', true), part(null)] }), null);
});
