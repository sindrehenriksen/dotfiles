#!/usr/bin/env node
// Whether ten open cards stay smooth: eleven shells on a scratch state dir,
// each printing a screenful twenty times a second, place 1 staged and the
// other ten open, each card its own xterm.js terminal (app/renderer.js,
// placeTerms). A screenshot run measures the page's animation frames and
// long tasks over five seconds (main.mjs, --frame-times), first with the
// cards closed, then open; then every shell ends. The state dir, with the
// two shots, is left in the temp dir for a look.
//
//   node measure/cards-smooth.mjs [--size 1600x1100] [--ms 5000]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { client, startServer } from '../lib/client.mjs';
import { parseArgs, sleep } from './rig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const opt = parseArgs(process.argv.slice(2), { size: '1600x1100', ms: '5000' });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-smooth-'));
const out = (name) => path.join(dir, `${name}.png`);

await startServer(dir);
const c = await client(dir);
const ids = [];
for (let i = 0; i < 11; i++) {
  const r = await c.call({ op: 'shell', id: `sm${String.fromCharCode(97 + i)}`, cwd: dir });
  ids.push(r.session.id);
}
await sleep(3000);
for (const id of ids) await c.call({ op: 'keys', id, data: 'while :; do seq 1 60; sleep 0.05; done\r' });
await sleep(1000);

const shot = (name, extra) => {
  const args = ['app/main.mjs', '--dir', dir, '--shot', out(name), '--size', opt.size, '--wait', '4000', '--frame-times', opt.ms, ...extra];
  const line = execFileSync(path.join(root, 'node_modules/.bin/electron'), args, { cwd: root, encoding: 'utf8', timeout: 120000 }).trim().split('\n').pop();
  return JSON.parse(line).frames;
};
const closed = shot('closed', []);
const open = shot('open', ['--open', '2,3,4,5,6,7,8,9,0,11']);
console.log(JSON.stringify({ closed, open, shots: [out('closed'), out('open')] }));

await c.call({ op: 'holder-shutdown' }).catch(() => {});
c.close();
