#!/usr/bin/env node
// The update line, seen: scratch sessions over a scratch copy of this
// checkout, whose window, server and holder code is changed in turn (never
// this checkout's), with an off-screen window shot at each step:
//
//   window  app/renderer.js changed after the window started: the line,
//           the armed update, and what applying did
//   server  lib/claude.mjs changed under the running server: the same
//   holder  holder.mjs changed: the line with how many are busy, the armed
//           update offering the holder, its confirmation, the refusal with
//           a session at a permission prompt, and the restart confirmed again
//
// One session runs a stand-in older Claude Code, so the line names it too.
//
//   node measure/update-line.mjs [--out runs/slice-6-update]
//
// Each window renders off screen and is never shown (--shot), so it neither
// takes focus nor comes in front of anything.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs, evidence, harness, scratchSession, scratchRoot, sleep, finish } from './rig.mjs';
import { ROOT } from '../lib/update.mjs';

const opt = parseArgs(process.argv.slice(2), {});
const ev = evidence(path.resolve(opt.out || path.join(ROOT, 'runs', `update-line-${Date.now()}`)));
// A short name: the window's socket path under it must fit macOS's 104 bytes.
const root = fs.realpathSync(scratchRoot('upline'));
const copy = path.join(root, 'checkout', 'desk-surface');
const state = path.join(root, 'state');
delete process.env.RESTART_SESSION_FORCE;

fs.cpSync(ROOT, copy, { recursive: true, filter: (src) => !/\/(node_modules|runs)(\/|$)/.test(src.slice(ROOT.length)) });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(copy, 'node_modules'));
fs.symlinkSync(path.join(ROOT, '..', 'claude'), path.join(root, 'checkout', 'claude'));
const touch = (rel) => fs.appendFileSync(path.join(copy, rel), `\n// changed by measure/update-line.mjs at ${Date.now()}\n`);

// An older Claude Code for the ids in stale-ids only.
const staleIds = path.join(root, 'stale-ids');
fs.writeFileSync(path.join(root, 'fake-claude'), '#!/bin/sh\necho "9.9.9 (Claude Code)"\n', { mode: 0o755 });
fs.writeFileSync(
  path.join(root, 'stale.sh'),
  `#!/bin/bash\nfor a in "$@"; do grep -qx -- "$a" '${staleIds}' && export SESSION_STALE_CLAUDE_BIN='${root}/fake-claude'; done\nexec '${path.join(root, 'checkout', 'claude', 'session-stale.sh')}' "$@"\n`,
  { mode: 0o755 },
);
process.env.DESK_SURFACE_STALE_BIN = path.join(root, 'stale.sh');
fs.mkdirSync(state, { recursive: true });
// Automatic restarts on, as by default, but never within the run.
fs.writeFileSync(path.join(state, 'settings.json'), JSON.stringify({ autoRestart: true, autoRestartIdleMinutes: 600, staleCheckSeconds: 3 }));

const { client, startServer } = await import(path.join(copy, 'lib', 'client.mjs'));
await startServer(state);
const c = await client(state);
const h = harness(c);
const ids = ['s1', 's2', 's3'];
const sess = {};
for (const id of ids) sess[id] = await scratchSession(h, root, id, ev, { shell: process.env.SHELL || '/bin/zsh' });
const cwds = ids.map((id) => sess[id].cwd);
const events = () => fs.readFileSync(path.join(state, 'events.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const recs = () => JSON.parse(fs.readFileSync(path.join(state, 'restore.json'), 'utf8')).sessions;
fs.writeFileSync(staleIds, `${recs().s3.sessionId}\n`);

const cleanup = async () => console.log(JSON.stringify(await finish(await client(state), root, cwds).catch((x) => x.message)));
process.on('unhandledRejection', async (e) => {
  console.error(e);
  ev.log('error', { error: String(e?.stack || e) });
  await cleanup();
  process.exit(1);
});

// A session with no transcript yet has no staleness to read.
for (const id of ['s1', 's3']) await h.act(id, 'reply', { text: 'In one short sentence, say what a ferry timetable is for. No tools.' });
for (const id of ['s1', 's3']) await h.until(id, (s) => s.state === 'idle', 90000);
for (let i = 0; i < 60 && !(await c.call({ op: 'cards' })).cards.find((x) => x.id === 's3')?.stale; i++) await sleep(1000);
// A pending prompt: what a holder restart would lose.
await h.act('s2', 'reply', { text: 'Use the Bash tool to run exactly: touch desk-probe.txt' });
const asking = await h.until('s2', (s) => s.state === 'permission', 90000);
ev.log('s2', { state: asking.state.state, timedOut: !!asking.timedOut });

// One off-screen window run: started, `change` made once it has said hello,
// then the presses, then the shot. Returns the events it logged.
async function shot(name, { change = null, press = [], wait = 9000, after = 1500 } = {}) {
  const t = Date.now();
  const args = [path.join(copy, 'app', 'main.mjs'), '--dir', state, '--shot', path.join(ev.dir, `${name}.png`), '--size', '1512x982', '--wait', String(wait)];
  if (press.length) args.push('--press', press.join(','), '--gap', '600', '--after', String(after));
  const win = spawn(path.join(copy, 'node_modules', '.bin', 'electron'), args, { stdio: 'ignore' });
  for (let i = 0; i < 100 && !events().some((e) => e.event === 'window-hello' && new Date(e.t).getTime() >= t); i++) await sleep(200);
  if (change) touch(change);
  await new Promise((r) => win.on('exit', r));
  const evs = events().filter((e) => new Date(e.t).getTime() >= t && /^(key|update|window-reload|holder-refused|restore|server-exit)$/.test(e.event));
  ev.log(name, { change, press, events: evs });
  console.log(JSON.stringify({ name, events: evs.map((e) => e.event + (e.line ? `: ${e.line}` : e.action ? `: ${e.action}` : '')) }));
  return evs;
}

const ARM = 'Cmd+KeyU';
await shot('01-window-line', { change: 'app/renderer.js' });
await shot('02-window-armed', { change: 'app/renderer.js', press: [ARM] });
await shot('03-window-applied', { change: 'app/renderer.js', press: [ARM, 'KeyU'], after: 8000 });

touch('lib/claude.mjs');
await shot('04-server-line');
await shot('05-server-armed', { press: [ARM] });
await shot('06-server-applied', { press: [ARM, 'KeyU'], after: 12000 });

touch('holder.mjs');
await shot('07-holder-line');
await shot('08-holder-armed', { press: [ARM] });
await shot('09-holder-confirm', { press: [ARM, 'KeyH'] });
await shot('10-holder-refused', { press: [ARM, 'KeyH', 'KeyH'] });
const s2before = recs().s2;
await shot('11-holder-applied', { press: [ARM, 'KeyH', 'KeyH', 'KeyH'], after: 30000 });
await sleep(2000);
const cards = (await (await client(state)).call({ op: 'cards' })).cards;
ev.log('after-holder', {
  states: Object.fromEntries(cards.map((x) => [x.id, x.state])),
  s2SameSession: recs().s2.sessionId === s2before.sessionId,
  done: JSON.parse(fs.readFileSync(path.join(state, 'update-done.json'), 'utf8')),
});

fs.copyFileSync(path.join(state, 'events.log'), path.join(ev.dir, 'desk-events.log'));
await cleanup();
