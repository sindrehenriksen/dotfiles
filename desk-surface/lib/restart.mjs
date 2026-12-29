// Restarting a Claude Code session in its terminal, the parts that decide
// rather than act (server.mjs, restartSession and autoRestart, acts).
//
// Every place holds a terminal, and a restart ends only the claude process in it:
// before the signal the server leaves a marker for the shell that started
// claude through the owner's `claude` function, which, once claude has
// ended, reads it and runs the resume there, in the same shell (the
// `__claude-restart-cmd` half of the function in .shellrc, which
// restart-session.sh's marker mode on Linux uses too). Background jobs,
// exported variables and the shell's history stay. The function puts its
// shell's pid in claude's environment (__CLAUDE_FN_SHELL), which the desk's
// SessionStart hook reports with the marker directory the function reads.
import fs from 'node:fs';
import path from 'node:path';
import { IMAGES_ENV } from './images.mjs';
import { CMD } from './mods.mjs';

const quote = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`;

// Session-stale.sh's reasons that a restart in the desk takes in, which its
// card offers and an automatic restart acts on. A shell file changing is
// not one: the resume runs in the same shell, which does not read its files
// again.
export const deskReasons = (reasons = []) => reasons.filter((r) => !/^shell:/.test(r));

// How long each part of a restart may take (server.mjs, restartSession).
// Their sum bounds a restart, which a graceful server exit waits out, and
// the update that asked for that exit waits a little longer.
export const LIMITS = { settleMs: 3000, checkMs: 30000, stopMs: 15000, pickupMs: 10000, readyMs: 60000, textMs: 60000 };
export const RESTART_MAX_MS = 2 * LIMITS.settleMs + 3 * LIMITS.checkMs + LIMITS.stopMs + LIMITS.pickupMs + LIMITS.readyMs + LIMITS.textMs;
export const EXIT_WAIT_MS = RESTART_MAX_MS + 30000;

// Everything a restart would lose now, as [{ text, keys }]: `text` says it,
// and `keys` tell it from what comes later (unseen, below). `state` is the
// session's (lib/claude.mjs, cardState), or `waiting` with its turn over and
// its spinner on for background work, `tool` the one a permission prompt
// is for, `cut` a draft taller than its box that was not read whole, `lost`
// the parts of the draft that cannot come back (lib/draft.mjs), `queued` how many
// messages wait for the turn to end, and `said` the losses
// session-stale.sh names. A turn runs shell commands one after another, so
// while one is on they are named but never new.
export function losses({ state, tool = null, reason = null, cut = false, lost = [], queued = 0, said = [] }) {
  const out = [];
  // Waiting for something nothing here names: taken for a turn.
  if (state === 'waiting') state = said.some((x) => x.kind === 'agents' || x.kind === 'shell') ? 'idle' : 'working';
  const turn = ['working', 'permission', 'choice'].includes(state);
  if (state === 'working') out.push({ text: 'the turn in progress', keys: ['turn'] });
  if (state === 'permission') out.push({ text: `the turn in progress, at a permission prompt${tool ? ` for ${tool}` : ''}`, keys: ['turn', 'permission'] });
  if (state === 'choice') out.push({ text: 'the question it asks', keys: ['turn', 'choice'] });
  if (queued) out.push({ text: `${queued} queued message${queued === 1 ? '' : 's'}`, keys: Array.from({ length: queued }, (_, i) => `queued ${i + 1}`) });
  for (const { kind, which, text } of said) {
    if (kind === 'agents') out.push({ text, keys: which.split(' ').map((a) => `agent ${a}`) });
    else if (kind === 'shell') out.push({ text, keys: turn ? [] : [`shell ${which}`] });
    else if (kind === 'scheduled') out.push({ text, keys: [`scheduled ${which}`] });
  }
  if (cut) out.push({ text: 'its draft, too tall to be read whole (what was last read of it goes back)', keys: ['cut'] });
  else if (!turn && state !== 'idle') out.push({ text: `what its screen shows (${reason ?? state})`, keys: ['screen'] });
  if (lost.length) out.push({ text: `${lost.join(', ')} in its draft`, keys: lost.map((l) => `draft ${l}`) });
  // A status none of these explains: something runs that nothing here reads.
  const status = said.find((x) => x.kind === 'status');
  if (status && !out.length) out.push({ text: `what it is doing (its status is ${status.which})`, keys: ['status'] });
  return out;
}

export const keysOf = (all) => all.flatMap((l) => l.keys);

// What of `now`'s losses the owner had not been told of when they agreed
// to lose `agreed` (its keys).
export const unseen = (now, agreed = []) => now.filter((l) => l.keys.some((k) => !agreed.includes(k)));

export const lossText = (all) => all.map((l) => l.text).join('; ');

// session-stale.sh --losses' output, as { reasons, said }.
export function parseLosses(out) {
  const reasons = [];
  const said = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const m = /^loses: (\w+)\t([^\t]*)\t(.*)$/.exec(line);
    if (m) said.push({ kind: m[1], which: m[2], text: m[3] });
    else reasons.push(line);
  }
  return { reasons, said };
}

// How many messages typed during a turn wait for it to end, from the
// transcript's tail (JSONL; the first line may be cut): what was queued
// since `since` (the process's start; an earlier one's are gone) and not
// taken off. Claude Code queues its own task notifications there too.
export function queuedMessages(text, since = 0) {
  let queue = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"queue-operation"')) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.type !== 'queue-operation' || !(Date.parse(r.timestamp) >= since)) continue;
    const content = typeof r.content === 'string' ? r.content : null;
    if (r.operation === 'enqueue') queue.push(content);
    else if (r.operation === 'popAll') queue = [];
    else if (r.operation === 'dequeue' || r.operation === 'remove') {
      const i = content == null ? 0 : queue.indexOf(content);
      queue.splice(i < 0 ? 0 : i, 1);
    }
  }
  return queue.filter((c) => !c?.startsWith('<task-notification')).length;
}

// What a press does while a restart waits for one: 'restart', 'blocked' (say
// that it would lose something, and keep waiting), 'check' (ask again what it
// would lose) or 'wait' (nothing). `key` is 'letter' for a plain r and
// 'chord' for Cmd + r again. The letter is pressed by habit, so it never
// costs work: over losses only the chord restarts. `arm` is the check on
// terminal `arm.id`: { id, ready, refused, losses, shownAt }, `ready` once
// its words are up; `id` the terminal typed in now. A press before the words
// had been up UNREAD_MS was not an answer to them.
export const UNREAD_MS = 400;
export function restartStep({ key, arm, id, now }) {
  if (!arm || arm.id !== id || arm.refused) return 'check';
  if (!arm.ready || now - arm.shownAt < UNREAD_MS) return 'wait';
  return arm.losses.length && key !== 'chord' ? 'blocked' : 'restart';
}

// What the window says at a restart's first press, when the letter was
// pressed over losses (`blocked`), and when the restart would lose something
// not named before (`fresh`). The losses and the key that acts lead, so a
// narrow head cuts the reasons and never them.
export function armText({ name, refused = null, losses: all = [], fresh = [], reasons = [], blocked = false }) {
  if (refused) return `Not restarting ${name}: ${refused} · r checks again · Esc cancels`;
  const why = reasons.length ? reasons.join('; ') : 'nothing in it is stale';
  const rest = all.filter((l) => !fresh.includes(l) && !fresh.some((f) => f.text === l.text));
  if (fresh.length) return `Not restarted: ${name} would now lose ${lossText(fresh)} · ${CMD} + r restarts anyway${rest.length ? `, losing ${lossText(rest)} too` : ''} · Esc cancels`;
  if (blocked) return `Not restarted: ${name} would lose ${lossText(all)} · ${CMD} + r restarts anyway · Esc cancels`;
  if (all.length) return `Restart ${name}? ${CMD} + r again restarts anyway, losing ${lossText(all)} · Esc cancels · ${why}`;
  return `Restart ${name}? r restarts, its draft kept · Esc cancels · ${why}`;
}

// Why an automatic restart must not touch this session now, or null: it is
// on the stage or typed into from its card, its turn or screen is not idle,
// or it was typed in or its box changed within the idle time, or its box
// holds something that would not come back (`lost`, lib/draft.mjs). With
// `pickedAt` (the moment the pass chose it), typing or a box change since
// then also stops it, however short: the last look before the signal.
export function autoBlock(s, rec, { staged, typing = null, now, idleMs, pickedAt = null, lost = [] }) {
  if (s.id === staged) return 'on the stage';
  if (s.id === typing) return 'typed into from its card';
  // `screenCut`: idle, with a draft taller than its box.
  if (s.cardState !== 'idle' || (s.screenState !== 'idle' && !s.screenCut)) return `not idle (${s.cardState === 'idle' ? s.screenState : s.cardState})`;
  if (lost.length) return `unsent and would not come back: ${lost.join(', ')}`;
  const touched = Math.max(s.typedAt ?? 0, rec?.unsentAt ?? 0);
  if (pickedAt != null && touched > pickedAt) return 'typed in since it was picked';
  const quietSince = Math.max(s.cardSince ?? now, touched, s.meta?.startedAt ?? 0, s.claudeAt ?? 0);
  if (now - quietSince < idleMs) return 'used within the idle time';
  return null;
}

// What a card says a restart did, "restarted for …" or "restart failed:
// …", is news, not state: shown for NOTE_MS after it happened, and gone
// sooner at the session's next turn (server.mjs, track). `note` is the
// record's { at, ... }; null once it is no longer shown.
export const NOTE_MS = 3600000;
export const noteShown = (note, now = Date.now()) => (note?.at != null && now - note.at < NOTE_MS ? note : null);

// The command the terminal's shell runs to resume the session: in its
// directory, on its seat, through the `claude` function (which picks the
// account from the seat and adds the desk's plugin again), with the flags
// claude was started with that a resume carries (session-stale.sh --flags).
// tab_resume_command in claude/desk-lib/tab-resume.sh is the same line
// without `editor` and `images`. A session that never sent a message has no
// transcript to resume and starts again under its id. `editor` is the
// desk's draft-editor.sh, which a shell from before the `claude` function
// set it lacks: with it named here, the session's next restart has its
// whole draft. `images` turns the previews of pasted pictures on or off
// (lib/images.mjs) in the shell itself, not for this claude alone, so one
// typed there later has them as this one does.
export function resumeCommand({ cwd, seat, flags, sessionId, hasTranscript = true, editor = null, images = null }) {
  const pictures = images == null ? '' : images ? `export ${Object.entries(IMAGES_ENV).map((kv) => kv.join('=')).join(' ')} && ` : `unset ${Object.keys(IMAGES_ENV).join(' ')} && `;
  const own = editor ? `__DESK_OWNER_VISUAL="\${__DESK_OWNER_VISUAL:-\${VISUAL:-}}" VISUAL=${quote(editor)} ` : '';
  return `cd ${quote(cwd)} && ${pictures}${own}CLAUDE_CONFIG_DIR=${quote(seat)} claude ${flags ? `${flags} ` : ''}${hasTranscript ? '--resume' : '--session-id'} ${quote(sessionId)}`;
}

// Writes the marker the function looks for: `<dir>/<shell pid>`, holding
// claude's pid, the session id and the command, in a directory only this
// user can enter. Returns its path; throws when the directory is not this
// user's.
export function writeMarker({ dir, shellPid, claudePid, sessionId, command }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.statSync(dir);
  if (st.uid !== process.getuid() || (st.mode & 0o077) !== 0) throw new Error(`the restart marker dir ${dir} is not private to this user`);
  const file = path.join(dir, String(shellPid));
  fs.writeFileSync(file, `${claudePid}\n${sessionId}\n${command}\n`, { mode: 0o600 });
  return file;
}
