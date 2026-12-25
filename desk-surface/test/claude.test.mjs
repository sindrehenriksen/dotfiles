import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classify, plan, card, asks, titleFromTranscript, nameFromScreen, commentKeys, hasComment, commentCame } from '../lib/claude.mjs';

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

// Rewrites rows of a fixture, for cases no scratch session will show on cue.
function edit(name, changes) {
  const s = structuredClone(fixture(name));
  for (const [y, text] of Object.entries(changes.rows || {})) {
    s.lines[y] = text;
    s.bright[y] = text;
  }
  if (changes.cursor) s.cursor = changes.cursor;
  if ('title' in changes) s.title = changes.title;
  return s;
}

const cases = [
  ['idle-empty-insert', { state: 'idle', vim: 'INSERT', text: '' }],
  ['idle-empty-normal', { state: 'idle', vim: 'NORMAL', text: '' }],
  ['idle-text-insert', { state: 'idle', vim: 'INSERT', text: 'half typed text' }],
  ['idle-text-normal', { state: 'idle', vim: 'NORMAL', text: 'half typed text' }],
  ['idle-placeholder', { state: 'idle', vim: 'INSERT', text: '' }],
  ['working-spinner', { state: 'working', vim: 'INSERT', text: '' }],
  ['working-streaming', { state: 'working', vim: 'INSERT', text: '' }],
  ['working-text-insert', { state: 'working', vim: 'INSERT', text: 'typed while busy' }],
  ['spoof-assistant-text', { state: 'idle', vim: 'INSERT', text: '' }],
];

for (const [name, want] of cases) {
  test(`${name}: ${want.state}, ${want.vim}, ${JSON.stringify(want.text)}`, () => {
    const c = classify(fixture(name));
    assert.equal(c.state, want.state, c.reason);
    assert.equal(c.vim, want.vim);
    assert.equal(c.box.text, want.text);
  });
}

test('permission prompt for a Bash command', () => {
  const c = classify(fixture('permission-bash'));
  assert.equal(c.state, 'permission');
  assert.equal(c.dialog.question, 'Do you want to proceed?');
  assert.deepEqual(c.dialog.options.map((o) => o.n), [1, 2, 3, 4]);
  assert.equal(c.dialog.selected, 1);
});

test('permission prompt whose file preview quotes a dialog reads the real one', () => {
  const c = classify(fixture('permission-write-spoof-content'));
  assert.equal(c.state, 'permission');
  assert.equal(c.dialog.question, 'Do you want to create fake.txt?');
  assert.deepEqual(c.dialog.options.map((o) => o.label), [
    'Yes',
    'Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)',
    'No',
  ]);
});

test('choice dialog from AskUserQuestion', () => {
  const c = classify(fixture('choice-question'));
  assert.equal(c.state, 'choice');
  assert.equal(c.dialog.question, 'Which colour do you prefer?');
  assert.deepEqual(c.dialog.options.map((o) => o.label), ['Red', 'Green', 'Blue', 'Type something.', 'Chat about this']);
});

// Claude Code 2.1.355 writes the hints in lower case and heads a question
// "Ask · …". Captured with measure/dialogs.mjs, at a stage's width and a
// narrow card's.
test('2.1.355: permission prompts read and answer, wide and narrow', () => {
  const always = 'Yes, and always allow access to';
  for (const [name, question, title, detail, keys] of [
    ['permission-bash-2.1.355', 'Do you want to proceed?', 'Bash command', 'touch probe.txt', ['1', '4']],
    ['permission-bash-narrow-2.1.355', 'Do you want to proceed?', 'Bash command', 'touch probe.txt', ['1', '4']],
    ['permission-write-2.1.355', 'Do you want to create note.txt?', 'Create file', '1 harbour', ['1', '3']],
  ]) {
    const s = fixture(name);
    const c = classify(s);
    assert.equal(c.state, 'permission', name);
    assert.equal(c.dialog.question, question);
    assert.equal(c.dialog.header[0], title);
    assert.equal(c.dialog.selected, 1);
    if (title === 'Bash command') assert.ok(c.dialog.options[1].label.startsWith(always));
    assert.ok(card(s).detail.includes(detail));
    assert.deepEqual(['allow', 'deny'].map((choice) => plan('answer', { choice, question }, s).steps[0].keys), keys);
  }
});

