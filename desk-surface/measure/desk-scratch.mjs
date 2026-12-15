#!/usr/bin/env node
// Scratch sessions for the window: starts the server on a state dir and hosts
// scratch Claude Code sessions in it, put into the states a card shows. The
// window then runs over the same state dir.
//
//   node measure/desk-scratch.mjs start --dir D [--n 6] [--root R] [--direct]
//   node measure/desk-scratch.mjs stop  --dir D
//
// The sessions start as hosted sessions do, through the login shell
// (lib/launch.mjs); --direct starts the binary itself. Their directories go
// in a new temp dir, or in R, which must not exist yet: give one outside
// the temp dir for a check across a restart, which empties it.
//
// s1 idle after a short answer; s2 mid-turn on a long story; s3 at a
// permission prompt; s4 at a choice dialog; s5 idle with unsent text; s6 and
// up idle. The notes are a scratch file with invented content. `stop` ends
// every session and the holder, and removes the scratch directories, the
// state dir and the transcripts the sessions left.
import fs from 'node:fs';
import path from 'node:path';
import { client, testDir } from '../lib/client.mjs';
import { parseArgs, connectServer, harness, scratchSession, scratchRoot, scratchNotes, finish, sleep } from './rig.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const opt = parseArgs(rest, { n: '6' });
try {
  opt.dir = testDir(opt.dir);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const dir = path.resolve(opt.dir);
const record = path.join(dir, 'scratch.json');

if (cmd === 'start') {
  let root;
  if (opt.root) {
    root = path.resolve(opt.root);
    fs.mkdirSync(root, { recursive: false, mode: 0o700 });
  } else root = scratchRoot('desk');
  scratchNotes(root, dir, [
    '# Notes',
    '',
    '## Today',
    '- buy rope for the boat',
    '- call the harbour office about the berth',
    '- check the tide table for Saturday',
    '',
    '## Later',
    '- paint the hull before the spring',
    '- ask about a winter mooring',
    '',
  ]);
  const c = await connectServer(dir);
  const h = harness(c);
  const n = Number(opt.n);
  const ids = Array.from({ length: n }, (_, i) => `s${i + 1}`);
  // Recorded before they start, so `stop` cleans up after a start that fails.
  const cwds = ids.map((id) => path.join(fs.realpathSync(root), id));
  fs.writeFileSync(record, JSON.stringify({ root, cwds }), { mode: 0o600 });
  // All at once: one after another they take about three seconds each.
  await Promise.all(ids.map((id) => scratchSession(h, root, id, null, opt.direct ? {} : { shell: process.env.SHELL || '/bin/zsh' })));
  const say = (id, text) => h.act(id, 'reply', { text });
  const idle = (id) => h.until(id, (s) => s.state === 'idle', 60000);
  await say('s1', 'In one sentence, say what a ferry timetable is for. No tools.');
  if (n >= 3) await say('s3', 'Use the Bash tool to run exactly: touch desk-probe.txt');
  if (n >= 4) await say('s4', 'Use the AskUserQuestion tool once to ask me which colour I prefer, with exactly three options: Red, Green, Blue.');
  if (n >= 6) await say('s6', 'In two short sentences, say why lighthouses are painted in stripes. No tools.');
  if (n >= 5) await h.keys('s5', 'half typed for the card');
  await idle('s1');
  if (n >= 2) await say('s2', 'Write a 1500-word story about a night ferry. No tools.');
  const states = {};
  await sleep(4000);
  for (let i = 1; i <= n; i++) states[`s${i}`] = (await h.read(`s${i}`, false)).state.state;
  console.log(JSON.stringify({ dir, root, states }));
  c.close();
} else if (cmd === 'stop') {
  const { root, cwds } = JSON.parse(fs.readFileSync(record, 'utf8'));
  const c = await client(dir);
  console.log(JSON.stringify(await finish(c, root, cwds)));
  c.close();
  // Only the files the server, the window and this script write; the dir is
  // removed only if that leaves it empty.
  for (const f of ['holder.sock', 'server.sock', 'events.log', 'server.out', 'desk.json', 'scratch.json', 'restore.json', 'restore-account.json', 'hooks', 'plugin']) fs.rmSync(path.join(dir, f), { force: true, recursive: true });
  try {
    fs.rmdirSync(dir);
  } catch {}
} else {
  console.error('usage: desk-scratch.mjs start|stop --dir D [--n 6]');
  process.exit(2);
}
