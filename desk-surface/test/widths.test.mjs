import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless');
const { UnicodeGraphemesAddon } = require('@xterm/addon-unicode-graphemes');

const write = (t, s) => new Promise((r) => t.write(s, r));
function term(widths = true) {
  const t = new Terminal({ cols: 40, rows: 4, allowProposedApi: true });
  if (widths) t.loadAddon(new UnicodeGraphemesAddon());
  return t;
}

// The cells Claude Code moves past for each, read off its prompt box: each
// typed after a letter, then a letter after it, which its renderer places
// by its own count.
const CLAUDE = { '⚠️': 2, '✅': 2, '👍': 2, '👍🏽': 2, '🇳🇴': 2, '👨‍👩‍👧': 2, 中: 2, '❤️': 2, '✏️': 2, '🙂': 2, '★': 1, 'é': 1, '→': 1 };

test('a terminal with the graphemes widths counts cells as Claude Code does', async () => {
  for (const [s, cells] of Object.entries(CLAUDE)) {
    const t = term();
    await write(t, s);
    assert.equal(t.buffer.active.cursorX, cells, s);
  }
});

test('text Claude Code places after an emoji by column lands whole', async () => {
  // As its renderer redraws a row: the line, then a word written again at
  // the column it counts for it.
  const line = 'a ⚠️ 👍🏽 users';
  const col = 1 + 1 + 2 + 1 + 2 + 1; // a, space, ⚠️, space, 👍🏽, space
  for (const widths of [true, false]) {
    const t = term(widths);
    await write(t, `${line}\x1b[1;${col + 1}Husers`);
    const read = t.buffer.active.getLine(0).translateToString(true);
    if (widths) assert.equal(read, line);
    else assert.notEqual(read, line, 'xterm.js on its own widths garbles it');
  }
});

test('the server and the page both take the widths', () => {
  const here = new URL('..', import.meta.url);
  assert.match(fs.readFileSync(new URL('server.mjs', here), 'utf8'), /term\.loadAddon\(new UnicodeGraphemesAddon\(\)\)/);
  assert.match(fs.readFileSync(new URL('app/renderer.js', here), 'utf8'), /term\.loadAddon\(new UnicodeGraphemesAddon\.UnicodeGraphemesAddon\(\)\)/);
  assert.match(fs.readFileSync(new URL('app/index.html', here), 'utf8'), /addon-unicode-graphemes\.js/);
});
