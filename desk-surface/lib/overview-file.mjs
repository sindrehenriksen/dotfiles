// The file the topics view's rows come from, read for the window
// (app/topics.js draws them). overview-page.mjs reads it through this too.
import fs from 'node:fs';
import path from 'node:path';
import { parse } from './overview.mjs';

const MAX_BYTES = 1_000_000;

// The file a setting in <dir>/settings.json names, absolute or relative to the
// state dir: { settings, file }, { settings, unset } or { settings, error }.
export function fileSetting(dir, name) {
  const settings = path.join(dir, 'settings.json');
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(settings, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') return { settings, error: `settings.json can't be read: ${e.message}` };
  }
  if (s?.[name] == null) return { settings, unset: true };
  if (typeof s[name] !== 'string' || !s[name]) return { settings, error: `"${name}" in settings.json is not the path of a file` };
  return { settings, file: path.resolve(dir, s[name]) };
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
    const at = fileSetting(dir, 'overview');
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

// Sends the topics view what the file holds, again when that changes.
export function feed({ dir, toPage }) {
  const read = reader(dir);
  let sent = null;
  function check() {
    const msg = read();
    const json = JSON.stringify(msg);
    if (json === sent) return;
    sent = json;
    toPage('topics', msg);
  }
  return {
    check,
    // A page that loads anew knows nothing.
    loaded() {
      sent = null;
      check();
    },
  };
}
