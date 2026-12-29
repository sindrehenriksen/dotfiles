// The cloud sessions, each with a terminal of its own (cloud-view.mjs): the
// setting, what a read of one says, what is kept of it, when the next read is
// due, and what may be claimed of it. Pure, for the tests; the page loads it
// as a module (app/renderer.js). The reads themselves are lib/cloud-read.mjs's.
import { bare, seen } from './topics.mjs';

export const EVERY_MS = 3 * 60000;
// While its tab is large and the window in front.
export const SHOWN_EVERY_MS = 30000;
// After a failed read the wait doubles with each one, up to this.
const WAIT_MAX_MS = 10 * 60000;
// A reading this old says what was, not what is.
export const STALE_MS = 10 * 60000;
// A turn that has not ended and has said nothing for this long is not shown as
// working: a run of one tool for ten minutes is ordinary.
export const QUIET_MS = 25 * 60000;
// What is kept of a session: this many events, of this much text at most.
export const MAX_EVENTS = 300;
const MAX_CHARS = 200000;
const EVENT_MAX = 8000;
const MESSAGE_MAX = 1500;
// What plain() is given is cut to this first, and a marker is a short line:
// the text is another session's, and it is read on the server's loop.
const PLAIN_MAX = 6000;
const MARKER_MAX = 300;
const NAME_MAX = 60;

// When a tab's viewer may be started again: { at, wait } for a start at `now`,
// `wait` being how long until the next may be, or null while `last` says wait.
// The server forgets `last` once a viewer has run for SETTLED_MS.
export const SETTLED_MS = 60000;
export function viewerStart(last, now) {
  if (last && now - last.at < last.wait) return null;
  return { at: now, wait: last ? Math.min(last.wait * 2, 5 * 60000) : 3000 };
}

const ID = /^session_[A-Za-z0-9]+$/;
export const linkOf = (id) => `https://claude.ai/code/${id}`;

// `cloudSessions` in settings.json: { sessions, problems }, an entry that
// cannot be used left out and said.
export function sessionsOf(value) {
  const sessions = [];
  const problems = [];
  if (value == null) return { sessions, problems };
  if (!Array.isArray(value)) return { sessions, problems: ['cloudSessions is not a list'] };
  value.forEach((e, i) => {
    const name = typeof e?.name === 'string' ? bare(e.name).slice(0, NAME_MAX) : '';
    const why = !name
      ? 'has no name'
      : typeof e.id !== 'string' || !ID.test(e.id)
        ? 'id is not "session_" and letters or digits'
        : typeof e.configDir !== 'string' || !e.configDir.startsWith('/')
          ? 'configDir is not an absolute path'
          : sessions.some((x) => x.id === e.id)
            ? 'is listed twice'
            : null;
    if (why) problems.push(`entry ${i + 1}${name && ` (${name})`}: ${why}`);
    else sessions.push({ name, id: e.id, configDir: e.configDir });
  });
  return { sessions, problems };
}

// A message as plain text, its markdown marks left out and its lines kept.
export function plain(markdown) {
  const lines = String(markdown ?? '')
    .slice(0, PLAIN_MAX)
    .split('\n')
    // The last two are a table's rule, told in two tests since one pattern
    // for it backtracks on a long line of dashes.
    .filter((l) => !/^\s*(```|~~~)/.test(l) && !(/^[\s:|-]+$/.test(l) && l.includes('---')))
    .map((l) => {
      const s = l
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/^\s*(>\s?)+/, '')
        .replace(/^\s*[-*+]\s+/, '')
        .replace(/^\s*\|(.*)\|\s*$/, '$1')
        .replace(/\s\|\s/g, ' · ')
        .replace(/!?\[([^\[\]]*)\]\([^()]*\)/g, '$1')
        .replace(/(\*\*|__)(?=\S)(.{0,300}?\S)\1/g, '$2')
        .replace(/(?<![\w*])\*(?=[^\s*])([^*]*[^\s*])\*(?![\w*])/g, '$1')
        .replace(/`/g, '');
      return bare(s);
    });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// A line of a read that starts in column 0 as "[who 2026-01-31 09:00 UTC]",
// with ", start only" where the row was cut. What the other session wrote is
// indented under one, so it can fake none, nor the line of the page's ids.
const MARKER = /^\[([^\]]*?) (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC([^\]]*)\]\s*$/;
const FOOT = /^\[(no )?more pages · first (\S+) · last (\S+)\]\s*$/;

// One page of a read: its `events` { who, at, cut, text }, oldest first, the
// ids of its `first` and `last`, null where the page has none, and `more`,
// whether there are more beyond them.
export function parsePage(text) {
  const events = [];
  let open = null;
  let ids = { first: null, last: null, more: false };
  const close = () => {
    if (!open) return;
    const all = open.lines.join('\n').replace(/\n+$/, '');
    events.push({ who: open.who, at: open.at, cut: open.cut, text: all.length > EVENT_MAX ? all.slice(0, EVENT_MAX) : all });
    open = null;
  };
  for (const line of String(text ?? '').split('\n')) {
    if (open && (line === '' || line.startsWith('  '))) {
      // Nothing a terminal acts on is kept: tabs are spaces, the rest gone.
      open.lines.push(seen(line.slice(2).replace(/\t/g, '    ')).trimEnd());
      continue;
    }
    close();
    if (line.length > MARKER_MAX) continue;
    const f = FOOT.exec(line);
    if (f) ids = { first: f[2], last: f[3], more: !f[1] };
    const m = MARKER.exec(line);
    const at = m ? Date.parse(`${m[2]}T${m[3]}:00Z`) : NaN;
    if (!Number.isNaN(at)) open = { who: bare(m[1]), at, cut: m[4].includes('start only'), lines: [] };
  }
  close();
  return { events, ...ids };
}