test('2.1.355: a question reads and is picked, its free-text row is not', () => {
  for (const name of ['choice-question-2.1.355', 'choice-question-narrow-2.1.355']) {
    const s = fixture(name);
    const c = classify(s);
    assert.equal(c.state, 'choice', name);
    assert.equal(c.dialog.question, 'Which colour do you prefer?');
    assert.deepEqual(c.dialog.options.map((o) => o.label), ['Red', 'Green', 'Blue', 'Type something else']);
    assert.deepEqual(plan('pick', { option: 2 }, s).steps.map((x) => x.keys), ['2']);
    assert.equal(plan('pick', { option: 4 }, s).ok, false);
    assert.equal(plan('answer', { choice: 'allow' }, s).ok, false);
  }
});

test('2.1.355: several questions in one, or several answers to one, are left to the terminal', () => {
  for (const name of ['other-questions-two-2.1.355', 'other-question-multi-2.1.355']) {
    assert.equal(classify(fixture(name)).state, 'other', name);
    assert.equal(plan('pick', { option: 1 }, fixture(name)).ok, false);
  }
});

test('2.1.355: lookalikes of its dialogs are refused', () => {
  const hint = ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel';
  const above = { 28: ' Do you want to proceed?', 29: ' ❯ 1. Yes', 30: '   2. No', 31: '', 32: hint, 33: '' };
  assert.equal(classify(edit('idle-empty-insert', { rows: above })).state, 'idle');
  const ask = { 27: '  Ask · Colour', 28: '', 29: '  Which?', 30: '  ❯ 1. Red', 31: '    2. Blue', 32: '  ↑/↓ to navigate · enter to select · esc to cancel', 33: '' };
  assert.equal(classify(edit('idle-empty-insert', { rows: ask })).state, 'idle');
  // The cursor off the marked row.
  for (const name of ['permission-bash-2.1.355', 'choice-question-2.1.355']) assert.equal(classify(edit(name, { cursor: { x: 0, y: 2 } })).state, 'other', name);
  // A file preview quoting a dialog: the real one below it is read.
  const quoted = classify(edit('permission-write-2.1.355', { rows: { 27: '  1 Do you want to proceed?', 28: '  2 ❯ 1. Yes', 29: '  3   2. No', 30: `  4 ${hint}` } }));
  assert.equal(quoted.dialog.question, 'Do you want to create note.txt?');
  assert.equal(quoted.dialog.options.length, 3);
  // A question worded as a permission prompt is still a question.
  const posed = edit('choice-question-2.1.355', { rows: { 29: '  Do you want to proceed?', 30: '  ❯ 1. Yes', 32: '    2. No' } });
  assert.equal(classify(posed).state, 'choice');
  assert.equal(plan('answer', { choice: 'allow' }, posed).ok, false);
});

// In both its forms: "Accessing workspace:", and "Trust this folder?" since.
const TRUST = ['other-trust-folder', 'other-trust-this-folder'];
test('folder trust dialog is other, not a permission prompt', () => {
  for (const name of TRUST) {
    const c = classify(fixture(name));
    assert.equal(c.state, 'other');
    assert.deepEqual(c.trust, { path: '/private/tmp/desk-surface-scratch/root1/s2', selected: 'no', cursorOnSelected: true });
  }
});

test('trust moves to Yes and confirms, for the named folder only', () => {
  for (const name of TRUST) trusts(fixture(name));
});
function trusts(s) {
  const p = plan('trust', { path: '/tmp/desk-surface-scratch/root1/s2' }, s);
  assert.deepEqual(p.steps.map((x) => x.keys), ['\x1b[B', '\r']);
  assert.equal(plan('trust', { path: '/tmp/elsewhere' }, s).ok, false);
  assert.equal(plan('trust', { path: '/tmp/desk-surface-scratch/root1/s2' }, fixture('idle-empty-insert')).ok, false);
}

test('a permission prompt with the cursor off the selected option is other', () => {
  const c = classify(edit('permission-bash', { cursor: { x: 1, y: 34 } }));
  assert.equal(c.state, 'other');
});

