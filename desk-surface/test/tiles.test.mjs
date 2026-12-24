import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, merge, stale, sourceOf, runSource, seatName, seatWindows, left, resetLabel, ago, modelWindows, seatModels, modelPart, MODEL_MAX_AGE, PACE_SCRIPT } from '../lib/tiles.mjs';

const now = Date.parse('2026-12-15T09:40:00Z');

test('a source of the contract: health, its newest three alerts not done, usage by finished hour', () => {
  const raw = JSON.stringify({
    version: 1,
    at: '2026-12-15T09:39:00Z',
    health: {
      title: 'service health',
      status: 'degraded',
      url: 'https://example.com/h',
      alerts: {
        open: 2,
        newest: [
          { at: '2026-12-15T09:15:00Z', title: 'Slow answers', claimedBy: 'Kari', status: 'in progress', endUsersAffected: true, url: 'javascript:alert(1)' },
          { at: '2026-12-15T06:00:00Z', title: 'Index refresh failed', status: 'weird', impact: '  the nightly index is a day old  ' },
          { title: 'Over', status: 'done' },
          { title: 'Third', status: 'looking' },
          { title: 'Fourth' },
        ],
      },
    },
    usage: {
      title: 'questions',
      hours: [
        { hour: '2026-12-15T09:00:00Z', count: 5 },
        { hour: '2026-12-15T07:00:00Z', count: 30 },
        { hour: '2026-12-15T08:00:00Z', count: 40 },
        { hour: 'nope', count: 1 },
      ],
    },
  });
  const t = parse(raw, now);
  assert.equal(t.at, Date.parse('2026-12-15T09:39:00Z'));
  assert.equal(t.health.status, 'degraded');
  assert.equal(t.alerts.open, 2);
  assert.deepEqual(
    t.alerts.newest.map((a) => [a.title, a.claimedBy, a.status, a.endUsersAffected, a.impact, a.url]),
    [
      ['Slow answers', 'Kari', 'in progress', true, null, null],
      ['Index refresh failed', null, 'open', false, 'the nightly index is a day old', null],
      ['Third', null, 'looking', false, null, null],
    ],
  );
  // The hour still running (09:00) is left out; the rest in order.
  assert.deepEqual(t.usage.series.map((s) => [s.name, s.hours.map((h) => h.count), s.last.count, s.total]), [['questions', [30, 40], 40, 70]]);
});

test('what is not the contract is said, not shown', () => {
  assert.match(parse('{', now).error, /^not JSON/);
  assert.equal(parse('[1]', now).error, 'not a JSON object');
  assert.equal(parse('{"version":2}', now).error, 'version 2, not 1');
  assert.deepEqual(parse('{"version":1}', now), { at: null });
});

test('with no open count, the alerts not done are counted; names and links are capped and checked', () => {
  const t = parse(JSON.stringify({ version: 1, health: { url: 'ftp://x', alerts: { newest: [{ title: 'a' }, { title: 'b', status: 'done' }] } } }), now);
  assert.equal(t.alerts.open, 1);
  assert.equal(t.health.url, null);
  assert.equal(t.health.title, 'health');
});

test('the count says what it counts, and the oldest of them as an age; advisories apart', () => {
  const alerts = { open: 2, openLabel: 'unmarked', oldestOpenAt: '2026-12-08T08:00:00Z', advisories: 3, newest: [{ title: 'a', status: 'unmarked' }] };
  const t = parse(JSON.stringify({ version: 1, health: { alerts } }), now);
  assert.deepEqual([t.alerts.open, t.alerts.openLabel, t.alerts.oldest, t.alerts.advisories, t.alerts.newest[0].status], [2, 'unmarked', '7 d', 3, 'unmarked']);
  const plain = parse(JSON.stringify({ version: 1, health: { alerts: { advisories: -1 } } }), now);
  assert.deepEqual([plain.alerts.openLabel, plain.alerts.oldest, plain.alerts.advisories], ['open', null, 0]);
  assert.deepEqual([ago(30 * 60000), ago(5 * 3600000 + 1), ago(36 * 3600000), ago(-5)], ['30 min', '5 h', '1 d', '0 min']);
});

