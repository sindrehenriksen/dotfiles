import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, sourceOf, seatName, seatWindows, left, resetLabel, ago, modelWindows, seatModels, modelPart, MODEL_MAX_AGE, PACE_SCRIPT } from '../lib/tiles.mjs';

const now = Date.parse('2026-12-15T09:40:00Z');

test('a source of the contract: health with its newest three alerts, usage by finished hour', () => {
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
  assert.equal(t.health.open, 2);
  assert.deepEqual(
    t.health.newest.map((a) => [a.title, a.claimedBy, a.status, a.endUsersAffected, a.impact, a.url]),
    [
      ['Slow answers', 'Kari', 'in progress', true, null, null],
      ['Index refresh failed', null, 'open', false, 'the nightly index is a day old', null],
      ['Third', null, 'looking', false, null, null],
    ],
  );
  // The hour still running (09:00) is left out; the rest in order.
  assert.deepEqual(t.usage.hours.map((h) => h.count), [30, 40]);
});

test('what is not the contract is said, not shown', () => {
  assert.match(parse('{', now).error, /^not JSON/);
  assert.equal(parse('[1]', now).error, 'not a JSON object');
  assert.equal(parse('{"version":2}', now).error, 'version 2, not 1');
  assert.deepEqual(parse('{"version":1}', now), { at: null });
});

test('with no open count, the alerts not done are counted; names and links are capped and checked', () => {
  const t = parse(JSON.stringify({ version: 1, health: { url: 'ftp://x', alerts: { newest: [{ title: 'a' }, { title: 'b', status: 'done' }] } } }), now);
  assert.equal(t.health.open, 1);
  assert.equal(t.health.url, null);
  assert.equal(t.health.title, 'health');
});

test('the count says what it counts, and the oldest of them as an age; advisories apart', () => {
  const alerts = { open: 2, openLabel: 'unmarked', oldestOpenAt: '2026-12-08T08:00:00Z', advisories: 3, newest: [{ title: 'a', status: 'unmarked' }] };
  const t = parse(JSON.stringify({ version: 1, health: { alerts } }), now);
  assert.deepEqual([t.health.open, t.health.openLabel, t.health.oldest, t.health.advisories, t.health.newest[0].status], [2, 'unmarked', '7 d', 3, 'unmarked']);
  const plain = parse(JSON.stringify({ version: 1, health: { alerts: { advisories: -1 } } }), now);
  assert.deepEqual([plain.health.openLabel, plain.health.oldest, plain.health.advisories], ['open', null, 0]);
  assert.deepEqual([ago(30 * 60000), ago(5 * 3600000 + 1), ago(36 * 3600000), ago(-5)], ['30 min', '5 h', '1 d', '0 min']);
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
