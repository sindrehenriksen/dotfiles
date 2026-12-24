// The window's part of the overview (app/overview.js draws it): the file its
// rows come from, whether the view is up, and which keys it lets through
// while it is. overview-page.mjs reads the file through it too.
import fs from 'node:fs';
import path from 'node:path';
import { parse, GROUPINGS } from './overview.mjs';

const EVERY_MS = 1000;
const MAX_BYTES = 1_000_000;

// `overview` in <dir>/settings.json: the file, absolute or relative to the
// state dir.
function where(dir) {
  const settings = path.join(dir, 'settings.json');
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(settings, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') return { settings, error: `settings.json can't be read: ${e.message}` };
  }
  if (s?.overview == null) return { settings, unset: true };
  if (typeof s.overview !== 'string' || !s.overview) return { settings, error: '"overview" in settings.json is not the path of a file' };
  return { settings, file: path.resolve(dir, s.overview) };
}

// The rows of `file`, with its own time (`mtime`); `st` when it has been
// looked at already. Throws with why not.
export function load(file, st = fs.statSync(file)) {
  // Reading a named pipe would hold the window until something writes it.
  if (!st.isFile()) throw new Error('that is not a regular file');
  if (st.size > MAX_BYTES) throw new Error('the file is over a megabyte');
  const { error, ...data } = parse(fs.readFileSync(file, 'utf8'));
  if (error) throw new Error(error);
  return { ...data, mtime: st.mtimeMs };
}

// Reads the file when it has changed: { settings, file, unset, error, data },
// `data` the rows with the file's own time (`mtime`), kept from the last
// good read under an `error`. A read that fails after a good one is said only
// when the next fails too: the first can have come in the middle of a write.
export function reader(dir) {
  let last = null;
  let failed = 0;
  return () => {
    const at = where(dir);
    if (!at.file) return at;
    if (last?.file !== at.file) (last = null), (failed = 0);
    try {
      const st = fs.statSync(at.file);
      const key = `${st.mtimeMs} ${st.size} ${st.ino}`;
      if (last?.key !== key) last = { file: at.file, key, data: load(at.file, st) };
      failed = 0;
      return { ...at, data: last.data };
    } catch (e) {
      failed++;
      if (last && failed < 2) return { ...at, data: last.data };
      return { ...at, error: e.code === 'ENOENT' ? 'there is no file there' : e.message, data: last?.data };
    }
  };
}

// Whether the window keeps a key that is none of its own from the page while
// the view is up. What moves in the view goes through once the page has put
// the focus there (`shown`), and Cmd + a letter (copy, quit) always.
const MOVES = new Set(['Tab', 'Enter', 'Space', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);
export function takes(input, shown) {
  if (input.meta) return false;
  return !(shown && MOVES.has(input.code) && !input.control && !input.alt);
}

// The keys that close the view or press what has the focus in it: held down
// past that, their repeats would go on into what is behind, a session asking
// a question among others.
const ONCE = new Set(['Escape', 'Enter', 'Space']);

// `keep`: whether the grouping chosen is saved, in overview-view.json.
// `closed` is called once the view has gone.
export function overview({ dir, toPage, log, closed, keep = true }) {
  const saved = path.join(dir, 'overview-view.json');
  const read = reader(dir);
  let up = false;
  let shown = false;
  let timer = null;
  let sent = null;
  // The keys of ONCE pressed in the view and not yet let go.
  const held = new Set();
  let by = GROUPINGS[0].by;
  try {
    const x = JSON.parse(fs.readFileSync(saved, 'utf8')).by;
    if (GROUPINGS.some((g) => g.by === x)) by = x;
  } catch {}

  // `offered`: whether the footer has its button, a file being set.
  function send() {
    const msg = { up, by, offered: !where(dir).unset, ...(up ? { source: read() } : {}) };
    const json = JSON.stringify(msg);
    if (json === sent) return;
    sent = json;
    toPage('overview', msg);
  }
  function open() {
    if (up) return;
    up = true;
    shown = false;
    timer = setInterval(send, EVERY_MS);
    send();
    log('overview', { up });
  }
  function close() {
    if (!up) return;
    up = shown = false;
    clearInterval(timer);
    send();
    log('overview', { up });
    closed();
  }
  return {
    get up() {
      return up;
    },
    get shown() {
      return shown;
    },
    close,
    // The setting may have changed while the view was down.
    check: send,
    toggle: () => (up ? close() : open()),
    // A page that loads anew knows nothing.
    loaded() {
      sent = null;
      shown = false;
      send();
    },
    // A key none of the window's: true when it stops here.
    key(input) {
      const down = input.type === 'keyDown';
      const repeat = down && !!input.isAutoRepeat;
      // Space presses on its release, which a repeat stopped here would take
      // with it (Chromium), and until then its repeats press nothing.
      if (repeat && up && input.code === 'Space') {
        held.add(input.code);
        return takes(input, shown);
      }
      if (held.has(input.code)) {
        if (repeat) return true;
        held.delete(input.code);
      }
      if (!up) return false;
      if (down && ONCE.has(input.code)) {
        if (repeat) return true;
        held.add(input.code);
      }
      if (down && input.code === 'Escape') {
        close();
        return true;
      }
      return takes(input, shown);
    },
    group(next) {
      if (!GROUPINGS.some((g) => g.by === next)) return;
      by = next;
      if (keep) fs.writeFileSync(saved, JSON.stringify({ by }), { mode: 0o600 });
      send();
    },
    focused() {
      shown = up;
    },
  };
}
