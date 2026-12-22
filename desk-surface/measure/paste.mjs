#!/usr/bin/env node
// A paste of several lines into a Claude Code prompt box, typed through the
// server as the window sends it: up to ten lines show as text, more fold,
// and either way the transcript holds what a plain paste of the same text
// gives (the same paste with typing around it in one write, which the server
// leaves alone). Also at the cursor in INSERT and NORMAL, typing right behind it,
// twice in a row, undone, in a small terminal, at a shell, and over a restart.
//
//   node measure/paste.mjs
import fs from 'node:fs';
import path from 'node:path';
import { pasteData } from '../lib/input.mjs';
import { connectServer, harness, scratchSession, sleep, typedMessages, finish } from './rig.mjs';

// Short, and nothing of this machine's in it.
const root = fs.mkdtempSync('/private/tmp/desk-surface-paste-');
const c = await connectServer(path.join(root, 'state'));
const h = harness(c);
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? ` (${JSON.stringify(detail)})` : ''}`);
};
const paste = (t) => pasteData(t, true);
const FOLDED = /\[Pasted text #\d+/;
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');
const TEXTS = {
  'ten lines': lines(10),
  'blank lines, leading spaces': 'def f():\n\n    if x:\n        return 1\n\n\n    return 2',
  tabs: 'a\tb\n\tc\n\t\td\ne\tf\ng',
  'CRLF': 'one\r\ntwo\r\nthree\r\nfour\r\nfive',
  'a trailing newline': 'one\ntwo\nthree\nfour\nfive\n',
  'leading and trailing blanks': '\n\n  one\ntwo\nthree\nfour  \n\n',
  emoji: 'a 👩‍👩‍👧‍👦 b\n🇳🇴 flag\né and ø\n👍🏽 ok\n漢字 end',
  'long lines': Array.from({ length: 3 }, (_, i) => `${i} ${'word '.repeat(60)}end`).join('\n'),
  'one line of 950': `${'abcdefghi '.repeat(94)}end`,
  'a file path among them': 'a\nb\nc\n/etc/hosts\nd\ne/f.png',
  'placeholders as text': 'see [Image #1]\nand [Pasted text #1 +3 lines]\nc\nd\ne',
  'eleven lines': lines(11),
  'over 1500 characters': Array.from({ length: 9 }, () => 'x'.repeat(180)).join('\n'),
};
const FOLDS = ['eleven lines', 'over 1500 characters'];

const image = path.join(root, 'dot.png');
fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));

const cwds = [];
const started = async (id) => {
  const s = await scratchSession(h, root, id);
  cwds.push(s.cwd);
  await h.until(id, (st) => st.state === 'idle' && !!st.vim, 30000);
  return s;
};
const boxOf = async (id) => (await h.read(id)).state.box?.text ?? null;
const idle = async (id) => h.until(id, (s) => s.state === 'idle' && s.box.empty, 60000);
async function send(id) {
  await h.keys(id, '\r');
  await sleep(1500);
  await idle(id);
}
const clear = async (id) => {
  await h.keys(id, '\x1b[B'.repeat(12));
  await h.keys(id, '\x05');
  for (let i = 0; i < 30 && (await boxOf(id)); i++) (await h.keys(id, '\x15'), await h.keys(id, '\x7f'), await sleep(150));
};

try {
  const [a, b] = await Promise.all([started('desk'), started('plain')]);
  // Each text as a paste of its own, and plain in the other.
  for (const [name, text] of Object.entries(TEXTS)) {
    await h.keys('desk', 'Say ok. <');
    await h.keys('desk', paste(text));
    await h.keys('desk', '>');
    await h.keys('plain', `Say ok. <${paste(text)}>`);
    await sleep(900);
    const shown = await boxOf('desk');
    check(`${name}: ${FOLDS.includes(name) ? 'folds' : 'shows as text'}`, FOLDED.test(shown.replace(/\[Pasted text #1 \+3 lines\]/, '')) === FOLDS.includes(name), shown);
    await Promise.all([send('desk'), send('plain')]);
    // A folded paste is sent marked as one, ended with a newline if it had none; Claude Code makes a tab four
    // spaces in any paste.
    const bare = (m) => m.replace(/\n\n<pasted_content id="\w+">\n([^]*)<\/pasted_content id="\w+">\n\n/, '$1');
    const [x, y] = [a, b].map((s) => typedMessages(s.cwd).at(-1));
    const want = `Say ok. <${text.replace(/\r\n/g, '\n').replace(/\t/g, '    ')}>`;
    check(`${name}: the transcript holds it, as a plain paste gives`, [x, y].every((m) => [want, `${want.slice(0, -1)}\n>`].includes(bare(m))) && (FOLDS.includes(name) || x === want) && x.includes('<pasted_content') === FOLDS.includes(name), { desk: x, plain: y });
  }

  const box = async (name, keys, want, { rows, id = 'desk' } = {}) => {
    await clear(id);
    if (rows) (await c.call({ op: 'resize', id, cols: 120, rows }), await sleep(800));
    for (const k of keys) typeof k === 'number' ? await sleep(k) : await h.keys(id, k);
    await sleep(900);
    if (rows) (await c.call({ op: 'resize', id, cols: 120, rows: 40 }), await sleep(1000));
    const got = await boxOf(id);
    check(name, typeof want === 'function' ? want(got) : got === want, got);
    await h.keys(id, 'i');
    await sleep(300);
    if ((await boxOf(id)) === `${got}i`) await h.keys(id, '\x7f');
  };
  const five = lines(5);
  const left = '\x1b[D';
  await box('text on both sides, typing right behind', ['abcd', left, left, 300, paste(five), 'T'], `ab${five}Tcd`);
  await box('twice in a row', [paste(five), paste(five)], five + five);
  await box('one undo takes the paste, and only it', ['ab ', 1500, paste(five), 1500, '\x1f'], (t) => t.trim() === 'ab');
  await box('NORMAL: at the cursor', ['abcd', 300, '\x1b', 900, '0l', 500, paste(five)], `a${five}bcd`);
  await box('NORMAL: right after Esc', ['abcd', 300, '\x1b', paste(five)], (t) => t.replace('abcd', '') === five || t === `abc${five}d`);
  await box('11 rows', [paste(five)], five, { rows: 11 });
  await box('10 rows: left as it came', [paste(five)], (t) => FOLDED.test(t), { rows: 10 });
  await box('an image path attaches', [paste(image), 1500], (t) => /^\[Image #\d+\]$/.test(t));
  await box('one after four lines does not', [paste(`a\nb\nc\n${image}`), 1500], `a\nb\nc\n${image}`);

  // Not at its prompt box: the bytes as they came.
  await c.call({ op: 'shell', id: 'sh', cwd: root });
  await sleep(2500);
  await h.keys('sh', 'cat -v\r');
  await sleep(700);
  await h.keys('sh', `${paste(five)}\r`);
  await sleep(700);
  const sh = (await h.read('sh')).screen.lines.join('\n');
  // Shown twice: by the terminal's echo and by cat.
  check('a shell gets it whole', sh.split('^[[200~').length === 3, sh.slice(-400));
} catch (e) {
  check('ran through', false, e.message);
}
console.log(failed ? `${failed} failed` : 'all passed', JSON.stringify(await finish(c, root, cwds)));
// Claude Code's own temp directory for each session.
for (const cwd of cwds) fs.rmSync(`/private/tmp/claude-${process.getuid()}/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}`, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
