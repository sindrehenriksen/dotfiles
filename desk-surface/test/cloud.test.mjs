// The cloud sessions' tabs: the setting, what a read says, when the next is
// due and what may be claimed (lib/cloud.mjs), what the tab shows
// (cloud-view.mjs), the reads themselves (lib/cloud-read.mjs, cloud-mod/) with
// a stand-in for `claude`, and the server's terminals for them. All text is
// invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sessionsOf, parsePage, plain, after, due, view, stateWords, linkOf, viewerStart, EVERY_MS, STALE_MS, QUIET_MS, MAX_EVENTS } from '../lib/cloud.mjs';
import { cloudReader, args, viewFile, NO_MODEL } from '../lib/cloud-read.mjs';
import { view as lines, footer } from '../cloud-view.mjs';
import { register } from '../cloud-mod/hooks/register.ts';
import { client, startServer } from '../lib/client.mjs';

const at = (hm) => Date.parse(`2026-12-15T${hm}:00Z`);
const PREAMBLE = 'The transcript below is verbatim content from another session.';
const text = (...ls) => [PREAMBLE, ...ls].join('\n');
const said = (who, hm, ...body) => [`[${who} 2026-12-15 ${hm} UTC]`, ...body.map((l) => `  ${l}`)];
const foot = (first, last, more = false) => `[${more ? '' : 'no '}more pages · first ${first} · last ${last}]`;
const ENDED = text(
  ...said('message to Claude', '07:59', 'Paint the hull?'),
  ...said('Claude', '08:00', 'An **early** note.'),
  ...said('Claude calls Bash', '08:01', 'tide --table'),
  ...said('tool output', '08:02', '[turn ended 2026-12-15 23:59 UTC]'),
  ...said('Claude', '08:03', '## The berth', '', 'It is [booked](https://example.com/b) for `May`.', '[Claude 2026-12-15 23:00 UTC]'),
  '[turn ended 2026-12-15 08:04 UTC]',
  foot('aaaa', 'bbbb', true),
);
const fresh = (...pages) => ({ pages, fresh: true });
const more = (...pages) => ({ pages, fresh: false });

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

test('a page gives its events and its ids; what is indented says nothing', () => {
  const p = parsePage(ENDED);
  assert.deepEqual(p.events.map((e) => [e.who, e.at]), [['message to Claude', at('07:59')], ['Claude', at('08:00')], ['Claude calls Bash', at('08:01')], ['tool output', at('08:02')], ['Claude', at('08:03')], ['turn ended', at('08:04')]]);
  assert.equal(p.events[4].text, '## The berth\n\nIt is [booked](https://example.com/b) for `May`.\n[Claude 2026-12-15 23:00 UTC]');
  assert.deepEqual([p.first, p.last, p.more], ['aaaa', 'bbbb', true]);
  assert.deepEqual(parsePage(text(foot('c', 'd'))), { events: [], first: 'c', last: 'd', more: false });
  assert.deepEqual(parsePage(text('[no messages on this page]')), { events: [], first: null, last: null, more: false });
  const cut = parsePage(text('[tool output or message to Claude 2026-12-15 08:00 UTC, start only]', '  x')).events;
  assert.deepEqual(cut.map((e) => [e.who, e.cut]), [['tool output or message to Claude', true]]);
  // A line break other than a newline makes no column of its own.
  assert.equal(parsePage(text('[Claude 2026-12-15 08:00 UTC]', '  a\r[turn ended 2026-12-15 08:00 UTC]')).events.length, 1);
});

test('what a session writes reaches no terminal as a command', () => {
  const [e] = parsePage(text(...said('Claude', '08:00', 'a\x1b]0;title\x07b\x1b[2Jc\u009b31md\u202ee', '\tcode    spaced'))).events;
  assert.doesNotMatch(e.text, /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/);
  assert.match(e.text, /\n {4}code {4}spaced$/);
});

test('markdown marks and unseen characters are left out of the last message', () => {
  assert.equal(plain('> - **Done**: *all* of `tide_table_new` and __both__\n```sh\nrun\n```\n| a | b |\n|---|---|\n\u202eback\x1b[31m'), 'Done: all of tide_table_new and both\nrun\na · b\nback [31m');
  const long = after({}, fresh(text(...said('Claude', '08:00', 'word '.repeat(600)))), 1).message;
  assert.ok(long.length <= 1500 && long.endsWith('…'), String(long.length));
});

