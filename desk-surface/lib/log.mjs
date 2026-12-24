// The event log, <state dir>/events.log: one JSON line per event with its
// time and the part that wrote it (server, holder, window, hook), enough to
// tell afterwards what happened in a day. Never what was typed or what a
// prompt box held. Past `max` bytes the file moves to events.log.1, one
// generation kept, and a new one starts. A failed write is dropped: the log
// never stops what it describes.
import fs from 'node:fs';
import path from 'node:path';

export const MAX_BYTES = 4 * 1024 * 1024;

export function logger(file, src, max = MAX_BYTES) {
  return (event, fields = {}) => {
    try {
      const line = JSON.stringify({ t: new Date().toISOString(), src, event, ...fields }) + '\n';
      try {
        if (fs.statSync(file).size + line.length > max) fs.renameSync(file, `${file}.1`);
      } catch {}
      fs.appendFileSync(file, line, { mode: 0o600 });
    } catch {}
  };
}

export const logFile = (dir) => path.join(dir, 'events.log');

// The last `n` events, the rotated file's included, oldest first.
export function tail(file, n) {
  const read = (f) => {
    try {
      return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };
  return [...read(`${file}.1`), ...read(file)].slice(-n).map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return { event: 'unreadable', line: l.slice(0, 80) };
    }
  });
}

// One event as a line to read: local time, who wrote it, the event, the rest.
export function format(e) {
  const { t, src, event, ...rest } = e;
  const d = t ? new Date(t) : null;
  const time = d ? `${d.toLocaleTimeString('en-GB', { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}` : '?';
  const fields = Object.entries(rest)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? (/\s/.test(v) ? JSON.stringify(v) : v) : JSON.stringify(v)}`)
    .join(' ');
  return `${time} ${(src ?? '').padEnd(6)} ${event}${fields ? ' ' + fields : ''}`;
}

// What the page may note for the log (app/renderer.js): a scroll gesture's
// numbers, a card that shows none of its terminal's screen and why, and
// when it shows again (checkCard), and nothing it was not
// asked for: each field a number or a flag, or a short word or size where
// named, never a screen's text. Null for an event it may not note.
const NOTE_FIELDS = {
  wheel: ['events', 'ticks', 'deltaY', 'maxDeltaY', 'wheelDeltaY', 'deltaMode', 'rows', 'as', 'on', 'cell', 'dpr'],
  'card-blank': ['id', 'why', 'size', 'want', 'buffer', 'baseY', 'viewportY', 'cursorY', 'text', 'drawn', 'rowEls', 'paused', 'sync', 'hold', 'fresh', 'termH', 'viewH', 'shown'],
  'card-shown': ['id', 'why'],
  'picture-odd': ['id', 'why'],
};
const NOTE_WORDS = new Set(['as', 'on', 'id', 'why', 'size', 'want', 'buffer']);
const noteValue = (k, v) => typeof v === 'number' || typeof v === 'boolean' || (NOTE_WORDS.has(k) && typeof v === 'string' && /^[\w.-]{1,40}$/.test(v));
export function pageNote(event, fields) {
  const keys = NOTE_FIELDS[event];
  if (!keys || !fields) return null;
  return Object.fromEntries(keys.filter((k) => noteValue(k, fields[k])).map((k) => [k, fields[k]]));
}
