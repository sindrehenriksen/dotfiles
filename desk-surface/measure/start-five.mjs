#!/usr/bin/env node
// How long five sessions take to start, as hosted sessions start (the login
// shell runs `claude`): from spawn to an idle prompt box, one after another
// (--serial) or all at once; then the same five lost with a SIGKILLed holder
// and server and brought back by `restore`.
//
//   node measure/start-five.mjs [--serial] [--out runs/<name>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { client, startServer } from '../lib/client.mjs';
import { runningOn } from '../lib/claude.mjs';
import { parseArgs, evidence, harness, scratchSession, scratchRoot, sleep, alive, finish } from './rig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const opt = parseArgs(process.argv.slice(2), {});
const root = fs.realpathSync(scratchRoot('start-five'));
const stateDir = path.join(root, 'state');
const ev = evidence(opt.out || path.join(here, '..', 'runs', `start-five-${Date.now()}`));
const ids = ['f1', 'f2', 'f3', 'f4', 'f5'];
const shell = process.env.SHELL || '/bin/zsh';

await startServer(stateDir);
let c = await client(stateDir);
let h = harness(c);
const sess = {};
const upMs = {};
const t0 = Date.now();
const one = async (id) => {
  const t = Date.now();
  sess[id] = await scratchSession(h, root, id, ev, { shell });
  upMs[id] = Date.now() - t;
};
if (opt.serial) for (const id of ids) await one(id);
else await Promise.all(ids.map(one));
const start = { mode: opt.serial ? 'serial' : 'parallel', allMs: Date.now() - t0, upMs };
ev.log('start', start);

// Lost with the holder: SIGKILL holder and server, as a crash does.
const ping = await c.call({ op: 'ping' });
const ptys = (await c.call({ op: 'holder-list' })).sessions.map((s) => s.pid);
const holderPid = Number(fs.readFileSync(path.join(stateDir, 'events.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).findLast((x) => x.event === 'holder-start' || x.event === 'start')?.pid);
c.close();
process.kill(holderPid, 'SIGKILL');
process.kill(ping.pid, 'SIGKILL');
const seat = process.env.CLAUDE_CONFIG_DIR;
const sids = Object.values(JSON.parse(fs.readFileSync(path.join(stateDir, 'restore.json'), 'utf8')).sessions).map((x) => x.sessionId);
for (let i = 0; i < 300 && (ptys.some(alive) || sids.some((sid) => runningOn(seat, sid).length)); i++) await sleep(100);
const r0 = Date.now();
await startServer(stateDir);
c = await client(stateDir);
h = harness(c);
const restored = await c.call({ op: 'restore' }, 180000);
const back = { allMs: Date.now() - r0, upMs: Object.fromEntries(restored.results.map((x) => [x.id, x.upMs ?? x.refused ?? x.error])) };
ev.log('restore', back);
console.log(JSON.stringify({ start, restore: back }, null, 1));
console.log(JSON.stringify(await finish(c, root, ids.map((id) => sess[id].cwd))));
c.close();
