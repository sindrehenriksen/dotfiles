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
// A shell, as ps names it: a path, or a login shell's leading dash.
const SHELL = /(^|\/)-?(zsh|bash|sh|fish|dash|ksh|tcsh|csh)$/;

// The editor a terminal runs: the pty's own process (a notes pty started
// before the notes were a terminal), or one run by its shell, as `nvim
// notes.md` typed at the prompt is, also from a shell started in that
// shell (`zsh`, `exec zsh -l`, a subshell), however deep, nearest first.
// One started by another program (git for a commit message, Claude Code's
// external editor) is that program's, and a restore must not open it
// again: the walk goes down through shells only. `table` is
// lib/claude.mjs's processTable.
export function editorPid(rootPid, table) {
  const root = table.find((p) => p.pid === rootPid);
  if (root && EDITOR.test(root.comm)) return root.pid;
  const kids = new Map();
  for (const p of table) (kids.get(p.ppid) ?? kids.set(p.ppid, []).get(p.ppid)).push(p);
  const queue = [rootPid];
  const seen = new Set();
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const under = kids.get(pid) ?? [];
    const hit = under.find((p) => EDITOR.test(p.comm));
    if (hit) return hit.pid;
    queue.push(...under.filter((p) => SHELL.test(p.comm)).map((p) => p.pid));
  }
  return null;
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

// The notes review (nvim/lua/desk/surface.lua) says whether it is open as a
// user variable, the way iTerm2 and WezTerm take one: OSC 1337 ;
// SetUserVar=desk_review=<base64>, 'open' while a review is open, '' once
// it ends, 'none' when the review key found nothing waiting. An escape
// sequence, since it reaches the desk through the pty with no socket to
// find, and a terminal outside the desk drops one it does not know.
// `data` is what follows "1337;"; null for any other variable.
export const REVIEW_VAR = 'desk_review';
export function reviewVar(data) {
  const m = /^SetUserVar=([^=]+)=(.*)$/s.exec(String(data));
  if (!m || m[1] !== REVIEW_VAR) return null;
  const v = Buffer.from(m[2], 'base64').toString('utf8');
  return v === 'open' ? 'open' : v === 'none' ? 'none' : 'closed';
}

// The keys the review key types into the notes' editor: Ctrl-\ Ctrl-N to
// normal mode from any mode, then the command the notes nvim defines
// (nvim/lua/desk/review.lua, review_key).
export const REVIEW_KEYS = '\x1c\x0e:DeskReview\r';

// The terminal whose editor has the notes open, from the server's cards:
// the one editing the notes file, else the notes' own terminal while an
// editor runs in it; null when no editor has them.
export function notesEditor(cards) {
  const editors = cards.filter((c) => c.kind === 'editor' && c.state !== 'exited' && c.state !== 'gone');
  return (editors.find((c) => c.notes) ?? editors.find((c) => c.id === NOTES_ID))?.id ?? null;
}