test('dialog-like text printed above a live prompt box is not a dialog', () => {
  // A tool printed a full lookalike, hint row included, right above the box.
  const c = classify(
    edit('idle-empty-insert', {
      rows: {
        28: ' Do you want to proceed?',
        29: ' ❯ 1. Yes',
        30: '   2. No',
        31: '',
        32: ' Esc to cancel · Tab to amend',
        33: '',
      },
    }),
  );
  assert.equal(c.state, 'idle');
});

test('a lookalike at the very bottom without the selected-row cursor is refused', () => {
  // Tool output that ends the screen with a dialog shape, but the terminal
  // cursor sits elsewhere: not a live dialog.
  const c = classify(edit('permission-bash', { cursor: { x: 0, y: 2 } }));
  assert.equal(c.state, 'other');
});

test('a prompt box with the cursor outside it is other', () => {
  const c = classify(edit('idle-empty-insert', { cursor: { x: 0, y: 10 } }));
  assert.equal(c.state, 'other');
});

test('an unreadable vim mode is kept as null', () => {
  const c = classify(edit('idle-empty-insert', { rows: { 38: '  w1 | t:50.8k (5%) | haiku' } }));
  assert.equal(c.state, 'idle');
  assert.equal(c.vim, null);
});

test('a spinner title marks a box screen as working', () => {
  const c = classify(edit('idle-empty-insert', { title: '◐ scratch' }));
  assert.equal(c.state, 'working');
});

// Plans.

test('allow and deny pick the Yes and No keys', () => {
  const s = fixture('permission-bash');
  const allow = plan('answer', { choice: 'allow' }, s);
  const deny = plan('answer', { choice: 'deny' }, s);
  assert.deepEqual(allow.steps.map((x) => x.keys), ['1']);
  assert.deepEqual(deny.steps.map((x) => x.keys), ['4']);
  const write = plan('answer', { choice: 'deny' }, fixture('permission-write-spoof-content'));
  assert.deepEqual(write.steps.map((x) => x.keys), ['3']);
});

test('answer refuses anything but a live permission prompt', () => {
  for (const name of ['spoof-assistant-text', 'choice-question', 'other-trust-folder', 'idle-text-normal']) {
    assert.equal(plan('answer', { choice: 'allow' }, fixture(name)).ok, false, name);
  }
  assert.equal(plan('answer', { choice: 'allow', question: 'Do you want to create x?' }, fixture('permission-bash')).ok, false);
});

test('the answer step re-checks the screen and refuses when the dialog changed', () => {
  const p = plan('answer', { choice: 'allow' }, fixture('permission-bash'));
  const step = p.steps[0];
  assert.equal(step.expect(classify(fixture('permission-bash'))), true);
  assert.notEqual(step.expect(classify(fixture('permission-write-spoof-content'))), true);
  assert.notEqual(step.expect(classify(fixture('idle-empty-insert'))), true);
});

test('pick sends the option digit and refuses the non-answers', () => {
  const s = fixture('choice-question');
  assert.deepEqual(plan('pick', { option: 2 }, s).steps.map((x) => x.keys), ['2']);
  assert.equal(plan('pick', { option: 4 }, s).ok, false);
  assert.equal(plan('pick', { option: 5 }, s).ok, false);
  assert.equal(plan('pick', { option: 9 }, s).ok, false);
  assert.equal(plan('pick', { option: 1 }, fixture('permission-bash')).ok, false);
});

test('reply into an empty box pastes and submits', () => {
  const p = plan('reply', { text: 'hello there' }, fixture('idle-empty-normal'));
  assert.deepEqual(p.steps.map((x) => x.name), ['paste', 'submit']);
  assert.equal(p.steps[0].keys, '\x1b[200~hello there\x1b[201~');
  assert.equal(p.steps[1].keys, '\r');
});

test('reply over unsent text stashes it first', () => {
  const p = plan('reply', { text: 'hello' }, fixture('idle-text-insert'));
  assert.deepEqual(p.steps.map((x) => x.name), ['stash', 'paste', 'submit']);
  assert.equal(p.steps[0].keys, '\x13');
});