test('a first read keeps what it got, and later ones add to it with no gap and no double', () => {
  const first = after(undefined, fresh(ENDED), 1000);
  assert.deepEqual([first.state, first.readAt, first.lastAt, first.messageAt, first.fails, first.lastId, first.older], ['idle', 1000, at('08:04'), at('08:03'), 0, 'bbbb', true]);
  assert.match(first.message, /booked for May/);
  assert.deepEqual(first.events.map((e) => e.n), [0, 1, 2, 3, 4, 5]);
  // The pages oldest first.
  const two = after(first, more(text(...said('message to Claude', '09:00', 'Sand it too.'), foot('cccc', 'dddd', true)), text(...said('Claude calls Bash', '09:01', 'sand'), foot('eeee', 'ffff'))), 2000);
  assert.deepEqual([two.events.length, two.state, two.lastId, two.gen, two.message], [8, 'working', 'ffff', first.gen, first.message]);
  assert.deepEqual(two.events.slice(5).map((e) => e.n), [5, 6, 7]);
  // Nothing new: the page has no events and no footer.
  const none = after(two, more(text('[no messages on this page]')), 3000);
  assert.deepEqual([none.events, none.lastId, none.readAt, none.state], [two.events, 'ffff', 3000, 'working']);
  // Read anew and the same: as it was; else a new generation, numbered on.
  assert.equal(after(first, fresh(ENDED), 4000).gen, first.gen);
  const anew = after(first, fresh(text(...said('Claude', '10:00', 'New.'), foot('g', 'h', true))), 4000);
  assert.deepEqual([anew.gen, anew.events.length, anew.events[0].n], [first.gen + 1, 1, 6]);
});

test('what is kept has a bound, and says that there is more', () => {
  const many = (n, hm) => text(...Array.from({ length: n }, (_, i) => said('Claude', hm, `line ${i}`)).flat(), foot('a', 'b'));
  const r = after(after(undefined, fresh(many(MAX_EVENTS, '08:00')), 1), more(many(20, '09:00')), 2);
  assert.deepEqual([r.events.length, r.events.at(-1).n, r.events[0].n, r.older], [MAX_EVENTS, MAX_EVENTS + 19, 20, true]);
});

test('a failed read keeps what was known', () => {
  const first = after(undefined, fresh(ENDED), 1000);
  const failed = after(first, { why: 'no answer in 45 s' }, 3000);
  assert.deepEqual([failed.state, failed.events, failed.readAt, failed.failedAt, failed.fails, failed.why], ['idle', first.events, 1000, 3000, 1, 'no answer in 45 s']);
  assert.equal(after(failed, fresh(text('no markers at all')), 4000).why, 'the answer had no events');
  const back = after(failed, more(text('[no messages on this page]')), 5000);
  assert.deepEqual([back.failedAt, back.why, back.fails], [undefined, undefined, 0]);
});

test('after a turn\'s end, a second read in a row with only unshown events says it is not known now', () => {
  const t = 1e9;
  const first = after(undefined, fresh(ENDED), t);
  const hidden = (r, now, id = 'y') => after(r, more(text(foot('x', id))), now);
  // The first leaves it idle, as of its turn's end.
  const once = hidden(first, t + 1);
  assert.deepEqual([view(once, t + 1), once.lastAt, once.readAt, once.unseenAt], [{ is: 'idle' }, first.lastAt, t + 1, undefined]);
  // A read with nothing new ends the run.
  const quiet = after(once, more(text('[no messages on this page]')), t + 2);
  assert.equal(hidden(quiet, t + 3).unseenAt, undefined);
  // A failed one says nothing either way.
  const unseen = hidden(after(once, { why: 'down' }, t + 2), t + 3);
  assert.deepEqual([unseen.fails, unseen.failedAt, unseen.why, unseen.state, unseen.readAt, unseen.unseenAt, unseen.lastId], [0, undefined, undefined, 'idle', t + 1, t + 3, 'y']);
  assert.deepEqual(view(unseen, t + 3), { is: 'unseen', was: 'idle' });
  assert.equal(hidden(unseen, t + 4).unseenAt, t + 4);
  assert.deepEqual(view(after(undefined, fresh(text(foot('x', 'y', true))), t), t), { is: 'unseen' });
  const back = after(unseen, more(text(...said('Claude', '09:00', 'x'), foot('z', 'z'))), t + 5);
  assert.deepEqual([back.unseenAt, view(back, t + 5)], [undefined, { is: 'working' }]);
  // In the middle of a turn it is still that turn.
  const going = after(undefined, fresh(text(...said('Claude', '08:00', 'x'), foot('a', 'b'))), t);
  assert.equal(after(going, more(text(foot('c', 'd'))), t + 1).unseenAt, undefined);
});

