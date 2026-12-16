// A terminal row as HTML, with the colours and attributes the stage draws
// it with: a card's live view of its terminal (app/renderer.js, liveHtml).
// Pure, for the tests; the page loads it as a module, and lib/update.mjs
// counts it as the page's code.
//
// The row is xterm.js's buffer line (IBufferLine): each cell's characters,
// width, colours (default, one of the 256, or RGB) and attributes. Colours
// come from the theme the stage uses (lib/ghostty.mjs), the 256 beyond the
// theme's 16 as xterm.js makes them. Bold text in one of the first eight
// colours is drawn in its bright one, and dim at half strength, as xterm.js
// draws them; inverse swaps foreground and background, the defaults
// included. A cell two wide takes two cells' width, so what follows it
// stays in its column.

const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];

const hex = (n) => n.toString(16).padStart(2, '0');
const rgb = (r, g, b) => `#${hex(r)}${hex(g)}${hex(b)}`;

// The 256 colours for a theme: its 16, then the 6x6x6 cube and the 24 greys.
export function palette(theme = {}) {
  const out = NAMES.map((n) => theme[n] ?? '#000000');
  const level = [0, 95, 135, 175, 215, 255];
  for (let i = 0; i < 216; i++) out.push(rgb(level[Math.floor(i / 36)], level[Math.floor(i / 6) % 6], level[i % 6]));
  for (let i = 0; i < 24; i++) out.push(rgb(8 + i * 10, 8 + i * 10, 8 + i * 10));
  return out;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// A cell's colour as CSS, or null for the default.
function colour(cell, which, colours) {
  const fg = which === 'fg';
  if (fg ? cell.isFgDefault() : cell.isBgDefault()) return null;
  const n = fg ? cell.getFgColor() : cell.getBgColor();
  if (fg ? cell.isFgRGB() : cell.isBgRGB()) return rgb((n >> 16) & 255, (n >> 8) & 255, n & 255);
  return colours[n] ?? null;
}

// The CSS a cell is drawn with, '' for the defaults.
function styleOf(cell, theme, colours) {
  let fg = colour(cell, 'fg', colours);
  let bg = colour(cell, 'bg', colours);
  if (cell.isBold() && cell.isFgPalette() && cell.getFgColor() < 8) fg = colours[cell.getFgColor() + 8];
  if (cell.isInverse()) [fg, bg] = [bg ?? theme.background ?? '#000000', fg ?? theme.foreground ?? '#ffffff'];
  const css = [];
  if (fg) css.push(`color:${fg}`);
  if (bg) css.push(`background:${bg}`);
  if (cell.isBold()) css.push('font-weight:bold');
  if (cell.isItalic()) css.push('font-style:italic');
  if (cell.isDim()) css.push('opacity:0.5');
  const lines = [cell.isUnderline() && 'underline', cell.isStrikethrough() && 'line-through', cell.isOverline() && 'overline'].filter(Boolean);
  if (lines.length) css.push(`text-decoration:${lines.join(' ')}`);
  if (cell.isInvisible()) css.push('visibility:hidden');
  return css.join(';');
}

// Blank, in the default colours and with no attribute that shows on a
// space: what a row's end is trimmed of, as translateToString(true) trims.
const blank = (cell) => (cell.getChars() === '' || cell.getChars() === ' ') && cell.isBgDefault() && !cell.isInverse() && !cell.isUnderline() && !cell.isStrikethrough();

// URLs in a row's text, as links a click opens.
export const URLS = /https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]]/g;

// The row as HTML. `cursor`: the column drawn as the cursor (class "cur"),
// or null. `links`: URLs in it become <a class="link" data-href>.
export function rowHtml(line, { theme = {}, colours = palette(theme), cursor = null, links = false, cols = line?.length ?? 0 } = {}) {
  if (!line) return '';
  // The cells that start a character, with the offset of each in the
  // row's text, for links.
  const cells = [];
  let text = '';
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) continue;
    const chars = cell.getChars() || ' ';
    cells.push({ x, width, chars, at: text.length, cell });
    text += chars;
  }
  let end = cells.length;
  while (end > 0 && blank(cells[end - 1].cell) && cells[end - 1].x !== cursor) end--;
  const hrefAt = new Array(text.length).fill(null);
  if (links) for (const m of text.matchAll(URLS)) for (let i = m.index; i < m.index + m[0].length; i++) hrefAt[i] = m[0];

  let out = '';
  let run = null;
  const flush = () => {
    if (!run) return;
    const body = run.cls || run.style ? `<span${run.cls ? ` class="${run.cls}"` : ''}${run.style ? ` style="${run.style}"` : ''}>${run.html}</span>` : run.html;
    out += run.href ? `<a class="link" data-href="${esc(run.href)}">${body}</a>` : body;
    run = null;
  };
  for (let i = 0; i < end; i++) {
    const c = cells[i];
    const style = styleOf(c.cell, theme, colours);
    const cls = c.x === cursor ? 'cur' : '';
    const href = hrefAt[c.at];
    const html = c.width > 1 ? `<span class="w2">${esc(c.chars)}</span>` : esc(c.chars);
    if (run && run.style === style && run.cls === cls && run.href === href && !cls) run.html += html;
    else {
      flush();
      run = { style, cls, href, html };
    }
  }
  flush();
  return out;
}
