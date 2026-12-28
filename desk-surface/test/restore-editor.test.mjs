import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as restore from '../lib/restore.mjs';
import * as editors from '../lib/editor.mjs';
import { account, lostOf } from '../lib/restore.mjs';
import { runningOn, processStart } from '../lib/claude.mjs';
import { loginBase, relaunch, editorLaunch, isTerminal } from '../lib/launch.mjs';
import { createRequire } from 'node:module';

const { Terminal } = createRequire(import.meta.url)('@xterm/headless');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-'));

test('a session environment is kept as its difference from the server, and rebuilt from it', () => {
  const base = { PATH: '/bin', HOME: '/h', SECRETISH: 'x' };
  const env = { PATH: '/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/seat' };
  const d = restore.envDelta(env, base);
  assert.deepEqual(d, { set: { CLAUDE_CONFIG_DIR: '/seat' }, unset: ['SECRETISH'] });
  assert.deepEqual(restore.envFrom(d, base), env);
});

test('the restore file round-trips, is private, and leaves no temp file', () => {
  const dir = tmp();
  assert.deepEqual(restore.load(dir), {});
  restore.save(dir, { s1: { id: 's1', unsent: 'half typed' } });
  assert.deepEqual(restore.load(dir), { s1: { id: 's1', unsent: 'half typed' } });
  assert.equal(fs.statSync(path.join(dir, 'restore.json')).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ['restore.json']);
  fs.rmSync(dir, { recursive: true });
});

test('a restored session gets none of the caller\'s environment: its Claude Code identity, API settings or account', () => {
  const server = { PATH: '/usr/bin:/bin', HOME: '/h', USER: 'u' };
  const launched = { ...loginBase(server), TERM: 'xterm-256color', CLAUDE_CONFIG_DIR: '/seat' };
  const rec = { kind: 'claude', seat: '/seat', env: restore.envDelta(launched, loginBase(server)) };
  const caller = { PATH: '/x/bin:/usr/bin', HOME: '/h', USER: 'u', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', ANTHROPIC_BASE_URL: 'http://x', ANTHROPIC_MODEL: 'm', GH_CONFIG_DIR: '/h/.config/gh-work', CLAUDE_WORK_SEAT: '2' };
  assert.deepEqual(restore.sessionEnv(rec, caller), launched);
});

test('what the saved environment set on purpose comes back, Claude Code variables included', () => {
  const launched = { ...loginBase({ HOME: '/h' }), CLAUDE_CONFIG_DIR: '/seat', ANTHROPIC_MODEL: 'haiku', CLAUDE_CODE_NO_FLICKER: '1' };
  const rec = { kind: 'claude', seat: '/seat', env: restore.envDelta(launched, loginBase({ HOME: '/h', CLAUDE_CODE_NO_FLICKER: '1' })) };
  assert.deepEqual(restore.sessionEnv(rec, { HOME: '/h', ANTHROPIC_MODEL: 'opus', CLAUDECODE: '1' }), launched);
});

test('a record saved against the server\'s whole environment still gets its seat, and nothing of the caller\'s', () => {
  const server = { PATH: '/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/seat', CLAUDECODE: '1' };
  const rec = { kind: 'claude', seat: '/seat', env: restore.envDelta({ PATH: '/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/seat' }, server) };
  assert.deepEqual(restore.sessionEnv(rec, server), { ...loginBase(server), CLAUDE_CONFIG_DIR: '/seat' });
});

test('a session runs where a live process has it in its sessions file', () => {
  const seat = tmp();
  fs.mkdirSync(path.join(seat, 'sessions'));
  const put = (pid, rec) => fs.writeFileSync(path.join(seat, 'sessions', `${pid}.json`), JSON.stringify({ pid, ...rec }));
  const starts = { 101: ['Thu Dec 3 11:17:55 2026', 'Thu Dec 3 12:17:55 2026'], 102: ['Mon Dec 7 09:00:00 2026'], 104: ['Thu Dec 3 11:17:55 2026'] };
  const startOf = (pid) => starts[pid] ?? null;
  put(101, { sessionId: 'a', procStart: 'Thu Dec  3 11:17:55 2026' });
  // Left by a process that is gone, and a pid now someone else's.
  put(103, { sessionId: 'a', procStart: 'Thu Dec  3 11:17:55 2026' });
  put(102, { sessionId: 'a', procStart: 'Thu Dec  3 11:17:55 2026' });
  put(104, { sessionId: 'b' });
  fs.writeFileSync(path.join(seat, 'sessions', '105.key'), 'not json');
  assert.deepEqual(runningOn(seat, 'a', startOf), [101]);
  assert.deepEqual(runningOn(seat, 'b', startOf), [104]);
  assert.deepEqual(runningOn(seat, 'c', startOf), []);
  assert.deepEqual(runningOn(path.join(seat, 'none'), 'a', startOf), []);
  fs.rmSync(seat, { recursive: true });
});

test('this process\'s start time reads as ps prints it, and a gone pid has none', () => {
  assert.match(processStart(process.pid)[0], /^\w{3} \w{3} \d+ \d\d:\d\d:\d\d \d{4}$/);
  assert.equal(processStart(99999999), null);
});

test('on Linux a pid file gives the start in ticks since boot, and another start is another process', { skip: process.platform !== 'linux' && 'no /proc' }, () => {
  const seat = tmp();
  fs.mkdirSync(path.join(seat, 'sessions'));
  const ticks = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').pop().split(' ')[19];
  const put = (procStart) => fs.writeFileSync(path.join(seat, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'a', procStart }));
  put(ticks);
  assert.deepEqual(runningOn(seat, 'a'), [process.pid]);
  put(String(Number(ticks) - 1));
  assert.deepEqual(runningOn(seat, 'a'), []);
  fs.rmSync(seat, { recursive: true });
});