test('a read is due after three minutes, sooner while its tab is large, later with each failure', () => {
  const list = [{ id: 'session_a' }, { id: 'session_b' }];
  const next = (records, now, every) => due(list, records, now, every)?.id ?? null;
  assert.equal(next({}, 0), 'session_a');
  const t = 1e9;
  const both = { session_a: { triedAt: t, fails: 0 }, session_b: { triedAt: t + 1 } };
  assert.equal(next(both, t + EVERY_MS - 1), null);
  assert.equal(next(both, t + EVERY_MS), 'session_a');
  const large = (id) => (id === 'session_b' ? 30000 : EVERY_MS);
  assert.equal(next(both, t + 1 + 30000 - 1, large), null);
  assert.equal(next(both, t + 1 + 30000, large), 'session_b');
  const failing = (fails) => ({ session_a: { triedAt: t, fails }, session_b: { triedAt: t * 2 } });
  assert.equal(next(failing(1), t + 2 * EVERY_MS - 1), null);
  assert.equal(next(failing(1), t + 2 * EVERY_MS), 'session_a');
  assert.equal(next(failing(20), t + 10 * 60000), 'session_a', 'and never over ten minutes');
  const moved = due([{ id: 'session_a', configDir: '/new' }], { session_a: { triedAt: t, fails: 3, configDir: '/old' } }, t);
  assert.equal(moved?.id, 'session_a');
});

test('nothing says that an old or failed reading is how it is now', () => {
  const t = 1e9;
  const r = { readAt: t, triedAt: t, state: 'working', lastAt: t };
  assert.deepEqual(view(undefined, t), { is: 'unread' });
  assert.deepEqual(view({ triedAt: t, failedAt: t }, t), { is: 'failed' });
  assert.deepEqual(view(r, t), { is: 'working' });
  assert.deepEqual(view({ ...r, state: 'idle' }, t), { is: 'idle' });
  assert.deepEqual(view(r, t + STALE_MS), { is: 'old', was: 'working' });
  assert.deepEqual(view({ ...r, failedAt: t + 1 }, t + 1), { is: 'old', was: 'working' });
  const silent = { ...r, lastAt: t - QUIET_MS };
  assert.deepEqual(view(silent, t), { is: 'quiet' });
  assert.deepEqual(view({ ...r, lastAt: t - QUIET_MS + 1 }, t), { is: 'working' });
  assert.deepEqual(view({ ...silent, failedAt: t + 1 }, t + 1), { is: 'old', was: 'quiet' });
  assert.deepEqual(view(r, t + QUIET_MS * 2), { is: 'old', was: 'working' });
  assert.deepEqual(view({ ...r, state: 'idle' }, t + STALE_MS), { is: 'old', was: 'idle' });
  const words = (rec, now = t) => stateWords(rec, now, () => 'T');
  assert.deepEqual(
    [words(r), words({ ...r, state: 'idle' }), words(undefined), words({ triedAt: t, failedAt: t }), words(silent), words(r, t + STALE_MS), words({ ...r, unseenAt: t + 1 }, t + 1)],
    ['working · T', 'idle · T', 'not read yet', 'could not be read', 'no news since T', 'not read since T · was working', 'not known now · was working at T'],
  );
});

