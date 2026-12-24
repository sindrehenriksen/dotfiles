// The overview's rows: what its file may hold, the topics they make up, how
// those are grouped and ordered, and when they are too old to trust. Pure, for the tests; the page
// loads it as a module (app/overview.js), the window reads the file with it
// (lib/overview-file.mjs), and the phone page is written from it
// (overview-page.mjs). The format is in the README, "The overview".

// In the order they decide: a topic has the first of these any part has.
export const STATES = ['you', 'moving', 'waiting', 'live'];
export const GROUPINGS = [
  { by: 'product', label: 'By product' },
  { by: 'deadline', label: 'By deadline' },
];
const OTHER = 'Other';
// Past this the view says the file is old: a working day has several
// updates in it, and most rows still hold an hour or two later.
export const OLD_MS = 3 * 3600000;

const TEXT = ['title', 'topic', 'product', 'kind', 'session', 'from', 'link', 'waitsFor', 'advice', 'ifNothing'];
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

const dueAt = (r) => r?.due?.at ?? Infinity;
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const rank = (x) => STATES.indexOf(x.state);
const byDue = (a, b) => compare(dueAt(a), dueAt(b)) || rank(a) - rank(b) || a.n - b.n;
// Names are the same whatever their case and spacing.
const norm = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const same = (a, b) => norm(a) === norm(b);

// Numbers what is alike in the file's order, for a key that no row added
// elsewhere in the file changes.
function keyer() {
  const seen = new Map();
  return (...names) => {
    const k = JSON.stringify(names.map(norm));
    seen.set(k, (seen.get(k) ?? 0) + 1);
    return `${k}${seen.get(k)}`;
  };
}

// The topics the rows make up, in the file's order: { key, name, alone,
// product, state, still, stopped, asking, due, yours, rest, n }. `yours` are
// its parts for the owner and `rest` the others, those that stopped first,
// then by deadline. `alone`: its name is all its one part says. `still`: it
// should move, and no session runs that would. `stopped`: how many of its
// parts no session runs. `asking`: its sessions that ask the owner something
// now. A topic's `key`, and each part's, names it from one read of the file
// to the next.
export function topics(rows, cards) {
  const named = new Set(rows.filter((r) => r.topic).map((r) => norm(r.topic)));
  const made = new Map();
  for (const r of rows) {
    const name = norm(r.topic ?? r.title);
    const group = r.topic || named.has(name) ? name : r.n;
    if (!made.has(group)) made.set(group, []);
    made.get(group).push(r);
  }
  const topicKey = keyer();
  return [...made.values()].map((found) => {
    const name = found.find((r) => r.topic)?.topic ?? found[0].title;
    const key = topicKey(name);
    const partKey = keyer();
    const parts = found.map((r) => ({ ...r, key: partKey(key, r.title) }));
    const yours = parts.filter((r) => r.state === 'you').sort(byDue);
    // What is live has met its deadline, or no longer has one.
    const open = parts.filter((r) => r.state !== 'you').sort((a, b) => (a.state === 'live') - (b.state === 'live') || compare(dueAt(a), dueAt(b)) || byDue(a, b));
    const rest = [...open].sort((a, b) => isStill(b, cards) - isStill(a, cards));
    const state = STATES.find((s) => parts.some((r) => r.state === s));
    const moving = parts.filter((r) => r.state === 'moving');
    return {
      key,
      name,
      alone: parts.length === 1 && same(parts[0].title, name),
      product: (parts.find((r) => r.state === 'you' && r.product) ?? parts.find((r) => r.product))?.product,
      state,
      still: state === 'moving' && moving.every((r) => isStill(r, cards)),
      stopped: parts.filter((r) => isStill(r, cards)).length,
      asking: [...new Set(parts.map((r) => r.session))].filter((s) => s && runs(s, cards).asking),
      due: state === 'live' ? undefined : (yours[0] ?? open[0]).due,
      yours,
      rest,
      n: parts[0].n,
    };
  });
}

// The groups, each { name, topics }: one per product, or for 'deadline' one
// of them all, without a name. In both, topics for the owner lead, by their
// soonest deadline, then the rest by theirs, then by state. Products go by
// their first topic for the owner, else in the file's order, "Other" last
// among equals.
export function arrange(all, by) {
  const order = (a, b) => (b.state === 'you') - (a.state === 'you') || byDue(a, b);
  const sorted = [...all].sort(order);
  if (by === 'deadline') return [{ name: null, topics: sorted }];
  const groups = new Map();
  for (const t of all) {
    const name = t.product ?? OTHER;
    // "Harbour" and "harbour" are one group.
    if (!groups.has(norm(name))) groups.set(norm(name), { name, topics: [] });
  }
  for (const t of sorted) groups.get(norm(t.product ?? OTHER)).topics.push(t);
  const asks = (g) => (g.topics[0].state === 'you' ? sorted.indexOf(g.topics[0]) : Infinity);
  return [...groups.values()].sort((a, b) => compare(asks(a), asks(b)) || same(a.name, OTHER) - same(b.name, OTHER));
}

