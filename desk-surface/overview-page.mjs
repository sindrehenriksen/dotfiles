// The overview as one HTML file to read on a phone: the desk's topics, order
// and words (lib/overview.mjs), with no script and nothing loaded from
// outside. A snapshot, so it says dates rather than "today", and nothing of
// which sessions run. The command is in the README, "The topics".
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as lib from './lib/overview.mjs';
import { load, reader } from './lib/overview-file.mjs';
import { defaultDir } from './lib/client.mjs';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ENTITIES[c]);
const clock = (t) => new Date(t).toTimeString().slice(0, 5);
const line = (text, cls = '') => (text ? `<p${cls && ` class="${cls}"`}>${esc(text)}</p>` : '');
const mark = (state) => `<i class="${state}" aria-hidden="true"></i>`;

// A part whole: what the desk shows on its line and in its tip. `lead`: its
// title is the topic's name.
function part(r, t, now, lead) {
  const mine = r.state === 'you';
  const due = lib.deadlineWords(r, now, clock, lib.dateWords);
  const at = lib.source(r);
  const link = lib.href(r.link);
  // Named by the link itself: `from` may say another place than it goes to.
  const to = link && lib.source({ link });
  const open = to ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open ${to.kind === 'link' ? '' : 'in '}${esc(to.name)}</a>` : '';
  const meta = [to?.name !== at?.name && at?.name, r.product !== t.product && r.product, at?.name !== r.session && r.session].filter(Boolean).join(' · ');
  const title = lead ? '' : `<p class="title">${mine ? '' : `${mark(r.state)}<span class="sr">${r.state}: </span>`}${esc(r.title)}</p>`;
  // On a line of its own here, so it starts with a capital.
  const waits = lib.waitsWords(r).replace(/^w/, 'W');
  return [
    `<div class="part${mine ? ' mine' : ''}">`,
    title,
    due ? line(due.words, due.over ? 'due over' : 'due') : '',
    line(lib.blocksWords(r), { session: 'due', work: '' }[r.blocks] ?? 'dim'),
    line(r.advice && lib.adviceWords(r), mine ? '' : 'dim'),
    line(r.ifNothing && lib.ifNothingWords(r), 'dim'),
    line(waits, 'dim'),
    r.link && !link ? line(r.link, 'path') : '',
    open || meta ? `<div class="meta">${open}${meta ? `<span>${esc(meta)}</span>` : ''}</div>` : '',
    '</div>',
  ].join('');
}

function topic(t, now) {
  const all = [...t.yours, ...t.rest];
  const whole = (r) => part(r, t, now);
  // A single part under a name of its own has the mark on its line.
  const marked = t.state !== 'you' && (t.alone || all.length > 1);
  const name = `<h3>${marked ? `${mark(t.state)}<span class="sr">${t.state}: </span>` : ''}${esc(t.alone ? all[0].title : t.name)}</h3>`;
  if (t.alone) return `<section class="${t.state}">${name}${part(all[0], t, now, true)}</section>`;
  let rest = t.rest.map(whole).join('');
  // One part takes no more room than the fold that would hide it.
  if (t.rest.length > 1) {
    const each = lib.STATES.map((s) => [s, t.rest.filter((r) => r.state === s).length]).filter(([, n]) => n);
    const many = `${t.rest.length} ${t.yours.length ? 'other ' : ''}parts`;
    rest = `<details><summary>${many}: ${each.map(([s, n]) => `${n} ${s}`).join(', ')}</summary>${rest}</details>`;
  }
  return `<section class="${t.state}">${name}${t.yours.map(whole).join('')}${rest}</section>`;
}

function head(data, now) {
  const age = lib.freshness(data, now);
  const when = `${lib.dateWords(age.at)} ${clock(age.at)}`;
  const written = {
    file: `Written ${when}`,
    none: `File changed ${when}. It does not say when it was written.`,
    ahead: `File changed ${when}. The time it gives is later than that.`,
  }[age.said];
  return `<header><h1>Topics</h1><p class="dim">${written}</p></header>`;
}

// The whole page, from what lib/overview.mjs's parse gave and the file's own
// time (`mtime`).
export function page(data, now = Date.now()) {
  const all = lib.topics(data.rows, []);
  const counts = lib.tally(all, lib.freshness(data, now).at, now, lib.dateWords)
    .map((c) => `<li class="${c.state}">${mark(c.state)}<b>${c.n}</b> ${esc(c.words)}</li>`)
    .join('');
  const problems = data.problems.length ? `<details class="problems"><summary>${esc(lib.cantUse(data.problems.length))}</summary><ul>${data.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></details>` : '';
  const groups = lib.arrange(all).map((g) => `<h2>${esc(g.name)}</h2>${g.topics.map((t) => topic(t, now)).join('\n')}`);
  const body = data.rows.length ? `<ul class="counts">${counts}</ul>${problems}${groups.join('\n')}` : `${problems}<p>The file has no rows.</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Topics</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${head(data, now)}
${body}
</main>
</body>
</html>
`;
}

// The marks are the desk's shapes (app/topics.css).
const STYLE = `
:root { --bg: #f4f2ed; --card: #fff; --fg: #1d2025; --dim: #5d646c; --line: #dedad2; --ask: #e3a300; --due: #8a5a00; --down: #b3261e; --link: #0a5cad; --stage: #4b7f8c; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #15181d; --card: #1e2229; --fg: #e6e1d6; --dim: #9aa0a7; --line: #333941; --ask: #fabd2f; --due: #fabd2f; --down: #ff8a7a; --link: #8ec7ff; --stage: #83a598; }
}
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 1rem/1.45 -apple-system, system-ui, sans-serif; overflow-wrap: anywhere; }
main { max-width: 40rem; margin: 0 auto; padding: 1rem .75rem 3rem; }
h1, h2, h3, p, ul { margin: 0; padding: 0; }
h1 { font-size: 1.5rem; }
h2 { margin: 1.75rem .25rem .5rem; font-size: .875rem; color: var(--dim); text-transform: uppercase; letter-spacing: .04em; }
h3 { font-size: 1.0625rem; }
ul.counts { display: flex; flex-wrap: wrap; gap: .25rem 1rem; margin-top: .75rem; list-style: none; }
.counts b { font-size: 1.125rem; }
section { margin-bottom: .5rem; padding: .75rem; background: var(--card); border: 1px solid var(--line); border-radius: 10px; }
section.you { border-left: 4px solid var(--ask); }
.part { margin-top: .5rem; }
.part + .part { margin-top: .75rem; padding-top: .75rem; border-top: 1px solid var(--line); }
.part > p + p { margin-top: .125rem; }
.mine .title { font-weight: 600; }
/* A title that wraps stays clear of its mark. */
h3:has(> i), .part:not(.mine) .title { padding-left: 1.125rem; text-indent: -1.125rem; }
.dim { color: var(--dim); }
.due { font-weight: 600; color: var(--due); }
.over { color: var(--down); }
.path { font: .875rem/1.45 ui-monospace, monospace; color: var(--dim); }
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0 .75rem; margin-top: .25rem; font-size: .875rem; color: var(--dim); }
.meta a { display: inline-flex; align-items: center; min-height: 2.75rem; padding: 0 .875rem; border: 1px solid var(--line); border-radius: 8px; color: var(--link); font-size: 1rem; text-decoration: none; }
summary { min-height: 2.75rem; padding: .6875rem 0; box-sizing: border-box; color: var(--dim); cursor: pointer; }
section > details { margin: .75rem 0 -.75rem; padding-bottom: .25rem; border-top: 1px solid var(--line); }
details[open] > summary + .part { margin-top: 0; }
.problems { margin-top: .75rem; padding: 0 .75rem; border-left: 4px solid var(--down); background: var(--card); }
.problems ul { padding: 0 0 .75rem 1.125rem; }
i { display: inline-block; width: .625rem; height: .625rem; margin-right: .5rem; box-sizing: border-box; }
i.you { background: var(--ask); border-radius: 3px; }
i.moving { border: 2px solid var(--fg); border-radius: 50%; }
i.waiting { width: .5625rem; height: .5625rem; background: var(--stage); border-radius: 1px; transform: rotate(45deg); }
i.live { background: var(--dim); border-radius: 50%; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
`;

// The git folder that a repo and its worktrees share, as seen from `dir`, or
// null outside any repo.
function repoOf(dir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir, env: { ...env, LC_ALL: 'C' }, encoding: 'utf8' });
  if (r.status === 0) return fs.realpathSync.native(r.stdout.trim());
  if (r.status === 128 && r.stderr.includes('not a git repository')) return null;
  throw new Error(`Nothing is written, since git can't say which repo ${dir} is in: ${r.error?.message ?? r.stderr.trim()}`);
}

