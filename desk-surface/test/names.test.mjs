import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shownNames } from '../lib/names.mjs';
import { closure, ROOT } from '../lib/update.mjs';

const session = (name, id = name) => ({ id, kind: 'claude', name });
const shown = (names, prefix = 'harbour-') => {
  const cards = names.map((n, i) => session(n, `t${i}`));
  const s = shownNames(cards, prefix);
  return cards.map((c) => s.card(c));
};

test('the prefix goes from the names that start with it, and from no other', () => {
  assert.deepEqual(shown(['harbour-main', 'boat-main-two', 'old-harbour-x']), ['main', 'boat-main-two', 'old-harbour-x']);
});

test('with no setting, or one that is not a string, nothing changes', () => {
  for (const prefix of [undefined, null, '', 3, true, ['harbour-']]) assert.deepEqual(shown(['harbour-main'], prefix ?? null), ['harbour-main']);
});

test('a name that would become empty shows in full', () => {
  assert.deepEqual(shown(['harbour-', 'harbour- ']), ['harbour-', 'harbour- ']);
});

test('two that would read alike both show in full, and are shortened again once one goes or is renamed', () => {
  assert.deepEqual(shown(['harbour-main', 'harbour-log']), ['main', 'log']);
  assert.deepEqual(shown(['harbour-main', 'harbour-log', 'main']), ['harbour-main', 'log', 'main']);
  assert.deepEqual(shown(['harbour-main', 'harbour-log', 'boat']), ['main', 'log', 'boat']);
  assert.deepEqual(shown(['harbour-main', 'harbour-main']), ['harbour-main', 'harbour-main']);
});

test('a name put back in full does not leave another reading like it', () => {
  assert.deepEqual(shown(['main', 'harbour-main', 'harbour-harbour-main']), ['main', 'harbour-main', 'harbour-harbour-main']);
});

test('only a session is shortened, or counted as reading like one', () => {
  const editor = { id: 'e', kind: 'editor', name: 'harbour-notes.md' };
  const shell = { id: 's', kind: 'shell', name: 'shell' };
  const s = shownNames([editor, shell, session('harbour-shell')], 'harbour-');
  assert.deepEqual([s.card(editor), s.card(shell), s.of('harbour-shell')], ['harbour-notes.md', 'shell', 'shell']);
  assert.equal(s.card(undefined, 'harbour-t9'), 'harbour-t9');
});

test('a name that is not open is shortened too, unless it would read as an open one', () => {
  const s = shownNames([session('main'), session('harbour-log')], 'harbour-');
  assert.equal(s.of('harbour-gone'), 'gone');
  assert.equal(s.of('harbour-main'), 'harbour-main');
  assert.equal(s.of('harbour-log'), 'log');
});

test('cli.mjs, the server, the holder and the hooks never shorten a name', () => {
  for (const entry of ['cli.mjs', 'server.mjs', 'holder.mjs', 'hook.mjs']) assert.ok(!closure(ROOT, [entry]).includes('lib/names.mjs'), entry);
});

test('a cloud session\'s name is shortened as a session\'s is, and counts among them', () => {
  const s = shownNames([{ id: 'c', kind: 'cloud', name: 'harbour-main' }, session('harbour-log')], 'harbour-');
  assert.equal(s.card({ id: 'c', kind: 'cloud', name: 'harbour-main' }), 'main');
  assert.equal(shownNames([{ id: 'c', kind: 'cloud', name: 'harbour-main' }, session('main')], 'harbour-').card({ id: 'c', kind: 'cloud', name: 'harbour-main' }), 'harbour-main');
});
