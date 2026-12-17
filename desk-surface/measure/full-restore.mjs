#!/usr/bin/env node
// Full-crash restore: five scratch sessions, three with unsent text, lose
// the holder, bring them back with `restore`, and count what came back.
//
//   s1  sent a message; unsent text long enough to wrap, INSERT mode
//   s2  sent a message; unsent text, NORMAL mode
//   s3  never sent a message (no transcript); unsent text on two lines
//   s4  a moment into a long turn when the holder and server go
//   s5  never sent a message, nothing typed
//   sh  a plain shell, moved into a subdirectory
//
// Two rounds: the holder and the server killed together with SIGKILL (what
// a Mac restart or a hard crash leaves), then the holder alone. Then how
// Claude Code exits on /exit and on SIGTERM, which decides whether a
// restore can tell the owner's end from a shutdown. Each round also keeps
// what the window says while they are gone and the account a restore gives.
//
//   node measure/full-restore.mjs [--out runs/<name>] [--shell /bin/zsh]
//
// --shell starts the sessions as the desk does, through the login shell.
import fs from 'node:fs';
import path from 'node:path';
import { connect } from '../lib/ndjson.mjs';
import { client, startServer } from '../lib/client.mjs';
import * as restore from '../lib/restore.mjs';
import { runningOn } from '../lib/claude.mjs';
import { parseArgs, evidence, harness, scratchSession, scratchRoot, sleep, alive, finish, transcript, typedMessages } from './rig.mjs';

const opt = parseArgs(process.argv.slice(2), {});
const root = scratchRoot('full-restore');
const stateDir = path.join(root, 'state');
const ev = evidence(opt.out || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'runs', `full-restore-${Date.now()}`));
const result = { root };
const ids = ['s1', 's2', 's3', 's4', 's5'];
const launchOpts = opt.shell ? { shell: opt.shell } : {};
const typed = {
  s1: 'a draft long enough to wrap in the prompt box: the ferry leaves at seven, the second one at nine, and the last one from the north pier at eleven tonight',
  s2: 'a draft left in normal mode',
  s3: 'first line of a draft never sent\nsecond line of it',
};

await startServer(stateDir);
let c = await client(stateDir);
let h = harness(c);
const sess = {};
for (const id of ids) sess[id] = await scratchSession(h, root, id, ev, launchOpts);
const cwds = ids.map((id) => sess[id].cwd);
// A run that fails still ends everything it started.
process.on('unhandledRejection', async (e) => {
  console.error(e);
  console.log(JSON.stringify(await finish(await client(stateDir).catch(() => c), root, cwds).catch((x) => x.message)));
  process.exit(1);
});
const shellHome = path.join(root, 'shell-home');
fs.mkdirSync(path.join(shellHome, 'harbour'), { recursive: true });
await c.call({ op: 'shell', id: 'sh', cwd: shellHome });
await sleep(2500);
await h.keys('sh', 'cd harbour\r');

for (const id of ['s1', 's2', 's4']) await h.act(id, 'reply', { text: `In one sentence, say what slot ${id} is for. No tools.` });
for (const id of ['s1', 's2', 's4']) await h.until(id, (s) => s.state === 'idle', 60000);
await h.keys('s1', typed.s1);
await h.keys('s2', typed.s2);
await sleep(300);
await h.keys('s2', '\x1b');
// Ctrl+J puts a newline in the box.
await h.keys('s3', typed.s3);
await c.call({ op: 'stage', id: 's5', slots: ['s3', 's1', 's5', 's2', 's4', 'sh'] });
const typedAt = Date.now();
// How long until the restore file holds what was typed.
for (;;) {
  const recs = restore.load(stateDir);
  if (['s1', 's2', 's3'].every((id) => recs[id]?.unsent) && recs.sh?.cwd?.endsWith('/harbour')) break;
  if (Date.now() - typedAt > 15000) break;
  await sleep(100);
}
result.saveLagMs = Date.now() - typedAt;

async function snapshot(label) {
  const out = {};
  const screens = [];
  for (const id of ids) {
    const r = await h.read(id);
    out[id] = { state: r.state.state, box: r.state.box?.text ?? null, vim: r.state.vim ?? null };
    screens.push([id, r.screen]);
  }
  ev.dump(label, ...screens);
  return out;
}

async function pids() {
  const hc = await connect(path.join(stateDir, 'holder.sock'));
  const holderPid = (await hc.request({ op: 'ping' })).pid;
  const sessions = Object.fromEntries((await hc.request({ op: 'list' })).sessions.map((s) => [s.id, s.pid]));
  hc.close();
  const serverPid = (await c.call({ op: 'ping' })).pid;
  return { holderPid, serverPid, sessions };
}

const compare = (saved) =>
  Object.fromEntries(
    ids.map((id) => [id, { typed: typed[id] ?? '', saved: saved[id]?.unsent ?? null, exact: (saved[id]?.unsent ?? '') === (typed[id] ?? ''), flatSame: (saved[id]?.unsent ?? '').replace(/\s+/g, '') === (typed[id] ?? '').replace(/\s+/g, '') }]),
  );

