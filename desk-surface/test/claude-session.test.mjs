import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { card, classify, plan, withoutStartupWarnings, sessionIdOf, resumeArgs, transcriptFile, lastFromTranscript, firstParagraph, plainText } from '../lib/claude.mjs';

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const flat = (rows) => rows.join('\n');

test('a card leaves the start-up permission-rule warnings out of its tail', () => {
  const c = card(fixture('idle-startup-warnings'), 40);
  assert.ok(!c.tail.some((l) => /Allow rule|use an exact value/.test(l)), flat(c.tail));
  assert.equal(c.tail[0], '❯ In two short paragraphs, say what a tide table is for. No tools.');
  assert.match(c.tail.at(-1), /done/);
  assert.equal(c.now, 'nothing running');
});

test('a warning wrapped over several rows is left out whole, and what follows is kept', () => {
  const rows = [
    '⚠ Allow rule Bash(git -C * worktree remove --force',
    '*.claude/worktrees/*) allows any option at its * · use an exact value',
    '⚠ Allow rule Bash(git -C * fetch) allows any option at its * · use an',
    'exact value',
    '',
    '❯ hello',
    '⚠ Something else worth seeing',
  ];
  assert.deepEqual(withoutStartupWarnings(rows), ['', '❯ hello', '⚠ Something else worth seeing']);
});

test('a permission card on a screen full of warnings shows none of them', () => {
  const s = fixture('permission-bash');
  const warned = { ...s, lines: [...s.lines], bright: [...s.bright] };
  for (let y = 0; y < 4; y++) warned.lines[y] = warned.bright[y] = `⚠ Allow rule Bash(x${y} *) allows any option at its * · use an exact value`;
  const c = card(warned);
  assert.equal(c.state, 'permission');
  assert.ok(!c.tail.some((l) => /use an exact value/.test(l)));
});

// A 120-column prompt box holding `rows`, cursor on its last row.
function boxScreen(rows) {
  const lines = ['─'.repeat(120), `❯ ${rows[0]}`, ...rows.slice(1).map((r) => `  ${r}`), '─'.repeat(120), '  [I] status'];
  return { lines, bright: lines, cursor: { x: 4, y: rows.length }, cols: 120, rows: lines.length, title: '' };
}

test('a line the box wrapped reads back as one line; a typed newline stays', () => {
  // As a scratch session's box showed it: wrapped at the space before "from".
  const long = 'a draft long enough to wrap in the prompt box: the ferry leaves at seven, the second one at nine, and the last one';
  assert.equal(classify(boxScreen([long, 'from the north pier'])).box.text, `${long} from the north pier`);
  assert.equal(classify(boxScreen(['first line', 'second line'])).box.text, 'first line\nsecond line');
  const word = 'x'.repeat(118);
  assert.equal(classify(boxScreen([word, 'yz'])).box.text, `${word}yz`);
  assert.equal(classify(boxScreen(['before a blank', '', 'after'])).box.text, 'before a blank\n\nafter');
});

test('the session id is read from --session-id or --resume', () => {
  assert.equal(sessionIdOf(['--model', 'haiku', '--session-id', 'abc']), 'abc');
  assert.equal(sessionIdOf(['--resume', 'def', '-n', 'x']), 'def');
  assert.equal(sessionIdOf(['--model', 'haiku']), null);
});

test('resume args swap --session-id for --resume when there is a transcript, and keep the rest', () => {
  const args = ['--settings', 'f.json', '--session-id', 'abc', '-n', 'name'];
  assert.deepEqual(resumeArgs(args, false), ['--settings', 'f.json', '-n', 'name', '--session-id', 'abc']);
  assert.deepEqual(resumeArgs(['--resume', 'abc'], true), ['--resume', 'abc']);
});

test('a resume leaves the name it was opened with to the shell function, which reads the current one', () => {
  assert.deepEqual(resumeArgs(['--settings', 'f.json', '--session-id', 'abc', '-n', 'name'], true), ['--settings', 'f.json', '--resume', 'abc']);
  assert.deepEqual(resumeArgs(['--name', 'name', '--model', 'opus', '--resume', 'abc'], true), ['--model', 'opus', '--resume', 'abc']);
  assert.deepEqual(resumeArgs(['--name=name', '--resume', 'abc'], true), ['--resume', 'abc']);
});

test('the transcript sits under the seat, named by the directory and the session id', () => {
  assert.equal(transcriptFile('/seat', '/private/var/t/s1', 'abc'), '/seat/projects/-private-var-t-s1/abc.jsonl');
});