// Where a part lives, { kind, name }: what its `from` says, else its link's
// host, else its session; null for none.
const PLACES = [
  { kind: 'slack', name: 'Slack', said: /\bslack\b/i, host: /(^|\.)slack\.com$/ },
  { kind: 'mail', name: 'Mail', said: /\b(g|e-?)?mail\b/i, host: /^(mail\.google\.com|outlook\.(office|live)\.com)$/ },
  { kind: 'github', name: 'GitHub', said: /\bgithub\b/i, host: /(^|\.)github\.com$/ },
  { kind: 'jira', name: 'Jira', said: /\bjira\b/i, host: /^jira\.|\.atlassian\.net$/ },
];
export function source(r) {
  const place = (p) => p && { kind: p.kind, name: p.name };
  if (r.from) return place(PLACES.find((p) => p.said.test(r.from))) ?? { kind: 'other', name: r.from };
  if (href(r.link)) {
    const { hostname, pathname } = new URL(r.link);
    // Confluence shares Jira's host.
    return (!pathname.startsWith('/wiki') && place(PLACES.find((p) => p.host.test(hostname)))) || { kind: 'link', name: hostname };
  }
  return r.session ? { kind: 'session', name: r.session } : null;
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

// Topics by state, a wholly stopped one in none of them; `stopped` counts
// parts, wherever they are.
export function counts(all) {
  const n = { you: 0, moving: 0, waiting: 0, live: 0, stopped: 0 };
  for (const t of all) {
    if (!t.still) n[t.state]++;
    n.stopped += t.stopped;
  }
  return n;
}

export const stoppedWords = (count) => `${count} ${count === 1 ? 'part' : 'parts'} stopped`;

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

export function dateWords(t) {
  const d = new Date(t);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

// A day as said from now: today, tomorrow, a weekday within the week, else
// with its date.
export function dayWords(t, now) {
  const n = daysTo(t, now);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n > 1 && n < 7) return DAYS[new Date(t).getDay()];
  return dateWords(t);
}

// `day` says the day: `dateWords` where the words are read later than `now`.
export function dueWords(d, now, clock, day = dayWords) {
  return { words: `${day(d.at, now)}${d.day ? '' : ` ${clock(d.at)}`}`, over: d.at < now };
}

// A part's deadline, { words, over }, or null: what is live has met it.
export function deadlineWords(r, now, clock, day) {
  if (!r.due || r.state === 'live') return null;
  const { words, over } = dueWords(r.due, now, clock, day);
  return { words: `${over ? 'was due' : 'by'} ${words}`, over };
}

// Advice is named as advice after a question, where a bare "Yes" would read
// as the owner's own answer, and on any part that is not for the owner.
export const adviceWords = (r) => (r.state !== 'you' || r.title.endsWith('?') ? `Advice: ${r.advice}` : r.advice);
export const ifNothingWords = (r) => `If you do nothing: ${r.ifNothing}`;
export function waitsWords(r) {
  if (r.state === 'waiting') return `waits for ${r.waitsFor ?? 'something not named'}`;
  return r.waitsFor ? `Waits for ${r.waitsFor}` : '';
}

// Which things, and why, is in the line's tip.
export const cantUse = (count) => `${count} ${count === 1 ? 'thing' : 'things'} in the file can't be used`;

export const liveLabel = (at, now, day = dayWords) => `went live ${day(at, now)}`;

// The topics counted by state for the top line, each { state, n, words }.
// `at` is when the rows were true.
export function tally(all, rows, at, now, day) {
  const c = counts(all);
  const list = [
    { state: 'you', n: c.you, words: 'for you' },
    { state: 'moving', n: c.moving, words: 'moving' },
    { state: 'waiting', n: c.waiting, words: 'waiting for something else' },
  ];
  // Most of what is live is part of a topic with more to do: "0 live" would
  // say that nothing is.
  if (rows.some((r) => r.state === 'live')) list.push({ state: 'live', n: c.live || null, words: liveLabel(at, now, day) });
  return list;
}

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
