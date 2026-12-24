// The tile area's data: a dashboard source the owner names (a file, an http(s)
// URL, or a command the server runs), read about once a minute by the server,
// and the Claude seats' usage, read from the files the statusline writes.
// Parsing is pure, for the tests; the reading is the server's.
//
// The source's JSON (version 1), every field optional unless said:
//
//   { "version": 1,                       required
//     "at": "2026-12-15T09:00:00Z",       when the source made it
//     "note": "a few words",              what is wrong with the reading, such
//                                         as a login that has run out
//     "health": {
//       "title": "what it is the health of",
//       "status": "ok" | "degraded" | "down",
//       "summary": "one line",
//       "url": "https://…",               the dashboard, for "open dashboard ↗"
//       "parts": [                        what it is made up of, up to eight
//         { "name": "search",
//           "status": "ok" | "degraded" | "down",
//           "level": "slow answers",      its own word, else the status
//           "at": "…" } ],                when it was read; said once it is old
//       "alerts": {
//         "open": 2,                      how many are not done
//         "openLabel": "open",            what to call them ("unmarked" from Slack)
//         "oldestOpenAt": "…",            the oldest of them, shown as its age
//         "advisories": 1,                notices to read, apart from the alerts
//         "newest": [                     newest first; those not done show, up to three,
//                                         any that affect end users ahead
//           { "at": "…", "title": "…", "claimedBy": "a name" | null,
//             "status": "open" | "unmarked" | "looking" | "in progress" | "done" | "live",
//             "endUsersAffected": true,
//             "impact": "what a bot judged it does, in its words",
//             "url": "https://…" } ] } },
//     "usage": {
//       "title": "what is counted", "url": "https://…",
//       "series": [                       up to six, a chart each
//         { "name": "questions",
//           "hours": [ { "hour": "2026-12-15T08:00:00Z", "count": 1234,
//                        "earlier": 1200 } ] } ],
//                                         earlier: the count to compare with,
//                                         such as the same hour a week before
//       "earlierLabel": "last week",      when that was
//       "hours": [ … ] } }                in place of series, for one alone,
//                                         under the usage's title
//
// Only http and https links are kept. Hours are those that have ended, the
// last 24 of them; a later one is the hour still running, left out. A count
// of null is an hour the source does not know, told apart from none, and so
// is an earlier one. The sum's change from the earlier hours' (`change`, a
// ratio) is given only when every hour of both is known and the earlier sum is
// not 0; a source that gives no earlier counts has no `earlier`. The
// oldest alert not done is given as its age (`ago`) at the time of parsing,
// and what is too old to be taken for now is marked (`old`): a part read over
// PART_OLD ago, a series whose last hour ended over SERIES_OLD ago.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export const VERSION = 1;
export const PART_OLD = 15 * 60000;
export const SERIES_OLD = 3 * 3600000;
export const ALERTS_OLD = 30 * 60000;
const HOUR = 3600000;
const STATUS = new Set(['ok', 'degraded', 'down']);
const ALERT_STATUS = new Set(['open', 'unmarked', 'looking', 'in progress', 'done', 'live']);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const list = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object');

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

// `at`: when the reading was made, null when it does not say.
function alertsOf(a, now, at = null) {
  const newest = list(a.newest)
    .filter((x) => text(x.title))
    .map((x) => ({
      at: time(x.at),
      title: text(x.title, 120),
      claimedBy: text(x.claimedBy, 40),
      status: ALERT_STATUS.has(x.status) ? x.status : 'open',
      endUsersAffected: x.endUsersAffected === true,
      impact: text(x.impact),
      url: link(x.url),
    }))
    .filter((x) => x.status !== 'done');
  return {
    open: count(a.open) ?? newest.length,
    openLabel: text(a.openLabel, 20) ?? 'open',
    oldest: time(a.oldestOpenAt) == null ? null : ago(now - time(a.oldestOpenAt)),
    advisories: count(a.advisories) ?? 0,
    // Those that reach end users first: a low window shows only one.
    newest: newest.sort((x, y) => y.endUsersAffected - x.endUsersAffected).slice(0, 3),
    // Whether the figures stand for now: a count was given, read in full
    // and not long ago.
    known: (count(a.open) != null || Array.isArray(a.newest)) && a.incomplete !== true && !(at != null && now - at > ALERTS_OLD),
  };
}

// What is shown of a source that could not be read anew: the last figures,
// with nothing in them called fine. What was wrong still shows as wrong.
export function stale(data) {
  const doubt = (status) => (status === 'ok' ? null : status);
  return {
    ...data,
    ...(data.health ? { health: { ...data.health, status: doubt(data.health.status), parts: data.health.parts.map((p) => ({ ...p, status: doubt(p.status) })) } } : {}),
    ...(data.alerts ? { alerts: { ...data.alerts, known: false } } : {}),
  };
}