test('the notes file comes from the environment, else notes.json, else nowhere', () => {
  const dir = tmp();
  assert.equal(editors.notesFile(dir, {}), null);
  fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify({ file: '/n/notes.md' }));
  assert.equal(editors.notesFile(dir, {}), '/n/notes.md');
  assert.equal(editors.notesFile(dir, { DESK_SURFACE_NOTES: '/e/notes.md' }), '/e/notes.md');
  fs.rmSync(dir, { recursive: true });
});

test('the notes open as an editor in a terminal: the login shell runs $VISUAL, else $EDITOR, else vim, then stays', () => {
  const l = editorLaunch({ id: 'notes', file: '/n/notes.md', shell: '/bin/zsh', env: {} });
  assert.equal(l.kind, 'editor');
  assert.equal(l.cwd, '/n');
  assert.deepEqual(l.editing, { cmd: null, file: '/n/notes.md' });
  assert.equal(l.file, '/bin/zsh');
  assert.deepEqual(l.args, ['-l', '-i', '-c', `eval "\${VISUAL:-\${EDITOR:-vim}}" '"$@"'; exec '/bin/zsh' -l -i`, 'editor', '/n/notes.md']);
  assert.equal(isTerminal(l), true);
});

test('an editor comes back on its file, the editor it ran, in a fresh shell that stays', () => {
  const rec = { kind: 'editor', file: '/bin/zsh', args: ['-l', '-i'], editing: { cmd: 'nvim', file: '/w/plans/it\'s.md' } };
  assert.deepEqual(relaunch(rec), { file: '/bin/zsh', args: ['-l', '-i', '-c', `'nvim' "$@"; exec '/bin/zsh' -l -i`, 'editor', '/w/plans/it\'s.md'] });
});

test('the editor in a terminal is vim or nvim run by its shell, or a shell under it, never one another program started', () => {
  const table = [
    { pid: 10, ppid: 1, comm: '/bin/zsh' },
    { pid: 11, ppid: 10, comm: '/opt/homebrew/bin/nvim' },
    { pid: 12, ppid: 11, comm: '/opt/homebrew/bin/nvim' },
    { pid: 20, ppid: 1, comm: '-zsh' },
    { pid: 21, ppid: 20, comm: 'git' },
    { pid: 22, ppid: 21, comm: 'vim' },
    { pid: 30, ppid: 1, comm: 'nvim' },
    { pid: 40, ppid: 1, comm: '/bin/zsh' },
    { pid: 41, ppid: 40, comm: 'claude' },
    { pid: 42, ppid: 41, comm: '/bin/zsh' },
    { pid: 43, ppid: 42, comm: 'nvim' },
    // Shells started in the terminal's shell, as `zsh` typed at its prompt.
    { pid: 50, ppid: 1, comm: '-zsh' },
    { pid: 51, ppid: 50, comm: '-zsh' },
    { pid: 52, ppid: 51, comm: 'zsh' },
    { pid: 53, ppid: 52, comm: '/opt/homebrew/bin/nvim' },
    { pid: 60, ppid: 1, comm: '-zsh' },
    { pid: 61, ppid: 60, comm: 'bash' },
    { pid: 62, ppid: 61, comm: 'git' },
    { pid: 63, ppid: 62, comm: 'vim' },
  ];
  assert.equal(editors.editorPid(10, table), 11);
  assert.equal(editors.editorPid(20, table), null);
  // A notes pty from before ran the editor itself.
  assert.equal(editors.editorPid(30, table), 30);
  assert.equal(editors.editorPid(40, table), null);
  assert.equal(editors.editorPid(50, table), 53);
  assert.equal(editors.editorPid(60, table), null);
});

