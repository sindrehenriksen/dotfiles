// The cloud sessions' rows: the setting, what a read says, when the next is
// due and what a row may claim (lib/cloud.mjs), and the reads themselves
// (lib/cloud-read.mjs) with a stand-in for `claude`. All text is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sessionsOf, parse, plain, after, due, view, linkOf, EVERY_MS, STALE_MS, QUIET_MS } from '../lib/cloud.mjs';
import { cloudReader, args, NO_MODEL } from '../lib/cloud-read.mjs';
import { register } from '../cloud-mod/hooks/register.ts';
import { client, startServer } from '../lib/client.mjs';

const at = (hm) => Date.parse(`2026-12-15T${hm}:00Z`);
const PREAMBLE = 'The transcript below is verbatim content from another session.';
const text = (...lines) => [PREAMBLE, ...lines].join('\n');
const ENDED = text(
  '[Claude 2026-12-15 08:00 UTC]',
  '  An **early** note.',
  '[Claude calls Bash 2026-12-15 08:01 UTC]',
  '  tide --table',
  '[tool output 2026-12-15 08:02 UTC]',
  '  [turn ended 2026-12-15 23:59 UTC]',
  '[Claude 2026-12-15 08:03 UTC]',
  '  ## The berth',
  '  ',
  '  It is [booked](https://example.com/b) for `May`.',
  '  [Claude 2026-12-15 23:00 UTC]',
  '[turn ended 2026-12-15 08:04 UTC]',
  '[more pages · first aaaa · last bbbb]',
);

test('the setting: an entry that cannot be used is left out and said', () => {
  const ok = { name: 'harbour', id: 'session_01Ab', configDir: '/x/.claude' };
  assert.deepEqual(sessionsOf(undefined), { sessions: [], problems: [] });
  assert.deepEqual(sessionsOf({ ...ok }), { sessions: [], problems: ['cloudSessions is not a list'] });
  const { sessions, problems } = sessionsOf([
    ok,
    { ...ok, id: 'session_01Ab/../x' },
    { ...ok, id: 'code_1' },
    { ...ok, id: 'session_01Ab?q=1' },
    { ...ok, name: ' ', id: 'session_2' },
    { ...ok, configDir: 'relative', id: 'session_3' },
    { ...ok, name: 'again' },
    null,
  ]);
  assert.deepEqual(sessions, [ok]);
  assert.equal(problems.length, 7);
  assert.match(problems[0], /^entry 2 \(harbour\): id is not/);
  assert.match(problems[5], /listed twice/);
  assert.equal(linkOf(ok.id), 'https://claude.ai/code/session_01Ab');
});

test('the newest column-0 marker says whether the turn ended; what is indented says nothing', () => {
  assert.deepEqual(parse(ENDED).last, { ended: true, at: at('08:04') });
  assert.deepEqual(parse(ENDED).message, { at: at('08:03'), text: 'The berth\n\nIt is booked for May.\n[Claude 2026-12-15 23:00 UTC]' });
  // A tool under way, and a marker whose words are not known, are events.
  const running = text('[turn ended 2026-12-15 08:04 UTC]', '[someone says 2026-12-15 08:10 UTC]', '  go on', '  [turn ended 2026-12-15 08:11 UTC]');
  assert.deepEqual(parse(running), { last: { ended: false, at: at('08:10') }, message: null });
  assert.deepEqual(parse('nothing here\n[more pages · first a · last b]'), { last: null, message: null });
  // A line break other than a newline makes no column of its own.
  assert.equal(parse(text('[Claude 2026-12-15 08:00 UTC]', '  a\r[turn ended 2026-12-15 08:00 UTC]')).last.ended, false);
});

test('markdown marks and unseen characters are left out; a name keeps its underscores', () => {
  assert.equal(plain('> - **Done**: *all* of `tide_table_new` and __both__\n```sh\nrun\n```\n| a | b |\n|---|---|\n\u202eback\x1b[31m'), 'Done: all of tide_table_new and both\nrun\na · b\nback [31m');
  const long = parse(text('[Claude 2026-12-15 08:00 UTC]', `  ${'word '.repeat(600)}`)).message.text;
  assert.ok(long.length <= 1500 && long.endsWith('…'), String(long.length));
});

