#!/usr/bin/env node
// Crash restore: five scratch sessions, one with half-typed text in INSERT
// mode, one in NORMAL mode, one mid-turn, two idle. The server is killed
// with SIGKILL and started again; then the holder is killed too.
//
//   node measure/restore.mjs [--out runs/<name>]
//
// Measures whether each session lives on under the holder, whether its
// screen and prompt-box text come back, and the time until the new server
// can read and type; then what is left once the holder is gone.
import fs from 'node:fs';
import path from 'node:path';
import { connect } from '../lib/ndjson.mjs';
import { client, startServer } from '../lib/client.mjs';
import { parseArgs, evidence, harness, scratchSession, scratchRoot, sleep, alive, forgetTranscripts, transcript } from './rig.mjs';

const opt = parseArgs(process.argv.slice(2), {});
const root = scratchRoot('restore');
const stateDir = path.join(root, 'state');
const ev = evidence(opt.out || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'runs', `restore-${Date.now()}`));
const result = { root };

await startServer(stateDir);
let c = await client(stateDir);
let h = harness(c);
const ids = ['s1', 's2', 's3', 's4', 's5'];
const sess = {};
for (const id of ids) sess[id] = await scratchSession(h, root, id, ev);

// s1 and s3 hold unsent text, s3 in NORMAL mode; s2 is mid-turn.
await h.keys('s1', 'draft for restore one');
await h.keys('s3', 'draft for restore three');
await sleep(300);
await h.keys('s3', '\x1b');
await h.act('s2', 'reply', { text: 'Write a 600-word story about a night ferry. No tools.' });
await h.until('s2', (s) => s.state === 'working', 20000, 100);
await sleep(1500);

const before = {};
for (const id of ids) before[id] = await h.read(id);
ev.log('before', Object.fromEntries(ids.map((id) => [id, { state: before[id].state.state, box: before[id].state.box?.text, vim: before[id].state.vim }])));
ev.dump('before', ...ids.map((id) => [id, before[id].screen]));

const hc = await connect(path.join(stateDir, 'holder.sock'));
const holderPid = (await hc.request({ op: 'ping' })).pid;
const listed = (await hc.request({ op: 'list' })).sessions;
const pids = Object.fromEntries(listed.map((s) => [s.id, s.pid]));
hc.close();
c.close();

// Kill the server mid-everything.
const serverPid = (await (await client(stateDir)).call({ op: 'ping' })).pid;
process.kill(serverPid, 'SIGKILL');
const killedAt = Date.now();
await sleep(300);
result.afterServerKill = {
  serverGone: !alive(serverPid),
  holderAlive: alive(holderPid),
  sessionsAlive: Object.fromEntries(ids.map((id) => [id, alive(pids[id])])),
};

// Start again and measure until it reads, then until it types.
const t0 = Date.now();
const server2 = await startServer(stateDir);
const upMs = Date.now() - t0;
c = await client(stateDir);
h = harness(c);
const after = {};
for (const id of ids) after[id] = await h.read(id);
const readMs = Date.now() - t0;
const typed = await h.act('s4', 'reply', { text: 'Reply with only the word restored.' });
const typeMs = Date.now() - t0;
result.restart = { upMs, readMs, typeMs, typedOk: typed.ok, typedReason: typed.reason, attached: server2.attached, killToUpMs: Date.now() - killedAt };

const sameLines = (a, b) => a.screen.lines.filter((l, i) => l !== b.screen.lines[i]).length;
result.screens = Object.fromEntries(
  ids.map((id) => [
    id,
    {
      stateBefore: before[id].state.state,
      stateAfter: after[id].state.state,
      boxBefore: before[id].state.box?.text ?? null,
      boxAfter: after[id].state.box?.text ?? null,
      vimBefore: before[id].state.vim ?? null,
      vimAfter: after[id].state.vim ?? null,
      rowsDiffering: sameLines(before[id], after[id]),
    },
  ]),
);
ev.dump('after-server-restart', ...ids.map((id) => [id, after[id].screen]));
// s2 should still be streaming its story under the new server.
const s2later = await h.until('s2', (s) => s.state === 'idle', 120000);
result.s2FinishedUnderNewServer = s2later.state.state === 'idle' && !s2later.timedOut;
const s4later = await h.until('s4', (s) => s.state === 'idle', 60000);
result.s4ReplyLanded = /restored/.test(s4later.screen.lines.join('\n'));

// Now the holder: everything it held goes with it.
const sessionIds = {};
for (const id of ids) sessionIds[id] = path.basename(transcript(sess[id].cwd).file || '', '.jsonl');
process.kill(holderPid, 'SIGKILL');
await sleep(5000);
result.afterHolderKill = {
  sessionsAlive: Object.fromEntries(ids.map((id) => [id, alive(pids[id])])),
  serverAnswers: await c.call({ op: 'ping' }, 2000).then(() => true, () => false),
  transcriptsKept: Object.fromEntries(ids.map((id) => [id, !!transcript(sess[id].cwd).file])),
  unsentTextInTranscript: {
    s1: fs.readFileSync(transcript(sess.s1.cwd).file || '/dev/null', 'utf8').includes('draft for restore one'),
    s3: fs.readFileSync(transcript(sess.s3.cwd).file || '/dev/null', 'utf8').includes('draft for restore three'),
  },
};
ev.log('result', result);
fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify(result, null, 1));

// Clean up: the server, any session that outlived the holder, the root.
const left = Object.values(pids).filter(alive);
for (const pid of left) process.kill(pid, 'SIGHUP');
try {
  process.kill(server2.pid, 'SIGTERM');
} catch {}
c.close();
await sleep(3000);
fs.rmSync(root, { recursive: true, force: true });
forgetTranscripts(ids.map((id) => sess[id].cwd));
console.log(JSON.stringify({ hungUpAfterHolderKill: left, stillRunning: Object.values(pids).filter(alive) }));
