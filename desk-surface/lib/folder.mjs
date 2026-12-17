// Where a terminal works, in the few characters a head has for it: what
// tells two terminals apart, most often a worktree of the same repo, so the
// folder git works in leads (`gitTop`).
//
//   in a repo or worktree    its folder's name, then where below it:
//                            `desk-r5`, `dotfiles/desk-surface`,
//                            `dotfiles/…/app`
//   elsewhere                from home: `~`, `~/notes`, `…/data/raw`
//
// A home that is itself a repo counts as elsewhere, or every terminal under
// it would show the same name.
import path from 'node:path';

export function shortFolder(dir, { home = null, top = null } = {}) {
  if (!dir) return null;
  if (top && top !== home && (dir === top || dir.startsWith(`${top}/`))) return under(path.basename(top), dir.slice(top.length + 1));
  if (home && dir === home) return '~';
  if (home && dir.startsWith(`${home}/`)) return tail('~', dir.slice(home.length + 1));
  return tail('', dir.replace(/^\/+/, '')) || '/';
}

function under(name, rel) {
  const parts = rel ? rel.split('/') : [];
  if (parts.length === 0) return name;
  if (parts.length === 1) return `${name}/${parts[0]}`;
  return `${name}/…/${parts.at(-1)}`;
}

function tail(root, rel) {
  const parts = rel.split('/');
  if (parts.length <= 2) return root ? `${root}/${rel}` : `/${rel}`;
  return `…/${parts.slice(-2).join('/')}`;
}

// The folder git works in for `dir`: the nearest one up holding `.git`, a
// directory in a repo's own checkout and a file in a worktree. `has(p)`
// says whether path `p` exists.
export function gitTop(dir, has) {
  for (let p = dir; p && p !== path.dirname(p); p = path.dirname(p)) {
    if (has(path.join(p, '.git'))) return p;
  }
  return null;
}