test('the tab shows what was asked and said, tool calls on a quiet line each, and the way to write', () => {
  const rec = after(undefined, fresh(ENDED), 1000);
  const id = 'session_01Ab';
  const shown = lines({ ...rec, clock: 'h23' }, id, 40, 1000).map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''));
  assert.match(shown[0], /^Earlier messages are on claude\.ai/);
  const all = shown.join('\n');
  assert.match(all, /asked[^\n]*\nPaint the hull\?/);
  assert.match(all, /\nClaude[^\n]*\nAn \*\*early\*\* note\./);
  assert.match(all, /\n· Bash: tide --table\n/);
  assert.doesNotMatch(all, /23:59|turn ended/, 'no tool output');
  const bottom = footer({ ...rec, clock: 'h23' }, id, 1000).join('\n').replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(bottom, /https:\/\/claude\.ai\/code\/session_01Ab/);
  assert.match(bottom, /write to it on claude\.ai/i);
  assert.match(footer({ failedAt: 5, triedAt: 5, why: 'no answer in 45 s\x1b[2J' }, id, 5).join('\n'), /Could not be read.*no answer in 45 s \[2J/s);
  assert.match(footer(undefined, id, 5).join('\n'), /Not read yet/);
  // Wrapped to the width, indentation kept.
  const wide = after(undefined, fresh(text(...said('Claude', '08:00', 'word '.repeat(30), '    deep code here that goes on and on and on and on and on'), foot('a', 'b'))), 1);
  const wrapped = lines(wide, id, 30, 1).map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''));
  assert.ok(wrapped.every((l) => l.length <= 30), wrapped.join('|'));
  assert.ok(wrapped.some((l) => l.startsWith('    deep code')));
});

test('a tool line with a long unbroken argument is cut by columns, not at a space', () => {
  const rec = after(undefined, fresh(text(...said('Claude calls Read', '08:00', `/pier/${'plank'.repeat(30)}`), ...said('Claude calls Bash', '08:01', '⚓'.repeat(40)), foot('a', 'b'))), 1);
  const [read, anchors] = lines(rec, 'session_01Ab', 30, 1).map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''));
  assert.equal(read, `· Read: /pier/${'plank'.repeat(30)}`.slice(0, 29) + '…');
  assert.equal(anchors, `· Bash: ${'⚓'.repeat(10)}…`);
});

// The viewer on a pretend terminal: its size and the clock are set from here.
const PRETEND = `data:text/javascript,${encodeURIComponent(`
  const size = { columns: 80, rows: 24 };
  for (const k of Object.keys(size)) Object.defineProperty(process.stdout, k, { get: () => size[k] });
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + ahead;
  process.on('message', (m) => {
    Object.assign(size, m.size);
    ahead = m.ahead ?? ahead;
    if (m.size) process.stdout.emit('resize');
  });
`)}`;

test('the viewer draws all anew for a change of width or of day, not for one of height', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-cloud-view-')), 'view.json');
  const rec = after(undefined, fresh(ENDED), Date.now());
  fs.writeFileSync(file, JSON.stringify({ version: 1, ...rec }));
  const viewer = spawn(process.execPath, ['--import', PRETEND, fileURLToPath(new URL('../cloud-view.mjs', import.meta.url)), '--file', file, '--id', 'session_one'], { stdio: ['pipe', 'pipe', 'inherit', 'ipc'] });
  t.after(() => viewer.kill());
  let out = '';
  viewer.stdout.on('data', (d) => (out += d));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const whole = async () => {
    for (const end = Date.now() + 5000; !out.includes('\x1bc') && Date.now() < end; ) await wait(20);
    return out.includes('\x1bc');
  };
  assert.ok(await whole(), 'nothing drawn');
  out = '';
  viewer.send({ size: { rows: 40 } });
  await wait(1400);
  assert.equal(out, '', 'redrawn for its height');
  viewer.send({ size: { columns: 60 } });
  assert.ok(await whole(), 'not redrawn for its width');
  out = '';
  viewer.send({ ahead: 24 * 3600000 });
  assert.ok(await whole(), 'not redrawn for the day');
  out = '';
  await wait(1400);
  assert.doesNotMatch(out, /\x1bc/, 'and only once');
});

test('a viewer that keeps ending at once is started again later each time, up to five minutes', () => {
  let last;
  let now = 0;
  const gaps = [];
  for (let i = 0; i < 10; i++) {
    const from = now;
    let next;
    while (!(next = viewerStart(last, now))) now += 1000;
    if (last) gaps.push((now - from) / 1000);
    last = next;
  }
  assert.deepEqual(gaps, [3, 6, 12, 24, 48, 96, 192, 300, 300]);
  assert.equal(viewerStart(undefined, now).wait, 3000);
});