function isFolder(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// Whether `file` would be written into this script's repo or a worktree of it,
// whatever links lead there.
function inRepo(file) {
  let at = path.dirname(file);
  while (!isFolder(at) && at !== path.dirname(at)) at = path.dirname(at);
  const theirs = repoOf(fs.realpathSync.native(at));
  return theirs !== null && theirs === repoOf(path.dirname(fileURLToPath(import.meta.url)));
}

// The rows of the file named, else of the one the desk's settings name.
function input(given) {
  if (given) {
    const file = path.resolve(given);
    try {
      return { file, data: load(file) };
    } catch (e) {
      throw new Error(`${file} can't be read: ${e.code === 'ENOENT' ? 'there is no file there' : e.message}`);
    }
  }
  const { unset, error, data, file, settings } = reader(defaultDir())();
  if (unset) throw new Error(`No overview file is set in ${settings}`);
  // With no file, the error is about the settings and says so itself.
  if (error) throw new Error(file ? `${file} can't be read: ${error}` : error);
  return { file, data };
}

function main(args) {
  if (args.length > 2 || args.some((a) => a.startsWith('-'))) throw new Error('Usage: node overview-page.mjs [overview.json [page.html]]');
  const { file, data } = input(args[0]);
  const out = path.resolve(args[1] ?? path.join(path.dirname(file), 'topics.html'));
  // The repo is public, and the rows are not.
  if (inRepo(out)) throw new Error(`${out} is inside the dotfiles repo, which is public: name a path outside it`);
  if (fs.existsSync(out) && fs.statSync(out).ino === fs.statSync(file).ino) throw new Error(`${out} is the overview file itself`);
  // Moved into place, so a link there is replaced and not followed.
  const beside = `${out}.${process.pid}`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(beside, page(data), { mode: 0o600 });
  try {
    fs.renameSync(beside, out);
  } catch (e) {
    fs.unlinkSync(beside);
    throw e;
  }
  console.log(out);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
