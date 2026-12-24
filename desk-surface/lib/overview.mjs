// The overview's rows: what its file may hold, how the rows are grouped and
// ordered, and when they are too old to trust. Pure, for the tests; the page
// loads it as a module (app/overview.js), and the window reads the file with
// it (lib/overview-file.mjs). The format is in the README, "The overview".

export const STATES = ['you', 'waiting', 'moving', 'live'];
export const GROUPINGS = [
  { by: 'product', label: 'Product' },
  { by: 'kind', label: 'Kind of work' },
  { by: 'session', label: 'Session' },
];
export const OTHER = 'Other';
// Past this the view says the file is old: a working day has several
// updates in it, and most rows still hold an hour or two later.
export const OLD_MS = 3 * 3600000;

const TEXT = ['title', 'product', 'kind', 'session', 'from', 'link', 'waitsFor', 'advice', 'ifNothing'];
const FIELDS = new Set(['state', 'due', ...TEXT]);

// A due day ("2026-12-28") lasts to its end; a due time is local unless it
// names a zone. { at, day } or null.
function due(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(T\d\d:\d\d.*)?$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = m.slice(1, 4).map(Number);
  const day = new Date(y, mo - 1, d, 23, 59, 59);
  if (day.getMonth() !== mo - 1 || day.getDate() !== d) return null;
  if (!m[4]) return { at: day.getTime(), day: true };
  const at = Date.parse(s);
  return Number.isNaN(at) ? null : { at, day: false };
}

// { written, rows, problems } or { error }. A row that cannot be understood,
// or a field that cannot be used, is a line in `problems`.
export function parse(text) {
  if (!text.trim()) return { error: 'the file is empty' };
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { error: `the file is not JSON: ${e.message}` };
  }
  if (!Array.isArray(raw?.rows)) return { error: 'the file has no list of rows ("rows")' };
  const rows = [];
  const problems = [];
  raw.rows.forEach((r, i) => {
    const title = typeof r?.title === 'string' ? r.title.trim() : '';
    const name = `row ${i + 1}${title ? ` ("${title}")` : ''}`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) return problems.push(`${name} is not a row`);
    if (!title) return problems.push(`${name} has no title`);
    if (!STATES.includes(r.state)) return problems.push(`${name} has the state ${JSON.stringify(r.state) ?? 'missing'}, not one of ${STATES.join(', ')}`);
    const row = { n: i, state: r.state };
    for (const [k, v] of Object.entries(r)) {
      if (k === 'state' || v == null || v === '') continue;
      if (!FIELDS.has(k)) problems.push(`${name}: there is no field "${k}"`);
      else if (typeof v !== 'string') problems.push(`${name}: "${k}" is not text`);
      else if (k === 'due') {
        const at = due(v.trim());
        if (at) row.due = at;
        else problems.push(`${name}: "due" is not a date or a time: "${v}"`);
      } else if (v.trim()) row[k] = v.trim();
    }
    rows.push(row);
  });
  const written = typeof raw.written === 'string' && !Number.isNaN(Date.parse(raw.written)) ? raw.written : null;
  if (raw.written != null && !written) problems.push(`"written" is not a time: ${JSON.stringify(raw.written)}`);
  return { written, rows, problems };
}

const byDue = (a, b) => (a.due?.at ?? Infinity) - (b.due?.at ?? Infinity) || a.n - b.n;
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The groups down the side, each { name, other, sessions, cells } with its
// rows by state, deadlines first. What is for the owner leads: the groups go
// by their soonest deadline for them, then those asking without one, then
// the rest, else in the file's order, "Other" last among equals.
export function arrange(rows, by) {
  const groups = new Map();
  for (const r of rows) {
    const name = r[by] ?? OTHER;
    // "Harbour" and "harbour" are one group.
    const key = name.toLowerCase();
    if (!groups.has(key)) groups.set(key, { name, other: key === OTHER.toLowerCase(), sessions: [], cells: Object.fromEntries(STATES.map((s) => [s, []])) });
    const g = groups.get(key);
    g.cells[r.state].push(r);
    if (r.session && !g.sessions.includes(r.session)) g.sessions.push(r.session);
  }
  const all = [...groups.values()];
  for (const g of all) for (const s of STATES) g.cells[s].sort(byDue);
  const rank = (g) => (g.cells.you.length ? (g.cells.you[0].due?.at ?? Number.MAX_VALUE) : Infinity);
  return all.map((g, i) => ({ g, i })).sort((a, b) => compare(rank(a.g), rank(b.g)) || a.g.other - b.g.other || a.i - b.i).map((x) => x.g);
}

// A session as the desk's cards know it, by its name: the terminal to stage,
// whether its claude runs there (null before the cards are read), and
// whether it asks the owner something.
export function runs(name, cards) {
  if (!cards.length) return { id: null, running: null, asking: false };
  const named = cards.filter((c) => c.kind === 'claude' && c.name === name);
  const up = named.find((c) => c.state !== 'gone' && c.state !== 'exited');
  const c = up ?? named[0];
  return { id: c?.id ?? null, running: !!up, asking: !!up?.needsYou };
}

// Whether a row the file calls moving has no session running to move it.
export const isStill = (r, cards) => r.state === 'moving' && !!r.session && runs(r.session, cards).running === false;

export function counts(rows, cards) {
  const n = { you: 0, waiting: 0, moving: 0, live: 0, still: 0 };
  for (const r of rows) n[isStill(r, cards) ? 'still' : r.state]++;
  return n;
}

// When the rows were true: what the file says, or when it changed where it
// says nothing (`said: 'none'`) or a time later than its own last change
// ('ahead', a minute allowed), which no clock gave.
export function freshness({ written, mtime }, now) {
  const w = written == null ? null : Date.parse(written);
  const said = w == null ? 'none' : w > mtime + 60000 ? 'ahead' : 'file';
  const at = said === 'file' ? w : mtime;
  return { at, old: now - at > OLD_MS, said };
}

const midnight = (t) => new Date(t).setHours(0, 0, 0, 0);
const daysTo = (t, now) => Math.round((midnight(t) - midnight(now)) / 86400000);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// A day as said from now: today, tomorrow, a weekday within the week, else
// with its date.
export function dayWords(t, now) {
  const n = daysTo(t, now);
  const d = new Date(t);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n > 1 && n < 7) return DAYS[d.getDay()];
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function dueWords(d, now, clock) {
  return { words: `${dayWords(d.at, now)}${d.day ? '' : ` ${clock(d.at)}`}`, over: d.at < now };
}

// Which things, and why, is in the line's tip.
export const cantUse = (count) => `${count} ${count === 1 ? 'thing' : 'things'} in the file can't be used`;

export const liveLabel = (at, now) => `live ${dayWords(at, now)}`;

export function agoWords(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
}

// The link a click opens, or null: a path, or an app's own scheme, is only
// shown.
export function href(link) {
  try {
    return ['http:', 'https:'].includes(new URL(link).protocol) ? link : null;
  } catch {
    return null;
  }
}
