import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, topics } from '../lib/overview.mjs';
import * as tiles from '../lib/tiles.mjs';
import { sessionState, asked, askBars, panel, shortAdvice, facts, PAUSE_MS } from '../lib/topics.mjs';

const now = new Date(2026, 11, 15, 14, 0).getTime();
const clock = (t) => new Date(t).toTimeString().slice(0, 5);
const card = (more = {}) => ({ id: 'a', kind: 'claude', state: 'idle', heat: 'warm', since: now - 3600000, ...more });

test('a session works, is at its prompt, asks or has stopped; a shell has no such mark', () => {
  assert.equal(sessionState(card({ state: 'working', heat: 'running' }), now), 'works');
  assert.equal(sessionState(card({ state: 'working', heat: null }), now), 'works');
  assert.equal(sessionState(card({ heat: 'running' }), now), 'works', 'background work');
  assert.equal(sessionState(card(), now), 'prompt');
  assert.equal(sessionState(card({ state: 'permission', needsYou: true, heat: 'running' }), now), 'asks');
  assert.equal(sessionState(card({ state: 'gone' }), now), 'stopped');
  assert.equal(sessionState(card({ state: 'exited' }), now), 'stopped');
  assert.equal(sessionState({ kind: 'shell', state: 'shell' }, now), null);
  assert.equal(sessionState({ kind: 'editor', state: 'asking', needsYou: true }, now), 'asks');
  assert.equal(sessionState(undefined, now), null);
});

test('a short pause between turns does not show as the prompt', () => {
  assert.equal(sessionState(card({ since: now - PAUSE_MS + 1 }), now), 'works');
  assert.equal(sessionState(card({ since: now - PAUSE_MS }), now), 'prompt');
});

test('what a session asks: a command with what it is for, else the question', () => {
  const bash = card({ state: 'permission', now: 'Bash command: Do you want to proceed?', detail: ['Coil the rope', 'rope coil', '--all'] });
  assert.deepEqual(asked(bash), { title: 'Bash command', words: 'Coil the rope', code: 'rope coil\n--all' });
  assert.deepEqual(asked(card({ state: 'permission', now: 'Create file: Do you want to create note.txt?', detail: ['note.txt', '1 harbour'] })), { title: 'Create file', words: 'Do you want to create note.txt?', code: null });
  // Before the screen has the dialog, the hook's words stand.
  assert.deepEqual(asked(card({ state: 'permission', now: 'wants to use Bash', detail: [] })), { title: null, words: 'wants to use Bash', code: null });
  assert.deepEqual(asked(card({ state: 'choice', now: 'asks: Which berth?' })), { title: null, words: 'Which berth?', code: null });
  assert.deepEqual(asked({ kind: 'editor', state: 'asking', now: 'asks: Swap file found' }), { title: null, words: 'Swap file found', code: null });
});

test('the sessions that ask off the screen get a bar each, the longest waiting first, and past two a count', () => {
  const asks = (id, since) => card({ id, state: 'choice', needsYou: true, since });
  const cards = new Map([card(), asks('b', 30), asks('c', 10), asks('d', 20), card({ id: 'e' })].map((c) => [c.id, c]));
  const slots = ['a', 'b', 'c', null, 'd', 'e'];
  const of = (shown) => {
    const { bars, more } = askBars({ slots, cards, shown });
    return { bars: bars.map((x) => [x.place, x.id]), more: more.map((x) => x.place) };
  };
  assert.deepEqual(of(['a']), { bars: [[3, 'c'], [5, 'd']], more: [2] });
  // None for what is on the screen: the stage, and a card beside it.
  assert.deepEqual(of(['c']), { bars: [[5, 'd'], [2, 'b']], more: [] });
  assert.deepEqual(of(['a', 'b', 'c', 'd']), { bars: [], more: [] });
  // A low stage has room for one.
  assert.deepEqual(askBars({ slots, cards, shown: ['a'], limit: 1 }).bars.map((x) => x.id), ['c']);
});

const rows = [
  { state: 'moving', title: 'Sand', topic: 'Paint' },
  { state: 'waiting', title: 'Order', topic: 'Sails', due: '2026-12-16' },
  { state: 'live', title: 'Rope' },
  { state: 'you', title: 'Pick a colour', topic: 'Trim' },
  { state: 'moving', title: 'Splice', topic: 'Splicing', due: '2026-12-20' },
  { state: 'you', title: 'Renew', topic: 'Berth', due: '2026-12-18' },
  { state: 'live', title: 'Tides', topic: 'Berth' },
];