// One series: its last 24 finished hours, the latest of them, and the sum of
// those known (null when none is).
const counted = (v) => (v == null ? null : Number(v));
const isCount = (v) => v === null || (Number.isFinite(v) && v >= 0);
const sum = (xs) => xs.reduce((n, x) => n + x, 0);
function seriesOf(name, hours, now, earlierLabel) {
  const running = Math.floor(now / HOUR) * HOUR;
  const kept = list(hours)
    .map((x) => ({ hour: time(x.hour), count: counted(x.count), ...('earlier' in x ? { earlier: isCount(counted(x.earlier)) ? counted(x.earlier) : null } : {}) }))
    .filter((x) => x.hour != null && isCount(x.count) && x.hour < running)
    .sort((a, b) => a.hour - b.hour)
    .slice(-24);
  const known = kept.filter((x) => x.count !== null);
  const last = kept.at(-1) ?? null;
  const out = { name, hours: kept, last, total: known.length ? sum(known.map((x) => x.count)) : null, unknown: kept.length - known.length, old: !!last && now - (last.hour + HOUR) > SERIES_OLD };
  if (kept.some((x) => 'earlier' in x)) {
    const total = kept.every((x) => x.earlier != null) ? sum(kept.map((x) => x.earlier)) : null;
    out.earlier = { label: earlierLabel, total, change: total && !out.unknown ? (out.total - total) / total : null };
  }
  return out;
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
  if (text(j.note)) out.note = text(j.note);
  const tooOld = (at) => at != null && now - at > PART_OLD;
  const h = j.health;
  if (h && typeof h === 'object') {
    out.health = {
      title: text(h.title, 40) ?? 'health',
      status: STATUS.has(h.status) ? h.status : null,
      at: out.at,
      old: tooOld(out.at),
      summary: text(h.summary),
      url: link(h.url),
      parts: list(h.parts)
        .filter((x) => text(x.name))
        .slice(0, 8)
        .map((x) => {
          const status = STATUS.has(x.status) ? x.status : null;
          // One with no time of its own was read when the whole was.
          const at = time(x.at) ?? out.at;
          return { name: text(x.name, 40), status, level: text(x.level, 40) ?? status ?? 'unknown', at, old: tooOld(at) };
        }),
    };
    if (h.alerts && typeof h.alerts === 'object') out.alerts = alertsOf(h.alerts, now, out.at);
  }
  const u = j.usage;
  if (u && typeof u === 'object') {
    const title = text(u.title, 40) ?? 'usage';
    const earlier = text(u.earlierLabel, 20) ?? 'earlier';
    const series = Array.isArray(u.series) ? list(u.series).filter((x) => text(x.name)).slice(0, 6).map((x) => seriesOf(text(x.name, 40), x.hours, now, earlier)) : [seriesOf(title, u.hours, now, earlier)];
    out.usage = { title, url: link(u.url), series };
  }
  return out;
}

// What the tiles show of the two reads: the dashboard source's, and the
// alerts read apart from it (claude/desk-alerts, in the same contract), which
// stand in for the source's own alerts and for nothing else.
export function merge(source, slack) {
  if (!slack) return source;
  const { title, summary, url } = slack.health ?? {};
  return { ...source, alerts: { ...(slack.alerts ?? alertsOf({}, 0)), title, summary, url } };
}

// Where the dashboard comes from: { file }, { url } or { command, everyMs },
// or { error } for a setting that is none of them; null when none is set. A
// command is a program by its absolute path and its arguments, run without a
// shell.
export function sourceOf(setting, dir) {
  if (setting == null || setting === '') return null;
  if (typeof setting === 'object') {
    const c = setting.command;
    if (!Array.isArray(c) || !c.length || !c.every((x) => typeof x === 'string') || !c[0].startsWith('/')) return { error: 'dashboardSource: command is not a list starting with an absolute path' };
    return { command: c, everyMs: Math.max(1, Number(setting.everyMinutes) || 5) * 60000 };
  }
  if (typeof setting !== 'string') return { error: 'dashboardSource is not a string or a command' };
  if (/^[a-z][a-z0-9+.-]*:/i.test(setting)) return link(setting) ? { url: setting } : { error: 'dashboardSource: only http and https URLs' };
  return { file: setting.startsWith('/') ? setting : `${dir}/${setting}` };
}

// Runs a command source and puts what it prints in `file`, for the next read,
// whole or not at all: one that fails, or prints something else than the
// contract, leaves the last answer standing. Resolves to why it failed, null
// when it did not. What it said on stderr is not repeated.
export async function runSource(command, file, timeout = 120000) {
  let stdout;
  try {
    ({ stdout } = await promisify(execFile)(command[0], command.slice(1), { timeout, encoding: 'utf8', maxBuffer: 1 << 20 }));
  } catch (e) {
    return e.killed ? `the command took over ${Math.round(timeout / 1000)} s` : typeof e.code === 'number' ? `the command failed (exit ${e.code})` : `the command could not run (${e.code ?? e.signal})`;
  }
  const { error } = parse(stdout);
  if (error) return `the command's answer: ${error}`;
  try {
    await fs.promises.writeFile(`${file}.new`, stdout, { mode: 0o600 });
    await fs.promises.rename(`${file}.new`, file);
  } catch (e) {
    return `${path.basename(file)}: ${e.code}`;
  }
  return null;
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
