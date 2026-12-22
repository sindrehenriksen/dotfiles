import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parts, lost, marked, shape, imageDir, find, keep, drop, pieces, pasteNewlines, split, unfolded, UNFOLD } from '../lib/draft.mjs';
import { plan, classify } from '../lib/claude.mjs';

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'));
const DRAFT = 'see [Image #70] and [Image\n#71], then [Pasted text #3 +4 lines] end';

test('a draft splits into its text, images and long pastes, wrapped ones too', () => {
  assert.deepEqual(parts(DRAFT), [{ text: 'see ' }, { image: 70, shown: '[Image #70]' }, { text: ' and ' }, { image: 71, shown: '[Image #71]' }, { text: ', then ' }, { paste: true, shown: '[Pasted text #3 +4 lines]' }, { text: ' end' }]);
  assert.deepEqual(parts('the image is [fine]'), [{ text: 'the image is [fine]' }]);
  assert.deepEqual(parts(''), []);
});

test('what cannot come back is named, and marked in its place as no attachment', () => {
  assert.deepEqual(lost(DRAFT, { 70: '/a/70.png' }), ['[Image #71]', '[Pasted text #3 +4 lines]']);
  const back = marked(DRAFT, { 70: '/a/70.png' });
  assert.equal(back, 'see [Image #70] and [Image #71 lost], then [Pasted text #3 +4 lines lost] end');
  assert.deepEqual(lost(back, { 70: '/a/70.png' }), []);
});

test('images are found for this session, as plain files, and copied where only this user reads', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-surface-test-')));
  const dir = imageDir({ transcript: '/seat/projects/-w-x/u1.jsonl', sessionId: 'u1' }, 501, root);
  assert.equal(dir, path.join(root, 'claude-501', '-w-x', 'u1', 'images'));
  assert.equal(imageDir({ transcript: null, sessionId: 'u1' }), null);
  fs.mkdirSync(dir, { recursive: true });
  for (const n of ['7.png', '70.jpg', '72.png']) fs.writeFileSync(path.join(dir, n), n);
  fs.symlinkSync(path.join(dir, '7.png'), path.join(dir, '71.png'));
  const got = find(DRAFT, dir);
  assert.deepEqual(got, { 70: path.join(dir, '70.jpg') });
  assert.deepEqual(find(DRAFT, path.join(root, 'none')), {});
  const to = path.join(root, 'drafts', 'c1');
  const copies = keep(got, to);
  assert.deepEqual(copies, { 70: path.join(to, '70.jpg') });
  assert.equal(fs.statSync(to).mode & 0o777, 0o700);
  assert.equal(fs.statSync(copies[70]).mode & 0o777, 0o600);
  // Gone between the look and the copy: lost, not a throw.
  assert.deepEqual(keep({ 9: path.join(dir, '9.png') }, to), {});
  drop(to);
  assert.equal(fs.existsSync(to), false);
  fs.rmSync(root, { recursive: true });
});

test('no piece is long enough for Claude Code to fold it', () => {
  assert.deepEqual([40, 12, 11, 10, 8].map(pasteNewlines), [2, 2, 1, 0, 0]);
  const text = ['one', 'two', 'three', 'four', 'x'.repeat(1500)].join('\n');
  for (const rows of [40, 11]) {
    const got = pieces(text, {}, rows);
    assert.equal(got.map((p) => p.text).join(''), text);
    for (const p of got) assert.ok(p.text.length <= 700 && p.text.split('\n').length - 1 <= pasteNewlines(rows));
  }
  assert.deepEqual(pieces('a\nb', {}, 10), [{ text: 'a' }, { newline: true }, { text: 'b' }]);
});

