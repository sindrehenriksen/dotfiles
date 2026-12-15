import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyData, SHIFT_ENTER } from '../lib/input.mjs';

const key = (k, mods = {}) => ({ type: 'keydown', key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods });

test('Shift + Return is a newline in a Claude Code session, and stays Return in a shell and the notes', () => {
  assert.equal(keyData(key('Enter', { shiftKey: true }), 'claude'), SHIFT_ENTER);
  assert.equal(keyData(key('Enter', { shiftKey: true }), 'shell'), null);
  assert.equal(keyData(key('Enter', { shiftKey: true }), 'notes'), null);
  assert.equal(keyData(key('Enter'), 'claude'), null);
  assert.equal(keyData(key('Enter', { shiftKey: true, altKey: true }), 'claude'), null);
  assert.equal(keyData(key('Enter', { shiftKey: true, isComposing: true }), 'claude'), null);
});
