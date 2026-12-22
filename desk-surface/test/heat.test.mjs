import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { warmth, parseHeat, shortWhy } from '../lib/heat.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const S = NOW / 1000;

test('a turn in progress is running, asking you mid-turn too', () => {
  for (const state of ['working', 'permission', 'choice']) assert.equal(warmth({ state, bg: null }, NOW).heat, 'running');
});

test('a session at rest with work of its own in the background is running, and says what', () => {
  const w = warmth({ state: 'idle', bg: { kind: 'subagents', why: '2 subagents active, last write 3s ago (a; b)', at: S - 7200, ttl: 3600 } }, NOW);
  assert.equal(w.heat, 'running');
  assert.equal(w.why, '2 subagents');
  assert.equal(w.whyLong, '2 subagents active, last write 3s ago (a; b)');
});

test('at rest, warm while the cache lasts, less the minute the follow pass takes off', () => {
  assert.equal(warmth({ state: 'idle', bg: { kind: null, at: S - 600, ttl: 3600 } }, NOW).heat, 'warm');
  assert.equal(warmth({ state: 'idle', bg: { kind: null, at: S - 3545, ttl: 3600 } }, NOW).heat, 'cold');
  assert.equal(warmth({ state: 'idle', bg: { kind: null, at: S - 7200, ttl: 3600 } }, NOW).heat, 'cold');
  assert.equal(warmth({ state: 'idle', bg: { kind: null, at: S - 600, ttl: 300 } }, NOW).heat, 'cold');
  assert.equal(warmth({ state: 'idle', bg: { kind: null, at: S - 600, ttl: 3600 } }, NOW).until, (S - 600 + 3600 - 60) * 1000);
});

test('no clock to go by is cold; a session with no process runs nothing in the background', () => {
  assert.equal(warmth({ state: 'idle', bg: null }, NOW).heat, 'cold');
  assert.equal(warmth({ state: 'gone', bg: { kind: 'shell', why: 'x', at: S - 60, ttl: 3600 } }, NOW).heat, 'warm');
});

test("heat.sh's lines are read by desk id", () => {
  const m = parseHeat('aa\t-\t-\t1797350691\t3600\nbb\tshell\tit is running a shell command (pid 9)\t-\t-\n');
  assert.deepEqual(m.get('aa'), { kind: null, why: null, at: 1797350691, ttl: 3600 });
  assert.deepEqual(m.get('bb'), { kind: 'shell', why: 'it is running a shell command (pid 9)', at: null, ttl: null });
});

test('what runs in the background, said short', () => {
  assert.equal(shortWhy('shell', 'it is running a shell command (pid 9)'), 'a shell running');
  assert.equal(shortWhy('subagents', '1 subagent active, last write 1s ago (x)'), 'a subagent');
  assert.equal(shortWhy('schedule', 'it has a wakeup due at 14:30 scheduled in the process, which a restart would lose'), 'wakeup at 14:30');
  assert.equal(shortWhy('schedule', 'it has a session cron (every 5 minutes) scheduled in the process'), 'a session cron');
});

// heat.sh, on a scratch transcript: the cache clock by the follow pass's rule.
test('heat.sh reads the clock from the last main-thread call, as the follow pass does', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-'));
  try {
    const t = path.join(tmp, 'projects', 'p', 'sessionfake.jsonl');
    fs.mkdirSync(path.dirname(t), { recursive: true });
    const rec = (ts, extra = {}) => JSON.stringify({ type: 'assistant', timestamp: ts, message: { model: 'm', usage: { cache_creation: { ephemeral_1h_input_tokens: 10 } } }, ...extra });
    fs.writeFileSync(t, [rec('2026-12-15T10:00:00.000Z'), rec('2026-12-15T11:00:00.500Z'), rec('2026-12-15T11:30:00.000Z', { isSidechain: true })].join('\n') + '\n');
    const out = execFileSync('/bin/bash', [path.join(here, '..', 'lib', 'heat.sh'), path.join(here, '..', '..', 'claude', 'desk-lib'), 'deskfake', tmp, '-', t], { encoding: 'utf8' });
    assert.deepEqual(parseHeat(out).get('deskfake'), { kind: null, why: null, at: Date.UTC(2026, 11, 15, 11) / 1000, ttl: 3600 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// A claude that ended after the server looked it up has no pidfile; that
// session, and every other one in the same run, is still read.
test('heat.sh reads every session when one has no pidfile', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-'));
  try {
    const t = path.join(tmp, 'projects', 'p', 'sessionfake.jsonl');
    fs.mkdirSync(path.join(tmp, 'projects', 'p', 'sessionfake', 'subagents'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'sessions'));
    fs.writeFileSync(t, JSON.stringify({ type: 'assistant', timestamp: '2026-12-15T11:00:00.000Z', message: { model: 'm', usage: { cache_creation: { ephemeral_1h_input_tokens: 10 } } } }) + '\n');
    const out = execFileSync('/bin/bash', [path.join(here, '..', 'lib', 'heat.sh'), path.join(here, '..', '..', 'claude', 'desk-lib'), 'gonepid', tmp, '999999', t, 'other', tmp, '-', t], { encoding: 'utf8' });
    const got = parseHeat(out);
    assert.deepEqual(got.get('gonepid'), { kind: null, why: null, at: Date.UTC(2026, 11, 15, 11) / 1000, ttl: 3600 });
    assert.equal(got.get('other')?.at, Date.UTC(2026, 11, 15, 11) / 1000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
