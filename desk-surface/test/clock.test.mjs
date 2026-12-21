import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hourCycle } from '../lib/clock.mjs';

test('the clock follows the region, unless the Mac forces 12 or 24 hours', () => {
  assert.equal(hourCycle({ language: 'en-US', region: 'NO' }), 'h23');
  assert.equal(hourCycle({ language: 'en-US', region: 'US' }), 'h12');
  assert.equal(hourCycle({ language: 'en-US', region: 'US', force24: true }), 'h23');
  assert.equal(hourCycle({ language: 'nb-NO', region: 'NO', force12: true }), 'h12');
  assert.equal(hourCycle({ language: 'en', region: 'not a region!' }), 'h23');
});

test('a time written with the cycle reads as that clock does', () => {
  const t = new Date(2026, 11, 21, 18, 17);
  const at = (hc) => t.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: hc });
  assert.equal(at('h23'), '18:17');
  assert.match(at('h12'), /^06:17\sPM$/);
});
