import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rowHtml, palette } from '../lib/cells.mjs';
import { FALLBACK } from '../lib/ghostty.mjs';

const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless');
const { UnicodeGraphemesAddon } = require('@xterm/addon-unicode-graphemes');
const theme = FALLBACK.theme;

async function row(s, opts = {}) {
  const t = new Terminal({ cols: 30, rows: 3, allowProposedApi: true });
  t.loadAddon(new UnicodeGraphemesAddon());
  await new Promise((r) => t.write(s, r));
  return rowHtml(t.buffer.active.getLine(0), { theme, cols: t.cols, ...opts });
}

test('the 256 colours: the theme sixteen, the cube, the greys', () => {
  const p = palette(theme);
  assert.equal(p.length, 256);
  assert.equal(p[1], theme.red);
  assert.equal(p[16], '#000000');
  assert.equal(p[196], '#ff0000');
  assert.equal(p[232], '#080808');
  assert.equal(p[255], '#eeeeee');
});

test('a background band keeps its colour to the row end, as Claude Code draws a message of yours', async () => {
  const html = await row('\x1b[48;2;55;55;55m> my message\x1b[K\x1b[0m');
  assert.match(html, /^<span style="background:#373737">&gt; my message {18}<\/span>$/);
});

test('dim, inverse, bold and palette colours come through', async () => {
  assert.equal(await row('\x1b[2mquiet\x1b[0m'), '<span style="opacity:0.5">quiet</span>');
  assert.equal(await row('\x1b[7msel\x1b[0m'), `<span style="color:${theme.background};background:${theme.foreground}">sel</span>`);
  // Bold in one of the first eight is drawn bright, as xterm.js draws it.
  assert.equal(await row('\x1b[1;31mred\x1b[0m'), `<span style="color:${theme.brightRed};font-weight:bold">red</span>`);
  assert.equal(await row('\x1b[38;5;196mx\x1b[0m plain'), '<span style="color:#ff0000">x</span> plain');
});

test('trailing blanks go, the cursor cell stays and is marked', async () => {
  assert.equal(await row('ab   '), 'ab');
  assert.equal(await row('ab', { cursor: 3 }), 'ab <span class="cur"> </span>');
});

test('a wide character takes two cells; text after it stays in its column', async () => {
  assert.equal(await row('a⚠️b'), 'a<span class="w2">⚠️</span>b');
});

test('URLs become links when asked', async () => {
  const html = await row('see https://example.com/x.', { links: true });
  assert.equal(html, 'see <a class="link" data-href="https://example.com/x">https://example.com/x</a>.');
  assert.equal(await row('see https://example.com'), 'see https://example.com');
});

test('markup in the text is escaped', async () => {
  assert.equal(await row('<b>&"'), '&lt;b&gt;&amp;&quot;');
});
