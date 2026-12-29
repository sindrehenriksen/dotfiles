// Taking in new code without a full restart. Each part notes the code it
// started with, file by file; `cli.mjs update` compares that with what is
// on disk now and does the least that takes the change in:
//
//   page    app/index.html, renderer.js, style.css, the topics view's and
//           the messages' two each beside them, and lib/input.mjs,
//           lib/layout.mjs, lib/chart.mjs, lib/desk.mjs, lib/overview.mjs,
//           lib/topics.mjs, lib/messages.mjs, lib/names.mjs and
//           lib/compat.mjs, which the page imports as it runs: the window
//           reloads
//   window  app/main.mjs and what it imports: the window starts again
//   server  server.mjs and what it imports: the server starts again in
//           place; the holder keeps every session running
//   deps    the lockfile against what node_modules holds: `npm ci` beside
//           the node_modules in use (stageDeps), then the window closes,
//           the new one is swapped in and the server and the window start
//           again
//   holder  holder.mjs and what it imports, and node-pty: never restarted
//           by a plain update, since every session goes with it; said, and
//           `update --holder` (the window: Cmd + u, h, h) does it by stop
//           and restore at a quiet moment
//
// The server and the page must agree on how a terminal is drawn
// (lib/compat.mjs): the server applies alone only when its new code is
// known not to need the page to follow, by the COMPAT both declare.
//
// hook.mjs is in none of them: Claude Code runs it fresh from disk for each
// event. Its line only ever gains fields (lib/claude.mjs, lastHook), so a
// server one version older or newer reads it.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CMD } from './mods.mjs';
import { alive } from './client.mjs';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const ENTRIES = {
  holder: ['holder.mjs'],
  server: ['server.mjs', 'cloud-view.mjs'],
  // What a cloud session's terminal runs, which the server starts again where
  // it has changed.
  viewer: ['cloud-view.mjs'],
  window: ['app/main.mjs', 'app/preload.cjs'],
  page: ['app/index.html', 'lib/layout.mjs', 'lib/chart.mjs', 'app/renderer.js', 'app/style.css', 'lib/input.mjs', 'lib/images.mjs', 'lib/desk.mjs', 'lib/compat.mjs', 'app/topics.js', 'app/topics.css', 'lib/overview.mjs', 'lib/topics.mjs', 'app/messages.js', 'app/messages.css', 'lib/messages.mjs', 'lib/names.mjs', 'lib/cloud.mjs'],
};
// The packages each part loads, by the version the lockfile pins.
const PACKAGES = { holder: ['node-pty'], viewer: [], server: ['@xterm/headless', '@xterm/addon-unicode-graphemes'], window: ['electron'], page: ['@xterm/xterm', '@xterm/addon-ligatures', '@xterm/addon-web-links', '@xterm/addon-search', '@xterm/addon-unicode-graphemes'] };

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

