import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { add, desks, deskFor, identity, reach } from '../lib/desks.mjs';
import { testDir } from '../lib/client.mjs';
import { ROOT } from '../lib/update.mjs';

function machine(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-')));
  t.after(() => fs.rmSync(root, { recursive: true }));
  for (const d of ['harbour/boats', 'harbour-two', 'state/desk-surface']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const env = { XDG_STATE_HOME: path.join(root, 'state'), XDG_DATA_HOME: path.join(root, 'data') };
  const make = (more) => add({ name: 'Harbour', folder: path.join(root, 'harbour'), ...more }, { env, platform: 'linux' });
  return { root, env, make, main: path.join(root, 'state', 'desk-surface') };
}
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

test('a second desk: its state dir, its launcher and its icon', (t) => {
  const { root, env, make, main } = machine(t);
  const { dir, entry } = make({ notes: path.join(root, 'notes.md') });
  assert.equal(dir, `${main}-harbour`);
  assert.deepEqual(identity(dir), { title: 'Desk Harbour', entry: 'desk-surface-harbour' });
  assert.equal(JSON.parse(read(dir, 'notes.json')).file, path.join(root, 'notes.md'));
  assert.deepEqual(JSON.parse(read(dir, 'launch.json')), { env: { DESK_SURFACE_DIR: dir } });
  assert.match(read(dir, 'icon.svg'), /fill="#d3869b"/);
  assert.doesNotMatch(read(dir, 'icon.svg'), /#83a598/);
  assert.equal(entry, path.join(env.XDG_DATA_HOME, 'applications', 'desk-surface-harbour.desktop'));
  assert.match(read(entry), /^Name=Desk Harbour$/m);
  assert.match(read(entry), /^StartupWMClass=desk-surface-harbour$/m);
  assert.ok(read(entry).includes(` --dir "${dir}"\n`));
});

test('set up again, a desk keeps what is not given', (t) => {
  const { root, make } = machine(t);
  const { dir } = make({ notes: path.join(root, 'notes.md') });
  fs.writeFileSync(path.join(dir, 'launch.json'), JSON.stringify({ shell: '/bin/sh', env: { A: '1' } }));
  make({ folder: undefined, color: '#fabd2f' });
  assert.deepEqual(JSON.parse(read(dir, 'identity.json')), { name: 'Harbour', folder: path.join(root, 'harbour'), color: '#fabd2f' });
  assert.deepEqual(JSON.parse(read(dir, 'launch.json')), { shell: '/bin/sh', env: { A: '1', DESK_SURFACE_DIR: dir } });
  assert.ok(fs.existsSync(path.join(dir, 'notes.json')));
});

test('what is refused leaves nothing behind', (t) => {
  const { root, env, make } = machine(t);
  assert.throws(() => make({ name: undefined }), /--name/);
  assert.throws(() => make({ name: '../x' }), /--name/);
  assert.throws(() => make({ name: 'a\nExec=x' }), /--name/);
  assert.throws(() => make({ folder: path.join(root, 'nowhere') }), /--folder/);
  assert.throws(() => make({ color: 'red' }), /--color/);
  assert.throws(() => add({ name: 'Harbour', folder: root }, { env, platform: 'darwin' }), /Linux only/);
  assert.equal(desks(env).length, 1);
  assert.deepEqual(fs.readdirSync(env.XDG_STATE_HOME), ['desk-surface']);
});

test('what is there already and is no desk\'s, or cannot be read, is not written over', (t) => {
  const { root, env, make, main } = machine(t);
  fs.mkdirSync(`${main}-harbour`);
  assert.throws(() => make(), /no desk's/);
  assert.deepEqual(fs.readdirSync(`${main}-harbour`), []);
  fs.rmdirSync(`${main}-harbour`);
  const entry = path.join(env.XDG_DATA_HOME, 'applications', 'desk-surface-harbour.desktop');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, 'mine');
  assert.throws(() => make(), /no desk's/);
  assert.equal(read(entry), 'mine');
  fs.rmSync(entry);
  const { dir } = make({ notes: path.join(root, 'notes.md') });
  fs.writeFileSync(path.join(dir, 'launch.json'), '{ "shell": ');
  assert.throws(() => make({ color: '#fabd2f' }), SyntaxError);
  assert.equal(read(dir, 'launch.json'), '{ "shell": ');
  assert.equal(JSON.parse(read(dir, 'identity.json')).color, '#d3869b');
});

test('a path with special characters in the launcher', (t) => {
  const { root, env } = machine(t);
  const odd = { ...env, XDG_STATE_HOME: path.join(root, 'a "b" $c %d \\e') };
  const { dir, entry } = add({ name: 'Harbour', folder: root }, { env: odd, platform: 'linux' });
  const value = /^Exec=.* --dir (.*)$/m.exec(read(entry))[1];
  // Read back as a launcher does: the value's escapes, the quoting, then %%.
  assert.equal(value.replaceAll('\\\\', '\\').slice(1, -1).replace(/\\(["`$\\])/g, '$1').replaceAll('%%', '%'), dir);
});

test('a new terminal opens in the desk whose folder holds it, else the default', (t) => {
  const { root, env, make, main } = machine(t);
  const { dir } = make();
  const inner = add({ name: 'Boats', folder: path.join(root, 'harbour/boats') }, { env, platform: 'linux' }).dir;
  assert.equal(deskFor(path.join(root, 'harbour'), main, env), dir);
  assert.equal(deskFor(path.join(root, 'harbour/boats'), main, env), inner);
  assert.equal(deskFor(path.join(root, 'harbour-two'), main, env), main);
  assert.equal(deskFor(root, dir, env), main);
});

test('a scratch desk never reaches the ones in real use, nor a test run any of them', (t) => {
  const { root, env, make, main } = machine(t);
  const { dir } = make();
  const scratch = path.join(root, 'scratch');
  assert.deepEqual(reach(main, env), [main, dir]);
  assert.deepEqual(reach(dir, env), [dir, main]);
  assert.deepEqual(reach(scratch, env), [scratch]);
  assert.equal(deskFor(path.join(root, 'harbour'), scratch, env), scratch);
  assert.throws(() => testDir(dir, { env }), /in real use/);
});

test('the session tools act on the desk that has the session', (t) => {
  const { root } = machine(t);
  const cli = path.join(root, 'cli');
  fs.writeFileSync(cli, '#!/bin/sh\n[ "$1" = where ] && [ "$3" = two ] && printf "c1\\trunning\\t/s/two\\n" && exit\n[ "$1" = where ] && exit 1\necho "$1 on ${DESK_SURFACE_DIR:-the default}"\n', { mode: 0o755 });
  const script = `. ${path.join(ROOT, '..', 'claude', 'desk-lib', 'desk-surface.sh')}; desk_surface list; desk_surface_running two; desk_surface screen --id $desk_surface_id; desk_surface_running three; desk_surface list`;
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, DESK_SURFACE_CLI: cli } });
  assert.equal(r.stdout, 'list on the default\nscreen on /s/two\nlist on the default\n');
});

test('a session is looked for in every desk, one running it first', (t) => {
  const { env, make, main } = machine(t);
  const { dir } = make();
  const where = (sid, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'cli.mjs'), 'where', '--session', sid, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
  const record = (d, id, sessionId) => fs.writeFileSync(path.join(d, 'restore.json'), JSON.stringify({ sessions: { [id]: { id, kind: 'claude', sessionId } } }));
  record(main, 'c1', 'one');
  record(dir, 'c1', 'two');
  assert.equal(where('one').stdout, `c1\tstopped\t${main}\n`);
  assert.equal(where('two').stdout, `c1\tstopped\t${dir}\n`);
  assert.equal(where('two', '--dir', main).status, 1);
  assert.equal(where('three').status, 1);
});
