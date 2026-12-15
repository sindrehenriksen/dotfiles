// An editor in a terminal: vim or nvim on a file, found under the
// terminal's shell, so a restore brings it back on that file in its place,
// and its card shows the lines around its cursor. Nothing here is the
// notes': they are the file the desk opens on a state dir's first start
// ($DESK_SURFACE_NOTES, else `file` in <state dir>/notes.json), and from
// then on a terminal like any other.
//
// The editor runs as configured, with nothing added: a file edited by other
// processes while open is the editor config's to handle (in these dotfiles,
// nvim's autoread, checktime on focus and the disk merge). The stage passes
// focus changes through, which is what that relies on.
import fs from 'node:fs';
import path from 'node:path';

// The terminal the first start opens on the notes file has this id, so the
// measurement scripts, and a desk started before, find it by name.
export const NOTES_ID = 'notes';

export function notesFile(dir, env = process.env) {
  if (env.DESK_SURFACE_NOTES) return path.resolve(env.DESK_SURFACE_NOTES);
  try {
    const f = JSON.parse(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8')).file;
    return f ? path.resolve(f) : null;
  } catch {
    return null;
  }
}

const EDITOR = /(^|\/)(n?vim|vi)$/;

// The editor a terminal runs: the pty's own process (a notes pty started
// before the notes were a terminal) or a direct child of its shell, as
// `nvim notes.md` typed at the prompt is. One started by another program
// (git for a commit message, Claude Code's external editor) is that
// program's, and a restore must not open it again. `table` is
// lib/claude.mjs's processTable.
export function editorPid(rootPid, table) {
  const hit = table.find((p) => p.pid === rootPid && EDITOR.test(p.comm)) ?? table.find((p) => p.ppid === rootPid && EDITOR.test(p.comm));
  return hit?.pid ?? null;
}

// Options that take the next word as their value (`nvim -u vimrc notes.md`).
const VALUED = new Set(['-c', '--cmd', '-u', '-U', '-S', '-i', '-T', '-w', '-W', '-s', '-t', '-q', '-r', '--listen', '--startuptime']);

// The file an editor's command line opens: its first argument that is no
// option, against the editor's directory; null when it opens none. `ps`
// joins argv with spaces, so a path with spaces in it is taken whole when
// its first word alone names no file.
export function fileOf(args, cwd, exists = fs.existsSync) {
  const words = args.trim().split(/\s+/).slice(1);
  let rest = null;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === '--') {
      rest = words.slice(i + 1);
      break;
    }
    if (VALUED.has(w)) i++;
    else if (!w.startsWith('-') && !w.startsWith('+')) {
      rest = words.slice(i);
      break;
    }
  }
  if (!rest?.length) return null;
  const one = path.resolve(cwd, rest[0]);
  const whole = path.resolve(cwd, rest.join(' '));
  return rest.length > 1 && !exists(one) && exists(whole) ? whole : one;
}

// What the editor is waiting on, when it is a question the card should
// carry: after a crash vim and nvim stop at the swap file the killed editor
// left, before showing the file.
export function asks(screen) {
  const text = screen.lines.join('\n');
  if (/E325: ATTENTION/.test(text) && /\(R\)ecover/.test(text)) return 'found a swap file: R recovers it, E edits the file as it is';
  return null;
}
