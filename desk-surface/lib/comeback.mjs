// Which stopped terminals come back by themselves, in what order, and what
// the window says of the rest. Pure, for the tests; the server carries it
// out (server.mjs, bringBack).
//
// A terminal is stopped when the restore file has it and the holder does not.
// It comes back by itself when a restart of the machine stopped it. Any other
// way of stopping (the holder died, `cli.mjs stop`, an exit) only offers it,
// since a crash that restores itself can loop. So does a try the machine did
// not survive for long: it may be what took it down. One whose session a
// process still holds is left alone.
import path from 'node:path';
import { comesBack, lostOf, nameOf, sessionKey } from './restore.mjs';

// Why a terminal found stopped is so, kept on its record from then on
// (`stoppedBy`), since a later restart of the machine makes any stop look
// like one: `ranAt` the last sign of life of the server it ran under, `lost`
// whether that server saw its holder go, `boot` when the machine started.
export function stopCause({ ranAt, boot, lost = false }) {
  if (ranAt == null) return 'unknown';
  return ranAt < boot && !lost ? 'restart' : 'holder';
}

// How long the machine has to outlive an automatic try for the next one.
export const CRASH_MS = 5 * 60000;

// An exit a machine going down gives: SIGTERM's code, or a signal.
const cutOff = (exited) => !exited || !!exited.signal || exited.exitCode === 143;

function cause(rec) {
  if (rec.stoppedBy !== 'restart') return ['offered', rec.stoppedBy ?? 'unknown'];
  if (!cutOff(rec.exited)) return ['offered', 'exited'];
  if (rec.autoTried != null && rec.ranAt - rec.autoTried < CRASH_MS) return ['offered', 'tried'];
  return ['auto', 'restart'];
}

// Places as the window orders them: 1 to 9, 0 (the tenth), 11 and up.
const placeRank = (slot) => (slot == null ? Infinity : slot === 0 ? 10 : slot);

// [{ id, how: 'auto' | 'offered' | 'elsewhere', why }] for every stopped
// terminal: the staged one first, then the one typed into, then the pinned,
// then the rest, each group by place. Of several on one session only the
// first can come back; the others are offered, `why` 'twin'. `running` and
// `elsewhere` are sets of desk ids.
export function plan({ records, running = new Set(), elsewhere = new Set(), stage = null, typing = null, pinned = [] }) {
  const group = (id) => (id === stage ? 0 : id === typing ? 1 : pinned.includes(id) ? 2 : 3);
  const all = Object.values(records);
  const taken = new Set(all.filter((r) => running.has(r.id)).map(sessionKey));
  return all
    .filter((r) => !running.has(r.id) && comesBack(r))
    .sort((a, b) => group(a.id) - group(b.id) || placeRank(a.slot) - placeRank(b.slot))
    .map((r) => {
      const key = sessionKey(r);
      const twin = key != null && taken.has(key);
      taken.add(key);
      const [how, why] = elsewhere.has(r.id) ? ['elsewhere', 'elsewhere'] : twin ? ['offered', 'twin'] : cause(r);
      return { id: r.id, how, why };
    });
}

// The records `stop` marks as stopped on purpose, so that none comes back
// unasked: those running, and those stopped earlier and not back yet, a
// comeback's waiting ones included.
export const stopMarks = (records) => Object.values(records).filter(comesBack);

// The desk terminal that has the session `key` (sessionKey) now, other than
// `id`: one being started (`claims`, key to desk id) or one in `live`. From
// the spawn on, since Claude Code's own record of who runs a session comes
// seconds later.
export function deskHas({ key, id = null, records, live, claims }) {
  if (key == null) return null;
  const claim = claims.get(key);
  if (claim != null && claim !== id) return claim;
  for (const x of live) if (x !== id && sessionKey(records[x]) === key) return x;
  return null;
}

// The queue ([{ id, auto }]) with `ids` asked for: those neither on it nor
// `busy` (running or on their way) go last, and one asked for alone by the
// owner goes first.
export function queued(queue, ids, { auto = false, busy = () => false } = {}) {
  const added = ids.filter((id) => !busy(id) && !queue.some((x) => x.id === id)).map((id) => ({ id, auto }));
  const next = [...queue, ...added];
  if (auto || ids.length !== 1) return next;
  return [...next.filter((x) => x.id === ids[0]), ...next.filter((x) => x.id !== ids[0])];
}

// Whether typing reaches a terminal that has stopped at a question
// (`askedAt`) on its way back: once the keyboard has been still for a
// second, so an Enter on its way does not answer it.
export const QUIET_MS = 1000;
export const quiet = (hold, askedAt, now) => now - Math.max(askedAt, hold.typedAt ?? 0) >= QUIET_MS;

// The text a record keeps from an earlier restore that could not put it
// back, without the draft on its way back now, which joins it while its
// session asks something.
export function olderText({ unsent, unrestored }) {
  if (!unsent || !unrestored || unrestored === unsent) return null;
  const tail = `\n\n${unsent}`;
  return unrestored.endsWith(tail) ? unrestored.slice(0, -tail.length) : unrestored;
}

// The terminal program a process runs in, by its parents in `table`
// (lib/claude.mjs, processTable); null where none is one we know.
const HOSTS = { ghostty: 'Ghostty', iTerm2: 'iTerm', Terminal: 'Terminal' };
export function hostOf(pid, table) {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const seen = new Set();
  for (let p = byPid.get(pid); p && !seen.has(p.pid); p = byPid.get(p.ppid)) {
    seen.add(p.pid);
    const name = HOSTS[path.basename(p.comm)];
    if (name) return name;
  }
  return null;
}

export const elsewhereIn = (host) => `running ${host ? `in ${host}` : 'outside the desk'}`;

// The window's line over the stopped terminals: `gone` is
// [{ rec, back, host }], `back` one of 'waiting', 'coming', 'stopped',
// 'failed' or 'elsewhere' (server.mjs, goneCard).
export function goneLine(gone) {
  if (!gone.length) return null;
  const s = (n) => (n === 1 ? 'terminal' : 'terminals');
  const coming = gone.filter((x) => x.back === 'coming' || x.back === 'waiting');
  if (coming.length) return `Bringing back ${coming.length} ${s(coming.length)} that stopped…`;
  const there = gone.filter((x) => x.back === 'elsewhere');
  const here = gone.filter((x) => x.back !== 'elsewhere');
  const said = there.map((x) => `${nameOf(x.rec)} is ${elsewhereIn(x.host)}; once it has ended there, click it to bring it back.`);
  if (here.length) {
    const lost = here.map((x) => [x.rec, lostOf(x.rec)]).filter(([, l]) => l).map(([rec, l]) => `${nameOf(rec)}: ${l}`);
    const saved = here.filter((x) => x.rec.unsent || x.rec.unrestored).map((x) => nameOf(x.rec));
    said.unshift(
      [
        `${here.length} ${s(here.length)} stopped.`,
        lost.length ? `Lost: ${lost.join('; ')}.` : 'Nothing lost.',
        saved.length ? `Unsent text is saved for ${saved.join(', ')} and goes back.` : null,
        here.length === 1 ? 'Click here to bring it back.' : 'Click here to bring them all back; going to one by its number or a click brings back that one.',
      ]
        .filter(Boolean)
        .join(' '),
    );
  }
  return said.join(' ');
}
