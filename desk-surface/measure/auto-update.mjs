#!/usr/bin/env node
// What an update keeps, on scratch sessions in a scratch copy of this
// checkout (the copy's code is changed, never this one's), with a window
// off screen and never shown:
//
//   A  `update` after a server, a page and a window change: the sessions and
//      the holder, a Claude Code session's unsent text, the notes editor's
//      unsaved edit (in insert mode, mid-line), places, the stage, the card
//      typed into, and where the window is
//   B  the same changes applied on their own: deferred while the window
//      was just used and while the change is uncommitted, then the server
//      and the page applied, the same things kept; a window change waits
//      for the key, the server going on its own, unless its change needs
//      the page to follow (lib/compat.mjs), when it waits with the window
//
//   node measure/auto-update.mjs [--out runs/<name>]
//
// The window is typed into through its own input path
// (main.mjs, --press), so the card typed into is the window's own state.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { parseArgs, evidence, harness, scratchSession, scratchRoot, scratchNotes, sleep, finish } from './rig.mjs';
import { ROOT } from '../lib/update.mjs';

const opt = parseArgs(process.argv.slice(2), {});
const ev = evidence(opt.out || path.join(ROOT, 'runs', `auto-update-${Date.now()}`));
const root = fs.realpathSync(scratchRoot('au'));
const copy = path.join(root, 'checkout', 'desk-surface');
const state = path.join(root, 'state');
const result = { root };
delete process.env.RESTART_SESSION_FORCE;

fs.cpSync(ROOT, copy, { recursive: true, filter: (src) => !/\/(node_modules|runs)(\/|$)/.test(src.slice(ROOT.length)) });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(copy, 'node_modules'));
fs.symlinkSync(path.join(ROOT, '..', 'claude'), path.join(root, 'checkout', 'claude'));
const touch = (rel) => fs.appendFileSync(path.join(copy, rel), `\n// changed by measure/auto-update.mjs at ${Date.now()}\n`);
// The copy is a repository of its own: the automatic update takes in only
// committed code. No hooks, no signing: it is nobody's history.
const git = (...a) => execFileSync('git', ['-C', path.join(root, 'checkout'), '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=check', '-c', 'user.email=check@localhost', ...a], { encoding: 'utf8' });
git('init', '-q');
fs.appendFileSync(path.join(root, 'checkout', '.git', 'info', 'exclude'), 'node_modules\nclaude\n');
const commit = (msg) => (git('add', '-A'), git('commit', '-q', '-m', msg));
commit('scratch copy');
const notesFile = scratchNotes(root, state);
const notesBefore = fs.readFileSync(notesFile, 'utf8');

fs.mkdirSync(state, { recursive: true });
const settings = (s) => fs.writeFileSync(path.join(state, 'settings.json'), JSON.stringify(s));
settings({ autoRestart: false, autoUpdate: false });
// Where the window was, as a move by hand saves it; the notes in place 0,
// for Opt + its key to type into their card.
const BOUNDS = { x: 40, y: 50, width: 1200, height: 800 };
fs.writeFileSync(path.join(state, 'desk.json'), JSON.stringify({ v: 4, slots: [...ids, ...Array(9 - ids.length).fill(null), 'notes'], win: { bounds: BOUNDS, display: null } }));