test('a draft goes back piece by piece, each image by its path, and a failed one is caught', () => {
  const box = (text) => {
    const c = classify(fixture('idle-empty-insert'));
    return { ...c, box: { ...c.box, text, empty: !text } };
  };
  const p = plan('restore', { text: 'see [Image #70] end', images: { 70: '/a/70.png' } }, fixture('idle-empty-insert'));
  assert.deepEqual(p.steps.map((s) => [s.name, s.keys]), [['paste', '\x1b[200~see \x1b[201~'], ['image', '\x1b[200~/a/70.png\x1b[201~'], ['paste', '\x1b[200~ end\x1b[201~'], ['check', undefined]]);
  assert.equal(p.steps[1].expect(box('see')), true);
  // Attached, under a number of the new process's own.
  assert.equal(p.steps[2].expect(box('see [Image #1]')), true);
  assert.ok(p.steps[2].withinMs > 0);
  assert.match(p.steps[2].expect(box('see /a/70.png')), /not the saved text/);
  assert.equal(p.steps[3].expect(box('see [Image #1] end')), true);
  assert.match(p.steps[3].expect(box('see end')), /not the saved text/);
  assert.equal(shape('a [Image #7]'), shape('a[Image #1]'));
  // From NORMAL the pieces would land out of order.
  assert.equal(plan('restore', { text: 'see [Image #70]', images: { 70: '/a/70.png' } }, fixture('idle-empty-normal')).steps[0].keys, 'i');
});

test('a draft taller than its box is not read as something else', () => {
  const s = fixture('idle-text-insert');
  const y = s.lines.findLastIndex((l) => l.startsWith('❯'));
  const cut = { ...s, lines: s.lines.map((l, i) => (i === y - 1 ? `─── ↑ 15 more ${'─'.repeat(90)}` : i === y ? '  line 16' : l)) };
  assert.deepEqual([classify(cut).state, classify(cut).cut], ['other', true]);
});

const pasteOf = (t) => `\x1b[200~${t.replace(/\r?\n/g, '\r')}\x1b[201~`;
const rows = (n) => Array.from({ length: n }, (_, i) => `row ${i + 1}`).join('\n');
const bodies = (data) => [...data.matchAll(/\x1b\[200~([^\x1b]*)\x1b\[201~/g)].map((m) => m[1]);

test('a paste of four to ten lines goes in as pieces that hold the same text', () => {
  for (const t of [rows(4), rows(10), `${rows(10)}\n`, '\n\n  a\n\tb\n\n\nc  \n', 'a\r\nb\r\nc\r\nd', 'x'.repeat(UNFOLD.chars), '👩‍👩‍👧‍👦'.repeat(80), 'see [Image #1]\n[Pasted text #1 +3 lines]\nc\nd']) {
    const got = unfolded(pasteOf(t));
    const b = bodies(got);
    assert.ok(b.length > 1, t.slice(0, 20));
    assert.equal(got, b.map((x) => `\x1b[200~${x}\x1b[201~`).join(''));
    assert.equal(b.join(''), bodies(pasteOf(t))[0]);
    for (const x of b) assert.ok(x.length <= 800 && x.split('\r').length <= 3);
  }
});

test('any other input goes on as it came', () => {
  const image = '/tmp/a b/shot.png';
  for (const data of ['a', '\r', pasteOf('one'), pasteOf(rows(3)), pasteOf('x'.repeat(800)), pasteOf(rows(11)), pasteOf('x'.repeat(UNFOLD.chars + 1)), pasteOf(image), pasteOf(`${image} `.repeat(50).trim()), rows(5), `a${pasteOf(rows(5))}`, pasteOf(rows(5)) + pasteOf(rows(5)), pasteOf('a\n\x1b[31mb\nc\nd\ne')]) assert.equal(unfolded(data), data);
  // No room for a newline in any paste.
  assert.equal(unfolded(pasteOf(rows(5)), 10), pasteOf(rows(5)));
  assert.equal(bodies(unfolded(pasteOf(rows(5)), 11)).length, 4);
});

test('no piece is a file name alone, which would attach', () => {
  for (const end of ['/tmp/shot.png', '/tmp/shot.png\n', "'/tmp/a b.jpeg'"]) {
    const got = split(`a\nb\nc\n${end}`).map((p) => p.text);
    assert.equal(got.join(''), `a\nb\nc\n${end}`);
    assert.ok(!got.some((x) => /^\s*\S*\/.*\.\w+['"]?\s*$/.test(x)), JSON.stringify(got));
  }
});