test('reply refuses multi-line text, dialogs and an unreadable vim mode', () => {
  assert.equal(plan('reply', { text: 'a\nb' }, fixture('idle-empty-insert')).ok, false);
  assert.equal(plan('reply', { text: 'yes' }, fixture('permission-bash')).ok, false);
  assert.equal(plan('reply', { text: 'yes' }, fixture('other-trust-folder')).ok, false);
  const noVim = edit('idle-empty-insert', { rows: { 38: '  w1 | haiku' } });
  assert.equal(plan('reply', { text: 'yes' }, noVim).ok, false);
});

test('the submit step accepts the reply wrapped over two rows of the box', () => {
  const text = 'touch one.txt; touch two.txt';
  const p = plan('reply', { text }, fixture('idle-empty-insert'));
  const submit = p.steps.find((x) => x.name === 'submit');
  const wrapped = edit('idle-empty-insert', {
    rows: { 34: '─'.repeat(120), 35: '❯ touch one.txt; touch', 36: '  two.txt' },
    cursor: { x: 9, y: 36 },
  });
  assert.equal(classify(wrapped).box.text, 'touch one.txt; touch\ntwo.txt');
  assert.equal(submit.expect(classify(wrapped)), true);
  const extra = edit('idle-empty-insert', { rows: { 34: '─'.repeat(120), 35: '❯ touch one.txt; touch', 36: '  two.txt1' } });
  assert.notEqual(submit.expect(classify(extra)), true);
});

test('the submit step refuses when the box does not hold exactly the reply', () => {
  const p = plan('reply', { text: 'hello' }, fixture('idle-empty-insert'));
  const submit = p.steps.find((x) => x.name === 'submit');
  assert.notEqual(submit.expect(classify(fixture('idle-text-insert'))), true);
  assert.notEqual(submit.expect(classify(fixture('idle-empty-insert'))), true);
});

test('a refusal never quotes what the prompt box holds', () => {
  const draft = edit('idle-empty-insert', { rows: { 36: '❯ my private draft' }, cursor: { x: 18, y: 36 } });
  const reply = plan('reply', { text: 'hello' }, fixture('idle-empty-insert'));
  const back = plan('restore', { text: 'hello' }, fixture('idle-empty-insert'));
  const reasons = [reply.steps.find((x) => x.name === 'paste').expect(classify(draft)), reply.steps.find((x) => x.name === 'submit').expect(classify(draft)), ...back.steps.map((x) => x.expect(classify(draft)))];
  assert.ok(reasons.every((r) => typeof r === 'string' && !r.includes('private') && !r.includes('draft')), reasons.join(' | '));
});

test('a refusal that rests on the owner\'s screen setup says which part', () => {
  const noVim = edit('idle-empty-insert', { rows: { 38: '  w1 | haiku' } });
  assert.match(plan('reply', { text: 'yes' }, noVim).reason, /\[I\]\/\[N\]/);
  assert.match(plan('restore', { text: 'yes' }, noVim).reason, /\[I\]\/\[N\]/);
  const plain = { ...structuredClone(fixture('idle-empty-insert')), buffer: 'normal', lines: Array(40).fill(''), bright: Array(40).fill('') };
  assert.match(classify(plain).reason, /CLAUDE_CODE_NO_FLICKER/);
  assert.doesNotMatch(classify({ ...plain, buffer: 'alternate' }).reason, /NO_FLICKER/);
});

// Cards.

test('an idle card: its name, nothing running, and the first paragraph of the last message', () => {
  const c = card(fixture('idle-empty-insert'));
  assert.equal(c.name, 'desk-surface-s1');
  assert.equal(c.state, 'idle');
  assert.equal(c.now, 'nothing running');
  assert.equal(
    c.last,
    "I ran touch probe1.txt in /private/tmp/desk-surface-scratch/root1/s1. It completed with no output, so probe1.txt should now exist there as an empty file. I didn't verify its presence afterward.",
  );
  assert.equal(c.needsYou, false);
  assert.equal(c.unsent, '');
  assert.equal(c.tail.at(-1), '✻ Brewed for 2s · done 11:03 AM');
  assert.ok(c.tail.length <= 8);
});

test('a card carries unsent text from the prompt box', () => {
  assert.equal(card(fixture('idle-text-normal')).unsent, 'half typed text');
  assert.equal(card(fixture('idle-placeholder')).unsent, '');
});

