// Whether what a terminal's program read when it started has changed since:
// an editor's config, the files under the directory nvim says it read its
// config from (nvim/lua/desk/surface.lua, desk_editor), and a shell's files,
// the ones a fresh login shell is made of (DESK_SHELL_FILES in
// claude/desk-lib/start-state.sh). Each program says when it read them, so
// nested shells and an `exec zsh` count from their own start; the files are
// compared by their mtimes against it. A change is a file written after
// that, so a branch switched there and back counts too; a restart or a new
// shell is cheap enough that this errs that way.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// What a shell says at each prompt (.shellrc, the desk surface block): when
// it read its files, as OSC 1337 ; SetUserVar=desk_shell=<base64 epoch
// seconds>, which the server reads off the pty as it reads the review's
// (lib/editor.mjs, userVar). In ms; null for anything else.
export const SHELL_VAR = 'desk_shell';
export function shellLoaded(value) {
  return /^\d{9,11}$/.test(value) ? Number(value) * 1000 : null;
}

// The shell's files, from the one list start-state.sh keeps, under `home`;
// $DESK_SURFACE_SHELL_FILES (colon-separated paths) stands in for them in a
// test, which must not touch the owner's.
const startState = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'claude', 'desk-lib', 'start-state.sh');
export function shellFiles(home, env = process.env, read = () => fs.readFileSync(startState, 'utf8')) {
  if (env.DESK_SURFACE_SHELL_FILES) return env.DESK_SURFACE_SHELL_FILES.split(':').filter(Boolean);
  const m = /^DESK_SHELL_FILES=\(([^)]*)\)/m.exec(read());
  return m ? m[1].trim().split(/\s+/).map((f) => path.join(home, f)) : [];
}

// What under an editor's config directory counts: everything but its tests
// and its prose.
const SKIP_DIR = new Set(['tests', '.git']);
const counts = (name) => !name.endsWith('.md');

// The files under `dir` with their mtimes (ms), following symlinks as nvim
// does; a directory it cannot read is left out.
export function configFiles(dir, stat = fs.statSync, readdir = fs.readdirSync) {
  const out = [];
  const walk = (d, rel, depth) => {
    let names;
    try {
      names = readdir(d);
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(d, name);
      let st;
      try {
        st = stat(full);
      } catch {
        continue;
      }
      const r = rel ? `${rel}/${name}` : name;
      if (st.isDirectory()) {
        if (!SKIP_DIR.has(name) && depth < 8) walk(full, r, depth + 1);
      } else if (counts(name)) out.push({ file: r, at: st.mtimeMs });
    }
  };
  walk(dir, '', 0);
  return out;
}

// The given files' mtimes (ms), for the shell's: a file that is missing
// has none.
export function fileTimes(files, stat = fs.statSync) {
  return files.flatMap((f) => {
    try {
      return [{ file: f, at: stat(f).mtimeMs }];
    } catch {
      return [];
    }
  });
}

// What changed after `since` (ms), newest first: { files, at } with the
// newest change's time, or null when nothing has. A program says when it
// read its files to the second (a shell) or the ms (nvim): a file written in
// the same second as a shell started is not counted.
export function changedSince(times, since, { grain = 1 } = {}) {
  if (since == null) return null;
  const after = Math.floor(since / grain) * grain + grain;
  const newer = times.filter((t) => t.at >= after).sort((a, b) => b.at - a.at);
  return newer.length ? { files: newer.map((t) => t.file), at: newer[0].at } : null;
}

// A file under home, as a person writes it.
export function tilde(file, home = process.env.HOME) {
  return home && file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
}