const { client, startServer } = await import(path.join(copy, 'lib', 'client.mjs'));
const cli = (...args) => {
  const t = Date.now();
  let out;
  try {
    out = execFileSync(process.execPath, [path.join(copy, 'cli.mjs'), ...args, '--dir', state], { encoding: 'utf8', timeout: 240000 });
  } catch (e) {
    out = `${e.stdout ?? ''}${e.stderr ?? ''}exit ${e.status}`;
  }
  return { out: out.trim(), ms: Date.now() - t };
};
const events = () => fs.readFileSync(path.join(state, 'events.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const holderPid = () => JSON.parse(fs.readFileSync(path.join(state, 'holder.json'), 'utf8')).pid;

await startServer(state);
let c = await client(state);
let h = harness(c);
const reconnect = async () => {
  c = await client(state);
  h = harness(c);
};
const ids = ['s1', 's2'];
const sess = {};
for (const id of ids) sess[id] = await scratchSession(h, root, id, ev, { shell: process.env.SHELL || '/bin/zsh' });
const cwds = ids.map((id) => sess[id].cwd);
let win = null;
// A window started again by an update is not this script's child: each
// says its pid to the server.
const windowPids = () => [...new Set(events().filter((e) => e.event === 'window-hello').map((e) => e.pid))];
const cleanup = async () => {
  win?.kill();
  for (const pid of windowPids()) {
    try {
      process.kill(pid);
    } catch {}
  }
  await sleep(500);
  console.log(JSON.stringify(await finish(await client(state).catch(() => c), root, cwds).catch((x) => x.message)));
};
process.on('unhandledRejection', async (e) => {
  console.error(e);
  ev.log('error', { error: String(e?.stack || e) });
  await cleanup();
  process.exit(1);
});

const box = async (id) => (await h.read(id)).state.box?.text ?? null;
const pids = async () => Object.fromEntries((await c.call({ op: 'holder-list' })).sessions.map((s) => [s.id, s.pid]));
const screenText = async (id) => (await h.read(id)).screen.lines.join('\n');
const lastStage = () => events().filter((e) => e.event === 'stage').pop() ?? null;
const shownBounds = () => events().filter((e) => e.event === 'window-shown').map((e) => e.bounds ?? null);

// --- A: what `update` keeps ---
const DRAFT = { s1: 'a draft on the stage', s2: 'a draft on a card' };
for (const id of ids) await h.keys(id, DRAFT[id]);
await h.until('notes', (_s, screen) => screen.lines.some((l) => l.includes('harbour office')), 30000);
// The stage: s1. The notes' card is typed into, left in insert
// mode mid-line, as the owner would leave a thought half written.
const EDIT = 'unsaved thought from the check';
const shot = path.join(root, 'shot-a.png');
const args = [path.join(copy, 'app', 'main.mjs'), '--dir', state, '--shot', shot, '--placement', '--stage', 's1', '--wait', '5000', '--gap', '400', '--after', '70000', '--press', `Opt+Digit7,Text:Go${EDIT}`];
win = spawn(path.join(copy, 'node_modules', '.bin', 'electron'), args, { stdio: ['ignore', 'pipe', 'pipe'] });
let winOut = '';
win.stdout.on('data', (d) => (winOut += d));
for (let i = 0; i < 100 && lastStage()?.typing !== 'notes'; i++) await sleep(200);
await h.until('notes', (_s, screen) => screen.lines.some((l) => l.includes(EDIT)), 15000);
await sleep(1500);
const before = {
  holder: holderPid(),
  pids: await pids(),
  boxes: Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await box(id)]))),
  notesShows: (await screenText('notes')).includes(EDIT),
  notesInsert: /-- INSERT --/.test(await screenText('notes')),
  notesFileHasEdit: fs.readFileSync(notesFile, 'utf8').includes(EDIT),
  stage: lastStage(),
  desk: JSON.parse(fs.readFileSync(path.join(state, 'desk.json'), 'utf8')),
  bounds: shownBounds(),
};
ev.log('A-before', before);
for (const f of ['lib/claude.mjs', 'app/renderer.js', 'app/main.mjs']) touch(f);
const dry = cli('update', '--dry-run');
const tA = Date.now();
const up = cli('update');
await reconnect();
// The window starts again; wait until the new one has told the server what
// it stages and types into.
for (let i = 0; i < 150; i++) {
  const relaunched = events().some((e) => e.event === 'window-start' && new Date(e.t).getTime() > tA);
  if (relaunched && events().some((e) => e.event === 'stage' && new Date(e.t).getTime() > tA + 1000)) break;
  await sleep(200);
}
await sleep(3000);
const after = {
  holder: holderPid(),
  pids: await pids(),
  boxes: Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await box(id)]))),
  notesShows: (await screenText('notes')).includes(EDIT),
  notesInsert: /-- INSERT --/.test(await screenText('notes')),
  notesFileHasEdit: fs.readFileSync(notesFile, 'utf8').includes(EDIT),
  stage: lastStage(),
  desk: JSON.parse(fs.readFileSync(path.join(state, 'desk.json'), 'utf8')),
  bounds: shownBounds(),
};
const evA = events().filter((e) => new Date(e.t).getTime() >= tA);
result.A = {
  dryRun: dry.out.split('\n'),
  update: up.out.split('\n'),
  updateMs: up.ms,
  holderKept: after.holder === before.holder,
  sessionsKept: JSON.stringify(after.pids) === JSON.stringify(before.pids),
  unsentKept: ids.every((id) => after.boxes[id] === DRAFT[id] && before.boxes[id] === DRAFT[id]),
  boxes: after.boxes,
  notesEditKept: before.notesShows && after.notesShows,
  notesStillInInsert: before.notesInsert && after.notesInsert,
  notesFileWritten: { before: before.notesFileHasEdit, after: after.notesFileHasEdit },
  placesKept: JSON.stringify(after.desk.slots) === JSON.stringify(before.desk.slots),
  slots: after.desk.slots,
  stage: { before: before.stage, after: after.stage },
  stageKept: after.stage?.id === before.stage?.id,
  typingKept: after.stage?.typing === before.stage?.typing && before.stage?.typing === 'notes',
  bounds: after.bounds,
  windowRelaunched: evA.some((e) => e.event === 'window-relaunch'),
  focusReports: evA.filter((e) => e.event === 'key-dropped').length,
};
ev.log('A', result.A);
console.log(JSON.stringify({ A: result.A }, null, 1));
fs.writeFileSync(path.join(ev.dir, 'notes-file-after.md'), fs.readFileSync(notesFile, 'utf8'));
result.notesFileChanged = fs.readFileSync(notesFile, 'utf8') !== notesBefore;

commit('the changes A took in');