// The COMPAT the checkout's code declares (lib/compat.mjs), read from disk
// rather than imported, which would give the one this process started
// with; null when it cannot be read.
export function diskCompat(root) {
  try {
    const m = /^export const COMPAT = (\d+);/m.exec(fs.readFileSync(path.join(root, 'lib', 'compat.mjs'), 'utf8'));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

// The lockfile's versions of the packages that decide how wide a character
// is on either side: the server's, and the page's xterm.js. A change to one
// is a change the other side must follow, so lib/compat.mjs records them.
export function contract(root) {
  const lock = lockVersions(root);
  return Object.fromEntries([...PACKAGES.server, '@xterm/xterm'].sort().map((p) => [p, lock[`node_modules/${p}`]?.version ?? 'missing']));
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

// `npm ci` into a node_modules of its own beside the one in use, which
// nothing touches until it has succeeded: a failed install leaves every
// part running on, and able to start again from, what it had. `run(cmd,
// args, cwd)` returns spawnSync's { status, stderr }. Returns { ok, why },
// why the install's last line of error.
const NEXT = '.node_modules-next';
const OLD = '.node_modules-old';
const LOCK = '.node_modules-lock';
const RM_RETRY = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
export function stageDeps(root, run) {
  const next = path.join(root, NEXT);
  fs.rmSync(next, { recursive: true, force: true });
  fs.mkdirSync(next);
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(root, f), path.join(next, f));
  const x = run('npm', ['ci'], next);
  if (x.status === 0) return { ok: true };
  fs.rmSync(next, { recursive: true, force: true });
  return { ok: false, why: (x.stderr || x.error?.message || `exit ${x.status}`).trim().split('\n').pop() };
}

// One install at a time in a checkout, which every desk on the machine runs
// from: null once it is this process's, until it exits, else the pid that is
// installing. A lock whose process is gone is taken over.
export function lockDeps(root, pid = process.pid) {
  const file = path.join(root, LOCK);
  for (;;) {
    try {
      fs.writeFileSync(file, String(pid), { flag: 'wx' });
      process.on('exit', () => fs.rmSync(file, { force: true }));
      return null;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    const other = Number(fs.readFileSync(file, 'utf8'));
    if (other && alive(other)) return other;
    fs.rmSync(file, { force: true });
  }
}

// The staged node_modules in place of the one in use, by two renames on
// one volume, and the old one removed. Run once every desk's window, which
// runs from node_modules, has closed; a server and a holder have loaded all
// they use of it.
export function swapDeps(root) {
  const cur = path.join(root, 'node_modules');
  const old = path.join(root, OLD);
  fs.rmSync(old, RM_RETRY);
  if (fs.existsSync(cur)) fs.renameSync(cur, old);
  fs.renameSync(path.join(root, NEXT, 'node_modules'), cur);
  fs.rmSync(path.join(root, NEXT), { recursive: true, force: true });
  // The swap is done by here: a leftover old tree (a file still held by the
  // exiting window, ENOTEMPTY) must not stop the window starting again. The
  // next swap removes it first.
  try { fs.rmSync(old, RM_RETRY); } catch {}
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
export function describe(p, { serverUp = true, windowUp = true, holderToo = false } = {}) {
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
  if (holderToo) lines.push(`holder: restarts${Array.isArray(p.holder) ? ` (${files(p.holder)} changed)` : ''}, and every session with it through restore`);
  else if (p.holder === 'unknown') lines.push('holder: started by an older server, so its code is not known; `update --holder` restarts it onto this code at a quiet moment');
  else if (p.holder) lines.push(`holder: changed (${files(p.holder)}) and left running, since every session goes with it; at a quiet moment, \`update --holder\` stops everything and restores it, unsent text included`);
  else if (serverUp) lines.push('holder: unchanged');
  return lines;
}

// What restarting the holder costs, in full: its confirmation repeats it.
export function holderCost({ sessions = 0, busy = 0 } = {}) {
  return `every session${sessions ? ` (${sessions})` : ''} restarts through restore, ${busy ? `${busy} busy now` : 'none busy now'}: history and drafts kept, a turn in progress or a pending prompt lost`;
}

// The window's update line: each part whose code on disk differs from what
// runs, what taking it in costs, and the key. `p` is a plan(); `s` what the
// cards say: sessions, busy (mid-turn or asking), outdated (on an older
// Claude Code than `installed`), whether those restart on their own, and
// whether new desk code applies on its own (autoUpdate). The window and the
// server apply on one key; the holder never does, and a new Claude Code is
// each session's own restart. Null when there is nothing.
export function notice(p, s = {}, keys = { apply: `${CMD} + u, u`, holder: `${CMD} + u, h`, restart: `${CMD} + r, r` }) {
  const applies = [];
  if (p.deps) applies.push('dependencies: npm ci, then the window and the server start again, sessions keep running');
  else {
    if (p.window || p.page) applies.push('window: reloads');
    if (p.server) applies.push('server: restarts, sessions keep running');
  }
  const holder = Array.isArray(p.holder) && p.holder.length > 0;
  const parts = [...applies];
  if (holder) parts.push(`holder: every session restarts, losing a turn in progress or a pending prompt (${s.busy ? `${s.busy} busy now` : 'none busy now'})`);
  if (s.outdated) {
    const many = s.outdated > 1;
    const n = `${s.outdated} session${many ? 's' : ''}`;
    const how = s.autoRestart === false ? `restart ${many ? 'them' : 'it'} with ${keys.restart}` : many ? 'restart on their own when idle' : 'restarts on its own when idle';
    parts.push(`Claude Code${s.installed ? ` ${s.installed}` : ''}: ${n} out of date, ${how}`);
  }
  if (!parts.length) return null;
  // Said only when the automatic apply would take all of it (auto, below).
  const onItsOwn = s.autoUpdate && !p.deps && !p.window ? ', or on its own once the window is left alone' : '';
  const how = [applies.length && `${keys.apply} applies${holder ? ' all but the holder' : ''}${onItsOwn}`, holder && `${keys.holder}: the holder`].filter(Boolean);
  const files = [...(p.window ?? []), ...(p.page ?? []), ...(p.server ?? []), ...(holder ? p.holder : [])];
  return {
    apply: applies.length > 0,
    holder,
    applies,
    line: [...parts, ...how].join(' · '),
    title: [p.deps, files.length ? `changed: ${[...new Set(files)].join(', ')}` : null].filter(Boolean).join('\n'),
  };
}

// Whether new code applies on its own now: the server asks every few
// seconds and, when it does, runs `cli.mjs update --auto`. Only at a moment
// the owner cannot be interrupted (the window not focused, or not open, and
// not used for `quietMs`), only code that has been committed and has sat in
// the checkout for `settleMs` (a pull lands in one go, an edit in progress
// does not), and only the parts that lose nothing and move nothing: the
// server, and the window's page, which reloads in place. A window that
// starts again comes in front of whatever the owner is in (Electron orders a
// window it shows ahead of other apps', showInactive too, and nothing puts it
// back), so its main code waits for the key, and its page with it, which
// runs against that code; so does npm ci, which closes the window and goes
// to the network. The holder is never this one's.
//
// The server goes without the page only when its new code declares the
// COMPAT the running page does (lib/compat.mjs): else it waits with the
// page, so the two never run at versions that draw a terminal differently.
//
// `p` is a plan(); `at` is { now, windowUp, focused, usedAt (the last key,
// click, scroll or drop in the window), seenAt (since when the checkout has
// held this code), clean (nothing uncommitted in the desk's code),
// pageCompat (what the running page declared, null when it has not),
// diskCompat (what the checkout's code declares, diskCompat()) }; `set`
// is { autoUpdate, quietMs, settleMs }. Null when nothing is to apply;
// else { apply: ['server' | 'page', ...], waits } with what waits for the
// key, or { apply: [], why, words } with why not now.
export function auto(p, at, set) {
  const windowPart = at.windowUp && (p.window || p.page);
  if (!p.server && !p.deps && !windowPart) return null;
  const not = (why, words) => ({ apply: [], why, words });
  if (!set.autoUpdate) return not('off', 'autoUpdate is off in settings.json');
  if (p.deps) return not('deps', 'the dependencies changed: npm ci waits for the key');
  if (at.windowUp && at.focused) return not('focused', 'the window is focused');
  const quiet = at.usedAt == null ? Infinity : at.now - at.usedAt;
  if (quiet < set.quietMs) return not('used', `the window was used ${Math.round(quiet / 1000)} s ago`);
  if (!at.clean) return not('uncommitted', "the checkout has uncommitted changes to the desk's code");
  if (at.now - at.seenAt < set.settleMs) return not('settling', `the checkout changed ${Math.round((at.now - at.seenAt) / 1000)} s ago`);
  const restart = at.windowUp && !!p.window;
  const apply = [p.server && 'server', at.windowUp && !p.window && p.page && 'page'].filter(Boolean);
  const waits = restart ? 'the window starts again on the key, not on its own, where it would come in front' : null;
  if (apply.length === 1 && apply[0] === 'server' && at.windowUp && at.pageCompat !== at.diskCompat) {
    return not('compat', `the server's new code needs the window's page to follow (compatibility ${at.diskCompat ?? 'unknown'}, the page's ${at.pageCompat ?? 'unknown'}): it waits for the page${restart ? ', which waits for the key' : ''}`);
  }
  return apply.length ? { apply, waits } : not('window', waits);
}

// The update line's warning when the page and the server declare different
// COMPATs (lib/compat.mjs), as after a server that restarted without the
// page: a terminal may be drawn wrong until both run the checkout's code,
// which the update key brings. Null when they agree, or when the page has
// not said yet. A server that does not declare one is older than COMPAT.
export function mismatch({ server, page }, keys = { apply: `${CMD} + u, u` }) {
  if (page == null) return null;
  const s = server ?? 0;
  if (s === page) return null;
  return {
    line: s > page ? `the window needs ${keys.apply} to match the server` : `the server needs ${keys.apply} to match the window`,
    title: `The server and the window's page are at different versions (${s} and ${page}) of what they must agree on to draw a terminal (lib/compat.mjs): a screen may be drawn wrong until both run the checkout's code.`,
  };
}

// Whether the line saying what an update did hides on its own (the window's
// update line): once it has shown for DONE_SHOWN_MS, or at the owner's
// first key since it showed (`typedAt`), unless it reports a failure or a
// part still waiting for the owner's key, which stay until clicked away.
// `shownAt` is when the window first showed it.
export const DONE_SHOWN_MS = 30000;
export function doneHides(done, { shownAt, now = Date.now(), typedAt = null }) {
  if (!done || done.failed || done.waiting || shownAt == null) return false;
  return now - shownAt >= DONE_SHOWN_MS || (typedAt != null && typedAt >= shownAt);
}
