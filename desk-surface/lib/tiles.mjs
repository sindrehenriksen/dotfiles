// The tile area's data: a dashboard source the owner names (a file, or an
// http(s) URL), read about once a minute by the server, and the Claude seats'
// usage, read from the files the statusline writes. Parsing is pure, for the
// tests; the reading is the server's.
//
// The source's JSON (version 1), every field optional unless said:
//
//   { "version": 1,                       required
//     "at": "2026-12-15T09:00:00Z",       when the source made it
//     "health": {
//       "title": "what it is the health of",
//       "status": "ok" | "degraded" | "down",
//       "summary": "one line",
//       "url": "https://…",               the dashboard, for "open dashboard ↗"
//       "alerts": {
//         "open": 2,                      how many are not done
//         "openLabel": "open",            what to call them ("unmarked" from Slack)
//         "oldestOpenAt": "…",            the oldest of them, shown as its age
//         "advisories": 1,                notices to read, apart from the alerts
//         "newest": [                     newest first; the first three show
//           { "at": "…", "title": "…", "claimedBy": "a name" | null,
//             "status": "open" | "unmarked" | "looking" | "in progress" | "done" | "live",
//             "endUsersAffected": true,
//             "impact": "what a bot judged it does, in its words",
//             "url": "https://…" } ] } },
//     "usage": {
//       "title": "what is counted", "url": "https://…",
//       "hours": [ { "hour": "2026-12-15T08:00:00Z", "count": 1234 } ] } }
//
// Only http and https links are kept. Hours are those that have ended, the
// last 24 of them; a later one is the hour still running, left out. The
// oldest one not done is given as its age (`ago`) at the time of parsing.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VERSION = 1;
const STATUS = new Set(['ok', 'degraded', 'down']);
const ALERT_STATUS = new Set(['open', 'unmarked', 'looking', 'in progress', 'done', 'live']);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

const text = (v, max = 160) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const time = (v) => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};
export function link(v) {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// raw: the source's text. { error } when it cannot be read as the contract.
export function parse(raw, now = Date.now()) {
  let j;
  try {
    j = JSON.parse(raw);
  } catch (e) {
    return { error: `not JSON: ${e.message}` };
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { error: 'not a JSON object' };
  if (j.version !== VERSION) return { error: `version ${JSON.stringify(j.version ?? null)}, not ${VERSION}` };
  const out = { at: time(j.at) };
  const h = j.health;
  if (h && typeof h === 'object') {
    const a = h.alerts && typeof h.alerts === 'object' ? h.alerts : {};
    const newest = (Array.isArray(a.newest) ? a.newest : [])
      .filter((x) => x && typeof x === 'object' && text(x.title))
      .slice(0, 3)
      .map((x) => ({
        at: time(x.at),
        title: text(x.title, 120),
        claimedBy: text(x.claimedBy, 40),
        status: ALERT_STATUS.has(x.status) ? x.status : 'open',
        endUsersAffected: x.endUsersAffected === true,
        impact: text(x.impact),
        url: link(x.url),
      }));
    out.health = {
      title: text(h.title, 40) ?? 'health',
      status: STATUS.has(h.status) ? h.status : null,
      summary: text(h.summary),
      url: link(h.url),
      open: count(a.open) ?? newest.filter((x) => x.status !== 'done').length,
      openLabel: text(a.openLabel, 20) ?? 'open',
      oldest: time(a.oldestOpenAt) == null ? null : ago(now - time(a.oldestOpenAt)),
      advisories: count(a.advisories) ?? 0,
      newest,
    };
  }
  const u = j.usage;
  if (u && typeof u === 'object') {
    const running = Math.floor(now / 3600000) * 3600000;
    const hours = (Array.isArray(u.hours) ? u.hours : [])
      .map((x) => ({ hour: time(x?.hour), count: Number(x?.count) }))
      .filter((x) => x.hour != null && Number.isFinite(x.count) && x.count >= 0 && x.hour < running)
      .sort((a, b) => a.hour - b.hour)
      .slice(-24);
    out.usage = { title: text(u.title, 40) ?? 'usage', url: link(u.url), hours };
  }
  return out;
}

// Where the dashboard comes from: { file } or { url }, or { error } for a
// setting that is neither; null when none is set.
export function sourceOf(setting, dir) {
  if (setting == null || setting === '') return null;
  if (typeof setting !== 'string') return { error: 'dashboardSource is not a string' };
  if (/^[a-z][a-z0-9+.-]*:/i.test(setting)) return link(setting) ? { url: setting } : { error: 'dashboardSource: only http and https URLs' };
  return { file: setting.startsWith('/') ? setting : `${dir}/${setting}` };
}

// A seat's name as the owner says it: w1 for .claude-work, w2 for
// .claude-work-2, p for .claude, the dir's own name otherwise.
export function seatName(seat) {
  if (seat === '.claude') return 'p';
  if (seat === '.claude-work') return 'w1';
  const m = /^\.claude-work-(\d+)$/.exec(seat);
  return m ? `w${m[1]}` : seat.replace(/^\./, '');
}

// An age as the tile says it: minutes under an hour, hours under a day, whole
// days past it.
export function ago(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  return m >= 1440 ? `${Math.floor(m / 1440)} d` : m >= 60 ? `${Math.floor(m / 60)} h` : `${m} min`;
}

// The five-hour window's time left as the statusline says it: minutes under
// an hour, hours past it.
export function left(sec) {
  return sec >= 3600 ? `${Math.floor(sec / 3600)}h` : `${Math.floor(sec / 60)}m`;
}

// When a week resets, as claude/usage-pace.sh says it (usage_reset_label):
// the local weekday and the hour, Tue 10h.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function resetLabel(sec) {
  const d = new Date(sec * 1000);
  return `${DAYS[d.getDay()]} ${String(d.getHours()).padStart(2, '0')}h`;
}

// The bash the server runs once per read for every window's pace mark, in
// the seat's basis, and each week's reset label, both from
// claude/usage-pace.sh: `bash -c PACE_SCRIPT pace <usage-pace.sh> [<seat>
// <used> <reset> <length> <now>]…`. A line per window: the mark (1 or 0),
// and for a week (length 604800) its label after a space.
export const PACE_SCRIPT =
  '. "$1"; shift; while [ $# -gt 0 ]; do b=calendar l=; [ "$4" = 604800 ] && b=$(usage_week_basis "$1") && l=$(usage_reset_label "$3" "$5"); e=$(usage_elapsed_percent "$3" "$4" "$5" $b); if [ -n "$e" ] && usage_ahead "$2" "$e"; then m=1; else m=0; fi; echo "$m $l"; shift 5; done';

// One seat's file (usage-<seat>.json) as windows to show: the five-hour and
// the week, each { used, resetsAt }, left out once its reset has passed.
export function seatWindows(raw, now = Date.now()) {
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    return null;
  }
  const w = j?.windows ?? {};
  const one = (x) => (x && Number.isFinite(x.used_percentage) && Number.isFinite(x.resets_at) && x.resets_at * 1000 > now ? { used: Math.round(x.used_percentage), resetsAt: x.resets_at } : null);
  return { seenAt: Number.isFinite(j?.seen_at) ? j.seen_at : null, five: one(w.five_hour), week: one(w.seven_day) };
}

