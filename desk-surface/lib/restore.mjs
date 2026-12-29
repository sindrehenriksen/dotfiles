// The restore file: enough per terminal to bring it back after the holder
// is gone (a crash, a Mac restart), by the window (lib/comeback.mjs),
// `cli.mjs restore` or by hand. The
// server keeps it current; nothing reads it while things run.
//
// <state dir>/restore.json, mode 0600:
//   { sessions: { <id>: {
//       id, sessionId   the desk's id, and Claude Code's (its transcript)
//       cwd, seat       the directory, and the config dir it runs under
//       slot            its numbered place in the window, as last told:
//                       1 to 9, 0 (the tenth), then 11 and up
//       name            the session's name, as its card last read it
//       unsent          the prompt box's text, as last read off screen
//       unsentAt        when that was read
//       unrestored      saved text a restore could not put back; kept
//                       until one does
//       kept            copies of the images the draft on its way back
//                       holds, { N: file } (lib/draft.mjs), in
//                       <state dir>/drafts/<id>, until it is back
//       whole           'unsent' or 'unrestored': that text's draft is
//                       saved whole there too, its long pastes told apart
//       handsDraft      whether the session's editor is draft-editor.sh,
//                       so that its draft can be read whole
//       file, args      what was started
//       env             { set, unset }: how its environment differed from
//                       a fresh login shell's base (sessionEnv), names
//                       only for what it dropped
//       kind            'claude'; 'shell' for a plain shell (no
//                       session id; comes back in `cwd`, kept current);
//                       'cloud' for a cloud session's view (cloud, the
//                       session's id, server.mjs, cloudTabs);
//                       'editor' for vim or nvim on a file in its shell
//       editing         an editor's { cmd, file }: what comes back, in a
//                       shell in `cwd` (lib/editor.mjs)
//       state, stateTool, stateAt
//                       what its card last said it was doing (and the
//                       tool, for a permission prompt): what a restore
//                       says was lost
//       pid, startedAt, exited, closed
//       goneAt          when a server first found it stopped
//       ranAt           the last sign of life of the server it ran under
//                       (<state dir>/alive.json), set with goneAt
//       stoppedBy       why it is stopped: 'stop' when the desk ended it with
//                       its holder, else as first found (lib/comeback.mjs,
//                       stopCause)
//       autoTried       when it was last brought back without being asked,
//                       kept once it is back
//       restoreFailed   why the last try did not bring it back
//                       } } }
//   What brings a stopped one back by itself is lib/comeback.mjs.
//   <state dir>/restore-account.json is the last restore's { at, line }.
//   `closed` is set when the desk ended it, `exited` when it exited while
//   the holder was alive. A closed one, or one that exited with code 0
//   (what /exit gives; SIGTERM at a logout gives 143), is brought back
//   only when asked for by id.
//
// To bring one back by hand: check nothing runs on it (no
// `<seat>/sessions/*.json` with its sessionId and a live pid), cd to `cwd`,
// CLAUDE_CONFIG_DIR=`seat`, run `claude --resume <sessionId>` (or
// `--session-id <sessionId>` when the seat has no transcript for it), and
// paste `unsent` into the box.
import fs from 'node:fs';
import path from 'node:path';
import { loginBase } from './launch.mjs';

export function load(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'restore.json'), 'utf8')).sessions ?? {};
  } catch {
    return {};
  }
}

// Written whole and renamed into place, so a kill mid-write or a full disk
// leaves the previous version, never half a file. `sync` waits until it is
// on the disk itself, for what must outlive the machine going down.
export function writeWhole(file, text, { sync = false } = {}) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600, flush: sync });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export const save = (dir, sessions, opts) => writeWhole(path.join(dir, 'restore.json'), JSON.stringify({ sessions }, null, 1) + '\n', opts);

// A record of a Claude Code session; one from before kinds were kept is one.
export const isClaude = (rec) => (rec?.kind ?? 'claude') === 'claude';

// What tells one Claude Code session from another: its seat and its session
// id. Null for a record of none.
export const keyOf = (seat, sessionId) => (seat && sessionId ? `${path.resolve(seat)}\n${sessionId}` : null);
export const sessionKey = (rec) => (rec && isClaude(rec) ? keyOf(rec.seat, rec.sessionId) : null);

export const nameOf = (rec) => rec?.name || (rec?.kind === 'shell' ? 'shell' : rec?.kind === 'editor' && rec.editing?.file ? path.basename(rec.editing.file) : rec?.id);

// An exit that reads as the owner's /exit rather than a kill: code 0, no
// signal (SIGTERM, as at a logout, exits 143).
export const isEnd = (exited) => !!exited && exited.exitCode === 0 && !exited.signal;

