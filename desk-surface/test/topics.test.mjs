import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, topics } from '../lib/overview.mjs';
import { sessionState, asked, askBars, panel, shortAdvice, keyHints, sessionToGo, noComment, reference, PAUSE_MS } from '../lib/topics.mjs';

const now = new Date(2026, 11, 15, 14, 0).getTime();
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

test('the keys named under the list are those that work on the marked row', () => {
  const said = (x) => keyHints(x).map((h) => [h.key, h.words, h.more?.words].filter(Boolean).join(' ')).join(' · ');
  assert.equal(said({ enter: 'open', session: true, comment: 'sails' }), 'Return open · g session · c comment to sails · Esc back');
  assert.equal(said({ enter: 'go to hull', session: false, comment: 'sails' }), 'Return go to hull · c comment to sails · Esc back');
  assert.equal(said({ enter: null, session: false, comment: null }), 'Esc back');
  assert.equal(said({ empty: true }), 'the list is empty · Esc back');
  // Short of room, Return and Esc go last.
  const hints = keyHints({ enter: 'open', session: true, comment: 'sails' });
  assert.deepEqual([...hints, { key: 'the name', need: hints[2].more.need }].sort((a, b) => a.need - b.need).map((h) => h.key), ['Return', 'Esc', 'c', 'the name', 'g']);
});

test('of a topic\'s sessions, the first that asks, else the first', () => {
  const cards = new Map([card({ id: 'a' }), card({ id: 'b', needsYou: true }), card({ id: 'c', needsYou: true })].map((c) => [c.id, c]));
  assert.equal(sessionToGo(['a', 'b', 'c'], cards), 'b');
  assert.equal(sessionToGo(['a'], cards), 'a');
  assert.equal(sessionToGo([], cards), null);
});

test('only a Claude Code session that asks nothing takes a comment', () => {
  assert.equal(noComment(card()), null);
  assert.equal(noComment(card({ state: 'working' })), null);
  assert.match(noComment(undefined), /nothing is on the stage/);
  assert.match(noComment({ id: 'x', kind: 'shell' }), /x is not a Claude Code session/);
  assert.match(noComment({ id: 'x', kind: 'editor', name: 'notes' }), /notes is not a Claude Code session/);
  assert.match(noComment(card({ state: 'gone' })), /stopped/);
  assert.match(noComment(card({ state: 'permission', needsYou: true })), /asks you something/);
});

test('a comment says what it is about to a session that knows nothing of the topics', () => {
  const part = { title: 'Order the rope', topic: 'Rigging', state: 'waiting', waitsFor: 'Piet', from: 'mail', link: 'https://example.com/a' };
  assert.equal(reference(part), 'About "Order the rope" (part of "Rigging" in my desk\'s topics list; waits for Piet; from mail; https://example.com/a): ');
  assert.equal(reference({ title: 'Splice it', topic: 'Rigging', state: 'moving', session: 'hull', link: 'BOAT-12' }), 'About "Splice it" (part of "Rigging" in my desk\'s topics list; under way; session hull; BOAT-12): ');
  assert.equal(reference({ title: 'Paint', topic: null, state: 'you' }), 'About "Paint" (in my desk\'s topics list; waits for me): ');
  assert.equal(reference({ title: 'Sails', states: ['moving', 'waiting', 'waiting', 'live'] }), 'About "Sails" (a topic in my desk\'s topics list; 1 part under way; 2 parts wait for others; 1 part already live): ');
  assert.equal(reference({ title: 'harbour', asks: 'Which berth?' }), 'About what the session "harbour" asks me, "Which berth?": ');
});

test('nothing a terminal acts on is left in a comment\'s reference, and it is never long enough to be folded away', () => {
  const nasty = reference({ title: 'One\x1b[201~\rrm\x03\u202e two\u2028three\x9b', topic: 'a\rb', state: 'waiting', waitsFor: 'x\ny', link: 'https://example.com/\x1b]0;x\x07' });
  assert.equal(/[\p{Cc}\p{Zl}\u202e]/u.test(nasty), false);
  assert.ok(nasty.startsWith('About "One [201~ rm two three" (part of "a b"') && nasty.includes('waits for x y; https://example.com/ ]0;x)'), nasty);
  const sail = '⛵️ sail '.repeat(100);
  const long = reference({ title: sail, topic: sail, state: 'waiting', waitsFor: sail, session: sail, link: `https://example.com/${'a'.repeat(700)}` });
  assert.ok(long.length < 700);
  assert.match(long, /…\): $/);
});