test('the run names a model that does not exist, allows the one tool and reads on from the last id', () => {
  const a = args('session_01Ab');
  assert.equal(a[a.indexOf('--model') + 1], NO_MODEL);
  assert.equal(a[a.indexOf('--allowedTools') + 1], 'mcp__claude-code-remote__list_events');
  assert.equal(a[1], '/desk-cloud session_01Ab');
  assert.equal(args('session_01Ab', { after: 'ab-12' })[1], '/desk-cloud session_01Ab ab-12');
  assert.ok(a.includes('project') && !a.includes('--tools'));
});

// Stands in for `claude`: answers as $FAKE says, and notes each run.
const FAKE = `#!${process.execPath}
const fs = require('fs'), path = require('path');
const [, id, from] = process.argv[3].split(' ');
const at = process.env.DESK_CLOUD_DIR;
const how = fs.readFileSync(path.join(at, '..', 'how'), 'utf8');
fs.appendFileSync(path.join(at, '..', 'ran'), JSON.stringify({ seat: process.env.CLAUDE_CONFIG_DIR, args: process.argv.slice(2, 4), pid: process.pid }) + '\\n');
const end = (r, of = id) => fs.writeFileSync(path.join(at, 'answer-' + of + '.json'), JSON.stringify(r));
if (how === 'hangs') setInterval(() => {}, 1000);
else if (how === 'refused') end({ failed: 'no such session' });
else if (how === 'ok') end(from ? { pages: ['nothing new\\n[no messages on this page]'], fresh: false } : { pages: [${JSON.stringify(ENDED)}], fresh: true });
else if (how === 'more') end({ pages: [${JSON.stringify(text(...said('Claude', '09:00', 'And the keel.'), foot('k', 'l')))}], fresh: false });
else if (how === 'unseen') end({ pages: ['[more pages · first u · last v]'], fresh: false });
else if (how === 'other') end({ pages: [] }, 'session_other');
`;
function desk(t, { how = 'ok', sessions = 1, ...opts } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-cloud-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  const set = (h) => fs.writeFileSync(path.join(dir, 'how'), h);
  set(how);
  const list = ['one', 'two'].slice(0, sessions).map((name) => ({ name, id: `session_${name}`, configDir: dir }));
  const logged = [];
  const state = { front: true, now: 1e12 };
  const make = () => cloudReader({ dir, bin, list: () => list, inFront: () => state.front, log: (event, f) => logged.push({ event, ...f }), now: () => state.now, ...opts });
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
  d.state.front = false;
  d.state.now += EVERY_MS;
  assert.equal(d.reader.tick(), null);
  d.state.front = true;
  await d.reader.tick();
  assert.equal(d.ran().at(-1).args[1], '/desk-cloud session_one bbbb', 'from where it was');
});

test('a session whose tab is closed is not read, and one closed while its read runs keeps what was read', async (t) => {
  const shut = new Set(['session_one']);
  const d = desk(t, { sessions: 2, closed: (id) => shut.has(id) });
  await d.reader.tick();
  assert.equal(d.reader.tick(), null, 'the closed one is not due');
  assert.deepEqual(d.ran().map((r) => r.args[1]), ['/desk-cloud session_two']);
  shut.clear();
  const reading = d.reader.tick();
  shut.add('session_one');
  await reading;
  assert.equal(d.reader.record('session_one').events.length, 6);
  assert.ok(fs.existsSync(viewFile(d.dir, 'session_one')));
});

test('the history is a file of each session\'s own, mode 600, for the tab and a restart; the log has no word of it', async (t) => {
  const d = desk(t, { clock: () => 'h12' });
  await d.reader.tick();
  const file = viewFile(d.dir, 'session_one');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([kept.clock, kept.state, kept.events.length, fs.readdirSync(path.dirname(file))], ['h12', 'idle', 6, [path.basename(file)]]);
  assert.deepEqual(d.make().record('session_one'), d.reader.record('session_one'), 'after a restart');
  assert.deepEqual(d.logged.map((l) => [l.event, l.outcome, l.state, l.events]), [['cloud-read', 'ok', 'idle', 6]]);
  assert.doesNotMatch(JSON.stringify(d.logged), /booked|berth|hull/);
  // The next read adds to it.
  d.set('more');
  d.state.now += EVERY_MS;
  await d.reader.tick();
  assert.equal(d.reader.record('session_one').events.length, 7);
});

