#!/usr/bin/env node
// Every slot is a terminal, end to end, on scratch sessions. `claude` typed
// at a slot's shell prompt, through the owner's wrapper (this checkout's
// .shellrc, sourced in the slot), becomes the slot's session by its hooks;
// /exit and Ctrl+C twice leave the shell prompt and the slot; with the
// holder lost, a restore brings the session back resumed in a fresh shell,
// and a shell slot back in its directory; a restart and `open` keep
// working and leave a shell when claude ends; closing ends the slot.
// The window, off screen and never shown: Cmd + t and Cmd + w, w through
// its own input path, copy-on-select and the Edit menu's copy and paste,
// and two screenshots at 1512x982 (the stage with Claude Code in the
// Ghostty look, and a slot at its shell prompt after claude exited).
//
//   node measure/slots.mjs [--out runs/<name>] [--shots DIR]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { client, startServer } from '../lib/client.mjs';
import { claudeArgsOf } from '../lib/launch.mjs';
import { claudeUnder, processTable } from '../lib/claude.mjs';
import { launch } from './scratch.mjs';
import { parseArgs, evidence, harness, scratchRoot, sleep, finish, alive } from './rig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(here);
const opt = parseArgs(process.argv.slice(2), {});
const root = fs.realpathSync(scratchRoot('slots'));
const ev = evidence(opt.out || path.join(ROOT, 'runs', `slots-${Date.now()}`));
const shots = opt.shots ? path.resolve(opt.shots) : ev.dir;
const seat = process.env.CLAUDE_CONFIG_DIR;
const shell = process.env.SHELL || '/bin/zsh';
const stateDir = path.join(root, 'desk');
const shellrc = path.join(ROOT, '..', '.shellrc');
const result = {};
const q = (a) => `'${a.replace(/'/g, `'\\''`)}'`;

// The scratch launch, minus its session id: typed as plain `claude`. Its
// settings file goes in the way the wrapper passes an account's own
// (CLAUDE_*_SETTINGS, exported in the slot after the profile), since a
// restart refuses a `--settings` passed by hand.
const l = launch({ root, id: 'w1', shell });
const own = claudeArgsOf(l.args);
own.splice(own.indexOf('--session-id'), 2);
const settingsFile = own.splice(own.indexOf('--settings'), 2)[1];
// What every slot gets: the scratch state, and a desk instance of its own,
// so nothing reaches the owner's.
const scratchEnv = {
  ...Object.fromEntries(['CLAUDE_CODE_NO_FLICKER', 'XDG_STATE_HOME', 'CLAUDE_SESSION_STORE', 'CLAUDE_SESSION_RECORDER_LOG', 'DESK_QUEUE_DIR'].map((k) => [k, l.env[k]])),
  DESK_CONFIG: path.join(root, 'no-desk-config.json'),
  DESK_STATE_DIR: path.join(root, 'desk-state'),
};
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(stateDir, 'launch.json'), JSON.stringify({ shell, env: scratchEnv, args: own.filter((a, i) => a !== '-n' && own[i - 1] !== '-n') }));
const cwds = ['w1', 'w2', 'w3'].map((d) => path.join(root, d));
for (const d of cwds) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(path.join(root, 'w2', 'sub'));

await startServer(stateDir);
let c = await client(stateDir);
let h = harness(c);
// A run that fails still ends everything it started.
const bail = async (e) => {
  console.error(e);
  ev.log('error', { error: e.message });
  fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
  console.log(JSON.stringify(await finish(c, root, cwds).catch((x) => x.message)));
  process.exit(1);
};
process.on('unhandledRejection', bail);
process.on('uncaughtException', bail);

const cards = async () => (await c.call({ op: 'cards' })).cards;
const cardOf = async (id) => (await cards()).find((x) => x.id === id) ?? null;
const recordOf = (id) => JSON.parse(fs.readFileSync(path.join(stateDir, 'restore.json'), 'utf8')).sessions[id] ?? null;
async function waitKind(id, kind, ms = 15000) {
  const t = Date.now();
  for (;;) {
    const card = await cardOf(id);
    if (card?.kind === kind) return Date.now() - t;
    if (Date.now() - t > ms) return null;
    await sleep(250);
  }
}
const lastRows = async (id, n = 4) => (await h.read(id, false)).screen.lines.filter((x) => x.trim()).slice(-n);

// Walks Claude Code to its box: trusts the scratch folder, closes notices.
async function toBox(id) {
  for (let i = 0; i < 80; i++) {
    await sleep(500);
    const { state, screen } = await h.read(id, false);
    if (state.state === 'idle' && state.vim) return true;
    if (state.trust) await h.keys(id, state.trust.selected === 'yes' ? '\r' : '\x1b[B');
    else if (state.state === 'other' && screen.lines.some((x) => /esc to close$/i.test(x.trim()))) await h.keys(id, '\x1b');
  }
  ev.dump(`${id}-no-box`, ['screen', (await h.read(id, false)).screen]);
  return false;
}

// `claude` typed at the slot's prompt, as the owner would, through this
// checkout's wrapper.
async function typeClaude(id, before = '') {
  await h.keys(id, `. ${q(shellrc)} > /dev/null 2>&1; export CLAUDE_PERSONAL_SETTINGS=${q(settingsFile)} CLAUDE_WORK_SETTINGS=${q(settingsFile)}; ${before}clear\r`);
  await sleep(1500);
  await h.keys(id, `CLAUDE_CONFIG_DIR=${q(seat)} claude ${own.map(q).join(' ')}\r`);
  return toBox(id);
}

async function exitClaude(id, how) {
  if (how === '/exit') {
    await h.keys(id, '/exit');
    await sleep(500);
    await h.keys(id, '\r');
  } else {
    await h.keys(id, '\x03');
    await sleep(400);
    await h.keys(id, '\x03');
  }
  const ms = await waitKind(id, 'shell');
  await sleep(1500);
  return { how, backToShellMs: ms, slotRunning: !(await cardOf(id))?.exited, recordKind: recordOf(id)?.kind, prompt: await lastRows(id, 2) };
}

const reply = async (id, text) => {
  const r = await h.act(id, 'reply', { text });
  await h.until(id, (s) => s.state === 'idle', 90000, 500);
  return r.ok;
};

// The window, off screen: never shown, never focused, no Dock icon.
function window(name, more = []) {
  const out = execFileSync(path.join(ROOT, 'node_modules', '.bin', 'electron'), [path.join(ROOT, 'app', 'main.mjs'), '--dir', stateDir, '--shot', path.join(shots, name), '--size', '1512x982', '--wait', '4000', ...more], { encoding: 'utf8', timeout: 90000 });
  return JSON.parse(out.trim().split('\n').pop());
}
// The window tells the server what it stages; a card answer is refused on
// the stage, so the scripted ones go on with nothing staged.
const unstage = () => c.call({ op: 'stage', id: null });

// A. Typed in a shell slot.
await c.call({ op: 'shell', id: 't1', cwd: cwds[0] });
await h.until('t1', (_, s) => s.lines.some((x) => x.trim()), 20000, 250);
await sleep(1500);
const boxA = await typeClaude('t1');
const arrivedMs = await waitKind('t1', 'claude');
const recA = recordOf('t1');
result.typed = { box: boxA, arrivedMs, kind: recA.kind, sessionId: !!recA.sessionId, seat: recA.seat === seat, terminal: recA.terminal, transcript: recA.transcript };
result.typed.replied = await reply('t1', 'Reply with only this line, in a js code block and nothing else: if (a => b != c && d >= e || f <= g) return x === y;');
result.typed.card = (({ kind, state, name, last }) => ({ kind, state, name, last }))(await cardOf('t1'));
result.typed.where = execFileSync(process.execPath, [path.join(ROOT, 'cli.mjs'), 'where', '--dir', stateDir, '--session', recA.sessionId], { encoding: 'utf8' }).trim();
result.shotLook = window('stage-ghostty-look.png');
await unstage();

result.exit = await exitClaude('t1', '/exit');
result.shotExit = window('slot-shell-after-exit.png');
await unstage();

await typeClaude('t1');
await waitKind('t1', 'claude');
result.ctrlc = await exitClaude('t1', 'ctrl-c');

// B. The holder lost with a session typed in t1 and a shell in t2 moved to
// a subdirectory; restore.
await c.call({ op: 'shell', id: 't2', cwd: cwds[1] });
await sleep(2500);
await h.keys('t2', 'cd sub\r');
await typeClaude('t1');
await waitKind('t1', 'claude');
await reply('t1', 'Say the word ferry and nothing else.');
await h.keys('t1', 'half typed for the restore');
await sleep(4500);
const sidC = recordOf('t1').sessionId;
const holderPids = (await c.call({ op: 'holder-list' })).sessions.map((s) => s.pid);
await c.call({ op: 'holder-shutdown' }).catch(() => {});
c.close();
for (let i = 0; i < 50 && holderPids.some(alive); i++) await sleep(200);
const recGone = recordOf('t1');
result.beforeRestore = { kind: recGone.kind, sameSession: recGone.sessionId === sidC, t2cwd: recordOf('t2').cwd };
await startServer(stateDir);
c = await client(stateDir);
h = harness(c);
const restored = await c.call({ op: 'restore' }, 120000);
result.restore = { account: restored.account.line, results: restored.results.map(({ id, how, restored: text, refused, error }) => ({ id, how, text, refused, error })) };
await h.until('t1', (s) => s.state === 'idle', 60000, 500);
const t1 = (await cards()).find((x) => x.id === 't1');
result.restore.t1 = { kind: t1.kind, sameSession: recordOf('t1').sessionId === sidC, inShell: claudeUnder(t1.pid, processTable()) !== t1.pid, unsent: t1.unsent };
result.restore.t2 = { kind: (await cardOf('t2')).kind, cwd: recordOf('t2').cwd };
await h.keys('t1', '\x15');
result.restore.exit = await exitClaude('t1', '/exit');

// C. A restart of a typed session ends claude alone: the slot's shell, with
// a variable exported and a job started before `claude`, resumes it, with
// its unsent text, and is still there when claude exits.
await typeClaude('t1', 'export DESK_PROBE=kept; sleep 600 & ');
await waitKind('t1', 'claude');
await reply('t1', 'Say the word harbour and nothing else.');
await h.keys('t1', 'unsent before the restart');
await sleep(1500);
const sidD = recordOf('t1').sessionId;
const shellD = (await cardOf('t1')).pid;
const restart = await c.call({ op: 'restart', id: 't1' }, 240000);
result.restart = { ...(restart.ok ? restart.result : { error: restart.error }) };
await h.until('t1', (s) => s.state === 'idle', 60000, 500);
const cardD = await cardOf('t1');
result.restart.after = { kind: cardD.kind, sameSession: recordOf('t1').sessionId === sidD, samePty: cardD.pid === shellD, unsent: cardD.unsent };
await h.keys('t1', '\x15');
result.restart.exit = await exitClaude('t1', '/exit');
await h.keys('t1', 'clear; echo "probe=$DESK_PROBE bg=$(kill -0 $! 2> /dev/null && echo alive)"; kill $!\r');
await sleep(1500);
result.restart.shellKept = (await lastRows('t1', 4)).find((x) => x.startsWith('probe=')) ?? null;

// D. `open`: a session the desk starts, in a shell that stays.
await c.call({ op: 'open', id: 'o1', cwd: cwds[2], seat });
result.open = { box: await toBox('o1'), terminal: recordOf('o1').terminal };
result.open.exit = await exitClaude('o1', '/exit');

// E. The window's keys: Cmd + t opens a shell slot in the staged slot's
// folder and stages it; Cmd + w twice closes it, the first press naming it.
const before = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(stateDir, 'restore.json'), 'utf8')).sessions));
const staged = (await cards())[0].id;
const stagedCwd = recordOf(staged).cwd;
const logFrom = fs.statSync(path.join(stateDir, 'events.log')).size;
window('keys.png', ['--press', 'Cmd+KeyT,Cmd+KeyW,Cmd+KeyW', '--gap', '2500', '--after', '3000']);
const addedId = Object.keys(JSON.parse(fs.readFileSync(path.join(stateDir, 'restore.json'), 'utf8')).sessions).find((id) => !before.has(id));
const keyEvents = fs.readFileSync(path.join(stateDir, 'events.log')).subarray(logFrom).toString('utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)).filter((e) => e.event === 'key' || e.event === 'close');
result.keys = {
  added: addedId ?? null,
  kind: addedId && recordOf(addedId).kind,
  sameFolderAsStaged: !!addedId && recordOf(addedId).cwd === stagedCwd,
  closed: !!addedId && !!recordOf(addedId).closed && !(await cards()).some((x) => x.id === addedId),
  events: keyEvents.map((e) => (e.event === 'close' ? `close ${e.id}` : `${e.action}${e.what ? ` ${e.what}` : ''} (staged ${e.stage})`)),
  left: (await cards()).map((x) => x.id),
};
await unstage();

// F. Copy and paste through the stage (t1, at its prompt).
await h.keys('t1', 'clear; echo copy-me-row\r');
await sleep(1000);
await c.call({ op: 'stage', id: 't1' });
result.clipboard = window('clipboard.png', ['--clipboard', '0']).clipboard;
await sleep(500);
result.clipboard.landed = (await lastRows('t1', 3)).some((x) => x.includes('echo pasted-by-cmd-v'));
await h.keys('t1', '\x15');
await unstage();

// G. Closing a slot with Claude Code in it ends both, as closed on purpose.
await typeClaude('t1');
await waitKind('t1', 'claude');
const claudePid = claudeUnder((await cardOf('t1')).pid, processTable());
await c.call({ op: 'kill', id: 't1' });
await sleep(2000);
result.close = { gone: !(await cards()).some((x) => x.id === 't1'), closed: !!recordOf('t1').closed, claudeEnded: !alive(claudePid) };

fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify(result, null, 1));
console.log(JSON.stringify(await finish(c, root, cwds)));
c.close();