test('a working card: the spinner row when shown, else just working; last is the message being written', () => {
  const c = card(fixture('working-streaming'));
  assert.equal(c.state, 'working');
  assert.equal(c.now, 'working');
  assert.equal(c.last, 'The Last Crossing of the Solveig');
  const spinning = card(edit('idle-empty-insert', { rows: { 33: '✢ Propagating… (3s · thinking)' } }));
  assert.equal(spinning.state, 'working');
  assert.equal(spinning.now, 'Propagating… (3s · thinking)');
});

test('a permission card needs you and says what is asked', () => {
  const c = card(fixture('permission-bash'));
  assert.equal(c.state, 'permission');
  assert.equal(c.needsYou, true);
  assert.equal(c.now, 'Bash command: Do you want to proceed?');
  assert.equal(c.name, 'desk-surface-s1');
  assert.equal(c.last, 'Three haiku about rivers:');
  assert.deepEqual(c.detail, ['Create empty file probe2.txt', 'touch probe2.txt']);
  assert.equal(c.tail.at(-1), '⎿  $ touch probe2.txt');
});

test('a card says the whole of a question or command that wraps, without its bar', () => {
  const said = (name) => (({ now, detail }) => ({ now, detail }))(asks(fixture(`${name}-2.1.355`)));
  assert.deepEqual(said('choice-question-wrapped'), {
    now: 'asks: The sailmaker can come in the second week of March or the first week of April. Which of the two weeks should I book, given that the crane is only free in March and the mainsail has to be off two days before?',
    detail: [],
  });
  assert.deepEqual(said('permission-bash-wrapped'), {
    now: 'Bash command: Do you want to proceed?',
    detail: [
      'Count the ropes that hang in the boathouse and write the number down for the harbour office',
      'ls /tmp/boathouse/ropes /tmp/boathouse/sails /tmp/boathouse/lines /tmp/boathouse/a-very-long-name-for-one-shelf-that-does-not-fit-on-one-row-of-a-narrow-terminal > /tmp/ropes.txt',
      'wc -l /tmp/ropes.txt',
    ],
  });
  // Neither changes what is answered.
  assert.equal(card(fixture('choice-question-wrapped-2.1.355')).now, said('choice-question-wrapped').now);
  assert.equal(classify(fixture('choice-question-wrapped-2.1.355')).state, 'choice');
  // One no card answers says its question all the same.
  assert.equal(said('other-questions-wrapped').now, 'asks: Which of the two free berths should I take for the winter, the one by the crane or the one behind the breakwater?');
  assert.equal(said('other-question-multi').now, 'asks: Which colours do you like?');
  assert.equal(classify(fixture('other-questions-wrapped-2.1.355')).state, 'other');
});

test('what waits behind an unsent draft is said, and is no dialog to answer', () => {
  const s = fixture('behind-permission-draft-2.1.355');
  const c = classify(s);
  assert.equal(c.state, 'idle');
  assert.equal(c.asksBehind, true);
  assert.equal(c.dialog, undefined);
  assert.equal(plan('answer', { choice: 'allow' }, s).ok, false);
  assert.deepEqual(asks(s), {
    now: 'Bash command: Do you want to proceed?',
    detail: ['Write down which of the eight mooring lines are frayed at the splice', 'echo two of the eight lines are frayed at the splice > /tmp/boat-house/log/frayed-lines.txt'],
  });
  assert.equal(asks(fixture('idle-text-insert')), null);
  assert.equal(classify(fixture('idle-text-insert')).asksBehind, undefined);
});

test('a tool call is not a last message', () => {
  const c = card(fixture('permission-write-spoof-content'));
  assert.equal(c.now, 'Create file: Do you want to create fake.txt?');
  assert.notEqual(c.last, 'Write(fake.txt)');
  // A pending call's bullet blinks: the same row with and without it.
  const described = card(edit('permission-bash', { rows: { 22: '⏺ Creating empty file probe2.txt' } }));
  assert.equal(described.last, 'Three haiku about rivers:');
});

test('a choice card needs you and carries the question', () => {
  const c = card(fixture('choice-question'));
  assert.equal(c.state, 'choice');
  assert.equal(c.needsYou, true);
  assert.equal(c.now, 'asks: Which colour do you prefer?');
});