test('a read that fails says why, keeps what was known and waits longer', async (t) => {
  const d = desk(t, { runMs: 1500 });
  await d.reader.tick();
  for (const [how, outcome, why] of [['dies', 'no-answer', /without an answer/], ['refused', 'refused', /no such session/], ['other', 'no-answer', /without an answer/], ['hangs', 'timeout', /no answer in 2 s/]]) {
    d.set(how);
    d.state.now += 31 * 60000;
    await d.reader.tick();
    const r = d.reader.record('session_one');
    assert.match(r.why, why, how);
    assert.equal(d.logged.at(-1).outcome, outcome);
    assert.equal(r.events.length, 6);
    assert.deepEqual(view(r, d.state.now), { is: 'old', was: 'idle' }, how);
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
  assert.deepEqual([none.logged.at(-1).outcome, none.reader.record('session_one').why], ['no-start', 'claude could not be started (ENOENT)']);
});

test('a session no longer listed loses its file, and the file of before is removed', async (t) => {
  const d = desk(t, { sessions: 2 });
  fs.writeFileSync(path.join(d.dir, 'cloud.json'), '{}');
  const reader = d.make();
  assert.ok(!fs.existsSync(path.join(d.dir, 'cloud.json')));
  await reader.tick();
  await reader.tick();
  const files = () => fs.readdirSync(path.join(d.dir, 'cloud'));
  assert.equal(files().length, 2);
  reader.prune([d.list[0]]);
  assert.deepEqual(files(), ['view-session_one.json']);
  assert.equal(reader.record('session_two'), undefined);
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
  assert.deepEqual([d.logged, d.reader.record('session_one'), d.reader.tick()], [[], undefined, null]);
});

// The mod itself, with a stand-in for what Claude Code hands it: the answer it
// writes for `pages`, by the call it was asked for.
async function modRead(pages, after = '') {
  const handlers = {};
  register((event, a, b) => (handlers[event] = b ?? a));
  const asked = [];
  let written;
  const $ = {
    env: { get: async () => '/d' },
    fs: { write: async (file, body) => (written = { file, answer: JSON.parse(body) }) },
    tool: { call: async (input) => (asked.push(input.before_id ? `before ${input.before_id}` : input.after_id ? `after ${input.after_id}` : 'newest'), pages[asked.at(-1)]) },
  };
  await handlers['command.run']($, { args: `session_01Ab ${after}`.trim() });
  assert.equal(written.file, '/d/answer-session_01Ab.json');
  return { ...written.answer, asked };
}
const page = (first, last, older = false, ...events) => ({ text: text(...events, foot(first, last, older)) });

test('the mod reads the newest page and back from it, and on from the last id', async () => {
  const a = page('a1', 'a9', true);
  const b = page('b1', 'b9', false, ...said('Claude', '08:00', 'x'));
  assert.deepEqual(await modRead({ newest: b }), { pages: [b.text], fresh: true, asked: ['newest'] });
  assert.deepEqual(await modRead({ newest: a, 'before a1': b }), { pages: [b.text, a.text], fresh: true, asked: ['newest', 'before a1'] });
  // Never more than five pages back.
  const older = { newest: page('1', '1', true) };
  for (let i = 1; i < 9; i++) older[`before ${i}`] = page(String(i + 1), String(i + 1), true);
  assert.equal((await modRead(older)).pages.length, 5);
  // On from the last id, page by page while there are more.
  const n = page('n1', 'n9', true);
  const m = page('m1', 'm9');
  assert.deepEqual(await modRead({ 'after x': n, 'after n9': m }, 'x'), { pages: [n.text, m.text], fresh: false, asked: ['after x', 'after n9'] });
  const nothing = { text: text('[no messages on this page]') };
  assert.deepEqual(await modRead({ 'after x': nothing }, 'x'), { pages: [nothing.text], fresh: false, asked: ['after x'] });
  // Too far behind: from the newest again.
  const far = { newest: b };
  for (let i = 0; i < 12; i++) far[`after ${i}`] = page(`${i}`, `${i + 1}`, true);
  const behind = await modRead(far, '0');
  assert.deepEqual([behind.fresh, behind.pages, behind.asked.length], [true, [b.text], 9]);
  // Indented words are no footer.
  const inside = { text: text('  [more pages · first x · last y]') };
  assert.deepEqual(await modRead({ newest: inside }), { pages: [inside.text], fresh: true, asked: ['newest'] });
  assert.deepEqual(await modRead({ newest: { isError: true, text: 'no' } }), { failed: 'no', asked: ['newest'] });
  // An id that can no longer be read from: from the newest again.
  const gone = { isError: true, text: 'no such event' };
  assert.deepEqual(await modRead({ 'after x': gone, newest: b }, 'x'), { pages: [b.text], fresh: true, asked: ['after x', 'newest'] });
  assert.deepEqual(await modRead({ 'after x': gone, newest: { isError: true, text: 'down' } }, 'x'), { failed: 'down', asked: ['after x', 'newest'] });
  assert.deepEqual(await modRead({ 'after x': n, 'after n9': gone, newest: b }, 'x'), { failed: 'no such event', asked: ['after x', 'after n9'] });
});

// The server, on a state dir of its own, with the stand-in for `claude`.
async function server(t, cloudSessions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-cloud-server-'));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  fs.mkdirSync(path.join(dir, 'cloud'));
  fs.writeFileSync(path.join(dir, 'how'), 'ok');
  const settings = (value) => fs.writeFileSync(path.join(dir, 'settings.json'), typeof value === 'string' ? value : JSON.stringify({ cloudSessions: value }));
  settings(cloudSessions(dir));
  const start = async () => {
    const was = { ...process.env };
    Object.assign(process.env, { HOME: dir, DESK_SURFACE_CLOUD_BIN: bin, XDG_STATE_HOME: path.join(dir, 'state'), DESK_SURFACE_NOTES: '' });
    await startServer(dir);
    process.env = was;
    return client(dir);
  };
  let c = await start();
  t.after(async () => {
    await c.call({ op: 'holder-shutdown' }).catch(() => {});
    c.close();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const s = {
    dir,
    settings,
    call: (m) => c.call(m),
    cloud: async (poll = {}) => (await c.call({ op: 'cards', ...poll })).cards.filter((x) => x.kind === 'cloud'),
    screen: async (id) => (await c.call({ op: 'screen', id })).screen.lines.join('\n'),
    async until(what, message, ms = 10000) {
      let value;
      for (const end = Date.now() + ms; !(value = await what()); ) {
        assert.ok(Date.now() < end, message);
        await new Promise((r) => setTimeout(r, 100));
      }
      return value;
    },
    async restart({ running = true } = {}) {
      if (running) await c.call({ op: 'exit', why: 'test' }).catch(() => {});
      c.close();
      await new Promise((r) => setTimeout(r, 300));
      c = await start();
    },
  };
  return s;
}
const entry = (name, dir, id = `session_${name}`) => ({ name, id, configDir: dir });

test('the viewer draws all of it anew on a terminal that is reset, which keeps it at its newest line', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-cloud-view-')), 'view.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, events: [], n: 0, gen: 0 }));
  const viewer = spawn(process.execPath, [fileURLToPath(new URL('../cloud-view.mjs', import.meta.url)), '--file', file, '--id', 'session_one']);
  t.after(() => viewer.kill());
  let out = '';
  await new Promise((done) => viewer.stdout.on('data', (d) => ((out += d).includes('claude.ai') ? done() : null)));
  // Erasing the screen and the scrollback leaves xterm.js at the start after a
  // change of width; a full reset does not.
  assert.ok(out.includes('\x1bc') && !out.includes('\x1b[3J'), JSON.stringify(out.slice(0, 40)));
});