test('several series, each with its latest full hour and its sum; an hour not known is not none', () => {
  const at = (h) => new Date(Date.parse('2026-12-15T00:00:00Z') + h * 3600000).toISOString();
  const hours = Array.from({ length: 30 }, (_, i) => ({ hour: at(i - 21), count: 1 }));
  const t = parse(
    JSON.stringify({
      version: 1,
      usage: {
        series: [
          { name: 'a', hours },
          { name: 'b', hours: [{ hour: at(7), count: 4 }, { hour: at(8), count: null }] },
          { name: 'c', hours: [{ hour: at(3), count: 0 }] },
          { name: 'd', hours: [{ hour: at(8), count: null }] },
          { hours },
          { name: 'e' },
        ],
      },
    }),
    now,
  );
  assert.deepEqual(
    t.usage.series.map((s) => [s.name, s.hours.length, s.last?.count, s.total, s.unknown, s.old]),
    [
      ['a', 24, 1, 24, 0, false],
      ['b', 2, null, 4, 1, false],
      // Its last hour ended over three hours ago.
      ['c', 1, 0, 0, 0, true],
      ['d', 1, null, null, 1, false],
      ['e', 0, undefined, null, 0, false],
    ],
  );
});

test('hours beside earlier ones: the change of the sum only when both are wholly known', () => {
  const at = (h) => new Date(Date.parse('2026-12-15T00:00:00Z') + h * 3600000).toISOString();
  const one = (...pairs) => pairs.map(([count, earlier], i) => ({ hour: at(i), count, earlier }));
  const series = [
    { name: 'up', hours: one([6, 4], [3, 4]) },
    { name: 'down', hours: one([0, 5]) },
    { name: 'from none', hours: one([5, 0]) },
    { name: 'earlier unknown', hours: one([5, 2], [5, null]) },
    { name: 'now unknown', hours: one([5, 2], [null, 2]) },
    { name: 'not a count', hours: one([5, 'x']) },
  ];
  const of = (usage) => parse(JSON.stringify({ version: 1, usage }), now).usage.series;
  assert.deepEqual(
    of({ earlierLabel: 'last week', series }).map((s) => [s.name, s.earlier.label, s.earlier.total, s.earlier.change]),
    [
      ['up', 'last week', 8, 0.125],
      ['down', 'last week', 5, -1],
      ['from none', 'last week', 0, null],
      ['earlier unknown', 'last week', null, null],
      ['now unknown', 'last week', 4, null],
      ['not a count', 'last week', null, null],
    ],
  );
  assert.deepEqual(of({ series })[3].hours.map((h) => h.earlier), [2, null]);
  assert.equal(of({ series })[0].earlier.label, 'earlier');
  // Without them a series is as it was.
  const [plain] = of({ hours: [{ hour: at(1), count: 2 }] });
  assert.equal(plain.earlier, undefined);
  assert.deepEqual(plain.hours, [{ hour: Date.parse(at(1)), count: 2 }]);
});

test('health in parts: a level in the source own words, and one read too long ago is marked', () => {
  const parts = [
    { name: 'search', status: 'ok', level: 'operational', at: '2026-12-15T09:36:00Z' },
    { name: 'index', status: 'down', at: '2026-12-15T09:20:00Z' },
    { name: 'mail', status: 'purple', level: 'no data' },
    { status: 'ok' },
  ];
  const t = parse(JSON.stringify({ version: 1, note: ' login has run out ', health: { parts } }), now);
  assert.equal(t.note, 'login has run out');
  assert.deepEqual(
    t.health.parts.map((p) => [p.name, p.status, p.level, p.old]),
    [
      ['search', 'ok', 'operational', false],
      ['index', 'down', 'down', true],
      ['mail', null, 'no data', false],
    ],
  );
  assert.equal(t.alerts, undefined);
});

test('a part with no time of its own, and the overall status, are as old as the reading', () => {
  const read = (minutes, part = {}) => parse(JSON.stringify({ version: 1, at: new Date(now - minutes * 60000).toISOString(), health: { status: 'ok', parts: [{ name: 'a', status: 'ok', ...part }] } }), now).health;
  assert.deepEqual([read(5).old, read(5).parts[0].old], [false, false]);
  assert.deepEqual([read(20).old, read(20).parts[0].old], [true, true]);
  assert.equal(read(20).parts[0].at, now - 20 * 60000);
  assert.equal(read(20, { at: new Date(now).toISOString() }).parts[0].old, false);
});