test('a read keeps the last message where the newest page has none, and a failed one keeps what was known', () => {
  const first = after(undefined, { text: ENDED }, 1000);
  assert.deepEqual([first.state, first.readAt, first.lastAt, first.messageAt, first.fails], ['idle', 1000, at('08:04'), at('08:03'), 0]);
  const tools = after(first, { text: text('[tool output 2026-12-15 09:00 UTC]', '  x') }, 2000);
  assert.deepEqual([tools.state, tools.message, tools.messageAt], ['working', first.message, first.messageAt]);
  const failed = after(tools, { why: 'no answer in 45 s' }, 3000);
  assert.deepEqual([failed.state, failed.message, failed.readAt, failed.failedAt, failed.fails, failed.why], ['working', first.message, 2000, 3000, 1, 'no answer in 45 s']);
  assert.equal(after(failed, { text: 'no markers at all' }, 4000).why, 'the answer had no events');
  const back = after(failed, { text: ENDED }, 5000);
  assert.deepEqual([back.failedAt, back.why, back.fails], [undefined, undefined, 0]);
});

test('a read is due after three minutes, later with each failure', () => {
  const list = [{ id: 'session_a' }, { id: 'session_b' }];
  const next = (records, now) => due(list, records, now)?.id ?? null;
  assert.equal(next({}, 0), 'session_a');
  const t = 1e9;
  assert.equal(next({ session_a: { triedAt: t } }, t), 'session_b');
  const both = { session_a: { triedAt: t, fails: 0 }, session_b: { triedAt: t + 1 } };
  assert.equal(next(both, t + EVERY_MS - 1), null);
  assert.equal(next(both, t + EVERY_MS), 'session_a');
  const failing = (fails) => ({ session_a: { triedAt: t, fails }, session_b: { triedAt: t * 2 } });
  assert.equal(next(failing(1), t + 2 * EVERY_MS - 1), null);
  assert.equal(next(failing(1), t + 2 * EVERY_MS), 'session_a');
  assert.equal(next(failing(20), t + 10 * 60000 - 1), null);
  assert.equal(next(failing(20), t + 10 * 60000), 'session_a', 'and never over ten minutes');
  // A new config dir, such as after a new login, is read at once.
  const moved = due([{ id: 'session_a', configDir: '/new' }], { session_a: { triedAt: t, fails: 3, configDir: '/old' } }, t);
  assert.equal(moved?.id, 'session_a');
});

test('a row never says that an old or failed reading is how it is now', () => {
  const t = 1e9;
  const r = { readAt: t, triedAt: t, state: 'working', lastAt: t };
  assert.deepEqual(view(undefined, t), { is: 'unread' });
  assert.deepEqual(view({ triedAt: t, failedAt: t }, t), { is: 'failed' });
  assert.deepEqual(view(r, t), { is: 'working' });
  assert.deepEqual(view({ ...r, state: 'idle' }, t), { is: 'idle' });
  assert.deepEqual(view(r, t + STALE_MS), { is: 'old', was: 'working' });
  assert.deepEqual(view({ ...r, failedAt: t + 1 }, t + 1), { is: 'old', was: 'working' });
  // Not ended, and silent for too long as of the read.
  const silent = { ...r, lastAt: t - QUIET_MS };
  assert.deepEqual(view(silent, t), { is: 'quiet' });
  assert.deepEqual(view({ ...r, lastAt: t - QUIET_MS + 1 }, t), { is: 'working' });
  assert.deepEqual(view({ ...silent, failedAt: t + 1 }, t + 1), { is: 'old', was: 'quiet' });
  // What was working when read, long ago, was working then.
  assert.deepEqual(view(r, t + QUIET_MS * 2), { is: 'old', was: 'working' });
  assert.deepEqual(view({ ...r, state: 'idle' }, t + STALE_MS), { is: 'old', was: 'idle' });
});

test('the run names a model that does not exist, and allows the one tool', () => {
  const a = args('session_01Ab');
  assert.equal(a[a.indexOf('--model') + 1], NO_MODEL);
  assert.equal(a[a.indexOf('--allowedTools') + 1], 'mcp__claude-code-remote__list_events');
  assert.ok(!a.includes('--tools'));
});