async function round(name, killServerToo) {
  const r = {};
  r.before = await snapshot(`${name}-before`);
  const saved = restore.load(stateDir);
  r.saved = compare(saved);
  r.slots = Object.fromEntries(ids.map((id) => [id, saved[id]?.slot ?? null]));
  r.transcripts = Object.fromEntries(ids.map((id) => [id, fs.existsSync(saved[id].transcript)]));
  r.messagesBefore = Object.fromEntries(ids.map((id) => [id, typedMessages(sess[id].cwd).length]));
  const p = await pids();
  if (killServerToo) {
    // s4 starts a long turn and is killed a moment into it.
    await h.act('s4', 'reply', { text: 'Write a 1500-word story about a night ferry. No tools.' });
    await h.until('s4', (s) => s.state === 'working', 20000, 100);
    await sleep(1500);
    r.s4AtKill = (await h.read('s4', false)).state.state;
  }
  c.close();
  const killedAt = Date.now();
  process.kill(p.holderPid, 'SIGKILL');
  if (killServerToo) process.kill(p.serverPid, 'SIGKILL');
  for (let i = 0; i < 100 && (Object.values(p.sessions).some(alive) || alive(p.serverPid)); i++) await sleep(100);
  const ptysGoneMs = Date.now() - killedAt;
  // Started through the shell, Claude Code itself may outlive the pty's
  // process. The crash round waits for it, to time it; the holder-only
  // round restores at once, which leaves the waiting to the restore.
  const sids = Object.values(restore.load(stateDir)).map((x) => x.sessionId).filter(Boolean);
  for (let i = 0; killServerToo && i < 300 && sids.some((sid) => runningOn(process.env.CLAUDE_CONFIG_DIR, sid).length); i++) await sleep(100);
  r.down = { ptysGoneMs, claudeGoneMs: Date.now() - killedAt, claudeLeft: sids.filter((sid) => runningOn(process.env.CLAUDE_CONFIG_DIR, sid).length).length, ptysLeft: Object.entries(p.sessions).filter(([, pid]) => alive(pid)).map(([id]) => id), serverExitedOnItsOwn: !killServerToo && !alive(p.serverPid) };

  // What the owner would run: `cli.mjs restore`, which starts the server
  // (and a holder) when nothing answers.
  const t0 = Date.now();
  const up = await startServer(stateDir);
  c = await client(stateDir);
  h = harness(c);
  const whileGone = await c.call({ op: 'cards' });
  r.cardsWhileGone = Object.fromEntries(whileGone.cards.map((x) => [x.id, { state: x.state, unsent: x.unsent, last: x.last, now: x.now }]));
  r.goneLine = whileGone.gone;
  const restored = await c.call({ op: 'restore' }, 180000);
  const res = restored.results;
  r.account = restored.account.line;
  r.shellBackIn = restore.load(stateDir).sh?.cwd ?? null;
  r.allBackMs = Date.now() - t0;
  r.serverUpMs = up.upMs;
  r.results = Object.fromEntries(res.map(({ id, unsent, ...x }) => [id, x]));
  r.after = await snapshot(`${name}-after`);
  r.boxAfter = Object.fromEntries(ids.map((id) => [id, { box: r.after[id].box, matchesTyped: (r.after[id].box ?? '').replace(/\s+/g, '') === (typed[id] ?? '').replace(/\s+/g, '') }]));
  r.messagesAfter = Object.fromEntries(ids.map((id) => [id, typedMessages(sess[id].cwd).length]));
  const s4 = transcript(sess.s4.cwd).records.filter((x) => x.type === 'assistant' && !x.isSidechain);
  r.s4LastReplyChars = s4.length ? JSON.stringify(s4.at(-1).message.content).length : 0;
  r.s4TurnContinued = (await h.read('s4', false)).state.state === 'working';
  const lastOnCards = (await c.call({ op: 'cards' })).cards;
  r.cardLast = Object.fromEntries(lastOnCards.filter((x) => ids.includes(x.id)).map((x) => [x.id, x.last]));
  ev.log(name, r);
  return r;
}

result.crash = await round('crash', true);
// s4's turn is gone; give it nothing new so the second round compares alike.
for (const id of ids) await h.until(id, (s) => s.state === 'idle', 30000);
await sleep(1500);
result.holderOnly = await round('holder-only', false);

// How Claude Code exits: /exit, and SIGTERM (what a logout sends).
{
  const e1 = await scratchSession(h, root, 'e1', ev);
  const e2 = await scratchSession(h, root, 'e2', ev);
  cwds.push(e1.cwd, e2.cwd);
  await h.keys('e1', '/exit');
  await sleep(500);
  await h.keys('e1', '\r');
  const hc = await connect(path.join(stateDir, 'holder.sock'));
  await hc.request({ op: 'kill', id: 'e2', signal: 'SIGTERM' });
  await sleep(4000);
  const listed = (await hc.request({ op: 'list' })).sessions;
  hc.close();
  result.exits = Object.fromEntries(listed.filter((s) => s.id.startsWith('e')).map((s) => [s.id, s.exited]));
}

fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify(result, null, 1));
console.log(JSON.stringify(await finish(c, root, cwds)));
c.close();