test('alerts read apart stand in for the source own, beside its health and usage', () => {
  const source = parse(JSON.stringify({ version: 1, health: { status: 'ok', alerts: { open: 9 } }, usage: { hours: [] } }), now);
  const slack = parse(JSON.stringify({ version: 1, health: { title: 'alerts', summary: '4 this week', url: 'https://example.com/a', alerts: { open: 1, openLabel: 'unmarked' } } }), now);
  const t = merge(source, slack);
  assert.equal(t.health.status, 'ok');
  assert.ok(t.usage);
  assert.deepEqual([t.alerts.title, t.alerts.open, t.alerts.summary, t.alerts.url], ['alerts', 1, '4 this week', 'https://example.com/a']);
  assert.equal(merge(source, null), source);
  // Not read yet, and no dashboard source at all.
  const none = merge(null, { health: { title: 'alerts', summary: 'not read yet', url: null } });
  assert.deepEqual([none.health, none.alerts.open, none.alerts.newest, none.alerts.summary], [undefined, 0, [], 'not read yet']);
});

test('a command source: its answer kept whole, the last one left when it fails', async () => {
  assert.deepEqual(sourceOf({ command: ['/bin/x', '--y'] }, '/s'), { command: ['/bin/x', '--y'], everyMs: 300000 });
  assert.equal(sourceOf({ command: ['/bin/x'], everyMinutes: 2 }, '/s').everyMs, 120000);
  for (const bad of [{}, { command: 'x' }, { command: [] }, { command: ['x'] }, { command: ['/x', 1] }]) assert.match(sourceOf(bad, '/s').error, /absolute path/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiles-source-'));
  try {
    const file = path.join(dir, 'dashboard.json');
    const sh = (script, timeout) => runSource(['/bin/sh', '-c', script], file, timeout);
    assert.equal(await sh(`echo '{"version":1,"note":"first"}'`), null);
    assert.equal(parse(fs.readFileSync(file, 'utf8')).note, 'first');
    assert.equal(await sh('echo secret >&2; exit 3'), 'the command failed (exit 3)');
    assert.match(await sh('echo hello'), /answer: not JSON/);
    assert.equal(await sh('sleep 5', 100), 'the command took over 0 s');
    assert.equal(await runSource(['/no/such/thing'], file), 'the command could not run (ENOENT)');
    assert.equal(parse(fs.readFileSync(file, 'utf8')).note, 'first');
    assert.deepEqual(fs.readdirSync(dir), ['dashboard.json']);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('the source setting: a file in the state dir or absolute, an http(s) URL, or nothing', () => {
  assert.equal(sourceOf(undefined, '/s'), null);
  assert.equal(sourceOf('', '/s'), null);
  assert.deepEqual(sourceOf('dash.json', '/s'), { file: '/s/dash.json' });
  assert.deepEqual(sourceOf('/tmp/d.json', '/s'), { file: '/tmp/d.json' });
  assert.deepEqual(sourceOf('https://example.com/d.json', '/s'), { url: 'https://example.com/d.json' });
  assert.match(sourceOf('file:///etc/passwd', '/s').error, /only http and https/);
  assert.match(sourceOf(3, '/s').error, /not a string/);
});

test('seats: names as the owner says them, windows whose reset has not passed, time left as the statusline says it', () => {
  assert.deepEqual(['.claude-work', '.claude-work-2', '.claude', '.other'].map(seatName), ['w1', 'w2', 'p', 'other']);
  const s = Math.floor(now / 1000);
  const w = seatWindows(JSON.stringify({ seen_at: s - 60, windows: { five_hour: { used_percentage: 26.4, resets_at: s + 7300 }, seven_day: { used_percentage: 72, resets_at: s - 1 } } }), now);
  assert.deepEqual(w, { seenAt: s - 60, five: { used: 26, resetsAt: s + 7300 }, week: null });
  assert.equal(seatWindows('nope', now), null);
  assert.deepEqual([left(7300), left(1800)], ['2h', '30m']);
});

test("the pace script: each week labelled by its reset, local weekday and hour, the same as the page's own", () => {
  const usagePace = fileURLToPath(new URL('../../claude/usage-pace.sh', import.meta.url));
  const at = (iso) => String(Date.parse(iso) / 1000);
  const monday = at('2026-12-07T00:00:00Z');
  const run = (...windows) =>
    execFileSync('/bin/bash', ['-c', PACE_SCRIPT, 'pace', usagePace, ...windows.flat()], {
      encoding: 'utf8',
      env: { ...process.env, TZ: 'UTC', XDG_CONFIG_HOME: '/nonexistent' },
    })
      .trimEnd()
      .split('\n');
  assert.deepEqual(
    run(
      ['.claude-work', '50', at('2026-11-30T12:00:00Z'), '18000', at('2026-11-30T09:00:00Z')],
      ['.claude-work', '1', monday, '604800', at('2026-11-30T08:00:00Z')],
      ['.claude-work-2', '0', monday, '604800', at('2026-12-04T12:00:00Z')],
      ['.claude-work', '0', at('2026-12-08T10:00:00Z'), '604800', at('2026-12-05T12:00:00Z')],
      ['.claude', '0', monday, '604800', at('2026-12-07T00:00:00Z')],
    ),
    ['1 ', '1 Mon 00h', '0 Mon 00h', '0 Tue 10h', '0'],
  );
  // The page's fallback says the same, in its own time zone.
  const t = Number(at('2026-12-08T10:00:00Z'));
  const tz = execFileSync('/bin/bash', ['-c', '. "$1"; usage_reset_label "$2" "$3"', 'x', usagePace, String(t), String(t - 60)], { encoding: 'utf8' }).trim();
  assert.equal(resetLabel(t), tz);
});

test("a model's own week, from the reading the status line shows: by name, used, its reset, the reading's age", () => {
  const now = Date.UTC(2026, 11, 15, 12);
  const s = now / 1000;
  const raw = (seen, windows) => JSON.stringify({ checked_at: seen, seen_at: seen, windows });
  const w = modelWindows(raw(s - 600, { Fable: { used_percentage: 28.6, resets_at: s + 86400 }, Old: { used_percentage: 5, resets_at: s - 1 } }), now);
  assert.deepEqual(w, [{ name: 'Fable', used: 29, usedRaw: 28.6, resetsAt: s + 86400, age: 600 }]);
  // Too old a reading is not shown, as the status line drops it.
  assert.deepEqual(modelWindows(raw(s - MODEL_MAX_AGE - 1, { Fable: { used_percentage: 1, resets_at: s + 86400 } }), now), []);
  assert.deepEqual(modelWindows('nope', now), []);
  assert.deepEqual(modelWindows(JSON.stringify({ checked_at: s, seen_at: null }), now), []);
});

test('a model window on the seats line: its initial and share left, ! ahead of pace, its age past an hour', () => {
  assert.equal(modelPart({ name: 'Fable', used: 29, age: 600 }, false), 'f:71%');
  assert.equal(modelPart({ name: 'Fable', used: 100, age: 7300 }, true), '!f:0%·2h');
});

test("model windows are off unless claude-model-limits exists: off, the reading is not read", (t) => {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'tiles-limits-'));
  t.after(() => fs.rmSync(config, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: config };
  const s = now / 1000;
  const reads = [];
  const read = (file) => {
    reads.push(file);
    return JSON.stringify({ seen_at: s, windows: { Fable: { used_percentage: 29, resets_at: s + 86400 } } });
  };
  assert.deepEqual(seatModels('/r.json', now, { env, read }), []);
  assert.deepEqual(reads, []);
  fs.writeFileSync(path.join(config, 'claude-model-limits'), '');
  assert.deepEqual(seatModels('/r.json', now, { env, read }).map((m) => m.name), ['Fable']);
  assert.deepEqual(reads, ['/r.json']);
});

test('an alert that affects end users is listed ahead of newer ones', () => {
  const newest = ['a', 'b', 'c', 'd'].map((title) => ({ title, status: 'open', endUsersAffected: title === 'd' }));
  const t = parse(JSON.stringify({ version: 1, health: { alerts: { newest } } }));
  assert.deepEqual(t.alerts.newest.map((x) => x.title), ['d', 'a', 'b']);
});

test('an alerts reading is known only when the source says how many, in full and lately', () => {
  const known = (alerts, at = new Date(now).toISOString()) => parse(JSON.stringify({ version: 1, at, health: { alerts } }), now).alerts.known;
  assert.equal(known({ open: 0 }), true);
  assert.equal(known({ newest: [] }), true);
  assert.equal(known({}), false);
  assert.equal(known({ open: 0, incomplete: true }), false);
  assert.equal(known({ open: 0 }, new Date(now - 3600000).toISOString()), false);
  assert.equal(merge(null, { health: { title: 'alerts', summary: 'not read yet' } }).alerts.known, false);
});

test('a source that could not be read anew keeps its figures but calls nothing fine', () => {
  const t = parse(JSON.stringify({ version: 1, health: { status: 'ok', parts: [{ name: 'a', status: 'ok' }, { name: 'b', status: 'down' }], alerts: { open: 0 } } }), now);
  const s = stale(t);
  assert.deepEqual([s.health.status, s.health.parts.map((p) => p.status), s.alerts.known], [null, [null, 'down'], false]);
});
