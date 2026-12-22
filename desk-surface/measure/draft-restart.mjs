#!/usr/bin/env node
// What a restart brings back and what it says it loses, end to end on
// scratch sessions typed as `claude` in a terminal, through this
// checkout's wrapper: a draft of several lines with images, attached again
// in order (the files compared, and the model asked for their colours); a
// long paste and an image whose file is gone, named first and marked in
// their place, with a five-line paste back as text; the draft of a session that never sent a message; a turn, a
// permission prompt, a question, a queued message and a background
// subagent, each refused until agreed to, then restarted over, the
// transcript going on; and the same draft after a lost holder.
//
//   node measure/draft-restart.mjs [--out runs/<name>] [--only images,loss,...]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { client, startServer } from '../lib/client.mjs';
import { claudeArgsOf } from '../lib/launch.mjs';
import { imageDir } from '../lib/draft.mjs';
import { keysOf, lossText } from '../lib/restart.mjs';
import { launch } from './scratch.mjs';
import { parseArgs, evidence, harness, scratchRoot, sleep, finish, alive } from './rig.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const opt = parseArgs(process.argv.slice(2), {});
const root = fs.realpathSync(scratchRoot('draft'));
const ev = evidence(opt.out || path.join(ROOT, 'runs', `draft-restart-${Date.now()}`));
const seat = process.env.CLAUDE_CONFIG_DIR;
const shell = process.env.SHELL || '/bin/zsh';
const stateDir = path.join(root, 'desk');
const q = (a) => `'${a.replace(/'/g, `'\\''`)}'`;
const only = opt.only ? new Set(opt.only.split(',')) : null;

// A square of one colour.
function png(file, rgb, size = 64) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4);
    const crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), ...Array(size).fill(Buffer.from(rgb))]);
  fs.writeFileSync(file, Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(size).fill(row)))), chunk('IEND', Buffer.alloc(0))]));
  return file;
}
const red = png(path.join(root, 'red.png'), [255, 0, 0]);
const green = png(path.join(root, 'green.png'), [0, 160, 0]);
const blue = png(path.join(root, 'blue.png'), [0, 0, 255]);

// The scratch launch as slots.mjs types it: its settings file through the
// variable the wrapper reads, since a restart refuses a `--settings` passed
// by hand.
const l = launch({ root, id: 'base', shell });
const own = claudeArgsOf(l.args);
own.splice(own.indexOf('--session-id'), 2);
const settingsFile = own.splice(own.indexOf('--settings'), 2)[1];
own.splice(own.indexOf('-n'), 2);
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(stateDir, 'settings.json'), JSON.stringify({ autoUpdate: false, autoRestart: false }));
fs.writeFileSync(
  path.join(stateDir, 'launch.json'),
  JSON.stringify({
    shell,
    args: own,
    env: {
      ...Object.fromEntries(['CLAUDE_CODE_NO_FLICKER', 'XDG_STATE_HOME', 'CLAUDE_SESSION_STORE', 'CLAUDE_SESSION_RECORDER_LOG', 'DESK_QUEUE_DIR'].map((k) => [k, l.env[k]])),
      DESK_CONFIG: path.join(root, 'no-desk-config.json'),
      DESK_STATE_DIR: path.join(root, 'desk-state'),
    },
  }),
);

await startServer(stateDir);
let c = await client(stateDir);
let h = harness(c);
const cwds = [];
const result = {};
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`);
  (result.checks ??= []).push({ name, ok: !!ok, detail });
};
const done = async (code) => {
  fs.writeFileSync(path.join(ev.dir, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
  const tmps = cwds.map((cwd) => path.dirname(path.dirname(imageDir({ transcript: `/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}/x`, sessionId: 'x' }))));
  console.log(JSON.stringify(await finish(c, root, cwds).catch((x) => x.message)));
  for (const t of tmps) fs.rmSync(t, { recursive: true, force: true });
  process.exit(code);
};
const bail = (e) => {
  console.error(e);
  done(1);
};
process.on('unhandledRejection', bail);
process.on('uncaughtException', bail);

const recordOf = (id) => JSON.parse(fs.readFileSync(path.join(stateDir, 'restore.json'), 'utf8')).sessions[id] ?? null;
const box = async (id) => (await h.read(id)).state.box?.text ?? null;
const paste = async (id, text, ms = 700) => (await h.keys(id, `\x1b[200~${text}\x1b[201~`), await sleep(ms));
const type = async (id, text) => (await h.keys(id, text), await sleep(150));
const NEWLINE = '\x1b[13;2u';
const trustOrWait = async (id, want) => {
  for (let i = 0; i < 100; i++) {
    const { state } = await h.read(id, false);
    if (state.trust) await h.keys(id, state.trust.selected === 'yes' ? '\r' : '\x1b[B');
    else if (want(state)) return true;
    await sleep(400);
  }
  return false;
};
const idle = (id, ms = 90000) => h.until(id, (s) => s.state === 'idle' && !!s.vim, ms, 400);
// Mirrors the first and second press: what a restart would lose, then the
// restart agreeing to it.
const ask = async (id) => (await c.call({ op: 'restart-check', id }, 60000)).result;
const restart = async (id, params = {}) => {
  const r = (await c.call({ op: 'restart', id, ...params }, 240000)).result;
  if (r.outcome === 'failed') ev.dump(`${id}-failed`, ['screen', (await h.read(id)).screen]);
  return r;
};

async function session(id, { message = true } = {}) {
  const cwd = path.join(root, id);
  fs.mkdirSync(cwd, { recursive: true });
  cwds.push(cwd);
  await c.call({ op: 'shell', id, cwd });
  await sleep(3000);
  // The wrapper's claude-trust would take the folder's trust off again at
  // the resume, since the folder is on no list.
  await h.keys(id, `. ${q(path.join(ROOT, '..', '.shellrc'))} > /dev/null 2>&1; claude-trust() { :; }; export CLAUDE_PERSONAL_SETTINGS=${q(settingsFile)} CLAUDE_WORK_SETTINGS=${q(settingsFile)}; clear\r`);
  await sleep(1500);
  await h.keys(id, `CLAUDE_CONFIG_DIR=${q(seat)} claude ${own.map(q).join(' ')}\r`);
  if (!(await trustOrWait(id, (s) => s.state === 'idle' && s.vim))) throw new Error(`${id} did not reach its prompt box`);
  await sleep(2500);
  if (!message) return;
  await h.act(id, 'reply', { text: 'Say the word ferry and nothing else.' });
  await sleep(1500);
  await idle(id);
}
const submit = async (id, text) => {
  await type(id, text);
  await sleep(500);
  await h.keys(id, '\r');
};
const lastMessage = async (id) => (await c.call({ op: 'cards' })).cards.find((x) => x.id === id)?.last ?? '';
// By its hooks, which know a prompt whatever it looks like on screen.
const cardIs = async (id, state) => {
  for (let i = 0; i < 120 && (await c.call({ op: 'cards' })).cards.find((x) => x.id === id)?.state !== state; i++) await sleep(500);
  await sleep(1000);
};
const imageNumbers = (text) => [...(text ?? '').matchAll(/\[Image #(\d+)\]/g)].map((m) => Number(m[1]));
const attachedAre = (id, text, files) => {
  const dir = imageDir(recordOf(id));
  const ns = imageNumbers(text);
  return ns.length === files.length && ns.every((n, i) => fs.readFileSync(path.join(dir, `${n}.png`)).equals(fs.readFileSync(files[i])));
};
async function imageDraft(id) {
  // The first image, taken out again, so the numbers do not start at 1.
  await paste(id, blue);
  await h.keys(id, '\x15');
  await sleep(300);
  await type(id, 'name the colour of ');
  await paste(id, green);
  await type(id, ', of ');
  await paste(id, red);
  await type(id, ' and of ');
  await paste(id, blue);
  for (const row of ['in that order,', 'one word each,', '  no tools,', 'nothing else.']) (await type(id, NEWLINE), await type(id, row));
  await sleep(700);
  return box(id);
}
const flat = (t) => (t ?? '').replace(/\[Image #\d+\]/g, '[Image]');

const parts = {
  async images() {
    await session('d1');
    const before = await imageDraft('d1');
    const x = await ask('d1');
    check('images: nothing to lose', x.losses?.length === 0, x.refused ?? lossText(x.losses ?? []));
    const r = await restart('d1');
    const after = await box('d1');
    result.images = { before, after, ms: r.upMs, why: r.why };
    check('images: the draft is back, its lines too', r.outcome === 'restarted' && r.textBack && flat(after) === flat(before), r.why ?? `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    check('images: the same images, in order', attachedAre('d1', after, [green, red, blue]));
    check('images: no copies left', !fs.existsSync(path.join(stateDir, 'drafts', 'd1')) && !recordOf('d1').kept);
    await h.keys('d1', '\r');
    await sleep(2500);
    await idle('d1');
    await sleep(1500);
    const said = await lastMessage('d1');
    check('images: the model sees them', /green\W+red\W+blue/i.test(said), said);
  },
  async paste() {
    await session('d2');
    await type('d2', 'before ');
    await paste('d2', Array.from({ length: 11 }, (_, i) => `row ${i + 1}`).join('\r'));
    await type('d2', ' between ');
    await paste('d2', red);
    await paste('d2', blue);
    await type('d2', ' after ');
    await paste('d2', ['one', '', '  three', 'four', 'five'].join('\r'));
    const before = await box('d2');
    const [, gone] = imageNumbers(before);
    fs.rmSync(path.join(imageDir(recordOf('d2')), `${gone}.png`));
    const x = await ask('d2');
    check('paste: the first press names both', /\[Pasted text #\d+ \+10 lines\], \[Image #\d+\] in its draft/.test(lossText(x.losses)), lossText(x.losses));
    const no = await restart('d2');
    check('paste: refused unagreed, nothing touched', no.outcome === 'refused' && (await box('d2')) === before, no.why);
    const r = await restart('d2', { agreed: keysOf(x.losses) });
    const after = await box('d2');
    check('paste: marked in place, the rest back', r.textBack && /^before \[Pasted text #\d+ \+10 lines lost\] between \[Image #\d+\]\s*\[Image #\d+ lost\] after one\n\n  three\nfour\nfive$/.test(after), after);
    check('paste: the image left is the right one', attachedAre('d2', after, [red]));
    check('paste: the result says what is lost', r.lost?.length === 2, r.lost);
  },
  async fresh() {
    await session('d3', { message: false });
    await type('d3', 'never sent ');
    await paste('d3', red);
    await sleep(500);
    const r = await restart('d3');
    const after = await box('d3');
    check('fresh: a session with no message yet comes back with its draft', r.outcome === 'restarted' && r.textBack && attachedAre('d3', after, [red]), r.why ?? after);
  },
  async turn() {
    await session('d4');
    await submit('d4', 'Write a 3000-word story about a night ferry. No tools.');
    await h.until('d4', (s) => s.state === 'working', 20000);
    await sleep(4000);
    await submit('d4', 'and a queued one');
    await type('d4', 'half typed ');
    await paste('d4', green);
    const x = await ask('d4');
    check('turn: the first press names the turn and the queued message', /^the turn in progress; 1 queued message$/.test(lossText(x.losses)), lossText(x.losses));
    const no = await restart('d4');
    check('turn: refused unagreed', no.outcome === 'refused' && no.fresh?.length === 2, no.why);
    const one = await restart('d4', { agreed: ['turn'] });
    check('turn: what was not named is said, and refused', one.fresh?.length === 1 && /queued/.test(one.why), one.why);
    const r = await restart('d4', { agreed: keysOf(x.losses) });
    const after = await box('d4');
    check('turn: restarted over it, the draft back', r.outcome === 'restarted' && r.textBack && /^half typed \[Image #\d+\]$/.test(after) && attachedAre('d4', after, [green]), r.why ?? after);
    await h.keys('d4', '\x15');
    await sleep(300);
    await submit('d4', 'What did I ask you to write about? Two words, no tools.');
    await sleep(2500);
    await idle('d4');
    await sleep(1500);
    check('turn: the conversation goes on', /ferry/i.test(await lastMessage('d4')), await lastMessage('d4'));
  },
  async asks() {
    await session('d5');
    await submit('d5', 'Use the Bash tool to run exactly: touch probe.txt');
    await cardIs('d5', 'permission');
    const x = await ask('d5');
    check('asks: a permission prompt is named', /at a permission prompt for Bash/.test(lossText(x.losses)), lossText(x.losses));
    const r = await restart('d5', { force: true });
    check('asks: --force restarts over it, and it did not run', r.outcome === 'restarted' && !fs.existsSync(path.join(root, 'd5', 'probe.txt')), r.why);
    await submit('d5', 'Use the AskUserQuestion tool once to ask me which colour I prefer, with exactly three options: Red, Green, Blue.');
    await cardIs('d5', 'choice');
    const y = await ask('d5');
    check('asks: a question is named', /the question it asks/.test(lossText(y.losses)), lossText(y.losses));
    const r2 = await restart('d5', { agreed: keysOf(y.losses) });
    check('asks: restarted over the question', r2.outcome === 'restarted', r2.why);
  },
  async agents() {
    await session('d6');
    await submit('d6', 'Use the Agent tool with run_in_background true to start one subagent described as "Slow count", told to write a 3000-word story about a lighthouse as its answer, using no tools. Then reply ok, without waiting for it.');
    await sleep(6000);
    for (let i = 0; i < 40 && !/^\s*ok\b/i.test(await lastMessage('d6')); i++) await sleep(500);
    await sleep(1500);
    const x = await ask('d6');
    check('agents: a background subagent is named', /^1 subagent active, last write .* \(Slow count\)/.test(lossText(x.losses ?? [])), x.refused ?? lossText(x.losses));
    const no = await restart('d6');
    check('agents: refused unagreed', no.outcome === 'refused', no.why);
    const r = await restart('d6', { agreed: keysOf(x.losses ?? []) });
    check('agents: restarted over it', r.outcome === 'restarted', r.why);
  },
  async holder() {
    await session('d7');
    const before = await imageDraft('d7');
    await session('d8');
    await type('d8', 'look at ');
    await paste('d8', red);
    await sleep(4500);
    const pids = (await c.call({ op: 'holder-list' })).sessions.map((s) => s.pid);
    await c.call({ op: 'holder-shutdown' }).catch(() => {});
    c.close();
    for (let i = 0; i < 50 && pids.some(alive); i++) await sleep(200);
    // As a machine restart leaves it.
    fs.rmSync(imageDir(recordOf('d8')), { recursive: true });
    await startServer(stateDir);
    c = await client(stateDir);
    h = harness(c);
    const running = c.call({ op: 'restore', ids: ['d7', 'd8'] }, 180000);
    // A resumed session whose folder the wrapper took the trust off asks again.
    const walk = Promise.all(['d7', 'd8'].map((id) => sleep(3000).then(() => trustOrWait(id, (s) => s.state === 'idle').catch(() => {}))));
    const { account } = await running;
    await walk;
    const after = await box('d7');
    check('holder: images back while their files last', flat(after) === flat(before) && attachedAre('d7', after, [green, red, blue]), after);
    const other = await box('d8');
    check('holder: marked once they are gone', /^look at \[Image #\d+ lost\]$/.test(other), other);
    check('holder: and the account says so', /d8.*\[Image #\d+\] in its draft|\[Image #\d+\] in its draft/.test(account.line), account.line);
  },
};

for (const [name, run] of Object.entries(parts)) if (!only || only.has(name)) await run();
console.log(failed ? `${failed} failed` : 'all passed');
await done(failed ? 1 : 0);
