#!/usr/bin/env node
// Does `cli.mjs open --resume` refuse a session that runs elsewhere, and
// take it once it has ended? A scratch session runs in a plain terminal pty
// (an interactive login shell with `claude` typed at its prompt, hosted by
// a second state dir standing in for a terminal tab), started with no id on
// its command line: plain `claude`, then `claude -c`. The desk's state dir
// has a launch.json that keeps what `open` starts on scratch settings and
// state (lib/launch.mjs).
//
//   node measure/guard.mjs [--out runs/<name>]
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { client, startServer } from '../lib/client.mjs';
import { runningOn } from '../lib/claude.mjs';
import { claudeArgsOf } from '../lib/launch.mjs';
import { launch } from './scratch.mjs';
import { parseArgs, evidence, harness, scratchRoot, sleep, finish, transcript, forgetTranscripts } from './rig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const opt = parseArgs(process.argv.slice(2), {});
const root = fs.realpathSync(scratchRoot('guard'));
const ev = evidence(opt.out || path.join(here, '..', 'runs', `guard-${Date.now()}`));
const seat = process.env.CLAUDE_CONFIG_DIR;
const shell = process.env.SHELL || '/bin/zsh';
const termDir = path.join(root, 'terminal');
const deskDir = path.join(root, 'desk');
const result = {};

// The scratch launch, minus its session id: typed as plain `claude`.
const l = launch({ root, id: 'g1', shell });
const own = claudeArgsOf(l.args);
const sidAt = own.indexOf('--session-id');
own.splice(sidAt, 2);
const q = (a) => `'${a.replace(/'/g, `'\\''`)}'`;
const scratchEnv = Object.fromEntries(['CLAUDE_CODE_NO_FLICKER', 'XDG_STATE_HOME', 'CLAUDE_SESSION_STORE', 'CLAUDE_SESSION_RECORDER_LOG', 'DESK_QUEUE_DIR'].map((k) => [k, l.env[k]]));
fs.mkdirSync(deskDir, { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(deskDir, 'launch.json'), JSON.stringify({ shell, env: scratchEnv, args: own.filter((a) => a !== '-n' && !a.startsWith('desk-surface-')) }));

await startServer(termDir);
const tc = await client(termDir);
const t = harness(tc);
await tc.call({ op: 'spawn', id: 'tab', kind: 'shell', file: shell, args: ['-l', '-i'], cwd: l.cwd, env: l.env, cols: 120, rows: 40 });
await t.until('tab', (_, s) => s.lines.some((x) => x.trim()), 15000, 200);
await sleep(1500);

// Types a command at the tab's prompt and walks Claude Code to its box.
async function claudeInTab(extra) {
  await t.keys('tab', `claude ${[...extra, ...own].map(q).join(' ')}\r`);
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const { state, screen } = await t.read('tab', false);
    if (state.state === 'idle' && state.vim) return true;
    if (state.trust) await t.keys('tab', state.trust.selected === 'yes' ? '\r' : '\x1b[B');
    else if (state.state === 'other' && screen.lines.some((x) => /esc to close$/i.test(x.trim()))) await t.keys('tab', '\x1b');
  }
  return false;
}
const idleTab = () => t.until('tab', (s) => s.state === 'idle', 60000, 300);
const cliOpen = async (sid) => {
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(here, '..', 'cli.mjs'), 'open', '--dir', deskDir, '--cwd', l.cwd, '--seat', seat, '--resume', sid, '--id', 'moved'], { encoding: 'utf8' });
    return { ok: true, out: stdout.trim() };
  } catch (e) {
    return { ok: false, code: e.code, err: e.stderr.trim() };
  }
};
async function endInTab(sid) {
  await t.keys('tab', '/exit\r');
  for (let i = 0; i < 100 && runningOn(seat, sid).length; i++) await sleep(200);
  return runningOn(seat, sid).length === 0;
}

// 1. Plain `claude` in the tab, one message so it has a transcript.
result.plainUp = await claudeInTab([]);
await t.keys('tab', 'Say ok. No tools.\r');
await sleep(1500);
await idleTab();
const sid = path.basename(transcript(l.cwd).file ?? '', '.jsonl');
result.sid = !!sid;
result.plainRunning = runningOn(seat, sid).length;
result.refusedWhilePlain = await cliOpen(sid);
result.plainEnded = await endInTab(sid);

// 2. Taken into the desk once it has ended, with its history.
result.openAfterEnd = await cliOpen(sid);
const dc = await client(deskDir);
const d = harness(dc);
const up = await d.until('moved', (s) => s.state === 'idle' && !!s.vim, 60000, 300);
result.deskIdle = !up.timedOut;
result.deskOnTranscript = runningOn(seat, sid).length;
result.transcripts = fs.readdirSync(path.dirname(transcript(l.cwd).file)).filter((f) => f.endsWith('.jsonl')).length;
const cards = (await dc.call({ op: 'cards' })).cards;
result.deskLast = cards.find((c) => c.id === 'moved')?.last ?? null;

// 3. Closed in the desk, then `claude -c` in the tab: refused again.
await dc.call({ op: 'kill', id: 'moved' });
for (let i = 0; i < 100 && runningOn(seat, sid).length; i++) await sleep(200);
result.continueUp = await claudeInTab(['-c']);
result.continueRunning = runningOn(seat, sid).length;
result.refusedWhileContinued = await cliOpen(sid);
result.continueEnded = await endInTab(sid);

const log = fs.readFileSync(path.join(deskDir, 'events.log'), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x));
result.deskLog = log.filter((e) => ['open-refused', 'session-start', 'session-ready', 'session-not-ready', 'ready-error', 'state', 'exit', 'close'].includes(e.event)).map(({ t, src, ...e }) => e);
ev.log('summary', result);
console.log(JSON.stringify(result, null, 1));
await dc.call({ op: 'holder-shutdown' }).catch(() => {});
dc.close();
console.log(JSON.stringify(await finish(tc, root, [l.cwd])));
forgetTranscripts([l.cwd]);
tc.close();
