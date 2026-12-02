// The restore file: enough per session to bring it back after the holder
// is gone (a crash, a Mac restart), by `cli.mjs restore` or by hand. The
// server keeps it current; nothing reads it while things run.
//
// <state dir>/restore.json, mode 0600:
//   { sessions: { <id>: {
//       id, sessionId   the desk's id, and Claude Code's (its transcript)
//       cwd, seat       the directory, and the config dir it runs under
//       slot            its numbered place in the window, as last told
//       name            the session's name, as its card last read it
//       unsent          the prompt box's text, as last read off screen
//       unsentAt        when that was read
//       unrestored      saved text a restore could not put back; kept
//                       until one does
//       file, args      what was started
//       env             { set, unset }: how its environment differed from
//                       the server's, names only for what it dropped
//       pid, startedAt, exited, closed } } }
//   `closed` is set when the desk ended it, `exited` when it exited while
//   the holder was alive. A closed one, or one that exited with code 0
//   (what /exit gives; SIGTERM at a logout gives 143), is brought back
//   only when asked for by id.
//
// To bring one back by hand: cd to `cwd`, CLAUDE_CONFIG_DIR=`seat`, run
// `claude --resume <sessionId>` (or `--session-id <sessionId>` when the
// seat has no transcript for it), and paste `unsent` into the box.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function load(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'restore.json'), 'utf8')).sessions ?? {};
  } catch {
    return {};
  }
}

// Written whole and renamed into place, so a kill mid-write leaves the
// previous version, never half a file.
export function save(dir, sessions) {
  const file = path.join(dir, 'restore.json');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ sessions }, null, 1) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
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

// Whether any process still runs with this session id on its command line:
// the one the holder lost, or one resumed elsewhere. Two processes on one
// transcript lose messages.
export function runningWith(sessionId) {
  const out = execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter((l) => l.includes(sessionId))
    .map((l) => Number(l.trim().split(/\s+/)[0]));
}
