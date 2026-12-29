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
  const cloud = (state) => sessionState({ kind: 'cloud', state, since: now }, now);
  assert.deepEqual(['working', 'idle', 'unknown'].map(cloud), ['works', 'prompt', 'unknown']);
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
  const { dueNow, questions, mine, quiet } = panel(topics(parse(JSON.stringify({ rows })).rows, []), now);
  assert.deepEqual([dueNow, questions], [[], []]);
  assert.deepEqual(mine.map((t) => t.name), ['Berth', 'Trim']);
  assert.deepEqual(quiet.map((t) => t.name), ['Splicing', 'Paint', 'Sails']);
});

test('among those that need nothing, rows with no topic are one entry, Other, the last; a real topic of that name is the same one', () => {
  const of = (listed) => panel(topics(parse(JSON.stringify({ rows: listed })).rows, []), now);
  const named = (p) => p.quiet.map((t) => [t.name, ...t.rest.map((r) => r.title)]);
  const loose = [{ state: 'waiting', title: 'Oil' }, { state: 'moving', title: 'Sand' }, { state: 'live', title: 'Rope' }, { state: 'you', title: 'Sign' }, { state: 'moving', title: 'Tar', topic: 'Hull' }, { state: 'waiting', title: 'hull' }];
  const p = of(loose);
  // A row titled as a topic is its part; one for the owner, or live, is not gathered.
  assert.deepEqual(named(p), [['Hull', 'Tar', 'hull'], ['Other', 'Sand', 'Oil']]);
  assert.deepEqual([p.quiet[1].state, p.quiet[1].alone], ['moving', false]);
  assert.deepEqual(p.mine.map((t) => t.name), ['Sign']);
  assert.deepEqual(named(of([{ state: 'waiting', title: 'Oil' }])), [['Other', 'Oil']]);
  // With a topic of that name, whatever it needs.
  assert.deepEqual(named(of([{ state: 'moving', title: 'Wax', topic: 'other' }, { state: 'moving', title: 'Tar', topic: 'Hull' }, { state: 'waiting', title: 'Oil' }])), [['Hull', 'Tar'], ['other', 'Wax', 'Oil']]);
  const yours = of([{ state: 'you', title: 'Pay', topic: 'Other' }, { state: 'waiting', title: 'Oil' }]);
  assert.deepEqual([named(yours), yours.mine.map((t) => [t.name, ...t.rest.map((r) => r.title)])], [[], [['Other', 'Oil']]]);
});

test('what is due today or overdue stands first, soonest on top, then the numbered questions by number', () => {
  const you = (title, more = {}) => ({ state: 'you', title, ...more });
  const listed = [
    you('Coil the rope', { topic: 'Rigging' }),
    you('2-10. Which sail?', { topic: 'Rigging' }),
    you('2-9. Which berth?'),
    you('Call the yard', { due: '2026-12-15' }),
    you('2-12. Which paint?', { due: '2026-12-15', topic: 'Paint' }),
    you('2-11. Which varnish?', { due: '2026-12-15' }),
    you('Move the boat', { due: '2026-12-15T08:00' }),
    you('2-30. Still open?', { due: '2026-12-11' }),
    you('2-4. Lift in spring?', { due: '2026-12-16' }),
    you('Pay the mooring', { due: '2026-12-16', topic: 'Berth' }),
    { state: 'waiting', title: 'Quote', topic: 'Paint', due: '2026-12-22' },
    { state: 'waiting', title: '2-1. Not asked yet', due: '2026-12-14' },
  ];
  const of = (at) => {
    const p = panel(topics(parse(JSON.stringify({ rows: listed })).rows, []), at);
    const titles = (rows) => rows.map((r) => r.title);
    return { dueNow: titles(p.dueNow), questions: titles(p.questions), mine: p.mine.map((t) => [t.name, ...titles(t.yours)]), quiet: p.quiet.map((t) => t.name) };
  };
  assert.deepEqual(of(now), {
    dueNow: ['2-30. Still open?', 'Move the boat', '2-11. Which varnish?', '2-12. Which paint?', 'Call the yard'],
    questions: ['2-4. Lift in spring?', '2-9. Which berth?', '2-10. Which sail?'],
    mine: [['Berth', 'Pay the mooring'], ['Rigging', 'Coil the rope']],
    quiet: ['Paint', 'Other'],
  });
  // The day turns, and what is due then comes up, with the file as it was.
  assert.deepEqual(of(now + 86400000).dueNow.slice(-2), ['2-4. Lift in spring?', 'Pay the mooring']);
});

test('among rows due at once, and among the questions, what blocks the most comes first, then the number', () => {
  const you = (title, blocks, more = {}) => ({ state: 'you', title, ...(blocks && { blocks }), ...more });
  const due = { due: '2026-12-15' };
  const listed = [
    you('No word', null, due),
    you('2-3. Nothing today', 'nothing', due),
    you('Work today', 'work', due),
    you('2-9. Work today', 'work', due),
    you('Session today', 'session', due),
    you('Late', 'nothing', { due: '2026-12-11' }),
    you('2-1. Unsaid', null),
    you('2-2. Item', 'item'),
    you('2-8. Session', 'session'),
    you('2-4. Session', 'session'),
    you('2-5. Nothing', 'nothing'),
    you('2-6. Odd', 'everything'),
    you('2-7. Work', 'work'),
    you('Stuck', 'session'),
    you('Waiting a little', 'work'),
  ];
  const { dueNow, questions } = panel(topics(parse(JSON.stringify({ rows: listed })).rows, []), now);
  assert.deepEqual(dueNow.map((r) => r.title), ['Late', 'Session today', '2-9. Work today', 'Work today', '2-3. Nothing today', 'No word']);
  // One that blocks a whole session is among them, numbered or not.
  assert.deepEqual(questions.map((r) => r.question?.number ?? r.title), ['4', '8', 'Stuck', '7', '2', '5', '1', '6']);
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
  assert.equal(said({ enter: 'close', open: true }), 'Return close · Esc close · Caps + h stage');
  // Short of room the way to the stage goes before the comment, and Esc stays.
  const open = keyHints({ enter: 'close', session: true, comment: 'sails', open: true });
  assert.deepEqual(open.filter((h) => h.need < open.find((h) => h.words === 'stage').need).map((h) => h.key), ['Return', 'c', 'Esc']);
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
  assert.match(noComment({ id: 'x', kind: 'cloud', name: 'sails' }), /sails is a cloud session/);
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
