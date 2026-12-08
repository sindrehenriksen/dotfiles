#!/usr/bin/env node
// New code while sessions run, and restarting sessions in place, on scratch
// sessions in a scratch copy of this checkout (the copy's code is changed,
// never this one's):
//
//   A  update after a server and a page change: no session lost, unsent
//      text kept, a turn in progress carries on, the window reloads its
//      page; the time until a card can type again
//   B  a holder change: said and left running by `update`; `update
//      --holder` brings everything back by stop and restore
//   C  `restart` in place: history and unsent text kept, and how long
//   D  automatic restart: one stale session, idle past a short threshold,
//      restarts once; a stale one on the stage and one being typed into
//      are left alone
//
//   node measure/update.mjs [--out runs/<name>]
//
// Sessions start through the login shell, as hosted ones do. Staleness is
// made for chosen sessions only: session-stale.sh runs through a wrapper
// that points it at a stand-in `claude` reporting another version.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { parseArgs, evidence, harness, scratchSession, scratchRoot, sleep, alive, finish, transcript } from './rig.mjs';
import { ROOT } from '../lib/update.mjs';

const opt = parseArgs(process.argv.slice(2), {});
const ev = evidence(opt.out || path.join(ROOT, 'runs', `update-${Date.now()}`));
const root = fs.realpathSync(scratchRoot('update'));
const copy = path.join(root, 'checkout', 'desk-surface');
const state = path.join(root, 'state');
const result = { root };
delete process.env.RESTARTABLE_FORCE;
delete process.env.RESTART_SESSION_FORCE;

// The copy: this checkout's code, node_modules linked, the session tools
// beside it as in the repo.
fs.cpSync(ROOT, copy, { recursive: true, filter: (src) => !/\/(node_modules|runs)(\/|$)/.test(src.slice(ROOT.length)) });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(copy, 'node_modules'));
fs.symlinkSync(path.join(ROOT, '..', 'claude'), path.join(root, 'checkout', 'claude'));
const touch = (rel) => fs.appendFileSync(path.join(copy, rel), `\n// changed by measure/update.mjs at ${Date.now()}\n`);

// Staleness for the ids listed in stale-ids only.
const staleIds = path.join(root, 'stale-ids');
fs.writeFileSync(staleIds, '');
fs.writeFileSync(path.join(root, 'fake-claude'), '#!/bin/sh\necho "9.9.9 (Claude Code)"\n', { mode: 0o755 });
fs.writeFileSync(
  path.join(root, 'stale.sh'),
  `#!/bin/bash\nfor a in "$@"; do grep -qx -- "$a" '${staleIds}' && export SESSION_STALE_CLAUDE_BIN='${root}/fake-claude'; done\nexec '${path.join(root, 'checkout', 'claude', 'session-stale.sh')}' "$@"\n`,
  { mode: 0o755 },
);
process.env.DESK_SURFACE_STALE_BIN = path.join(root, 'stale.sh');
fs.mkdirSync(state, { recursive: true });
const settings = (s) => fs.writeFileSync(path.join(state, 'settings.json'), JSON.stringify(s));
settings({ autoRestart: false });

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
const ids = ['s1', 's2', 's3', 's4'];
const sess = {};
for (const id of ids) sess[id] = await scratchSession(h, root, id, ev, { shell: process.env.SHELL || '/bin/zsh' });
const cwds = ids.map((id) => sess[id].cwd);
let win = null;
const cleanup = async () => {
  win?.kill();
  console.log(JSON.stringify(await finish(await client(state).catch(() => c), root, cwds).catch((x) => x.message)));
};
process.on('unhandledRejection', async (e) => {
  console.error(e);
  ev.log('error', { error: String(e?.stack || e) });
  await cleanup();
  process.exit(1);
});

const idle = (id, ms = 90000) => h.until(id, (s) => s.state === 'idle', ms);
for (const id of ['s1', 's2', 's3']) await h.act(id, 'reply', { text: `In one short sentence, say what ${id} is for. No tools.` });
for (const id of ['s1', 's2', 's3']) await idle(id);
const box = async (id) => (await h.read(id)).state.box?.text ?? null;
const pids = async () => Object.fromEntries((await c.call({ op: 'holder-list' })).sessions.map((s) => [s.id, s.pid]));

// --- A: a server and a page change ---
const DRAFT = 'a draft kept across the update';
await h.keys('s1', DRAFT);
await h.act('s2', 'reply', { text: 'Write a 600-word story about a night ferry. No tools.' });
await h.until('s2', (s) => s.state === 'working', 20000, 100);
// A window, off screen and never shown, so the page's part is seen too.
win = spawn(path.join(copy, 'node_modules', '.bin', 'electron'), [path.join(copy, 'app', 'main.mjs'), '--dir', state, '--shot', path.join(root, 'shot.png'), '--size', '900x600', '--wait', '45000'], { stdio: 'ignore' });
for (let i = 0; i < 100 && !events().some((e) => e.event === 'window-hello'); i++) await sleep(200);
await sleep(1500);
const beforeA = { holder: holderPid(), pids: await pids(), s1box: await box('s1') };
touch('lib/claude.mjs');
touch('app/renderer.js');
const dryA = cli('update', '--dry-run');
const t0 = Date.now();
const upA = cli('update');
await reconnect();
const typed = await h.act('s3', 'reply', { text: 'Reply with only the word typed.' });
const typeMs = Date.now() - t0;
await sleep(2500);
const evA = events();
result.A = {
  dryRun: dryA.out.split('\n'),
  update: upA.out.split('\n'),
  updateMs: upA.ms,
  untilTypesAgainMs: typeMs,
  typedOk: typed.ok,
  typedReason: typed.reason,
  holderKept: holderPid() === beforeA.holder,
  sessionsKept: JSON.stringify(await pids()) === JSON.stringify(beforeA.pids),
  unsentKept: (await box('s1')) === beforeA.s1box && beforeA.s1box === DRAFT,
  s2StillWorking: (await h.read('s2')).state.state === 'working',
  windowReload: evA.find((e) => e.event === 'window-reload')?.files ?? null,
  windowReloadedMs: evA.find((e) => e.event === 'window-reloaded')?.ms ?? null,
};
ev.log('A', result.A);
console.log(JSON.stringify({ A: result.A }));
const s2done = await idle('s2', 120000);
result.A.s2FinishedUnderNewServer = !s2done.timedOut;
win.kill();
win = null;

