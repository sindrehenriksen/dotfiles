import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as configs from '../lib/configs.mjs';
import * as editors from '../lib/editor.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));
const b64 = (v) => Buffer.from(v).toString('base64');

test('nvim says of itself, as a user variable, what a restart needs; quitting it says nothing', () => {
  const st = { pid: 12, shell: 10, loaded: 1797870000000, config: '/c/nvim', block: null };
  const u = editors.userVar(`SetUserVar=desk_editor=${b64(JSON.stringify(st))}`);
  assert.deepEqual(u, { name: 'desk_editor', value: JSON.stringify(st) });
  assert.deepEqual(editors.editorState(u.value), st);
  assert.deepEqual(editors.editorState(''), { gone: true });
  assert.equal(editors.editorState('{"no":"pid"}'), null);
  assert.equal(editors.editorState('not json'), null);
  assert.equal(editors.userVar('File=name=x:AAAA'), null);
});

test('a shell says when it read its files, in epoch seconds', () => {
  assert.equal(configs.shellLoaded('1797870000'), 1797870000000);
  assert.equal(configs.shellLoaded(''), null);
  assert.equal(configs.shellLoaded('soon'), null);
});

test("a shell's files are start-state.sh's list, under home, or the test's own", () => {
  const read = () => 'x=1\nDESK_SHELL_FILES=(.zprofile .zshrc .shellrc)\n';
  assert.deepEqual(configs.shellFiles('/h', {}, read), ['/h/.zprofile', '/h/.zshrc', '/h/.shellrc']);
  assert.deepEqual(configs.shellFiles('/h', { DESK_SURFACE_SHELL_FILES: '/t/a:/t/b' }, read), ['/t/a', '/t/b']);
  // The real list, which the bash side reads too.
  assert.ok(configs.shellFiles('/h', {}).includes('/h/.shellrc'));
});

test('what changed after a program read its files, newest first; a shell counts to the second', () => {
  const t = [
    { file: 'a.lua', at: 1000 },
    { file: 'b.lua', at: 5000 },
    { file: 'c.lua', at: 3000 },
  ];
  assert.deepEqual(configs.changedSince(t, 2000), { files: ['b.lua', 'c.lua'], at: 5000 });
  assert.equal(configs.changedSince(t, 5000), null);
  assert.equal(configs.changedSince(t, null), null);
  // Started at 2.000 s, said as 2 s: a file written at 2.500 s is not counted.
  assert.equal(configs.changedSince([{ file: 'x', at: 2500 }], 2000, { grain: 1000 }), null);
  assert.deepEqual(configs.changedSince([{ file: 'x', at: 3000 }], 2000, { grain: 1000 }), { files: ['x'], at: 3000 });
});

test("an editor's config is every file under its directory but its tests and prose, through symlinks", () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'lua', 'desk'), { recursive: true });
  fs.mkdirSync(path.join(d, 'tests'));
  fs.writeFileSync(path.join(d, 'init.lua'), '');
  fs.writeFileSync(path.join(d, 'lua', 'desk', 'x.lua'), '');
  fs.writeFileSync(path.join(d, 'tests', 't.lua'), '');
  fs.writeFileSync(path.join(d, 'README.md'), '');
  const link = path.join(tmp(), 'nvim');
  fs.symlinkSync(d, link);
  assert.deepEqual(configs.configFiles(link).map((f) => f.file).sort(), ['init.lua', 'lua/desk/x.lua']);
  assert.deepEqual(configs.configFiles(path.join(d, 'gone')), []);
  assert.equal(configs.tilde('/h/.shellrc', '/h'), '~/.shellrc');
  assert.equal(configs.tilde('/x/.shellrc', '/h'), '/x/.shellrc');
});

test('an editor is restarted only when that loses nothing and it has been left alone', () => {
  const st = { pid: 12, shell: 10, loaded: 1, config: '/c', block: null };
  const now = 1_000_000;
  const quietMs = 300000;
  const base = { st, now, quietMs, typedAt: now - quietMs };
  assert.equal(editors.restartBlock(base), null);
  assert.match(editors.restartBlock({ ...base, st: null }), /says nothing of itself/);
  assert.match(editors.restartBlock({ ...base, st: { ...st, shell: null } }), /not started through the shell's nvim function/);
  assert.equal(editors.restartBlock({ ...base, st: { ...st, block: 'unsaved changes in notes.md' } }), 'unsaved changes in notes.md');
  assert.equal(editors.restartBlock({ ...base, review: true }), 'a review is open');
  assert.equal(editors.restartBlock({ ...base, asks: 'found a swap file' }), 'it asks about a swap file');
  assert.equal(editors.restartBlock({ ...base, target: true, focused: true }), 'it is being typed into');
  // On the stage of a window in the background, left alone: restarted.
  assert.equal(editors.restartBlock({ ...base, target: true, focused: false }), null);
  assert.equal(editors.restartBlock({ ...base, typedAt: now - 1000 }), 'typed into within 5 min');
});

test("an editor's nvim is the one under its terminal's shell, started by the shell that starts it again", () => {
  // login shell 100 → zsh 200 → nvim UI 300 → nvim server 301
  const table = [
    { pid: 100, ppid: 1, comm: '-zsh' },
    { pid: 200, ppid: 100, comm: 'zsh' },
    { pid: 300, ppid: 200, comm: 'nvim' },
    { pid: 301, ppid: 300, comm: 'nvim' },
  ];
  assert.equal(editors.lineage({ pid: 301, shell: 200 }, 100, table), null);
  assert.equal(editors.lineage({ pid: 300, shell: 200 }, 100, table), null);
  assert.match(editors.lineage({ pid: 301, shell: 100 }, 100, table), /not a child of the shell/);
  assert.match(editors.lineage({ pid: 999, shell: 200 }, 100, table), /is gone/);
  assert.match(editors.lineage({ pid: 301, shell: 200 }, 100, table.slice(0, 2)), /no editor runs/);
  assert.match(editors.lineage({ pid: 200, shell: 200 }, 100, table), /is gone/);
});
