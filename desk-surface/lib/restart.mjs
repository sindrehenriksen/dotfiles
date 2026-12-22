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

const quote = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`;

// Session-stale.sh's reasons that a restart in the desk takes in, which its
// card offers and an automatic restart acts on. A shell file changing is
// not one: the resume runs in the same shell, which does not read its files
// again.
export const deskReasons = (reasons = []) => reasons.filter((r) => !/^shell:/.test(r));

// How long each part of a restart may take (server.mjs, restartSession).
// Their sum bounds a restart, which a graceful server exit waits out, and
// the update that asked for that exit waits a little longer.
export const LIMITS = { settleMs: 3000, checkMs: 30000, stopMs: 15000, pickupMs: 10000, readyMs: 60000, textMs: 30000 };
export const RESTART_MAX_MS = 2 * LIMITS.settleMs + 3 * LIMITS.checkMs + LIMITS.stopMs + LIMITS.pickupMs + LIMITS.readyMs + LIMITS.textMs;
export const EXIT_WAIT_MS = RESTART_MAX_MS + 30000;

// Unsent text goes back as the letters on the screen, so an image or a
// long paste, which the prompt box shows as a placeholder and claude holds
// in memory, would come back as the placeholder alone.
export const holdsAttachment = (text) => /\[(Image|Pasted\s+text)\s+#\d+/.test(text ?? '');

// Why an automatic restart must not touch this session now, or null: it is
// on the stage or typed into from its card, its turn or screen is not idle, or it was typed in or its
// box changed within the idle time, or its box holds an image or a long
// paste. With `pickedAt` (the moment the pass
// chose it), typing or a box change since then also stops it, however
// short: the last look before the signal.
export function autoBlock(s, rec, { staged, typing = null, now, idleMs, pickedAt = null }) {
  if (s.id === staged) return 'on the stage';
  if (s.id === typing) return 'typed into from its card';
  if (s.cardState !== 'idle' || s.screenState !== 'idle') return `not idle (${s.cardState === 'idle' ? s.screenState : s.cardState})`;
  if (holdsAttachment(rec?.unsent)) return 'an image or a long paste is unsent';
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
// tab_resume_command in claude/desk-lib/tab-resume.sh is the same line.
export function resumeCommand({ cwd, seat, flags, sessionId }) {
  return `cd ${quote(cwd)} && CLAUDE_CONFIG_DIR=${quote(seat)} claude ${flags ? `${flags} ` : ''}--resume ${quote(sessionId)}`;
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