// What tells a row from another, however much of it a page had room for.
const sameRow = (a, b) => a.length === b.length && a.every((e, i) => e.at === b[i].at && e.text.slice(0, 80) === b[i].text.slice(0, 80));

function bounded(events) {
  let chars = 0;
  let from = events.length;
  while (from > 0 && events.length - from < MAX_EVENTS && (chars += events[from - 1].text.length) <= MAX_CHARS) from--;
  return events.slice(from);
}

// A session's record after a read at `now`: `answer` is { why } where it
// failed, else { pages, fresh }, the pages' texts oldest first, `fresh` where
// they start over from the newest and are not what follows the record's
// `lastId`. After a turn that had ended, one read with only events that are
// not shown (`hid`) leaves it idle; a second directly after it says the session
// has gone on since, so it is not known now: what was known stays, and that is
// no failure. A read with nothing new ends such a run.
//
// An event has `n`, its number, never reused, and `gen` goes up where the
// events were not added to but replaced.
export function after(record = {}, answer, now) {
  const { failedAt, why, unseenAt, hid, ...kept } = record;
  const failed = (words) => ({ ...record, triedAt: now, failedAt: now, fails: (record.fails ?? 0) + 1, why: bare(words).slice(0, 200) });
  if (answer.why != null) return failed(answer.why);
  const pages = (answer.pages ?? []).map(parsePage);
  const got = pages.flatMap((p) => p.events);
  const newest = pages.at(-1);
  const hidden = !got.length && newest?.last != null;
  let { events = [], n = 0, gen = 0, older = false } = kept;
  if (answer.fresh) {
    if (!got.length && !hidden) return failed('the answer had no events');
    if (got.length && !sameRow(events, got)) {
      events = got.map((e) => ({ ...e, n: n++ }));
      gen++;
    }
    if (got.length) older = pages[0].more;
  } else events = [...events, ...got.map((e) => ({ ...e, n: n++ }))];
  const all = events;
  events = bounded(events);
  if (events.length < all.length) older = true;
  const lastId = pages.findLast((p) => p.last)?.last ?? kept.lastId;
  const next = { ...kept, events, n, gen, older, lastId, triedAt: now, fails: 0, ...(hidden && { hid: true }) };
  const tail = events.at(-1);
  if (hidden && (!tail || (hid && tail.who === 'turn ended'))) return { ...next, unseenAt: now };
  if (!tail) return failed('the answer had no events');
  const claude = events.findLast((e) => e.who === 'Claude' && e.text);
  if (claude) {
    const said = plain(claude.text);
    if (said) Object.assign(next, { message: said.length > MESSAGE_MAX ? `${said.slice(0, MESSAGE_MAX - 1).trimEnd()}…` : said, messageAt: claude.at });
  }
  return { ...next, readAt: now, state: tail.who === 'turn ended' ? 'idle' : 'working', lastAt: tail.at };
}

// The first of `sessions` whose read is due, or null: `every` is how often
// each is read, by its id. One whose config dir changed is due at once.
export function due(sessions, records, now, every = () => EVERY_MS) {
  const wait = (id, r) => Math.min(every(id) * 2 ** (r.fails ?? 0), Math.max(WAIT_MAX_MS, every(id)));
  return sessions.find((s) => !records[s.id]?.triedAt || records[s.id].configDir !== s.configDir || now - records[s.id].triedAt >= wait(s.id, records[s.id])) ?? null;
}

// What may be said of a record at `now`, as { is }: 'unread'; 'failed', never
// read; 'working', 'idle' or 'quiet' (not ended, and silent too long);
// 'old' or 'unseen' (the last read held no event), with `was` one of those
// three, what it was when last read, if it ever was.
export function view(r = {}, now) {
  const failed = r.failedAt != null && (r.readAt == null || r.failedAt >= r.readAt);
  const unseen = !failed && r.unseenAt != null && r.unseenAt >= (r.readAt ?? 0);
  if (r.readAt == null) return { is: failed ? 'failed' : unseen ? 'unseen' : 'unread' };
  const old = unseen || failed || now - r.readAt >= STALE_MS;
  const quiet = r.state === 'working' && (old ? r.readAt : now) - r.lastAt >= QUIET_MS;
  const is = quiet ? 'quiet' : r.state;
  return old ? { is: unseen ? 'unseen' : 'old', was: is } : { is };
}

// The words for it; `at` writes a time.
const WAS = { working: 'was working', idle: 'was idle', quiet: 'had no news' };
export function stateWords(r, now, at) {
  const { is, was } = view(r, now);
  switch (is) {
    case 'unread':
      return 'not read yet';
    case 'failed':
      return 'could not be read';
    case 'old':
      return `not read since ${at(r.readAt)} · ${WAS[was]}`;
    case 'quiet':
      return `no news since ${at(r.lastAt)}`;
    case 'unseen':
      return r.readAt ? `not known now · ${WAS[was]} at ${at(r.readAt)}` : 'not known now';
    default:
      return `${is} · ${at(r.lastAt)}`;
  }
}
