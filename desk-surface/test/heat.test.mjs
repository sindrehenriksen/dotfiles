import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { warmth, parseHeat, shortWhy, settle, order, groupOf, nextDue, room, HOLD_MS } from '../lib/heat.mjs';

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

const card = (id, heat, kind = 'claude') => ({ id, kind, heat });

test('the column: running, warm, cold, then shells and editors, each by place', () => {
  const cards = [card('a', 'cold'), card('b', null, 'shell'), card('c', 'running'), card('d', 'warm'), card('e', 'running'), card('f', null, 'editor')];
  const shown = settle(null, cards, NOW);
  assert.deepEqual(order([null, 'a', 'b', null, 'c', 'd', 'e', 'f'], shown), ['c', 'e', 'd', 'a', 'b', 'f']);
});

test('a swap of places changes the order within a group only', () => {
  const cards = [card('a', 'warm'), card('b', 'warm'), card('c', 'running')];
  const shown = settle(null, cards, NOW);
  assert.deepEqual(order([null, 'a', 'b', 'c'], shown), ['c', 'a', 'b']);
  assert.deepEqual(order([null, 'b', 'a', 'c'], shown), ['c', 'b', 'a']);
});

test('place 1 leads the column whatever its warmth, above the secondary card', () => {
  const cards = [card('a', 'cold'), card('b', 'running'), card('c', null, 'shell')];
  const shown = settle(null, cards, NOW);
  assert.deepEqual(order(['a', 'b', 'c'], shown), ['a', 'b', 'c']);
  assert.deepEqual(order(['a', 'b', 'c'], shown, 'c'), ['a', 'c', 'b']);
  assert.deepEqual(order(['c', 'b', 'a'], shown, 'a'), ['c', 'a', 'b']);
  assert.deepEqual(order([null, 'a', 'b'], shown), ['b', 'a']);
});

test('a card moves to its new group only once that has held', () => {
  let shown = settle(null, [card('a', 'running'), card('b', 'warm')], NOW);
  shown = settle(shown, [card('a', 'warm'), card('b', 'warm')], NOW + 1000);
  assert.equal(shown.a.group, 'running');
  assert.equal(nextDue(shown), NOW + 1000 + HOLD_MS);
  // Back before it held: nothing moved, nothing waits.
  shown = settle(shown, [card('a', 'running'), card('b', 'warm')], NOW + 5000);
  assert.equal(shown.a.group, 'running');
  assert.equal(nextDue(shown), null);
  shown = settle(shown, [card('a', 'warm'), card('b', 'warm')], NOW + 6000);
  shown = settle(shown, [card('a', 'warm'), card('b', 'warm')], NOW + 6000 + HOLD_MS);
  assert.equal(shown.a.group, 'warm');
});

test('a frozen column moves nothing, and moves what held once it thaws', () => {
  let shown = settle(null, [card('a', 'running')], NOW);
  shown = settle(shown, [card('a', 'cold')], NOW + 1000, { frozen: true });
  shown = settle(shown, [card('a', 'cold')], NOW + 1000 + HOLD_MS * 3, { frozen: true });
  assert.equal(shown.a.group, 'running');
  shown = settle(shown, [card('a', 'cold')], NOW + 1000 + HOLD_MS * 3);
  assert.equal(shown.a.group, 'cold');
});

test('a shell or an editor is never in a session group', () => {
  assert.equal(groupOf(card('a', 'warm', 'shell')), 'plain');
  assert.equal(groupOf(card('a', null, 'editor')), 'plain');
  assert.equal(groupOf(card('a', null)), null);
  assert.equal(groupOf({ id: 'a' }), null);
  assert.equal(groupOf(card('a', 'cold')), 'cold');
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

test('a session not read yet keeps its group, and takes one at once when first read', () => {
  let shown = settle(null, [card('a', null), card('b', 'warm')], NOW);
  assert.equal(shown.a, undefined);
  assert.deepEqual(order([null, 'a', 'b'], shown), ['b', 'a']);
  shown = settle(shown, [card('a', 'running'), card('b', 'warm')], NOW + 1000);
  assert.equal(shown.a.group, 'running');
  shown = settle(shown, [card('a', null), card('b', 'warm')], NOW + 2000);
  assert.equal(shown.a.group, 'running');
});

test('room: a session at rest is compact, running ones and screens get some, a card read or typed in more', () => {
  const at = (heat, state = 'idle', kind = 'claude') => ({ kind, heat, state });
  assert.equal(room(at('warm')), 'compact');
  assert.equal(room(at('cold')), 'compact');
  assert.equal(room(at(null, 'gone')), 'compact');
  assert.equal(room(at('running')), 'some');
  assert.equal(room(at(null, 'working')), 'some');
  assert.equal(room({ ...at('warm', 'permission'), needsYou: true }), 'some');
  assert.equal(room(at(null, 'shell', 'shell')), 'some');
  assert.equal(room(at(null, 'editing', 'editor')), 'some');
  assert.equal(room(at('cold'), { typing: true }), 'more');
  assert.equal(room(at('cold'), { open: true }), 'more');
  assert.equal(room(at('running'), { staged: true }), 'staged');
});

test('room: a collapsed card is its head line, pinned or opened, until it is typed into', () => {
  const at = (heat, state = 'idle', kind = 'claude') => ({ kind, heat, state });
  assert.equal(room(at('running'), { collapsed: true }), 'collapsed');
  assert.equal(room(at(null, 'shell', 'shell'), { collapsed: true }), 'collapsed');
  assert.equal(room(at('cold'), { collapsed: true, secondary: true, open: true }), 'collapsed');
  assert.equal(room(at('cold'), { collapsed: true, typing: true }), 'more');
  assert.equal(room(at('running'), { collapsed: true, staged: true }), 'staged');
});

test('order: the secondary card leads the column, outside its group', () => {
  const cards = [{ id: 'a', kind: 'claude', heat: 'running' }, { id: 'b', kind: 'claude', heat: 'cold' }, { id: 'c', kind: 'shell' }];
  const shown = settle(null, cards, NOW);
  assert.deepEqual(order([null, 'a', 'b', 'c'], shown), ['a', 'b', 'c']);
  assert.deepEqual(order([null, 'a', 'b', 'c'], shown, 'c'), ['c', 'a', 'b']);
  assert.deepEqual(order([null, 'a', 'b', 'c'], shown, 'b'), ['b', 'a', 'c']);
  assert.equal(room({ kind: 'claude', heat: 'cold', state: 'idle' }, { secondary: true }), 'more');
});
