import test from 'node:test';
import assert from 'node:assert/strict';
import { logicalLines, matches } from '../lib/search.mjs';
import { reader, placements, withoutCells, PLACEHOLDER } from '../lib/images.mjs';

const N = ['\u0305', '\u030d', '\u030e', '\u0310'];
const cell = (row, col) => PLACEHOLDER + N[row] + N[col];
// The start of a PNG of the given size: what of one is read.
const png = (width = 435, height = 272, more = 0) => {
  const b = Buffer.alloc(24 + more);
  b.write('\x89PNG\r\n\x1a\n\0\0\0\rIHDR', 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b.toString('base64');
};
const PNG = png();
const url = (data) => `data:image/png;base64,${data}`;
const SENT = `\x1b_Ga=T,U=1,q=2,f=100,i=7,c=3,r=2,p=1,m=1;${PNG.slice(0, 8)}\x1b\\\x1b_Gm=1,q=2;${PNG.slice(8, 20)}\x1b\\\x1b_Gm=0,q=2;${PNG.slice(20)}\x1b\\`;
const send = (id, data = PNG, keys = 'c=3,r=2') => `\x1b_Ga=T,U=1,q=2,f=100,i=${id},${keys};${data}\x1b\\`;
const read = (text, opts) => {
  const r = reader(opts);
  r.feed(text);
  return r;
};

test('a picture sent in pieces is read however the output is cut', () => {
  const text = `before${SENT}\x1b_Ga=p,U=1,q=2,i=7,c=3,r=2,p=1\x1b\\after`;
  for (let i = 1; i < text.length; i++) {
    const r = read(text.slice(0, i));
    r.feed(text.slice(i));
    assert.deepEqual([...r.pictures], [[7, { url: url(PNG), cols: 3, rows: 2 }]], `cut at ${i}`);
    assert.deepEqual(r.odd, {});
  }
});

test('a deleted picture goes; what a trimmed ring cut into is no news, what is not understood is', () => {
  const r = read(SENT + '\x1b_Ga=d,d=I,i=7,q=2\x1b\\');
  assert.equal(r.pictures.size, 0);
  r.feed('AAAA\x1b\\\x1b_Gm=1,q=2;AAAA\x1b\\\x1b_Gm=0,q=2;AAAA\x1b\\');
  assert.deepEqual(r.odd, {});
  r.feed('\x1b_Ga=T,U=1,t=f,f=100,i=8;L3RtcA==\x1b\\\x1b_Ga=one\x1b\\\x1b_Ga=two\x1b\\');
  assert.deepEqual(r.odd, { format: 1, action: 2 });
});

test('past the cap the oldest go, by size and by count, and a picture sent again counts as new', () => {
  const big = png(435, 272, 270);
  const r = read(send(1, big) + send(2, big) + send(1, big), { max: 1000 });
  assert.deepEqual([...r.pictures.keys()], [2, 1]);
  r.feed(send(3, big));
  assert.deepEqual([...r.pictures.keys()], [1, 3]);
  // Room a deleted one gave back is used.
  r.feed('\x1b_Ga=d,d=I,i=1\x1b\\' + send(4, big));
  assert.deepEqual([...r.pictures.keys()], [3, 4]);
  const many = read(Array.from({ length: 100 }, (_, i) => send(i)).join(''));
  assert.deepEqual([many.pictures.size, [...many.pictures.keys()][0], many.sent()], [64, 36, 100]);
});

test('a picture too large, in bytes, pixels or cells, or no PNG, is not kept', () => {
  const over = read(`\x1b_Ga=T,U=1,f=100,i=4,c=3,r=2,m=1;${png(435, 272, 600)}\x1b\\\x1b_Gm=0;${'A'.repeat(600)}\x1b\\`, { max: 1000 });
  assert.deepEqual([over.pictures.size, over.odd], [0, { size: 1 }]);
  for (const text of [send(1, png(60000, 60000)), send(1, png(0, 10)), send(1, PNG, 'c=100000,r=2'), send(1, PNG, 'r=2'), send(1, 'AAAA'), send(1, '!!')]) {
    const r = read(text);
    assert.deepEqual([r.pictures.size, r.odd], [0, { size: 1 }], text.slice(0, 60));
  }
});

test('a picture cut off ends where xterm.js ends it, and what follows is read', () => {
  const cut = `\x1b_Ga=T,U=1,q=2,f=100,i=1,c=3,r=2,m=1;${PNG.slice(0, 8)}\x1b\\\x1b_Gm=1;${PNG.slice(8, 12)}`;
  for (const end of ['\x1b[2J', '\x18', '\x1a', '\x84', '\x1b']) {
    const r = read(`${cut}${end}${send(2)}`);
    assert.deepEqual([...r.pictures.keys()], [2], JSON.stringify(end));
  }
  // Nothing of it is taken for the start of a later one.
  assert.equal(read(`${cut}\x1b[2J\x1b_Gm=0;${PNG.slice(12)}\x1b\\`).pictures.size, 0);
  // Never ended, it is not held for good.
  const r = read(cut + 'A'.repeat(200000));
  r.feed(send(2));
  assert.deepEqual([...r.pictures.keys()], [2]);
});

test('pictures known from before are there as the output after them is read', () => {
  const r = reader();
  r.add([...read(send(1) + send(2)).pictures]);
  r.feed(send(2, png(100, 100)) + '\x1b_Ga=d,d=I,i=1\x1b\\');
  assert.deepEqual([...r.pictures], [[2, { url: url(png(100, 100)), cols: 3, rows: 2 }]]);
});

const place = (rows) => placements(6, rows.length, () => true, (x, y) => ({ chars: rows[y][x] ?? '', color: 7 }));

test('cells become one rectangle, or the parts still shown', () => {
  const row = (r) => ['', cell(r, 0), cell(r, 1), cell(r, 2)];
  assert.deepEqual(place([[], row(0), row(1), row(2)]), [{ id: 7, x: 1, y: 1, w: 3, h: 3, col: 0, row: 0 }]);
  assert.deepEqual(place([row(2), []]), [{ id: 7, x: 1, y: 0, w: 3, h: 1, col: 0, row: 2 }]);
  assert.deepEqual(place([row(0), ['', cell(1, 0), 'x', cell(1, 2)]]).map((p) => [p.x, p.y, p.w, p.h, p.col, p.row]), [[1, 0, 3, 1, 0, 0], [1, 1, 1, 1, 0, 1], [3, 1, 1, 1, 2, 1]]);
});

test('text read off the screen has blanks for the cells', () => {
  assert.equal(withoutCells(`│${cell(0, 0)}${cell(0, 1)}│`), '│  │');
  const [hit] = matches(logicalLines([{ text: withoutCells(`│${cell(0, 0)}${cell(0, 1)}│ ferry`), wrapped: false }]), 'ferry');
  assert.equal(hit.at, 5);
  assert.equal(withoutCells('é 👩‍👩‍👧 plain'), 'é 👩‍👩‍👧 plain');
});