test('the file an editor\'s command line opens: options and their values skipped, against its directory', () => {
  const none = () => false;
  assert.equal(editors.fileOf('nvim notes.md', '/n', none), '/n/notes.md');
  assert.equal(editors.fileOf('/opt/homebrew/bin/nvim +12 -u NONE ../plans/a.md', '/n/x', none), '/n/plans/a.md');
  assert.equal(editors.fileOf('vim -- -odd.md', '/n', none), '/n/-odd.md');
  assert.equal(editors.fileOf('nvim', '/n', none), null);
  assert.equal(editors.fileOf('nvim -R', '/n', none), null);
  // ps joins argv with spaces: a path with one is taken whole when its first word names no file.
  assert.equal(editors.fileOf('nvim my notes.md', '/n', (f) => f === '/n/my notes.md'), '/n/my notes.md');
});

test('the swap-file question a crash leaves is what an editor asks, and nothing otherwise', () => {
  const swap = { lines: ['E325: ATTENTION', 'Found a swap file by the name "x.swp"', '[O]pen Read-Only, (E)dit anyway, (R)ecover, (D)elete it, (Q)uit, (A)bort:'] };
  assert.match(editors.asks(swap), /R recovers/);
  assert.equal(editors.asks({ lines: ['# Notes', '- E325: ATTENTION is a vim message'] }), null);
});

test('a restore says where an editor came back, on place 0 too, and what it asks', () => {
  const recs = { notes: { id: 'notes', kind: 'editor', slot: 0, editing: { cmd: 'nvim', file: '/n/notes.md' } } };
  assert.equal(lostOf(recs.notes), null);
  assert.equal(account([{ id: 'notes', how: 'reopened notes.md', asks: 'found a swap file: R recovers it, E edits the file as it is' }], recs), 'back: notes.md in 0 (asks: found a swap file: R recovers it, E edits the file as it is)');
});

test('the notes review says whether it is open as an OSC 1337 user variable, and other variables are not its', () => {
  const v = (value) => `SetUserVar=desk_review=${Buffer.from(value).toString('base64')}`;
  assert.equal(editors.reviewVar(v('open')), 'open');
  assert.equal(editors.reviewVar(v('')), 'closed');
  assert.equal(editors.reviewVar(v('none')), 'none');
  assert.equal(editors.reviewVar(v('anything else')), 'closed');
  assert.equal(editors.reviewVar(`SetUserVar=other=${Buffer.from('open').toString('base64')}`), null);
  assert.equal(editors.reviewVar('File=name=x:AAAA'), null);
  // What nvim/lua/desk/surface.lua writes, less the OSC's frame.
  assert.equal(editors.reviewVar('SetUserVar=desk_review=b3Blbg=='), 'open');
});

test('the review key types into the editor that has the notes: the one on the notes file, else the notes terminal while an editor runs there', () => {
  const ed = (id, more = {}) => ({ id, kind: 'editor', state: 'editing', ...more });
  assert.equal(editors.notesEditor([ed('s1'), ed('x', { notes: true }), ed('notes')]), 'x');
  assert.equal(editors.notesEditor([ed('s1'), ed('notes')]), 'notes');
  assert.equal(editors.notesEditor([{ id: 'notes', kind: 'shell', state: 'shell' }]), null);
  assert.equal(editors.notesEditor([ed('x', { notes: true, state: 'exited' }), ed('notes', { state: 'gone' })]), null);
  assert.equal(editors.notesEditor([]), null);
  // To normal mode from any mode, then the notes nvim's own command.
  assert.equal(editors.REVIEW_KEYS, '\x1c\x0e:DeskReview\r');
});

test("a terminal's parser hands the review's word to the server and draws nothing for it", async () => {
  const t = new Terminal({ cols: 20, rows: 2, allowProposedApi: true });
  const heard = [];
  t.parser.registerOscHandler(1337, (data) => {
    const v = editors.reviewVar(data);
    if (v == null) return false;
    heard.push(v);
    return true;
  });
  // As nvim/lua/desk/surface.lua writes it: BEL-terminated, between text.
  const say = (value) => `\x1b]1337;SetUserVar=desk_review=${Buffer.from(value).toString('base64')}\x07`;
  await new Promise((r) => t.write(`ab${say('open')}cd${say('')}${say('none')}`, r));
  assert.deepEqual(heard, ['open', 'closed', 'none']);
  assert.equal(t.buffer.active.getLine(0).translateToString(true), 'abcd');
});