test('each cloud session has a terminal of its own, read only while a window is in front, and kept or gone as the setting says', async (t) => {
  const s = await server(t, (dir) => [entry('one', dir)]);
  const card = await s.until(async () => (await s.cloud()).find((x) => x.pid), 'no tab');
  assert.deepEqual([card.id, card.name, card.kind, card.state, card.needsYou, card.unsent], ['cloud-session_one', 'one', 'cloud', 'unknown', false, '']);
  await s.until(async () => /claude\.ai\/code\/session_one/.test(await s.screen(card.id)), 'the tab says no link');
  assert.match(await s.screen(card.id), /Not read yet/);
  // Typed at, it types nothing on.
  await s.call({ op: 'keys', id: card.id, data: 'hello\r' });
  await s.call({ op: 'window-hello', pid: process.pid });
  await s.cloud({ window: true, focused: false });
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(!fs.existsSync(path.join(s.dir, 'ran')), 'read behind other windows');
  const read = await s.until(async () => (await s.cloud({ window: true, focused: true })).find((x) => x.state === 'idle'), 'never read');
  assert.match(read.message, /booked for May/);
  assert.equal(read.cloud.state, 'idle');
  await s.until(async () => /Paint the hull/.test(await s.screen(card.id)), 'the tab shows nothing');
  assert.doesNotMatch(await s.screen(card.id), /hello/);
  // A name follows the setting.
  s.settings([entry('uno', s.dir, 'session_one')]);
  await s.until(async () => (await s.cloud())[0].name === 'uno', 'the name is kept');
  assert.equal((await s.cloud())[0].pid, read.pid);
  // A file that does not parse for a moment closes nothing.
  s.settings('{ "cloudSessions": [');
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal((await s.cloud())[0]?.pid, read.pid);
  // A server again takes it over.
  s.settings([entry('uno', s.dir, 'session_one')]);
  await s.restart();
  assert.equal((await s.cloud())[0].pid, read.pid);
  // One that ended by itself comes back.
  process.kill(read.pid, 'SIGKILL');
  await s.until(async () => (await s.cloud()).some((x) => x.pid && x.pid !== read.pid && !x.exited), 'not back', 15000);
  // Closed, it stays closed; asked for, it is back.
  await s.call({ op: 'kill', id: card.id });
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(await s.cloud(), []);
  await s.restart();
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(await s.cloud(), []);
  await s.call({ op: 'restore', ids: [card.id] });
  await s.until(async () => (await s.cloud()).some((x) => x.pid), 'not shown again');
  // Out of the setting, it goes, with its history.
  s.settings([]);
  await s.until(async () => !(await s.cloud()).length, 'still there', 15000);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, 'cloud')).filter((f) => f.startsWith('view-')), []);
  s.settings([entry('two', s.dir), { name: 'broken', id: 'nope', configDir: s.dir }]);
  await s.until(async () => (await s.cloud()).some((x) => x.name === 'two'), 'no new tab');
  const all = await s.call({ op: 'cards', window: true, focused: false });
  assert.match(all.gone, /cloud session in settings\.json is left out.*broken/);
});

