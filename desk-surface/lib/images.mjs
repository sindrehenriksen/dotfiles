// The small previews of pasted pictures Claude Code draws in Ghostty, which
// it sends with the kitty graphics protocol and unicode placeholders: the
// picture once, as an escape sequence naming an id, then ordinary cells of
// U+10EEEE where it goes, the id in their colour and each cell's row and
// column in the picture as diacritics after it. xterm.js skips the sequence
// and keeps the cells, so a terminal here knows where a picture goes and
// not what it is; the page takes that from the output itself (reader) and
// draws it over the cells (app/renderer.js, drawImages).

// What makes Claude Code draw them in a terminal it does not know. Neither
// is documented; without them it writes `[Image #N]` alone.
export const IMAGES_ENV = { CLAUDE_CODE_FORCE_TERMINAL_IMAGES: '1', CLAUDE_CODE_IMAGE_THUMBNAILS: '1' };

export const PLACEHOLDER = '\u{10EEEE}';
// Text read off a screen, without the cells a picture is drawn over: a
// blank for each, so columns stay.
const CELLS = /\u{10EEEE}\p{M}*/gu;
export const withoutCells = (text) => (text.includes(PLACEHOLDER) ? text.replace(CELLS, ' ') : text);

// The diacritics that number rows and columns, in kitty's order
// (rowcolumn-diacritics.txt), the first 73 of 297. A column past them is
// the one after its left neighbour's.
const span = (from, to = from) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const NUMBERS = new Map(
  [0x305, 0x30d, 0x30e, 0x310, 0x312, 0x33d, 0x33e, 0x33f, 0x346, 0x34a, 0x34b, 0x34c, 0x350, 0x351, 0x352, 0x357, 0x35b, ...span(0x363, 0x36f), ...span(0x483, 0x487), ...span(0x592, 0x595), ...span(0x597, 0x599), ...span(0x59c, 0x5a1), 0x5a8, 0x5a9, 0x5ab, 0x5ac, 0x5af, 0x5c4, ...span(0x610, 0x617), ...span(0x657, 0x65b), 0x65d, 0x65e, 0x6d6, 0x6d7, 0x6d8, 0x6d9].map((c, i) => [c, i]),
);