const rec = (o) => JSON.stringify(o);
test('last message: the latest assistant text, joined across the records of one message', () => {
  const text = [
    '{"cut line',
    rec({ type: 'user', message: { role: 'user', content: 'say hi' } }),
    rec({ type: 'assistant', message: { id: 'm1', content: [{ type: 'thinking', thinking: 'hmm' }] } }),
    rec({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'First part.\n\nSecond paragraph.' }] } }),
    rec({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Third.' }] } }),
    rec({ type: 'assistant', isSidechain: true, message: { id: 'm2', content: [{ type: 'text', text: 'a subagent' }] } }),
    rec({ type: 'assistant', message: { id: 'm3', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } }),
    rec({ type: 'last-prompt', lastPrompt: 'x' }),
  ].join('\n');
  const last = lastFromTranscript(text);
  assert.equal(last, 'First part.\n\nSecond paragraph.\n\nThird.');
  assert.equal(firstParagraph(last), 'First part.');
});

test('no assistant text means no last message', () => {
  assert.equal(lastFromTranscript(rec({ type: 'user', message: { content: 'x' } })), null);
  assert.equal(lastFromTranscript(''), null);
  assert.equal(firstParagraph(null), null);
});

test('a message as plain text keeps its lines and words and loses the markdown', () => {
  const text = [
    '## The ferry page is **live**',
    '',
    'It took `npm run build`, and [the log](https://example.org/a_(b)) is clean. _Nothing_ else *changed*.',
    '',
    '- first, in `src/**/*.mjs` and snake_case_name',
    '  * nested',
    '1. counted',
    '> quoted',
    '',
    '---',
    '| Day | Trips |',
    '|:----|------:|',
    '| Mon | 2 * 3 |',
    '| Tue |  |',
    '|  | 4 |',
    '',
    '```sh',
    '# not a heading',
    'echo **kept**',
    '```',
    '![a chart](x.png)',
  ].join('\n');
  assert.deepEqual(plainText(text).split('\n'), [
    'The ferry page is live',
    'It took npm run build, and the log is clean. Nothing else changed.',
    '• first, in src/**/*.mjs and snake_case_name',
    '• nested',
    '1. counted',
    'quoted',
    'Day · Trips',
    'Mon · 2 * 3',
    'Tue · –',
    '– · 4',
    '# not a heading',
    'echo **kept**',
    'a chart',
  ]);
});

test('a message as plain text is cut at a word past its limit; none is none', () => {
  assert.equal(plainText('one two three', 9), 'one two…');
  assert.equal(plainText('one two', 7), 'one two');
  assert.ok(plainText('word '.repeat(5000)).length <= 12001);
  // Only the first of a long message is read at all, four times the limit.
  assert.equal(plainText(`${'---\n'.repeat(9)}late`, 10), 'late');
  assert.equal(plainText(`${'---\n'.repeat(10)}late`, 10), null);
  assert.equal(plainText(`**a** ${'---\n'.repeat(10)}late`, 10).at(-1), '…');
  assert.equal(plainText(null), null);
  assert.equal(plainText('---'), null);
});

test('restore pastes saved text into an empty idle box, unsubmitted, then checks it', () => {
  const p = plan('restore', { text: 'line one\nline two' }, fixture('idle-empty-normal'));
  assert.ok(p.ok, p.reason);
  assert.deepEqual(p.steps.map((s) => s.name), ['paste', 'check']);
  assert.equal(p.steps[0].keys, '\x1b[200~line one\rline two\x1b[201~');
  assert.ok(!p.steps.some((s) => s.keys?.endsWith('\r') && !s.keys.includes('\x1b[201~')));
  assert.equal(p.steps[1].keys, undefined);
  const typed = classify(fixture('idle-text-insert'));
  assert.match(p.steps[1].expect(typed), /not the saved text/);
});

test('restore refuses a box that already holds text, a dialog, and empty text', () => {
  assert.match(plan('restore', { text: 'x' }, fixture('idle-text-insert')).steps[0].expect(classify(fixture('idle-text-insert'))), /not empty/);
  assert.equal(plan('restore', { text: 'x' }, fixture('permission-bash')).ok, false);
  assert.equal(plan('restore', { text: '  ' }, fixture('idle-empty-insert')).ok, false);
  assert.equal(plan('restore', { text: 'a\x07b' }, fixture('idle-empty-insert')).ok, false);
});