// --- B: a holder change ---
await idle('s3');
touch('lib/wire.mjs');
const beforeB = { holder: holderPid(), pids: await pids() };
const dryB = cli('update', '--dry-run');
const upB = cli('update');
await reconnect();
const holderLeft = holderPid() === beforeB.holder && JSON.stringify(await pids()) === JSON.stringify(beforeB.pids);
const tB = Date.now();
const fullB = cli('update', '--holder');
await reconnect();
const afterB = await pids();
for (const id of ids) await idle(id, 60000);
result.B = {
  dryRun: dryB.out.split('\n'),
  updateLeftHolder: holderLeft,
  updateOut: upB.out.split('\n'),
  holderUpdate: fullB.out.split('\n'),
  holderUpdateMs: Date.now() - tB,
  holderNew: holderPid() !== beforeB.holder,
  allBack: ids.every((id) => afterB[id] && afterB[id] !== beforeB.pids[id]),
  unsentBack: (await box('s1')) === DRAFT,
  dryRunAfter: cli('update', '--dry-run').out.split('\n'),
};
ev.log('B', result.B);
console.log(JSON.stringify({ B: result.B }));

// --- C: restart in place ---
const recs = () => JSON.parse(fs.readFileSync(path.join(state, 'restore.json'), 'utf8')).sessions;
const linesOf = (id) => transcript(sess[id].cwd).records.length;
const beforeC = { sid: recs().s1.sessionId, lines: linesOf('s1'), pid: (await pids()).s1 };
const rC = cli('restart', '--id', 's1');
await reconnect();
await sleep(1000);
result.C = {
  result: (() => {
    try {
      return JSON.parse(rC.out.split('\n')[0]);
    } catch {
      return rC.out;
    }
  })(),
  cliMs: rC.ms,
  sameSession: recs().s1.sessionId === beforeC.sid,
  newProcess: (await pids()).s1 !== beforeC.pid,
  historyKept: linesOf('s1') >= beforeC.lines,
  unsentBack: (await box('s1')) === DRAFT,
  busyRefused: null,
};
// A busy session is refused, untouched.
await h.act('s4', 'reply', { text: 'Write a 400-word story about a lighthouse keeper. No tools.' });
await h.until('s4', (s) => s.state === 'working', 20000, 100);
const p4 = (await pids()).s4;
const busy = cli('restart', '--id', 's4');
result.C.busyRefused = { out: busy.out.split('\n')[0], untouched: (await pids()).s4 === p4 };
ev.log('C', result.C);
console.log(JSON.stringify({ C: result.C }));
await idle('s4', 120000);

// --- D: automatic restart ---
fs.writeFileSync(staleIds, ['s1', 's2', 's3'].map((id) => recs()[id].sessionId).join('\n') + '\n');
await c.call({ op: 'stage', id: 's2' });
let typing = true;
(async () => {
  for (let i = 0; typing; i++) {
    await h.keys('s3', i % 2 ? '\x7f' : 'x').catch(() => {});
    await sleep(4000);
  }
})();
const beforeD = await pids();
const tD = Date.now();
settings({ autoRestart: true, autoRestartIdleMinutes: 20 / 60, staleCheckSeconds: 3 });
let auto = [];
for (let i = 0; i < 150; i++) {
  await sleep(1000);
  auto = events().filter((e) => e.event === 'restart' && e.auto && new Date(e.t).getTime() >= tD);
  if (auto.length) break;
}
// Long enough for a second restart, or one of the others, to show.
await sleep(45000);
typing = false;
auto = events().filter((e) => e.event === 'restart' && e.auto && new Date(e.t).getTime() >= tD);
const cards = (await c.call({ op: 'cards' })).cards;
const afterD = await pids();
result.D = {
  autoRestarts: auto.map((e) => ({ id: e.id, outcome: e.outcome, why: e.why, reasons: e.reasons, msAfterStart: new Date(e.t).getTime() - tD, ms: e.ms, textBack: e.textBack })),
  s1RestartedOnce: auto.filter((e) => e.id === 's1' && e.outcome === 'restarted').length === 1,
  s1Card: cards.find((x) => x.id === 's1')?.restarted ?? null,
  s1UnsentBack: (await box('s1')) === DRAFT,
  s1HistoryKept: linesOf('s1') >= beforeC.lines,
  stagedLeftAlone: afterD.s2 === beforeD.s2,
  typedLeftAlone: afterD.s3 === beforeD.s3,
  notStaleLeftAlone: afterD.s4 === beforeD.s4,
  staleHints: Object.fromEntries(cards.filter((x) => x.kind === 'claude').map((x) => [x.id, x.stale])),
};
settings({ autoRestart: false });
ev.log('D', result.D);
console.log(JSON.stringify({ D: result.D }));

fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
fs.copyFileSync(path.join(state, 'events.log'), path.join(ev.dir, 'desk-events.log'));
await cleanup();
console.log(JSON.stringify({ leftRunning: execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(root)).length }));