// Reads the graphics commands out of a terminal's output, chunk by chunk
// (a command can span several), and keeps the pictures the program has
// sent and not deleted: id -> { url, cols, rows }. `odd` counts what it
// could not use, by a few fixed kinds, so a change in what Claude Code sends
// is said rather than only drawn wrong. Any program can write to a terminal,
// so everything kept or counted is bounded.
const START = '\x1b_G';
// What ends the sequence for xterm.js: ESC (with a backslash it is whole,
// with anything else cut off), CAN, SUB and the C1 controls, ST among them.
const END = /[\x18\x1a\x1b\x80-\x9f]/g;
// The protocol sends pictures in pieces of at most 4096 characters.
const MAX_PIECE = 64 * 1024;
const MAX_COUNT = 64;
// Claude Code's previews are some 500 pixels wide; a PNG of a few bytes can
// declare a bitmap of gigabytes.
const MAX_SIDE = 2048;
const MAX_CELLS = 500;
function fits(data, cols, rows) {
  if (![cols, rows].every((n) => n >= 1 && n <= MAX_CELLS)) return false;
  let head;
  try {
    head = atob(data.slice(0, 32));
  } catch {
    return false;
  }
  if (!head.startsWith('\x89PNG\r\n\x1a\n') || head.slice(12, 16) !== 'IHDR') return false;
  const side = (at) => [0, 1, 2, 3].reduce((n, i) => n * 256 + head.charCodeAt(at + i), 0);
  return [side(16), side(20)].every((n) => n >= 1 && n <= MAX_SIDE);
}
// What is kept of one terminal's pictures, in characters of base64: the
// oldest go past it. About eight of the largest seen (265 KB, a noisy
// photo; a plain screenshot is a tenth of that), more than a screen shows.
// The program deletes its own as they leave its view, so the cap is for one
// that ended without doing so. A picture larger than all of it is not kept.
export const MAX_KEPT = 2 * 1024 * 1024;
export function reader({ max = MAX_KEPT } = {}) {
  const pictures = new Map();
  let kept = 0;
  let sent = 0;
  const odd = {};
  let pending = '';
  let sending = null;
  const note = (k) => (odd[k] = (odd[k] ?? 0) + 1);
  function command(body) {
    const cut = body.indexOf(';');
    const keys = Object.fromEntries((cut < 0 ? body : body.slice(0, cut)).split(',').map((kv) => kv.split('=')));
    const payload = cut < 0 ? '' : body.slice(cut + 1);
    const more = keys.m === '1';
    // A later piece of a picture carries no action, only `m`. With no start
    // before it, it is the rest of one a trimmed ring cut into.
    if (!keys.a) {
      if (!sending) return;
      sending.data.push(payload);
      sending.size += payload.length;
      if (sending.size > max) (sending.data = []), (sending.over = true);
      if (!more) finish();
      return;
    }
    sending = null;
    const id = Number(keys.i);
    if (keys.a === 'T' || keys.a === 't') {
      if (keys.f !== '100' || (keys.t && keys.t !== 'd')) return note('format');
      if (!keys.U) note('no-placeholders');
      sending = { id, cols: Number(keys.c), rows: Number(keys.r), data: [payload], size: payload.length };
      if (!more) finish();
    } else if (keys.a === 'p') {
      const p = pictures.get(id);
      const [c, r] = [Number(keys.c) || p?.cols, Number(keys.r) || p?.rows];
      if (p && c <= MAX_CELLS && r <= MAX_CELLS) Object.assign(p, { cols: c, rows: r });
    } else if (keys.a === 'd') {
      if (keys.d === 'I') drop(id);
      else if (keys.d === 'A') clear();
    } else if (keys.a !== 'q') note('action');
  }
  function finish() {
    const { id, cols, rows, data, over } = sending;
    sending = null;
    sent++;
    const png = data.join('');
    if (over || !fits(png, cols, rows)) return note('size');
    keep(id, { url: `data:image/png;base64,${png}`, cols, rows });
  }
  function keep(id, picture) {
    // Sent again, it is the newest.
    drop(id);
    pictures.set(id, picture);
    kept += picture.url.length;
    for (const old of pictures.keys()) {
      if ((kept <= max && pictures.size <= MAX_COUNT) || old === id) break;
      drop(old);
    }
  }
  function drop(id) {
    kept -= pictures.get(id)?.url.length ?? 0;
    pictures.delete(id);
  }
  function clear() {
    pictures.clear();
    kept = 0;
  }
  return {
    pictures,
    odd,
    // How many it has been sent, kept or not.
    sent: () => sent,
    // Pictures known from elsewhere ([id, picture]), before the output that
    // follows them is read.
    add(list) {
      for (const [id, p] of list) keep(id, p);
    },
    reset() {
      clear();
      pending = '';
      sending = null;
    },
    feed(data) {
      if (!pending && !data.includes('\x1b_') && !data.endsWith('\x1b')) return;
      const text = pending + data;
      pending = '';
      let at = 0;
      for (;;) {
        const from = text.indexOf(START, at);
        if (from < 0) break;
        END.lastIndex = from + 3;
        const to = END.exec(text)?.index ?? -1;
        if (to < 0 || (text[to] === '\x1b' && to === text.length - 1)) {
          if (text.length - from <= MAX_PIECE) pending = text.slice(from);
          else sending = null;
          return;
        }
        // Cut off, by a program killed while it sent one say: the rest of
        // that picture never comes.
        if (text[to] === '\x9c' || text.startsWith('\x1b\\', to)) command(text.slice(from + 3, to));
        else sending = null;
        at = to;
      }
      const tail = /\x1b_?$/.exec(text);
      if (tail && tail.index >= at) pending = tail[0];
    },
  };
}

// Where pictures go on the rows shown: rectangles of cells { id, x, y, w,
// h, col, row }, `col` and `row` the first cell's place in the picture.
// One is a whole picture, or the part of it that is on screen and not
// written over. `cellAt(x, y)` gives { chars, color } (color: the
// foreground's number, which is the id's low three bytes; a third
// diacritic is its high one).
export function placements(cols, rows, hasCells, cellAt) {
  const done = [];
  let open = [];
  for (let y = 0; y < rows; y++) {
    const runs = [];
    if (hasCells(y)) {
      let run = null;
      for (let x = 0; x < cols; x++) {
        const cell = cellAt(x, y);
        if (!cell?.chars.startsWith(PLACEHOLDER)) {
          run = null;
          continue;
        }
        const [, r, c, high] = [...cell.chars].map((ch) => NUMBERS.get(ch.codePointAt(0)));
        const id = cell.color + (high ?? 0) * 0x1000000;
        const col = c ?? (run ? run.col + run.w : 0);
        const row = r ?? run?.row ?? 0;
        if (run && run.id === id && run.row === row && col === run.col + run.w) run.w++;
        else runs.push((run = { id, x, y, w: 1, h: 1, col, row }));
      }
    }
    const still = [];
    for (const run of runs) {
      const above = open.find((o) => o.id === run.id && o.x === run.x && o.w === run.w && o.col === run.col && o.row + o.h === run.row);
      if (above) above.h++;
      else done.push(run);
      still.push(above ?? run);
    }
    open = still;
  }
  return done;
}