// --- B: applied on its own ---
const since = (t, name) => events().filter((e) => e.event === name && new Date(e.t).getTime() >= t);
const waitFor = async (pred, ms) => {
  for (let i = 0; i < ms / 500; i++) {
    const x = pred();
    if (x) return x;
    await sleep(500);
  }
  return null;
};
for (const pid of windowPids()) {
  try {
    process.kill(pid);
  } catch {}
}
await sleep(1000);
const shotB = path.join(root, 'shot-b.png');
win = spawn(path.join(copy, 'node_modules', '.bin', 'electron'), [path.join(copy, 'app', 'main.mjs'), '--dir', state, '--shot', shotB, '--placement', '--stage', 's1', '--wait', '5000', '--after', '400000', '--press', 'Opt+Digit7'], { stdio: 'ignore' });
const tB = Date.now();
await waitFor(() => since(tB, 'stage').find((e) => e.typing === 'notes'), 30000);
settings({ autoRestart: false, autoUpdate: true, autoUpdateQuietMinutes: 0.5 });
const beforeB = { holder: holderPid(), pids: await pids(), boxes: Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await box(id)]))) };
touch('lib/claude.mjs');
touch('app/renderer.js');
const used = await waitFor(() => since(tB, 'auto-update-deferred').find((e) => e.why === 'used'), 40000);
const uncommitted = await waitFor(() => since(tB, 'auto-update-deferred').find((e) => e.why === 'uncommitted'), 60000);
commit('a server and a page change');
const applied = await waitFor(() => since(tB, 'auto-update')[0], 120000);
await waitFor(() => since(tB, 'window-reloaded')[0], 30000);
await reconnect();
await sleep(3000);
const doneB1 = JSON.parse(fs.readFileSync(path.join(state, 'update-done.json'), 'utf8'));
result.B1 = {
  deferredUsed: used?.words ?? null,
  deferredUncommitted: !!uncommitted,
  applied: applied && { apply: applied.apply, waits: applied.waits ?? null, usedAgoS: applied.usedAgoS },
  done: doneB1,
  holderKept: holderPid() === beforeB.holder,
  sessionsKept: JSON.stringify(await pids()) === JSON.stringify(beforeB.pids),
  unsentKept: ids.every((id) => beforeB.boxes[id] === DRAFT[id]) && JSON.stringify(Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await box(id)])))) === JSON.stringify(beforeB.boxes),
  notesEditKept: (await screenText('notes')).includes(EDIT),
  windowReloaded: since(tB, 'window-reload').length > 0,
  windowRelaunched: since(tB, 'window-relaunch').length > 0,
  stageAfter: lastStage(),
  deferrals: since(tB, 'auto-update-deferred').map((e) => e.why),
};
ev.log('B1', result.B1);
console.log(JSON.stringify({ B1: result.B1 }, null, 1));

const tB2 = Date.now();
touch('app/main.mjs');
touch('lib/claude.mjs');
commit('a window and a server change');
const applied2 = await waitFor(() => since(tB2, 'auto-update')[0], 150000);
await waitFor(() => since(tB2, 'update').some((e) => /^done in/.test(e.line)), 30000);
await reconnect();
await sleep(3000);
result.B2 = {
  applied: applied2 && { apply: applied2.apply, waits: applied2.waits ?? null },
  done: JSON.parse(fs.readFileSync(path.join(state, 'update-done.json'), 'utf8')),
  windowRelaunched: since(tB2, 'window-relaunch').length > 0,
  sessionsKept: JSON.stringify(await pids()) === JSON.stringify(beforeB.pids),
  dryRunAfter: cli('update', '--dry-run').out.split('\n'),
  deferrals: since(tB2, 'auto-update-deferred').map((e) => e.why),
};
ev.log('B2', result.B2);
console.log(JSON.stringify({ B2: result.B2 }, null, 1));
await sleep(16000);
result.B2.notTriedAgain = since(tB2, 'auto-update').length === 1;

// B3: a window and a server change the page must follow (lib/compat.mjs):
// the window waits for the key, so the server waits with it.
const tB3 = Date.now();
const compatFile = path.join(copy, 'lib', 'compat.mjs');
fs.writeFileSync(compatFile, fs.readFileSync(compatFile, 'utf8').replace(/^export const COMPAT = (\d+);/m, (_m, n) => `export const COMPAT = ${Number(n) + 1};`));
touch('app/main.mjs');
touch('lib/claude.mjs');
commit('a window and a server change the page must follow');
const compatWait = await waitFor(() => since(tB3, 'auto-update-deferred').find((e) => e.why === 'compat'), 150000);
await sleep(20000);
result.B3 = {
  deferred: compatWait?.words ?? null,
  applied: since(tB3, 'auto-update').length > 0,
  serverStarts: since(tB3, 'server-start').length,
  deferrals: since(tB3, 'auto-update-deferred').map((e) => e.why),
};
ev.log('B3', result.B3);
console.log(JSON.stringify({ B3: result.B3 }, null, 1));

fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
fs.copyFileSync(path.join(state, 'events.log'), path.join(ev.dir, 'desk-events.log'));
for (const f of [shot, shotB]) if (fs.existsSync(f)) fs.copyFileSync(f, path.join(ev.dir, path.basename(f)));
await cleanup();
console.log(JSON.stringify({ leftRunning: execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(root)).length }));
