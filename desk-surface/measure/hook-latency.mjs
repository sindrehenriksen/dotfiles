#!/usr/bin/env node
// What the desk's hooks cost a turn: one scratch session, started as hosted
// sessions are, runs one allowed Bash call, and the hook file's own times
// give each gap (prompt to PreToolUse, PreToolUse to PostToolUse, PostToolUse
// to Stop) and the turn's length. With --via window the server is the one
// the window starts (an off-screen --shot run, never shown); with --via node
// it is started from here. Also says which binary the server, the holder
// and the hooks run under.
//
//   node measure/hook-latency.mjs [--via window|node] [--out runs/<name>]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { client, startServer } from '../lib/client.mjs';
import { parseArgs, evidence, harness, scratchSession, scratchRoot, sleep, finish } from './rig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const opt = parseArgs(process.argv.slice(2), { via: 'window' });
const root = fs.realpathSync(scratchRoot('latency'));
const stateDir = path.join(root, 'state');
const ev = evidence(opt.out || path.join(here, '..', 'runs', `hook-latency-${opt.via}-${Date.now()}`));

const t0 = Date.now();
if (opt.via === 'window') {
  const electron = path.join(here, '..', 'node_modules', '.bin', 'electron');
  const r = spawnSync(electron, [path.join(here, '..', 'app', 'main.mjs'), '--dir', stateDir, '--shot', path.join(root, 'shot.png'), '--size', '800x600', '--wait', '300'], { encoding: 'utf8', timeout: 60000 });
  ev.log('window', { status: r.status, ms: Date.now() - t0 });
} else await startServer(stateDir);
const c = await client(stateDir);
const h = harness(c);
const ping = await c.call({ op: 'ping' });
const commandOf = (pid) => execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim();
const binaryOf = (pid) => path.basename(commandOf(pid).split(' ')[0]);
const plugin = JSON.parse(fs.readFileSync(path.join(stateDir, 'plugin', 'hooks', 'hooks.json'), 'utf8'));
const hookBinary = path.basename(Object.values(plugin.hooks)[0][0].hooks[0].command.split("' ")[0].replace(/^'/, ''));

const allow = path.join(root, 'allow.json');
fs.writeFileSync(allow, JSON.stringify({ permissions: { allow: ['Bash(echo desk-latency)'] } }));
const id = 'lat';
const s = await scratchSession(h, root, id, ev, { shell: process.env.SHELL || '/bin/zsh', extraSettings: allow });
const holderPid = (await c.call({ op: 'holder-list' })).sessions[0] && Number(execFileSync('/bin/ps', ['-o', 'ppid=', '-p', String((await c.call({ op: 'holder-list' })).sessions[0].pid)], { encoding: 'utf8' }).trim());
const binaries = { server: binaryOf(ping.pid), holder: holderPid ? binaryOf(holderPid) : null, hook: hookBinary };

const hookFile = path.join(stateDir, 'hooks', `${id}.ndjson`);
const sentAt = Date.now();
const r = await h.act(id, 'reply', { text: 'Use the Bash tool to run exactly: echo desk-latency' });
ev.log('reply', { ok: r.ok, reason: r.reason });
await sleep(1000);
const done = await h.until(id, (st) => st.state === 'idle', 120000, 200);
const idleAt = Date.now();
await sleep(2000);
const hooks = fs.readFileSync(hookFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.t >= sentAt);
const at = (ev, from = 0) => hooks.find((x) => x.ev === ev && x.t >= from)?.t ?? null;
const submit = at('UserPromptSubmit');
const pre = at('PreToolUse', submit ?? 0);
const post = at('PostToolUse', pre ?? 0);
const stop = at('Stop', post ?? 0);
const gap = (a, b) => (a && b ? b - a : null);
const summary = {
  via: opt.via,
  binaries,
  timedOut: !!done.timedOut,
  gaps: { replyToSubmit: gap(sentAt, submit), submitToPre: gap(submit, pre), preToPost: gap(pre, post), postToStop: gap(post, stop) },
  turnMs: idleAt - sentAt,
  hooks: hooks.map((x) => ({ ms: x.t - sentAt, ev: x.ev, tool: x.tool ?? undefined })),
};
ev.log('summary', summary);
console.log(JSON.stringify(summary, null, 1));
console.log(JSON.stringify(await finish(c, root, [s.cwd])));
c.close();