test('other screens say why in now, and have no last message when none is on screen', () => {
  const trust = card(fixture('other-trust-folder'));
  assert.equal(trust.state, 'other');
  assert.equal(trust.now, 'folder trust dialog');
  assert.equal(card(fixture('idle-placeholder')).last, null);
});

test('titleFromTranscript: the last custom title, past a cut first line and other records', () => {
  const lines = [
    'cut": "half a record',
    JSON.stringify({ type: 'custom-title', customTitle: 'first-name', sessionId: 'abc' }),
    JSON.stringify({ type: 'user', message: { content: 'mentions "custom-title" in text' } }),
    JSON.stringify({ type: 'custom-title', customTitle: 'harbour-work', sessionId: 'abc' }),
    JSON.stringify({ type: 'assistant', message: { content: [] } }),
  ];
  assert.equal(titleFromTranscript(lines.join('\n')), 'harbour-work');
  assert.equal(titleFromTranscript(JSON.stringify({ type: 'user' })), null);
});

test('nameFromScreen: a name cut to fit is not a new name; a different one is', () => {
  assert.equal(nameFromScreen(null, 'harbour-work'), null);
  assert.equal(nameFromScreen('harbour-w…', 'harbour-work'), null);
  assert.equal(nameFromScreen('harbour-work', 'harbour-work'), 'harbour-work');
  assert.equal(nameFromScreen('ferry-plan', 'harbour-work'), 'ferry-plan');
  assert.equal(nameFromScreen('ferry…', null), 'ferry…');
});

// A long title fills the border over the prompt box and under a dialog,
// leaving few ─ before it, or one space. The title-* fixtures are captures.
test('a long title: the box and the dialogs under it are read', () => {
  const idle = classify(fixture('title-long-idle-120'));
  assert.deepEqual([idle.state, idle.vim, idle.box.empty], ['idle', 'INSERT', true], idle.reason);
  assert.equal(classify(fixture('title-long-draft-58')).box.text, 'half typed text that goes on past the edge');
  assert.equal(classify(fixture('title-long-permission-58')).state, 'permission');
  assert.equal(classify(fixture('title-long-question-120')).state, 'choice');
});

// title-long-idle-120 with its box at another width and with another top border.
const longBox = (width, top, changes = {}) => {
  const rows = { 35: top, 37: '─'.repeat(width), ...changes.rows };
  return { ...edit('title-long-idle-120', { ...changes, rows }), cols: width };
};
const TITLE = 'Urgent: hold all outward steps in the harbour project until the tide table is checked';
const titled = (width, lead, title = TITLE.repeat(3)) => {
  const head = `${'─'.repeat(lead)} `;
  return `${head}${title.slice(0, width - head.length - 3)}… ─`;
};

test('a long title: however few ─ are left, at any width, whole or with wide characters', () => {
  for (const [width, top] of [...[1, 2, 9].flatMap((lead) => [60, 220].map((w) => [w, titled(w, lead)])), [120, `── ${'x'.repeat(115)} ─`], [118, `─ ${'港'.repeat(56)}… ─`]]) {
    const c = classify(longBox(width, top));
    assert.equal(c.state, 'idle', `${top}: ${c.reason}`);
  }
});

test('a long title: a running turn, a reply and the card work as with a short one', () => {
  const idle = fixture('title-long-idle-120');
  assert.equal(classify(edit('title-long-idle-120', { rows: { 33: '✢ Propagating… (3s · thinking)' } })).state, 'working');
  assert.equal(plan('reply', { text: 'yes' }, idle).ok, true);
  assert.equal(card(idle).name, idle.lines[35].slice(1, -2));
});

test('a long title: without a vim mode, or with the cursor outside, the refusal says so', () => {
  const noVim = edit('title-long-idle-120', { rows: { 38: '  w1 | haiku' } });
  assert.deepEqual([classify(noVim).state, classify(noVim).vim], ['idle', null]);
  assert.match(plan('reply', { text: 'yes' }, noVim).reason, /\[I\]\/\[N\]/);
  const outside = edit('title-long-idle-120', { cursor: { x: 2, y: 30 } });
  assert.match(classify(outside).reason, /cursor outside/);
  assert.match(plan('reply', { text: 'yes' }, outside).reason, /cursor outside/);
});

