#!/usr/bin/env node
// The cheap yes/no checks, on one scratch session:
//   agents     does a session waiting on a permission prompt show so in
//              `claude agents --json`
//   stash      does Ctrl+S stash and restore the box in vim NORMAL mode
//   hosted     do the status line and hooks run in a hosted pty
//   shiftEnter can Shift+Enter be sent (as CSI u, and as ESC CR)
//
//   node measure/checks.mjs [--out runs/<name>]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs, evidence, connectServer, harness, scratchSession, scratchRoot, sleep, finish } from './rig.mjs';
import { claudeBinary } from './scratch.mjs';

const opt = parseArgs(process.argv.slice(2), {});
const root = scratchRoot('checks');
const ev = evidence(opt.out || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'runs', `checks-${Date.now()}`));
const c = await connectServer(path.join(root, 'state'));
const h = harness(c);
const sess = await scratchSession(h, root, 'c1', ev);
const id = sess.id;
const out = {};

async function boxAfter(keys) {
  for (const k of keys) {
    await h.keys(id, k);
    await sleep(400);
  }
  return (await h.read(id)).state;
}

// hosted: the status line is drawn under the box; hooks leave their marks
// in the scratch state dir and ring the bell on a permission prompt.
{
  const { screen } = await h.read(id);
  out.hosted = { statusRow: screen.lines.find((l) => /^\s+\[[INV]\] /.test(l))?.trim() ?? null };
}

// agents: provoke a prompt, then ask.
await h.act(id, 'reply', { text: 'Use the Bash tool to run exactly: touch check1.txt' });
const p = await h.until(id, (s) => s.state === 'permission', 60000);
const promptAt = Date.now();
// The bell hook rings on Claude Code's permission notification, which
// comes a few seconds after the prompt is drawn.
const rung = await h.until(id, (_, screen) => screen.bells > 0, 20000, 250);
const bellsAtPrompt = rung.screen.bells;
out.hosted.secondsToBell = rung.timedOut ? null : +((Date.now() - promptAt) / 1000).toFixed(1);
const agents = JSON.parse(execFileSync(claudeBinary(), ['agents', '--json'], { encoding: 'utf8', env: { ...process.env } }));
const mine = agents.find((a) => a.cwd === sess.cwd);
out.agents = { found: !!mine, status: mine?.status ?? null, waitingFor: mine?.waitingFor ?? null };
ev.dump('agents-at-prompt', ['screen', p.screen]);
await h.act(id, 'answer', { choice: 'deny', question: p.state.dialog.question });
await h.until(id, (s) => s.state === 'idle', 30000);
const stateDir = path.join(root, '.state');
out.hosted.bellOnPermissionPrompt = bellsAtPrompt > 0;
out.hosted.recorderEvents = fs.existsSync(path.join(stateDir, 'session-events')) && fs.readdirSync(path.join(stateDir, 'session-events')).some((f) => f.endsWith('.jsonl'));
out.hosted.title = p.screen.title;

// stash in NORMAL mode.
async function toMode(mode) {
  if ((await h.read(id)).state.vim === mode) return;
  await h.keys(id, mode === 'NORMAL' ? '\x1b' : 'i');
  await h.until(id, (s) => s.vim === mode, 3000, 100);
}
await toMode('INSERT');
await boxAfter(['stash me']);
await toMode('NORMAL');
const normal = (await h.read(id)).state;
const stashed = await boxAfter(['\x13']);
const restored = await boxAfter(['\x13']);
out.stash = { vim: normal.vim, before: normal.box?.text, afterStash: stashed.box?.text, vimAfterStash: stashed.vim, afterRestore: restored.box?.text };
await boxAfter(['\x03']);

// Shift+Enter.
await toMode('INSERT');
const csiU = await boxAfter(['one', '\x1b[13;2u', 'two']);
await boxAfter(['\x03']);
const escCr = await boxAfter(['one', '\x1b\r', 'two']);
await boxAfter(['\x03']);
out.shiftEnter = { csiU: csiU.box?.text, escCr: escCr.box?.text, submitted: (await h.read(id)).state.state !== 'idle' };

ev.log('checks', out);
fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify(out, null, 1));
if (!opt.keep) console.log(JSON.stringify(await finish(c, root, [sess.cwd])));
c.close();