// Stands in for `claude`: answers as $FAKE says, and notes each run.
const FAKE = `#!${process.execPath}
const fs = require('fs'), path = require('path');
const id = process.argv[3].split(' ')[1];
const at = process.env.DESK_CLOUD_DIR;
const how = fs.readFileSync(path.join(at, '..', 'how'), 'utf8');
fs.appendFileSync(path.join(at, '..', 'ran'), JSON.stringify({ seat: process.env.CLAUDE_CONFIG_DIR, args: process.argv.slice(2, 4), pid: process.pid }) + '\\n');
const end = (r, of = id) => fs.writeFileSync(path.join(at, 'answer-' + of + '.json'), JSON.stringify(r));
if (how === 'hangs') setInterval(() => {}, 1000);
else if (how === 'refused') end({ failed: 'no such session' });
else if (how === 'ok') end({ text: ${JSON.stringify(ENDED)} });
else if (how === 'unseen') end({ unseen: true });
else if (how === 'other') end({ text: ${JSON.stringify(ENDED)} }, 'session_other');
`;
function desk(t, { how = 'ok', sessions = 1, ...more } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-cloud-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  const set = (h) => fs.writeFileSync(path.join(dir, 'how'), h);
  set(how);
  const list = ['one', 'two'].slice(0, sessions).map((name) => ({ name, id: `session_${name}`, configDir: dir }));
  const logged = [];
  const state = { front: true, now: 1e12 };
  const make = () => cloudReader({ dir, bin, list: () => list, inFront: () => state.front, log: (event, f) => logged.push({ event, ...f }), now: () => state.now, ...more });
  const ran = () => (fs.existsSync(path.join(dir, 'ran')) ? fs.readFileSync(path.join(dir, 'ran'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, list, logged, state, make, ran, set, reader: make() };
}

test('read only while a window is in front, one run at a time, and again when due', async (t) => {
  const d = desk(t, { sessions: 2 });
  d.state.front = false;
  assert.equal(d.reader.tick(), null);
  assert.deepEqual(d.ran(), []);
  d.state.front = true;
  const first = d.reader.tick();
  assert.equal(d.reader.tick(), null, 'one at a time');
  await first;
  await d.reader.tick();
  assert.deepEqual(d.ran().map(({ seat, args }) => ({ seat, args })), [
    { seat: d.dir, args: ['-p', '/desk-cloud session_one'] },
    { seat: d.dir, args: ['-p', '/desk-cloud session_two'] },
  ]);
  assert.equal(d.reader.tick(), null, 'neither is due');
  // Back in front with an old reading: at once.
  d.state.front = false;
  d.state.now += EVERY_MS;
  assert.equal(d.reader.tick(), null);
  d.state.front = true;
  await d.reader.tick();
  assert.equal(d.ran().length, 3);
});

test('the answer is kept, mode 600, for a restart to show, and the log has no word of it', async (t) => {
  const d = desk(t);
  await d.reader.tick();
  const [row] = d.reader.payload().rows;
  assert.deepEqual([row.name, row.state, row.messageAt], ['one', 'idle', at('08:03')]);
  assert.match(row.message, /booked for May/);
  assert.equal(fs.statSync(path.join(d.dir, 'cloud.json')).mode & 0o777, 0o600);
  assert.deepEqual(d.make().payload(), d.reader.payload(), 'after a restart');
  assert.deepEqual(d.logged.map((l) => [l.event, l.outcome, l.state]), [['cloud-read', 'ok', 'idle']]);
  assert.doesNotMatch(JSON.stringify(d.logged), /booked|berth/);
  assert.ok(!fs.existsSync(path.join(d.dir, 'cloud', 'answer.json')));
});

test('a read that fails says why, keeps what was known and waits longer', async (t) => {
  const d = desk(t, { runMs: 1500 });
  await d.reader.tick();
  for (const [how, outcome, why] of [['dies', 'no-answer', /without an answer/], ['refused', 'refused', /no such session/], ['other', 'no-answer', /without an answer/], ['hangs', 'timeout', /no answer in 2 s/]]) {
    d.set(how);
    d.state.now += 31 * 60000;
    await d.reader.tick();
    const [row] = d.reader.payload().rows;
    assert.match(row.why, why, how);
    assert.equal(d.logged.at(-1).outcome, outcome);
    assert.match(row.message, /booked for May/);
    assert.deepEqual(view(row, d.state.now), { is: 'old', was: 'idle' }, how);
  }
  d.set('ok');
  d.state.now += EVERY_MS;
  assert.equal(d.reader.tick(), null, 'failures in a row wait longer');
});

test('a config dir or a claude that is not there is a failed read, and makes no folder', async (t) => {
  const d = desk(t);
  d.list[0].configDir = path.join(d.dir, 'gone');
  await d.reader.tick();
  assert.deepEqual([d.ran(), d.logged.at(-1).outcome, fs.existsSync(d.list[0].configDir)], [[], 'no-config-dir', false]);
  const none = desk(t, { bin: '/nowhere/claude' });
  await none.reader.tick();
  assert.deepEqual([none.logged.at(-1).outcome, none.reader.payload().rows[0].why], ['no-start', 'claude could not be started (ENOENT)']);
});

test('nothing configured is nothing to draw', (t) => {
  const d = desk(t, { sessions: 0 });
  assert.equal(d.reader.payload(), null);
  assert.equal(d.reader.tick(), null);
});

test('no line of 15,000 characters holds up the server\'s loop', () => {
  const units = ['-', '*', '_', '[', '|', '>', ' ', '`', '**a ', '__a ', '[](', '| ', '[ 2026-01-01 00:00 UTC'];
  const lines = units.map((u) => u.repeat(Math.ceil(15000 / u.length)).slice(0, 15000)).flatMap((l) => [l, `${l}x`, `[${l}`]);
  const t0 = performance.now();
  for (const line of lines) {
    assert.ok(plain(line).length <= 6000);
    parse(`[Claude 2026-12-15 08:00 UTC]\n  ${line}\n${line}`);
  }
  const each = (performance.now() - t0) / units.length;
  assert.ok(each < 100, `${Math.round(each)} ms for the lines of one character`);
  assert.equal(plain('a\n|---|:--|\n--- \n- b'), 'a\nb');
  assert.equal(plain('a\n--\nb'), 'a\n--\nb', 'two dashes are no rule');
});

test('a read with no event shown is no failure: what was known stays, as not known now', () => {
  const t = 1e9;
  const read = after(undefined, { text: ENDED }, t);
  const unseen = after(after(read, { why: 'down' }, t + 1), { unseen: true }, t + 2);
  assert.deepEqual([unseen.fails, unseen.failedAt, unseen.why, unseen.state, unseen.readAt, unseen.unseenAt], [0, undefined, undefined, 'idle', t, t + 2]);
  assert.deepEqual(view(unseen, t + 2), { is: 'unseen', was: 'idle' });
  assert.equal(due([{ id: 'a' }], { a: unseen }, t + 2 + EVERY_MS)?.id, 'a');
  assert.deepEqual(view(after(undefined, { unseen: true }, t), t), { is: 'unseen' });
  assert.deepEqual(view(after(unseen, { why: 'down' }, t + 3), t + 3), { is: 'old', was: 'idle' });
  const back = after(unseen, { text: ENDED }, t + 4);
  assert.deepEqual([back.unseenAt, view(back, t + 4)], [undefined, { is: 'idle' }]);
});

// The mod itself, with a stand-in for what Claude Code hands it: the answer it
// writes for `pages`, by the event each was asked before.
async function modRead(pages) {
  const handlers = {};
  register((event, a, b) => (handlers[event] = b ?? a));
  const asked = [];
  let written;
  const $ = {
    env: { get: async () => '/d' },
    fs: { write: async (file, body) => (written = { file, answer: JSON.parse(body) }) },
    tool: { call: async (input) => (asked.push(input.before_id ?? null), pages[input.before_id ?? 'newest']) },
  };
  await handlers['command.run']($, { args: 'session_01Ab' });
  assert.equal(written.file, '/d/answer-session_01Ab.json');
  return { ...written.answer, asked };
}
const more = (first) => ({ text: text(`[more pages · first ${first} · last zz]`) });

test('the mod pages back from a page with no event, three times at most', async () => {
  assert.deepEqual(await modRead({ newest: { text: ENDED } }), { text: ENDED, asked: [null] });
  const going = text('[Claude calls Bash 2026-12-15 08:00 UTC]', '  {}');
  assert.deepEqual(await modRead({ newest: more('e1'), e1: more('e2'), e2: { text: going } }), { text: going, asked: [null, 'e1', 'e2'] });
  // A turn that ended before what is not shown: it has gone on since.
  assert.deepEqual(await modRead({ newest: more('e1'), e1: { text: ENDED } }), { unseen: true, asked: [null, 'e1'] });
  assert.deepEqual(await modRead({ newest: more('e1'), e1: more('e2'), e2: more('e3'), e3: more('e4') }), { unseen: true, asked: [null, 'e1', 'e2', 'e3'] });
  // Back at the start with nothing: there were more, so it is not known.
  assert.deepEqual(await modRead({ newest: more('e1'), e1: { text: text() } }), { unseen: true, asked: [null, 'e1'] });
  // Indented words are no event, and no line about more pages.
  assert.deepEqual(await modRead({ newest: { text: text('  [more pages · first x · last y]') } }), { text: text('  [more pages · first x · last y]'), asked: [null] });
  assert.deepEqual(await modRead({ newest: more('e1'), e1: { isError: true, text: 'no' } }), { failed: 'no', asked: [null, 'e1'] });
});

test('a read with nothing shown is logged so, and the next is due at the usual time', async (t) => {
  const d = desk(t);
  await d.reader.tick();
  d.set('unseen');
  d.state.now += EVERY_MS;
  await d.reader.tick();
  const [row] = d.reader.payload().rows;
  assert.deepEqual([view(row, d.state.now), row.fails, d.logged.at(-1).outcome], [{ is: 'unseen', was: 'idle' }, 0, 'unseen']);
  d.state.now += EVERY_MS;
  assert.ok(d.reader.tick());
});

test('a removed session\'s record goes from the file at once', async (t) => {
  const d = desk(t, { sessions: 2 });
  await d.reader.tick();
  await d.reader.tick();
  const kept = () => Object.keys(JSON.parse(fs.readFileSync(path.join(d.dir, 'cloud.json'), 'utf8')).sessions);
  assert.deepEqual(kept(), ['session_one', 'session_two']);
  d.list.pop();
  d.state.front = false;
  d.reader.payload();
  assert.deepEqual(kept(), ['session_one']);
  d.list.pop();
  assert.equal(d.reader.payload(), null);
  assert.deepEqual(kept(), []);
});

test('a config dir with a slash at its end is the same account, the default one too', async (t) => {
  const d = desk(t);
  const home = process.env.HOME;
  t.after(() => (process.env.HOME = home));
  process.env.HOME = d.dir;
  fs.mkdirSync(path.join(d.dir, '.claude'));
  d.list[0].configDir = `${d.dir}/.claude/`;
  await d.reader.tick();
  d.list[0].configDir = `${d.dir}/`;
  await d.reader.tick();
  assert.deepEqual(d.ran().map((r) => r.seat), [undefined, d.dir]);
});

const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const gone = async (pid) => {
  for (const end = Date.now() + 5000; alive(pid) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
};

test('stopping kills the run under way, records nothing and starts no more', async (t) => {
  const d = desk(t, { how: 'hangs' });
  const reading = d.reader.tick();
  for (const end = Date.now() + 5000; !d.ran().length && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
  const t0 = Date.now();
  d.reader.stop();
  await reading;
  assert.ok(Date.now() - t0 < 5000 && (await gone(d.ran()[0].pid)), 'the run is still there');
  assert.deepEqual([d.logged, d.reader.payload().rows[0].triedAt, d.reader.tick()], [[], undefined, null]);
});

test('the server reads only while the window it polls with is in front', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-cloud-server-'));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  fs.mkdirSync(path.join(dir, 'cloud'));
  fs.writeFileSync(path.join(dir, 'how'), 'ok');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ cloudSessions: [{ name: 'one', id: 'session_one', configDir: dir }] }));
  const was = { ...process.env };
  Object.assign(process.env, { HOME: dir, DESK_SURFACE_CLOUD_BIN: bin, XDG_STATE_HOME: path.join(dir, 'state') });
  await startServer(dir);
  process.env = was;
  let c = await client(dir);
  t.after(async () => {
    await c.call({ op: 'holder-shutdown' }).catch(() => {});
    c.close();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const ran = () => fs.existsSync(path.join(dir, 'ran'));
  const poll = (focused) => c.call({ op: 'cards', window: true, focused });
  await c.call({ op: 'window-hello', pid: process.pid });
  assert.equal((await poll(false)).cloud.rows[0].readAt, undefined);
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(!ran(), 'read behind other windows');
  const until = Date.now() + 10000;
  let row;
  do {
    row = (await poll(true)).cloud.rows[0];
    await new Promise((r) => setTimeout(r, 100));
  } while (!row.readAt && Date.now() < until);
  assert.equal(row.state, 'idle');
  // A poll that is not the window's gets no rows.
  assert.equal((await c.call({ op: 'cards' })).cloud, undefined);
  // A run under way goes with the server.
  fs.writeFileSync(path.join(dir, 'how'), 'hangs');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ cloudSessions: [{ name: 'two', id: 'session_two', configDir: dir }] }));
  const runs = () => fs.readFileSync(path.join(dir, 'ran'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  for (const end = Date.now() + 10000; runs().length < 2 && Date.now() < end; ) await poll(true), await new Promise((r) => setTimeout(r, 100));
  const { pid } = runs()[1];
  assert.ok(alive(pid));
  await c.call({ op: 'exit', why: 'test' }).catch(() => {});
  assert.ok(await gone(pid), 'the run outlives the server');
  // A server again, which the holder is shut down through.
  c.close();
  await startServer(dir);
  c = await client(dir);
});
