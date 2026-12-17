#!/usr/bin/env node
// How long a server takes to attach to full rings, and whether an update
// rides out a server that is slow to come up. In a scratch copy of this
// checkout (the copy's code is changed, never this one's), with terminals
// that each print `--mb` of screen-drawing output (Claude Code redraws its
// screen all the time, so a ring fills to the holder's cap):
//
//   A  attach: the server stopped and started again `--runs` times, its
//      `attachMs` each time; with `--old-reader`, the copy's server reads
//      the holder with lib/wire.mjs's line reader, for the time before
//   B  slow start: the copy's server made to wait `--delay` ms before it
//      listens, then `cli.mjs update` from the copy, with a second start
//      beside it as a window reconnecting makes: the update waits, says so,
//      and finishes; the second start attaches nothing
//
//   node measure/attach.mjs [--n 9] [--mb 8] [--runs 3] [--delay 12000] [--old-reader] [--out runs/<name>]
//
// No Claude Code session and no window: plain processes under the holder.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs, evidence, scratchRoot, sleep, alive } from './rig.mjs';
import { ROOT } from '../lib/update.mjs';

const opt = parseArgs(process.argv.slice(2), { n: '9', mb: '8', runs: '3', delay: '12000' });
const ev = evidence(opt.out || path.join(ROOT, 'runs', `attach-${Date.now()}`));
const root = fs.realpathSync(scratchRoot('attach'));
const copy = path.join(root, 'checkout');
const state = path.join(root, 'state');
fs.cpSync(ROOT, copy, { recursive: true, filter: (src) => !/\/(node_modules|runs)(\/|$)/.test(src.slice(ROOT.length)) });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(copy, 'node_modules'));
const patch = (rel, from, to) => {
  const f = path.join(copy, rel);
  const text = fs.readFileSync(f, 'utf8');
  if (!text.includes(from)) throw new Error(`${rel}: nothing to patch at ${JSON.stringify(from)}`);
  fs.writeFileSync(f, text.replace(from, to));
};
if (opt['old-reader']) patch('server.mjs', "from './lib/ndjson.mjs';", "from './lib/wire.mjs';");
const { startServer, client } = await import(path.join(copy, 'lib', 'client.mjs'));

// Screen-drawing output: every row placed, coloured and cleared, as a
// full-screen program draws.
const gen = path.join(root, 'gen.mjs');
fs.writeFileSync(
  gen,
  `let f = '';
for (let r = 1; r <= 40; r++) f += '\\x1b[' + r + ';1H\\x1b[38;5;' + r + 'm' + 'the quick brown fox jumps over the lazy dog '.repeat(2) + '\\x1b[0m\\x1b[K';
const want = Number(process.argv[2]) * 1048576;
let n = 0;
const more = () => { while (n < want) { n += f.length; if (!process.stdout.write(f)) return process.stdout.once('drain', more); } };
more();
setInterval(() => {}, 1e9);
`,
);

const events = () => fs.readFileSync(path.join(state, 'events.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const lastStart = () => events().filter((e) => e.event === 'server-start').pop();
const result = { n: Number(opt.n), mb: Number(opt.mb), reader: opt['old-reader'] ? 'wire.mjs' : 'ndjson.mjs', attach: [] };

await startServer(state);
let c = await client(state);
for (let i = 0; i < result.n; i++) await c.call({ op: 'spawn', id: `g${i}`, kind: 'shell', file: process.execPath, args: [gen, opt.mb], cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME }, cols: 120, rows: 40 });
for (let i = 0; i < 600; i++) {
  const s = (await c.call({ op: 'holder-list' })).sessions;
  if (s.every((x) => x.out >= result.mb * 1048576)) break;
  await sleep(200);
}
ev.log('filled', { sessions: (await c.call({ op: 'holder-list' })).sessions.map((x) => ({ id: x.id, out: x.out, trimmed: x.trimmed })) });

const stop = async () => {
  const pid = (await c.call({ op: 'ping' })).pid;
  await c.call({ op: 'exit', why: 'measure' }).catch(() => {});
  c.close();
  for (let i = 0; i < 300 && alive(pid); i++) await sleep(100);
};

// A: attach.
for (let i = 0; i < Number(opt.runs); i++) {
  await stop();
  await startServer(state);
  c = await client(state);
  const s = lastStart();
  result.attach.push(s.attachMs);
  ev.log('attach', { run: i, attached: s.attached, attachMs: s.attachMs });
}

// B: a slow start under an update, with a second start beside it.
if (!opt['old-reader']) {
  patch('server.mjs', 'try {\n  control = await listen(serverSock', `await new Promise((r) => setTimeout(r, ${Number(opt.delay)}));\ntry {\n  control = await listen(serverSock`);
  const before = events().length;
  const t0 = Date.now();
  c.close();
  const p = spawnSync(process.execPath, [path.join(copy, 'cli.mjs'), 'update', '--dir', state], { encoding: 'utf8' });
  const u = { status: p.status, lines: p.stdout.split('\n').filter(Boolean), stderr: p.stderr.trim() };
  c = await client(state);
  const after = events().slice(before);
  const done = JSON.parse(fs.readFileSync(path.join(state, 'update-done.json'), 'utf8'));
  result.slowStart = { ms: Date.now() - t0, status: u.status, lines: u.lines, stderr: u.stderr, failed: done.failed, starts: after.filter((e) => e.event === 'server-start').length };
  // The window's reconnect, as a second start while the first attaches.
  await stop();
  const first = startServer(state);
  await sleep(1500);
  const t1 = Date.now();
  const second = await startServer(state).catch((e) => ({ error: e.message }));
  const one = await first;
  const after2 = events().slice(before);
  result.secondStart = {
    samePid: second.pid === one.pid,
    waitedMs: Date.now() - t1,
    refused: after2.filter((e) => e.event === 'start-refused').map((e) => e.why.replace(state, '<state>')),
    error: second.error ?? null,
  };
  c = await client(state);
}

const pids = (await c.call({ op: 'holder-list' })).sessions.map((s) => s.pid);
await c.call({ op: 'holder-shutdown' }).catch(() => {});
for (let i = 0; i < 50 && pids.some(alive); i++) await sleep(200);
fs.rmSync(root, { recursive: true, force: true });
ev.log('result', result);
console.log(JSON.stringify(result, null, 2));