test('the panel lists the topics for the owner, soonest first, then those that move and those that wait; none that only went live', () => {
  const { mine, quiet } = panel(topics(parse(JSON.stringify({ rows })).rows, []));
  assert.deepEqual(mine.map((t) => t.name), ['Berth', 'Trim']);
  assert.deepEqual(quiet.map((t) => t.name), ['Splicing', 'Paint', 'Sails']);
});

test('short of room, only advice that is a yes or a no, with its condition', () => {
  const short = (advice) => shortAdvice({ advice });
  assert.equal(short('Yes, for a year.'), 'Advice: yes, for a year');
  assert.equal(short('Yes, after a green trial of the new pump in the yard'), 'Advice: yes, after a green trial of the new pump in the yard');
  assert.equal(short('Ask the harbour office first'), null);
  assert.equal(short('Yesterday’s price'), null);
  assert.equal(short(undefined), null);
});

const hour = { hour: now, count: 1 };
const data = (more = {}) => ({
  health: { title: 'harbour', status: 'ok', summary: 'All pumps run', old: false, at: now, parts: [] },
  usage: { series: [{ name: 'crossings', total: 17, hours: Array(24).fill(hour) }, { name: 'berths', total: 0, hours: [hour] }, { name: 'tides', total: null, hours: [hour] }] },
  ...more,
});

test('the bottom line has the health, what was used and the seats, the warnings apart', () => {
  const f = facts({ data: data(), seats: ['w1 3h:62%'] }, clock);
  assert.deepEqual(f, { warnings: [], health: { status: 'ok', words: 'All pumps run' }, alerts: null, usage: '17 crossings in 24 h', seats: ['w1 3h:62%'] });
});

test('a health that is not fine says so in words, and a summary it has none of is made of its title', () => {
  const h = (more) => facts({ data: data({ health: { title: 'harbour', status: 'down', old: false, at: now, parts: [], ...more } }) }, clock).health;
  assert.deepEqual(h({ summary: 'A pump stopped' }), { status: 'down', words: 'down: A pump stopped' });
  assert.deepEqual(h({}), { status: 'down', words: 'harbour down' });
  assert.deepEqual(h({ status: null, summary: 'All pumps run' }), { status: null, words: 'All pumps run' });
});

test('a reading too old or not read anew says when it was made, never that all is well', () => {
  const old = facts({ data: data({ health: { title: 'h', status: 'ok', summary: 'fine', old: true, at: now } }) }, clock);
  assert.deepEqual(old.health, { status: null, words: 'health last read 14:00' });
  const failed = facts({ data: data(), error: 'exit 1', source: '/bin/harbour', keys: 'Hammerspoon has not run', seats: [] }, clock);
  assert.deepEqual(failed.warnings, ['Hammerspoon has not run', 'dashboard: exit 1 · /bin/harbour']);
  assert.equal(failed.health.words, 'health last read 14:00');
  assert.deepEqual(facts({ data: data({ note: 'the login has run out' }) }, clock).warnings, ['the login has run out']);
});

test('open alerts are counted, and nothing read says nothing', () => {
  // As the server reads them: the dashboard's own, and those read apart.
  const read = (alerts) => tiles.parse(JSON.stringify({ version: 1, at: new Date(now).toISOString(), health: { title: 'harbour', status: 'ok', alerts } }), now);
  const said = (data) => facts({ data }, clock).alerts;
  assert.equal(said(read({ open: 2 })), '2 alerts open');
  assert.equal(said(read({ open: 1, openLabel: 'unmarked' })), '1 alert unmarked');
  assert.equal(said(read({ open: 0 })), null);
  assert.equal(said(read({})), 'alerts: reading unknown');
  assert.equal(said(tiles.stale(read({ open: 2 }))), '2 alerts open · reading unknown');
  assert.equal(said(tiles.merge(read(undefined), read({ open: 3 }))), '3 alerts open');
  assert.deepEqual(facts(null, clock), { warnings: [], health: null, alerts: null, usage: null, seats: [] });
});