// A seat's model-usage-<seat>.json (claude/model-usage.sh): each model's own
// weekly window, such as the strongest model's on a Max plan, as the status
// line shows it: { name, used, resetsAt, age } by the provider's name, in
// its order, left out once its reset has passed or when the reading is over
// MODEL_MAX_AGE seconds old.
export const MODEL_MAX_AGE = 21600;
export function modelWindows(raw, now = Date.now()) {
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    return [];
  }
  const seen = Number.isFinite(j?.seen_at) ? Math.floor(j.seen_at) : null;
  const nowS = Math.floor(now / 1000);
  if (seen == null || nowS - seen > MODEL_MAX_AGE) return [];
  return Object.entries(j.windows ?? {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .filter(([, w]) => Number.isFinite(w?.used_percentage) && Number.isFinite(w?.resets_at) && Math.floor(w.resets_at) > nowS)
    .map(([name, w]) => ({ name, used: Math.round(w.used_percentage), usedRaw: w.used_percentage, resetsAt: Math.floor(w.resets_at), age: nowS - seen }));
}

// Whether the models' own weekly limits are shown: off unless this file
// exists, as usage_model_limits_on in claude/usage-pace.sh has it.
export function modelLimitsOn(env = process.env) {
  return fs.existsSync(path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config'), 'claude-model-limits'));
}

// A seat's model windows from its file: none, the file unread, when off.
export function seatModels(file, now = Date.now(), { env = process.env, read = fs.readFileSync } = {}) {
  if (!modelLimitsOn(env)) return [];
  try {
    return modelWindows(read(file, 'utf8'), now);
  } catch {
    return [];
  }
}

// A model window as the seats' line says it: its initial, what is left, and
// how old the reading is past an hour (f:71%·2h).
export function modelPart(m, ahead) {
  return `${ahead ? '!' : ''}${m.name.slice(0, 1).toLowerCase()}:${100 - m.used}%${m.age >= 3600 ? `·${Math.floor(m.age / 3600)}h` : ''}`;
}
