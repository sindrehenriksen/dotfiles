// The cloud sessions shown at the foot of the topics panel: the setting, what
// one read of a session says, when the next is due, and what a row may claim.
// Pure, for the tests; the page loads it as a module (app/topics.js). The
// reads themselves are lib/cloud-read.mjs's.
import { bare } from './topics.mjs';

export const EVERY_MS = 3 * 60000;
// After a failed read the wait doubles with each one, up to this.
const WAIT_MAX_MS = 10 * 60000;
// A reading this old says what was, not what is.
export const STALE_MS = 10 * 60000;
// A turn that has not ended and has said nothing for this long is not shown as
// working: a run of one tool for ten minutes is ordinary.
export const QUIET_MS = 25 * 60000;
const MESSAGE_MAX = 1500;
// What plain() is given is cut to this first, and a marker is a short line:
// the text is another session's, and it is read on the server's loop.
const PLAIN_MAX = 6000;
const MARKER_MAX = 300;
const NAME_MAX = 60;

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

// A line of the read that starts in column 0 as "[who 2026-01-31 09:00 UTC]".
// What the other session wrote is indented under one, so it can fake none.
const MARKER = /^\[([^\]]*?) (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC[^\]]*\]\s*$/;

// What a read's text says: `last`, the newest event { ended, at }, and
// `message`, the newest thing Claude said { text, at }; each null where the
// text has none.
export function parse(text) {
  let last = null;
  let message = null;
  let open = null;
  const close = () => {
    const said = open && plain(open.lines.join('\n'));
    if (said) message = { text: said.length > MESSAGE_MAX ? `${said.slice(0, MESSAGE_MAX - 1).trimEnd()}…` : said, at: open.at };
    open = null;
  };
  for (const line of String(text ?? '').split('\n')) {
    if (open && (line === '' || line.startsWith('  '))) {
      open.lines.push(line.slice(2));
      continue;
    }
    close();
    const m = line.length <= MARKER_MAX ? MARKER.exec(line) : null;
    if (!m) continue;
    const at = Date.parse(`${m[2]}T${m[3]}:00Z`);
    if (Number.isNaN(at)) continue;
    last = { ended: m[1] === 'turn ended', at };
    if (m[1] === 'Claude') open = { at, lines: [] };
  }
  close();
  return { last, message };
}

// A session's record after a read at `now`: { text }, { why } where it failed,
// or { unseen } where it held no event to go by, only that there are more,
// which is no failure: what was known stays, as not known now. A read with
// no Claude message keeps the one known.
export function after(record = {}, answer, now) {
  const { failedAt, why, unseenAt, ...kept } = record;
  if (answer.unseen) return { ...kept, triedAt: now, unseenAt: now, fails: 0 };
  const read = answer.why == null ? parse(answer.text) : null;
  if (!read?.last) {
    const said = bare(answer.why ?? 'the answer had no events').slice(0, 200);
    return { ...record, triedAt: now, failedAt: now, fails: (record.fails ?? 0) + 1, why: said };
  }
  const said = read.message ? { message: read.message.text, messageAt: read.message.at } : {};
  return { ...kept, ...said, triedAt: now, readAt: now, fails: 0, state: read.last.ended ? 'idle' : 'working', lastAt: read.last.at };
}

// The first of `sessions` whose read is due, or null. One whose config dir
// changed is due at once.
export function due(sessions, records, now) {
  const wait = (r) => Math.min(EVERY_MS * 2 ** (r.fails ?? 0), WAIT_MAX_MS);
  return sessions.find((s) => !records[s.id]?.triedAt || records[s.id].configDir !== s.configDir || now - records[s.id].triedAt >= wait(records[s.id])) ?? null;
}

// What a row may say of a record at `now`, as { is }: 'unread'; 'failed', never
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
