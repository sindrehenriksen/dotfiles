// The notes: the owner's editor on a notes file, in a pty like any session,
// with its card pinned below the numbered places. The file's path is
// configuration, never in the repo: $DESK_SURFACE_NOTES, else `file` in
// <state dir>/notes.json.
//
// The editor runs as configured, with nothing added: a notes file edited
// by other processes while open is the editor config's to handle (in these
// dotfiles, nvim's autoread, checktime on focus and the disk merge). The
// stage passes focus changes through, which is what that relies on.
import fs from 'node:fs';
import path from 'node:path';

export const ID = 'notes';

export function file(dir, env = process.env) {
  if (env.DESK_SURFACE_NOTES) return path.resolve(env.DESK_SURFACE_NOTES);
  try {
    const f = JSON.parse(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8')).file;
    return f ? path.resolve(f) : null;
  } catch {
    return null;
  }
}

// $VISUAL, then $EDITOR, then vim; split on spaces, so "code -w" works.
export function launch(notesFile, env = process.env) {
  const [cmd, ...args] = (env.VISUAL || env.EDITOR || 'vim').trim().split(/\s+/);
  return { id: ID, file: cmd, args: [...args, notesFile], cwd: path.dirname(notesFile), env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } };
}

export function top(notesFile, rows = 12) {
  try {
    const fd = fs.openSync(notesFile, 'r');
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    return buf.subarray(0, n).toString('utf8').split('\n').slice(0, rows);
  } catch {
    return null;
  }
}
