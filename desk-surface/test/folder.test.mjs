import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortFolder, gitTop } from '../lib/folder.mjs';

const home = '/home/ada';

test('in a repo or worktree, its folder name leads, then where below it', () => {
  assert.equal(shortFolder('/home/ada/code/tools-wt', { home, top: '/home/ada/code/tools-wt' }), 'tools-wt');
  assert.equal(shortFolder('/home/ada/code/tools/app', { home, top: '/home/ada/code/tools' }), 'tools/app');
  assert.equal(shortFolder('/home/ada/code/tools/app/lib/deep', { home, top: '/home/ada/code/tools' }), 'tools/…/deep');
});

test('elsewhere, from home, with only the last two parts when deeper', () => {
  assert.equal(shortFolder(home, { home }), '~');
  assert.equal(shortFolder('/home/ada/notes', { home }), '~/notes');
  assert.equal(shortFolder('/home/ada/data/raw', { home }), '~/data/raw');
  assert.equal(shortFolder('/home/ada/data/raw/day', { home }), '…/raw/day');
  assert.equal(shortFolder('/tmp/scratch', { home }), '/tmp/scratch');
  assert.equal(shortFolder('/', { home }), '/');
  assert.equal(shortFolder(null, { home }), null);
});

test('a home that is a repo counts as elsewhere', () => {
  assert.equal(shortFolder('/home/ada/notes', { home, top: home }), '~/notes');
});

test('the git folder is the nearest one up with .git, a directory or a worktree file', () => {
  const has = (p) => ['/home/ada/code/tools/.git', '/home/ada/code/tools-wt/.git'].includes(p);
  assert.equal(gitTop('/home/ada/code/tools/app/lib', has), '/home/ada/code/tools');
  assert.equal(gitTop('/home/ada/code/tools-wt', has), '/home/ada/code/tools-wt');
  assert.equal(gitTop('/home/ada/notes', has), null);
});
