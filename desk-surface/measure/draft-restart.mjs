#!/usr/bin/env node
// What a restart brings back and what it says it loses, end to end on
// scratch sessions typed as `claude` in a terminal, through this
// checkout's wrapper: a draft of several lines with images, attached again
// in order (the files compared, and the model asked for their colours); a
// draft taller than its box with two long pastes and two images, from INSERT
// and NORMAL, idle and in a turn, by a restart asked for, the automatic one
// and a stopped holder, its box and what the model then gets compared with
// one never restarted (whole); a session whose editor is not the desk's,
// whose long paste is named first and marked in its place, and which has the
// desk's from then on (old); an image whose file is gone, the same; the
// editor key and a commit from a session, which get the owner's editor
// (editor); the draft of a session that never sent a message; a turn, a
// permission prompt, a question, a queued message and a background subagent,
// each refused until agreed to, then restarted over, the transcript going
// on; the previews of pasted pictures over a restart with Cmd + r in a window
// (previews); and the same draft after a lost holder.
//
//   node measure/draft-restart.mjs [--out runs/<name>] [--only images,loss,...]
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { client, startServer } from '../lib/client.mjs';
import { connect } from '../lib/ndjson.mjs';
import { claudeArgsOf } from '../lib/launch.mjs';
import { imageDir } from '../lib/draft.mjs';
import { logFile } from '../lib/log.mjs';
import { keysOf, lossText } from '../lib/restart.mjs';
import { launch } from './scratch.mjs';
import { png } from './png.mjs';
import { parseArgs, evidence, harness, scratchRoot, sleep, finish, alive, transcript } from './rig.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const opt = parseArgs(process.argv.slice(2), {});
const root = fs.realpathSync(scratchRoot('draft'));
const ev = evidence(opt.out || path.join(ROOT, 'runs', `draft-restart-${Date.now()}`));
const seat = process.env.CLAUDE_CONFIG_DIR;
const shell = process.env.SHELL || '/bin/zsh';
const stateDir = path.join(root, 'desk');
const q = (a) => `'${a.replace(/'/g, `'\\''`)}'`;
const only = opt.only ? new Set(opt.only.split(',')) : null;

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
const settings = (o = {}) => fs.writeFileSync(path.join(stateDir, 'settings.json'), JSON.stringify({ autoUpdate: false, autoRestart: false, ...o }));
settings();
// An older Claude Code for the ids in stale-ids only.
const staleIds = path.join(root, 'stale-ids');
fs.writeFileSync(staleIds, '');
fs.writeFileSync(path.join(root, 'fake-claude'), '#!/bin/bash\necho 0.0.1\n', { mode: 0o755 });
fs.writeFileSync(
  path.join(root, 'stale.sh'),
  `#!/bin/bash\nfor a in "$@"; do grep -qx -- "$a" '${staleIds}' && export SESSION_STALE_CLAUDE_BIN='${root}/fake-claude'; done\nexec '${path.join(ROOT, '..', 'claude', 'session-stale.sh')}' "$@"\n`,
  { mode: 0o755 },
);
process.env.DESK_SURFACE_STALE_BIN = path.join(root, 'stale.sh');
// Every shell of the scratch desk reads the owner's files, then this
// checkout's wrapper. The wrapper's claude-trust would take a scratch
// folder's trust off again at the resume, since the folder is on no list.
const zdot = path.join(root, 'zdot');
fs.mkdirSync(zdot);
for (const f of ['.zshenv', '.zprofile', '.zlogin']) fs.writeFileSync(path.join(zdot, f), `[ -f ~/${f} ] && . ~/${f}\n`);
fs.writeFileSync(path.join(zdot, '.zshrc'), `. ~/.zshrc\n. ${q(path.join(ROOT, '..', '.shellrc'))} > /dev/null 2>&1\nclaude-trust() { :; }\n`);
fs.writeFileSync(
  path.join(stateDir, 'launch.json'),
  JSON.stringify({
    shell,
    args: own,
    env: {
      ZDOTDIR: zdot,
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

async function session(id, { message = true, before = ':' } = {}) {
  const cwd = path.join(root, id);
  fs.mkdirSync(cwd, { recursive: true });
  cwds.push(cwd);
  await c.call({ op: 'shell', id, cwd });
  await sleep(3000);
  await h.keys(id, `${before}; export CLAUDE_PERSONAL_SETTINGS=${q(settingsFile)} CLAUDE_WORK_SETTINGS=${q(settingsFile)}; clear\r`);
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

// A draft of 24 rows: text, two long pastes and two images, one paste right
// after a word. `flatBox` is all of it as the box shows it, read at a height
// it fits, numbers aside.
const rowsOf = (n, word) => Array.from({ length: n }, (_, i) => `${word} ${i + 1}: the same words again`).join('\r');
async function tallDraft(id) {
  await type(id, 'Reply with one word: the colour of');
  await type(id, ' ');
  await paste(id, green);
  await type(id, NEWLINE);
  await type(id, 'the log:');
  await paste(id, rowsOf(14, 'log'));
  for (let i = 1; i <= 18; i++) (await type(id, NEWLINE), await type(id, i % 6 ? `  point ${i}, with  two spaces` : ''));
  await paste(id, blue);
  await type(id, ' and ');
  await paste(id, rowsOf(12, 'trace'));
  await type(id, ' the end');
  await sleep(700);
}
const flatBox = async (id) => {
  const { cols, rows } = (await h.read(id)).screen;
  await c.call({ op: 'resize', id, cols, rows: 120 });
  await sleep(800);
  const text = await box(id);
  await c.call({ op: 'resize', id, cols, rows });
  await sleep(500);
  return text?.replace(/#\d+/g, '#N') ?? null;
};
// The last message the model got: its text, numbers aside, and its images.
const got = (id) => {
  const m = transcript(path.join(root, id)).records.filter((r) => r.type === 'user' && !r.isMeta && Array.isArray(r.message.content) && r.message.content.some((x) => x.type === 'image')).at(-1);
  if (!m) return null;
  const of = (type) => m.message.content.filter((x) => x.type === type);
  return { text: of('text').map((x) => x.text).join('|').replace(/#\d+/g, '#N').replace(/id="[^"]*"/g, 'id'), images: of('image').map((x) => x.source.data) };
};
const send = async (id) => {
  if ((await h.read(id)).state.box) await sleep(300);
  await h.keys(id, '\r');
  for (let i = 0; i < 40 && !got(id); i++) await sleep(500);
  return got(id);
};
const orders = (id) => fs.readdirSync(path.join(stateDir, 'orders')).filter((f) => f.split('.')[0] === id);
let control = null;
async function untouched() {
  if (control) return control;
  await session('w0');
  await tallDraft('w0');
  const shown = await flatBox('w0');
  control = { shown, sent: await send('w0') };
  check('whole: one never restarted, for comparison', control.sent?.images.length === 2 && (control.sent.text.match(/<pasted_content/g) ?? []).length === 2, control.sent && { chars: control.sent.text.length, images: control.sent.images.length });
  return control;
}
async function backWhole(name, id, r) {
  const want = await untouched();
  const shown = await flatBox(id);
  check(`${name}: the draft is back, its box the same`, r.textBack !== false && shown === want.shown, r.why ?? (shown === want.shown ? undefined : { shown, want: want.shown }));
  check(`${name}: nothing said lost, no copy left`, !r.lost && !r.plain && !fs.existsSync(path.join(stateDir, 'drafts', id)) && !recordOf(id).whole && !orders(id).length, { lost: r.lost, orders: orders(id) });
  await idle(id, 2000);
  const sent = await send(id);
  check(`${name}: the model gets the same, pastes marked, images right`, JSON.stringify(sent) === JSON.stringify(want.sent), sent && { chars: sent.text.length, of: want.sent.text.length, images: sent.images.length });
}

const parts = {
  async whole() {
    await untouched();
    let turnOf = Promise.resolve();
    await Promise.all(
      [['w1', 'INSERT', false], ['w2', 'NORMAL', false], ['w3', 'INSERT', true], ['w4', 'NORMAL', true]].map(async ([id, vim, turn]) => {
        const name = `whole, ${vim}${turn ? ', in a turn' : ''}`;
        await session(id);
        if (turn) {
          await submit(id, 'Write a 6000-word story about a night ferry. No tools.');
          await h.until(id, (s) => s.state === 'working', 20000);
        }
        await tallDraft(id);
        if (vim === 'NORMAL') await h.keys(id, '\x1b');
        await sleep(1000);
        // One restart at a time.
        const mine = turnOf.then(async () => {
          const x = await ask(id);
          check(`${name}: the first press names ${turn ? 'the turn alone' : 'nothing'}`, lossText(x.losses ?? []) === (turn ? 'the turn in progress' : ''), x.refused ?? lossText(x.losses));
          return restart(id, { agreed: keysOf(x.losses ?? []) });
        });
        turnOf = mine.catch(() => {});
        const r = await mine;
        check(`${name}: restarted`, r.outcome === 'restarted', r.why);
        (result.whole ??= {})[id] = { stopMs: r.stopMs, upMs: r.upMs };
        await backWhole(name, id, r);
      }),
    );
  },
  async auto() {
    await session('w5');
    await tallDraft('w5');
    await h.keys('w5', '\x1b');
    await sleep(1000);
    fs.writeFileSync(staleIds, `${recordOf('w5').sessionId}\n`);
    settings({ autoRestart: true, autoRestartIdleMinutes: 5 / 60, staleCheckSeconds: 3 });
    let r = null;
    const log = logFile(stateDir);
    const auto = () => fs.readFileSync(log, 'utf8').split('\n').filter((l) => /"restart"/.test(l) && /"w5"/.test(l)).map((l) => JSON.parse(l)).filter((e) => e.auto).at(-1);
    for (let i = 0; i < 120 && !(r = auto()); i++) await sleep(500);
    settings();
    check('automatic: restarted on its own', r?.outcome === 'restarted', r?.why ?? (await c.call({ op: 'cards' })).cards.find((x) => x.id === 'w5'));
    if (r) await backWhole('automatic', 'w5', r);
  },
  async stopped() {
    await session('w6');
    await tallDraft('w6');
    await untouched();
    const pids = (await c.call({ op: 'holder-list' })).sessions.map((s) => s.pid);
    await c.call({ op: 'holder-shutdown' }).catch(() => {});
    c.close();
    for (let i = 0; i < 50 && pids.some(alive); i++) await sleep(200);
    const kept = path.join(stateDir, 'drafts', 'w6');
    check('stopped: the draft waits, for this user only', (fs.statSync(kept).mode & 0o777) === 0o700 && fs.readdirSync(kept).every((f) => (fs.statSync(path.join(kept, f)).mode & 0o777) === 0o600), fs.readdirSync(kept));
    await startServer(stateDir);
    c = await client(stateDir);
    h = harness(c);
    const walk = sleep(3000).then(() => trustOrWait('w6', (s) => s.state === 'idle').catch(() => {}));
    const { results } = await c.call({ op: 'restore', ids: ['w6'] }, 180000);
    await walk;
    await backWhole('stopped', 'w6', { ...results[0], textBack: results[0].restored });
  },
  async old() {
    await session('w7', { before: 'unset DESK_SURFACE_EDITOR' });
    await tallDraft('w7');
    const x = await ask('w7');
    check('old: a draft taller than its box is named', /too tall/.test(lossText(x.losses)), lossText(x.losses));
    await h.keys('w7', '\x15');
    for (let i = 0; i < 60 && (await box('w7')) !== ''; i++) await h.keys('w7', '\x15').then(() => sleep(60));
    await type('w7', 'see ');
    await paste('w7', rowsOf(12, 'trace'));
    const y = await ask('w7');
    check('old: so is a long paste', /\[Pasted text #\d+ \+11 lines\] in its draft/.test(lossText(y.losses)), lossText(y.losses));
    const r = await restart('w7', { agreed: keysOf(y.losses) });
    check('old: marked in its place', r.textBack && /^see \[Pasted text #\d+ \+11 lines lost\]$/.test(await box('w7')), r.why ?? (await box('w7')));
    await h.keys('w7', '\x15');
    await sleep(500);
    await tallDraft('w7');
    const z = await ask('w7');
    const r2 = await restart('w7', { agreed: keysOf(z.losses) });
    check('old: from then on its draft is whole', !z.losses.length && r2.outcome === 'restarted', r2.why ?? lossText(z.losses));
    await backWhole('old', 'w7', r2);
  },
  async editor() {
    // The owner's own editor, on the prompt.
    await session('w8', { message: false });
    await type('w8', 'typed by the owner');
    await h.keys('w8', '\x07');
    await sleep(2500);
    const open = (await h.read('w8')).screen.lines.join('\n');
    check('editor: Ctrl+G opens nvim on the draft', /typed by the owner/.test(open) && /~/.test(open) && !(await h.read('w8')).state.box);
    const x = await ask('w8');
    check('editor: a restart then is not nothing to lose, and reads nothing', x.losses?.length > 0 && (await h.read('w8')).screen.lines.join('\n') === open, lossText(x.losses ?? []));
    await h.keys('w8', 'A, and in nvim\x1b');
    await sleep(300);
    await h.keys('w8', ':wq\r');
    await sleep(2000);
    check('editor: and what it saves is the draft', (await box('w8')) === 'typed by the owner, and in nvim', await box('w8'));
    // A commit from a session's shell command, whose GIT_EDITOR Claude Code
    // sets to `true`: with it, no editor is asked for at all.
    const own = path.join(root, 'own-editor.sh');
    fs.writeFileSync(own, '#!/bin/bash\necho "from the owner\'s editor" > "$1"\n', { mode: 0o755 });
    await session('w9', { message: false, before: `export VISUAL=${q(own)} EDITOR=${q(own)}` });
    await submit('w9', 'Use the Bash tool to run exactly this, once, then stop: git init -q . && env -u GIT_EDITOR git -c user.name=x -c user.email=x@example.com commit -q --allow-empty; git log --format=%s; echo "visual is $VISUAL, git editor is $(git var GIT_EDITOR)"');
    await cardIs('w9', 'permission');
    await h.keys('w9', '\r');
    await idle('w9');
    await sleep(1500);
    const out = transcript(path.join(root, 'w9')).records.flatMap((r) => (Array.isArray(r.message?.content) ? r.message.content : [])).filter((x) => x.type === 'tool_result').map((x) => (typeof x.content === 'string' ? x.content : JSON.stringify(x.content))).join('\n');
    check('editor: a commit with no message gets the owner\'s editor', /from the owner's editor/.test(out), out.slice(0, 400));
  },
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
  // The previews of pasted pictures (terminalImages, lib/images.mjs), over a
  // draft with images: a terminal opened with them off has them after Cmd +
  // r, r in a window with the setting on, and not after one with it off; its
  // shell keeps what the last restart set. Cmd + c in the search field is
  // that field's. The pictures are handed from one server to the next.
  async previews() {
    await session('p1');
    await imageDraft('p1');
    await type('p1', NEWLINE);
    await paste('p1', green);
    const full = await box('p1');
    // While it runs, a resume whose folder lost its trust meanwhile (any
    // claude started on this machine sweeps it) is let in, through
    // the holder, since the server drops keys during a restart.
    const window = async (name, ...more) => {
      let up = true;
      const holder = await connect(path.join(stateDir, 'holder.sock'));
      const trusting = (async () => {
        while (up) {
          const { state } = await h.read('p1', false);
          if (state.trust) await holder.request({ op: 'write', id: 'p1', data: state.trust.selected === 'yes' ? '\r' : '\x1b[B' });
          await sleep(400);
        }
      })();
      const { stdout } = await promisify(execFile)(path.join(ROOT, 'node_modules', '.bin', 'electron'), [path.join(ROOT, 'app', 'main.mjs'), '--dir', stateDir, '--shot', path.join(ev.dir, name), '--size', '1500x900', '--screen', '1500x900', '--wait', '5000', '--frame-times', '500', ...more], { timeout: 240000 }).finally(() => (up = false));
      await trusting;
      holder.close();
      return JSON.parse(stdout.trim().split('\n').at(-1));
    };
    const shown = ({ frames }) => ({ pictures: frames.pictures, missing: frames.missing });
    const lastRestart = () => fs.readFileSync(logFile(stateDir), 'utf8').split('\n').filter((l) => /"event":"restart"/.test(l) && /"p1"/.test(l)).map((l) => JSON.parse(l)).at(-1);
    const none = await window('previews-off.png');
    check('previews: none with the setting off', !none.frames.pictures, shown(none));
    for (const on of [true, false, true]) {
      settings({ terminalImages: on });
      const was = lastRestart()?.t;
      const w = await window(`previews-restarted-${on ? 'on' : 'off'}.png`, '--press', 'Cmd+KeyR,KeyR', '--gap', '5000', '--after', '30000');
      const said = lastRestart();
      const after = await box('p1');
      check(`previews: Cmd + r, r with the setting ${on ? 'on' : 'off'} restarts it, the draft back`, said?.t !== was && said?.outcome === 'restarted' && flat(after) === flat(full) && attachedAre('p1', after, [green, red, blue, green]), said?.why ?? after);
      check(`previews: ${on ? 'shown' : 'none'} after it`, on ? w.frames.pictures > 0 && !w.frames.missing : !w.frames.pictures, shown(w));
    }
    const find = await window('previews-find.png', '--press', 'Cmd+KeyF,Text:ferry', '--copy');
    check('previews: Cmd + c in the search field is not the match', find.copy.focus === 'INPUT' && find.copy.text === '', find.copy);
    await c.call({ op: 'exit' }).catch(() => {});
    c.close();
    await sleep(1500);
    const saved = path.join(stateDir, 'pictures.json');
    check('previews: kept for the next server, for this user only', (fs.statSync(saved, { throwIfNoEntry: false })?.mode & 0o777) === 0o600);
    await startServer(stateDir);
    c = await client(stateDir);
    h = harness(c);
    check('previews: and gone once it has them', !fs.existsSync(saved));
    await h.keys('p1', '\x15');
    for (let i = 0; i < 60 && (await box('p1')) !== ''; i++) await h.keys('p1', '\x15').then(() => sleep(60));
    await submit('p1', '/exit');
    await sleep(5000);
    await h.keys('p1', 'clear; echo "force $CLAUDE_CODE_FORCE_TERMINAL_IMAGES, thumbnails $CLAUDE_CODE_IMAGE_THUMBNAILS"\r');
    await sleep(1500);
    const { lines } = (await h.read('p1')).screen;
    check('previews: the shell keeps the setting', lines.includes('force 1, thumbnails 1'), lines.filter(Boolean).slice(0, 6));
    settings();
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
    check('paste: the first press names the image alone', /^\[Image #\d+\] in its draft$/.test(lossText(x.losses)), lossText(x.losses));
    const no = await restart('d2');
    check('paste: refused unagreed, nothing touched', no.outcome === 'refused' && (await box('d2')) === before, no.why);
    const r = await restart('d2', { agreed: keysOf(x.losses) });
    const after = await box('d2');
    check('paste: marked in place, the rest back', r.textBack && /^before \[Pasted text #\d+ \+10 lines\] between \[Image #\d+\]\s*\[Image #\d+ lost\] after one\n\n  three\nfour\nfive$/.test(after), after);
    check('paste: the image left is the right one', attachedAre('d2', after, [red]));
    check('paste: the result says what is lost', r.lost?.length === 1, r.lost);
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
    // Lost, not stopped: nothing is saved as it goes.
    process.kill(JSON.parse(fs.readFileSync(path.join(stateDir, 'holder.json'), 'utf8')).pid, 'SIGKILL');
    await sleep(1500);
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
