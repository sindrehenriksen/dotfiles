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

// A user variable a program in the terminal sets, the way iTerm2 and
// WezTerm take one: OSC 1337 ; SetUserVar=<name>=<base64>. An escape
// sequence, since it reaches the desk through the pty with no socket to
// find, and a terminal outside the desk drops one it does not know. `data`
// is what follows "1337;"; { name, value } decoded, or null for anything
// else.
export function userVar(data) {
  const m = /^SetUserVar=([^=]+)=(.*)$/s.exec(String(data));
  return m ? { name: m[1], value: Buffer.from(m[2], 'base64').toString('utf8') } : null;
}

// The notes review (nvim/lua/desk/surface.lua) says whether it is open:
// 'open' while a review is open, '' once it ends, 'none' when the review
// key found nothing waiting.
export const REVIEW_VAR = 'desk_review';
export function reviewVar(data) {
  const u = userVar(data);
  if (!u || u.name !== REVIEW_VAR) return null;
  return u.value === 'open' ? 'open' : u.value === 'none' ? 'none' : 'closed';
}

// What nvim says of itself (nvim/lua/desk/surface.lua, desk_editor), when it
// changes: { pid, shell, loaded, config, block, refused }, its pid (the
// server's, which takes SIGUSR1), the shell whose `nvim` function starts it
// again after a restart, when it read its config (ms) and where that is,
// what stops a restart now, and the last restart it refused. '' as it
// quits, which is { gone: true }.
export const EDITOR_VAR = 'desk_editor';
export function editorState(value) {
  if (value === '') return { gone: true };
  try {
    const v = JSON.parse(value);
    return v && Number.isInteger(v.pid) ? v : null;
  } catch {
    return null;
  }
}

// Why the desk must not restart this editor now, or null. `st` is what it
// last said; `review` and `asks` what the desk read of it (the review's
// variable, the swap-file question on its screen); `target` whether the
// window's typing goes to it, `focused` whether that window is in front and
// `typedAt` when it was last typed into. Nothing that holds state the
// restart would not bring back: nvim's own block covers its buffers, mode
// and windows.
export function restartBlock({ st, review = false, asks = null, target = false, focused = false, typedAt = 0, now, quietMs }) {
  if (!st || st.gone) return 'its nvim says nothing of itself (started before its config could)';
  if (!st.shell) return "not started through the shell's nvim function: quit it and start it again in its terminal";
  if (st.block) return st.block;
  if (review) return 'a review is open';
  if (asks) return 'it asks about a swap file';
  if (target && focused) return 'it is being typed into';
  if (now - (typedAt ?? 0) < quietMs) return `typed into within ${Math.round(quietMs / 60000)} min`;
  return null;
}

// Whether the nvim that said `st` is the editor under the terminal's shell
// (`rootPid`), started by the shell that will start it again: null when it
// is, else why not. Its pid is the server's, whose parent is the editor
// process the desk finds (nvim's own UI), or that process itself.
export function lineage(st, rootPid, table) {
  const ui = editorPid(rootPid, table);
  if (!ui) return 'no editor runs under its shell';
  // Only an nvim takes the signal: anything in the terminal can write the
  // variable, and a pid it names is trusted no further than this.
  const server = table.find((p) => p.pid === st.pid);
  if (!server || !/(^|\/)nvim$/.test(server.comm)) return `its nvim (pid ${st.pid}) is gone`;
  if (server.pid !== ui && server.ppid !== ui) return `pid ${st.pid} is not the editor under its shell`;
  if (table.find((p) => p.pid === ui)?.ppid !== st.shell) return `its editor is not a child of the shell that would start it again (pid ${st.shell})`;
  return null;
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
