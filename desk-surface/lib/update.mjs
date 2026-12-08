// Taking in new code without a full restart. Each part notes the code it
// started with, file by file; `cli.mjs update` compares that with what is
// on disk now and does the least that takes the change in:
//
//   page    app/index.html, renderer.js, style.css: the window reloads
//   window  app/main.mjs and what it imports: the window starts again
//   server  server.mjs and what it imports: the server starts again in
//           place; the holder keeps every session running
//   deps    the lockfile against what node_modules holds: `npm ci`, then
//           the server and the window start again
//   holder  holder.mjs and what it imports, and node-pty: never restarted
//           by an update, since every session goes with it; said, and
//           `update --holder` does it by stop and restore at a quiet moment
//
// hook.mjs is in none of them: Claude Code runs it fresh from disk for each
// event. Its line only ever gains fields (lib/claude.mjs, lastHook), so a
// server one version older or newer reads it.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const ENTRIES = {
  holder: ['holder.mjs'],
  server: ['server.mjs'],
  window: ['app/main.mjs', 'app/preload.cjs'],
  page: ['app/index.html', 'app/renderer.js', 'app/style.css'],
};
// The packages each part loads, by the version the lockfile pins.
const PACKAGES = { holder: ['node-pty'], server: ['@xterm/headless'], window: ['electron'], page: ['@xterm/xterm'] };

const IMPORT = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"](\.{1,2}\/[^'"]+)['"]|(?:^|\n)\s*import\s+['"](\.{1,2}\/[^'"]+)['"]/g;

// The files an entry loads, itself included: its relative imports followed
// down. Relative to `root`.
export function closure(root, entries) {
  const seen = new Set();
  const visit = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    let text;
    try {
      text = fs.readFileSync(path.join(root, rel), 'utf8');
    } catch {
      return;
    }
    if (!/\.m?[jc]s$/.test(rel)) return;
    for (const m of text.matchAll(IMPORT)) visit(path.normalize(path.join(path.dirname(rel), m[1] ?? m[2])));
  };
  for (const e of entries) visit(e);
  return [...seen].sort();
}

const hash = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16);

function lockVersions(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages ?? {};
  } catch {
    return {};
  }
}

// One part's code as { file: hash }, packages as { 'npm:<name>': version }.
export function code(root, part) {
  const out = {};
  for (const f of closure(root, ENTRIES[part])) {
    try {
      out[f] = hash(fs.readFileSync(path.join(root, f)));
    } catch {
      out[f] = 'missing';
    }
  }
  const lock = lockVersions(root);
  for (const p of PACKAGES[part]) out[`npm:${p}`] = lock[`node_modules/${p}`]?.version ?? 'missing';
  return out;
}

// The files that differ between two code maps: changed, added or gone.
export function changed(then, now) {
  if (!then || !now) return null;
  const keys = new Set([...Object.keys(then), ...Object.keys(now)]);
  return [...keys].filter((k) => then[k] !== now[k]).sort();
}

// Whether node_modules holds what the lockfile pins: npm keeps its own
// record of an install in node_modules/.package-lock.json. The root entry
// and npm's bookkeeping fields aside, every package's version and
// integrity must match.
export function depsCurrent(root) {
  let installed;
  try {
    installed = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', '.package-lock.json'), 'utf8')).packages ?? {};
  } catch {
    return { current: false, why: 'node_modules was never installed' };
  }
  const want = lockVersions(root);
  const differ = [];
  for (const [k, v] of Object.entries(want)) {
    if (!k) continue;
    const have = installed[k];
    if (!have || have.version !== v.version || (v.integrity && have.integrity !== v.integrity)) differ.push(k.replace(/^node_modules\//, ''));
  }
  for (const k of Object.keys(installed)) if (k && !(k in want)) differ.push(k.replace(/^node_modules\//, ''));
  return differ.length ? { current: false, why: `node_modules differs from the lockfile: ${differ.slice(0, 5).join(', ')}${differ.length > 5 ? ` and ${differ.length - 5} more` : ''}` } : { current: true };
}

// What an update would do, from what each running part started with
// (`running`: { server, holder, window, page }, each a code map or null
// when that part is not running or did not say) and the checkout on disk.
// Returns { deps, server, window, page, holder }, each null when nothing is
// to do there, else the files that changed (or a reason).
export function plan(root, running, deps = depsCurrent(root)) {
  const now = (part) => code(root, part);
  const diff = (part) => {
    if (!running[part]) return null;
    const c = changed(running[part], now(part));
    return c && c.length ? c : null;
  };
  return {
    deps: deps.current ? null : deps.why,
    server: diff('server'),
    window: diff('window'),
    page: diff('page'),
    holder: running.holder === null ? null : running.holder === undefined ? 'unknown' : diff('holder'),
  };
}

// A plan in words, one line per part.
export function describe(p, { serverUp = true, windowUp = true } = {}) {
  const lines = [];
  const files = (l) => (l.length > 4 ? `${l.slice(0, 4).join(', ')} and ${l.length - 4} more` : l.join(', '));
  if (p.deps) lines.push(`deps: npm ci needed (${p.deps}); runs first, then the server and the window start again`);
  if (!serverUp) lines.push('server: not running; it starts on the new code');
  else if (p.server || p.deps) lines.push(`server: restarts in place${p.server ? ` (${files(p.server)} changed)` : ''}; every session keeps running`);
  else lines.push('server: unchanged');
  if (!windowUp) lines.push('window: not open');
  else if (p.window) lines.push(`window: starts again (${files(p.window)} changed)`);
  else if (p.page) lines.push(`window: reloads its page (${files(p.page)} changed)`);
  else if (!p.deps) lines.push('window: unchanged');
  if (p.holder === 'unknown') lines.push('holder: started by an older server, so its code is not known; `update --holder` restarts it onto this code at a quiet moment');
  else if (p.holder) lines.push(`holder: changed (${files(p.holder)}) and left running, since every session goes with it; at a quiet moment, \`update --holder\` stops everything and restores it, unsent text included`);
  else if (serverUp) lines.push('holder: unchanged');
  return lines;
}