test('a row ending in ─ is no border without the shape of one', () => {
  const top = titled(120, 1);
  const not = (screen, why) => assert.equal(classify(screen).state, 'other', why);
  not(longBox(120, '─ src/tide.js ─'), 'shorter than the box');
  not(longBox(120, `⏺ ${'some text '.repeat(12).slice(0, 114)}… ─`), 'a message of Claude Code');
  not(longBox(120, `| a | b | ${'c '.repeat(60).slice(0, 106)}… ─`), 'a row of a table');
  not(longBox(120, top.replace(/^─ /, '❯ ')), 'a message of the user');
  not(longBox(120, top.replace(/^─ /, '  ')), 'a row of a draft');
  not(longBox(120, top, { rows: { 36: 'plain output' } }), 'no prompt character');
  not(longBox(120, top, { rows: { 37: '' } }), 'no bottom border');
});

test('a long title: a draft cut at its top is not read as a box', () => {
  // The row above, a message quoting a border, must not stand in for the top.
  const cut = longBox(120, `${'─'.repeat(50)} ↑ 3 more ${'─'.repeat(60)}`, { rows: { 32: titled(120, 1), 33: '❯ an earlier message', 34: '  more of it', 36: '  the draft goes on' } });
  assert.equal(classify(cut).cut, true);
  // Nor is the cut border itself one, narrow enough to look like a title.
  assert.equal(classify(longBox(15, '─── ↑ 3 more ─', { rows: { 36: '❯ text' }, cursor: { x: 6, y: 36 } })).cut, true);
});

test('a draft taller than its box is recognised in a named session', () => {
  // The title follows the count in the cut border; scrolled to the top, the
  // title's row stands whole and the cut border is the one under the box.
  for (const name of ['title-mid-tall-120', 'title-long-tall-120', 'title-long-tall-58', 'title-long-tall-top-58']) {
    const c = classify(fixture(name));
    assert.deepEqual([c.state, c.cut, c.turn], ['other', true, 'idle'], `${name}: ${c.reason}`);
  }
});

const REF = 'Re "Order the rope" (BOAT-12): ';
test('a comment goes after what the box holds, on a line of its own where a paste may hold one', () => {
  for (const mode of ['insert', 'normal']) {
    assert.ok(commentKeys(REF, fixture(`idle-empty-${mode}`)).keys.endsWith(`\x1b[200~${REF}\x1b[201~`));
    assert.ok(commentKeys(REF, fixture(`idle-text-${mode}`)).keys.endsWith(`\x1b[F\x1b[200~\r${REF}\x1b[201~`));
  }
  assert.ok(commentKeys(REF, { ...fixture('idle-text-insert'), rows: 10 }).keys.endsWith(`\x1b[200~ ${REF}\x1b[201~`));
  assert.ok(commentKeys(REF, fixture('working-text-insert')).keys);
  assert.ok(commentKeys(REF, fixture('title-long-tall-120')).keys);
});

test('no comment goes where something else would take it', () => {
  for (const name of ['permission-bash', 'permission-write-2.1.355', 'choice-question', 'other-question-multi-2.1.355', 'other-trust-this-folder', 'behind-permission-draft-2.1.355']) {
    const r = commentKeys(REF, fixture(name));
    assert.equal(r.keys, undefined, name);
    assert.ok(r.reason, name);
  }
  assert.match(commentKeys(REF, edit('idle-text-insert', { rows: { 38: '  [V] w1 | haiku' } })).reason, /selected/);
});

test('a comment is there once the box ends with it', () => {
  const s = fixture('idle-text-insert');
  assert.equal(hasComment('half typed text', s), true);
  assert.equal(hasComment('typed text', s), true);
  assert.equal(hasComment('half', s), false);
  assert.equal(hasComment(REF, fixture('title-long-tall-120')), false);
});

test('a comment not seen is refused where something else took the box\'s place', () => {
  assert.deepEqual(commentCame('half typed text', fixture('idle-text-insert')), { ok: true });
  assert.deepEqual(commentCame(REF, fixture('idle-text-insert')), { ok: true, unseen: true });
  for (const name of ['permission-bash', 'choice-question']) assert.ok(commentCame(REF, fixture(name)).refused, name);
});