// Whether `restore` brings a record back unasked: not closed from the desk
// and not ended in the session. A cloud session's terminal is none of these:
// the server makes it from the setting.
export const comesBack = (rec) => !rec.closed && !isEnd(rec.exited) && rec.kind !== 'cloud';

// Where the desk has a Claude Code session, by Claude Code's session id:
// { id, state } with the desk id and 'running' (its id is in `running`, the
// live ptys) or 'stopped' (gone with the holder, or not yet restored after
// a restart: a restore brings it back); null when the desk does not have
// it. What the session tools ask before acting on a Ghostty tab.
export function where(records, sessionId, running = new Set()) {
  const recs = Object.values(records).filter((r) => isClaude(r) && r.sessionId === sessionId);
  const live = recs.find((r) => running.has(r.id));
  if (live) return { id: live.id, state: 'running' };
  const back = recs.find(comesBack);
  return back ? { id: back.id, state: 'stopped' } : null;
}

// The desk id of a session the desk runs now, else null: what `show` and
// `restart` by session id act on. A stopped record outlives `stop` and a
// crash nobody restored, while the session may run in a tab since.
export function runningId(records, sessionId, running) {
  const w = where(records, sessionId, running);
  return w?.state === 'running' ? w.id : null;
}

// What a terminal loses with its process, from the state it was last in.
// An editor's unsaved edits are in its swap file, which it asks about when
// it comes back.
export function lostOf(rec) {
  if (rec.kind === 'shell') return 'what ran in it';
  if (rec.kind === 'editor') return null;
  if (rec.state === 'working') return 'a turn in progress';
  if (rec.state === 'permission') return `a permission prompt${rec.stateTool ? ` for ${rec.stateTool}` : ''}`;
  if (rec.state === 'choice') return 'a question it asked';
  return null;
}

// One line for the window after a restore: what came back where, what did
// not and why, and what was lost. `results` are the restore's, one per
// session; `records` the restore file's sessions as they were before it.
export function account(results, records) {
  const back = [];
  const notBack = [];
  const lost = [];
  const running = [];
  for (const r of results) {
    const rec = records[r.id] ?? { id: r.id };
    const name = nameOf(rec);
    if (r.skipped) {
      running.push(name);
      continue;
    }
    if (r.refused || r.error) {
      notBack.push(`${name} (${r.refused || r.error})`);
      continue;
    }
    // A cloud session's terminal has no place until the window gives it one.
    const where = rec.kind === 'cloud' ? 'shown again' : rec.slot != null ? `in ${rec.slot}` : 'in no place';
    const dir = rec.kind === 'shell' && rec.cwd ? ` (${path.basename(rec.cwd)})` : '';
    const asks = r.asks ? ` (asks: ${r.asks})` : '';
    back.push(`${name} ${where}${dir}${r.restored === true ? ' (text put back)' : ''}${asks}`);
    const parts = [lostOf(rec), r.restored === false ? 'unsent text, kept on its card' : null, r.lost?.length ? `${r.lost.join(', ')} in its draft` : null].filter(Boolean);
    if (parts.length) lost.push(`${name}: ${parts.join(' and ')}`);
  }
  if (!back.length && !notBack.length) return running.length ? `nothing to bring back: ${running.join(', ')} ${running.length === 1 ? 'was' : 'were'} running` : 'nothing to bring back';
  return [back.length && `back: ${back.join(', ')}`, notBack.length && `not back: ${notBack.join(', ')}`, lost.length && `lost: ${lost.join('; ')}`].filter(Boolean).join(' · ');
}

export function envDelta(env, base = process.env) {
  const set = {};
  for (const [k, v] of Object.entries(env)) if (base[k] !== v) set[k] = v;
  return { set, unset: Object.keys(base).filter((k) => !(k in env)) };
}

export function envFrom(delta, base = process.env) {
  const env = { ...base };
  for (const k of delta.unset) delete env[k];
  return Object.assign(env, delta.set);
}

// The environment a session is started again with: the saved difference on
// top of what a fresh login shell gets (lib/launch.mjs, loginBase), never
// the caller's, since a restore may run from inside a Claude Code session.
// What the saved difference sets comes back, and a Claude Code session
// always gets its own seat. The difference is saved against the same base
// (server.mjs, startedRecord).
export function sessionEnv(rec, env = process.env) {
  const out = envFrom(rec.env ?? { set: {}, unset: [] }, loginBase(env));
  if (isClaude(rec) && rec.seat) out.CLAUDE_CONFIG_DIR = rec.seat;
  return out;
}