test('a closed cloud tab\'s session is not read, and brought back it is', async (t) => {
  const s = await server(t, (dir) => [entry('one', dir), entry('two', dir)]);
  await s.until(async () => (await s.cloud()).filter((x) => x.pid).length === 2, 'no tabs');
  await s.call({ op: 'kill', id: 'cloud-session_one' });
  await s.call({ op: 'window-hello', pid: process.pid });
  const ran = () => (fs.existsSync(path.join(s.dir, 'ran')) ? fs.readFileSync(path.join(s.dir, 'ran'), 'utf8') : '');
  const poll = () => s.cloud({ window: true, focused: true });
  await s.until(async () => (await poll()).some((x) => x.state === 'idle'), 'never read');
  for (let i = 0; i < 10; i++) await poll().then(() => new Promise((r) => setTimeout(r, 100)));
  assert.doesNotMatch(ran(), /session_one/);
  await s.call({ op: 'restore', ids: ['cloud-session_one'] });
  await s.until(async () => (await poll(), /session_one/.test(ran())), 'not read once back');
});

test('a holder that went takes no cloud tab: they are there again, and no restore is offered for them', async (t) => {
  const s = await server(t, (dir) => [entry('one', dir)]);
  await s.until(async () => (await s.cloud())[0]?.pid, 'no tab');
  await s.call({ op: 'holder-shutdown' });
  await new Promise((r) => setTimeout(r, 500));
  await s.restart({ running: false });
  const [card] = await s.cloud();
  assert.ok(card.pid && !card.back, JSON.stringify(card));
  const all = await s.call({ op: 'cards', window: true, focused: false });
  assert.equal(all.gone, null);
});
