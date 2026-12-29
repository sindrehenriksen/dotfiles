#!/usr/bin/env node
// The server: one headless terminal per pty the holder keeps, the screen
// reading and the reply recipe, and a control socket for the driver and the
// window (cards, pty views, which session is staged). Apart from the
// restore file it holds no state the holder does not, so it can be killed
// and started again; on start it attaches to every pty the holder has and
// rebuilds each screen. When the holder goes, so does the server: whoever
// starts it next gets a fresh holder, and the window or `restore` brings the
// sessions back from the restore file (lib/restore.mjs, lib/comeback.mjs).
//
//   node server.mjs --dir <state dir>
//
// <state dir> holds holder.sock, server.sock, events.log, restore.json,
// restore-account.json, the hooks plugin (plugin/) and one hook file per
// Claude Code session (hooks/<id>.ndjson). The holder is started (detached)
// when its socket does not answer. On a state dir's first start the notes
// are opened, an editor on the notes file in a terminal like any other
// (lib/editor.mjs).
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn as spawnChild, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { lines, send, listen, connect, answers } from './lib/ndjson.mjs';
import { logger, logFile } from './lib/log.mjs';
import { nodeBinary } from './lib/node.mjs';
import { claimStart } from './lib/client.mjs';
import * as claude from './lib/claude.mjs';
import * as restore from './lib/restore.mjs';
import * as comeback from './lib/comeback.mjs';
import * as editors from './lib/editor.mjs';
import * as configs from './lib/configs.mjs';
import { placeAt } from './lib/desk.mjs';
import * as tiles from './lib/tiles.mjs';
import { cloudReader, viewFile } from './lib/cloud-read.mjs';
import { sessionsOf, view as cloudView, EVERY_MS as CLOUD_EVERY_MS, SHOWN_EVERY_MS as CLOUD_SHOWN_MS, viewerStart, SETTLED_MS as CLOUD_SETTLED_MS } from './lib/cloud.mjs';
import * as heats from './lib/heat.mjs';
import * as launches from './lib/launch.mjs';
import * as update from './lib/update.mjs';
import * as restarts from './lib/restart.mjs';
import * as drafts from './lib/draft.mjs';
import { COMPAT } from './lib/compat.mjs';
import { ringSizes } from './lib/stage.mjs';
import * as hammerspoon from './lib/hammerspoon.mjs';
import * as ghostty from './lib/ghostty.mjs';
import { sizing } from './lib/sizing.mjs';
import { IMAGES_ENV, reader, withoutCells } from './lib/images.mjs';
import { shortFolder, gitTop } from './lib/folder.mjs';
import { isMouseReport } from './lib/input.mjs';
import { messageOps, isEditor } from './lib/message-server.mjs';

const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless');
const { UnicodeGraphemesAddon } = require('@xterm/addon-unicode-graphemes');
const here = path.dirname(fileURLToPath(import.meta.url));
// The code this server runs, for `cli.mjs update` (lib/update.mjs).
const myCode = update.code(here, 'server');

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, []),
);
const dir = args.dir;
if (!dir) {
  console.error('usage: server.mjs --dir <state dir>');
  process.exit(2);
}
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const holderSock = path.join(dir, 'holder.sock');
const holderFile = path.join(dir, 'holder.json');
const serverSock = path.join(dir, 'server.sock');
const eventsLog = logFile(dir);
const t0 = Date.now();
const log = logger(eventsLog, 'server');
// Errors that repeat every poll are logged when they change, not each time.
const lastError = new Map();
function logError(event, e, fields = {}) {
  const key = `${event}:${fields.id ?? ''}`;
  if (lastError.get(key) === e.message) return;
  lastError.set(key, e.message);
  log(event, { ...fields, error: e.message });
}

// One server per state dir: a second would take the socket over and both
// would write the restore file.
function refuse(why) {
  log('start-refused', { pid: process.pid, why });
  console.error(`server: ${why}`);
  process.exit(1);
}
if (process.versions.electron) refuse('runs under node, not Electron (lib/node.mjs)');
if (await answers(serverSock)) refuse(`a server already runs on ${dir}; not starting a second`);
// Another may be attaching, not yet answering (lib/client.mjs, claimStart).
const claim = claimStart(dir);
if (!claim.ok) refuse(`a server is starting on ${dir} (pid ${claim.pid}); not starting a second`);
process.on('exit', claim.release);
const node = nodeBinary();

async function holder() {
  try {
    return { h: await connect(holderSock), started: false };
  } catch {}
  const child = spawnChild(
    node,
    [path.join(here, 'holder.mjs'), '--socket', holderSock, '--log', eventsLog, ...(args['ring-bytes'] ? ['--ring-bytes', args['ring-bytes']] : [])],
    { detached: true, stdio: 'ignore' },
  );
  child.unref();
  // The holder's code, as it started: an update compares it with the
  // checkout, and never restarts the holder itself.
  fs.writeFileSync(holderFile, JSON.stringify({ pid: child.pid, root: here, code: update.code(here, 'holder'), at: Date.now() }) + '\n', { mode: 0o600 });
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      return { h: await connect(holderSock), started: true };
    } catch {}
  }
  throw new Error('holder did not come up');
}

const { h, started: holderStarted } = await holder();
const holderMs = Date.now() - t0;
// Set while the server ends on purpose: true for an update, which closes its
// holder connection and leaves the holder running, 'stop' for a stop, which
// ends both. Nothing new starts from then on.
let exiting = false;
// A machine going down ends the holder too, and this server with it: only a
// server that is still here a second later has lost its holder, and says so
// for the next one (lib/comeback.mjs, stopCause).
// Until then the records stay as they were: what ran in the terminals ends
// with them, and is what a restore brings back.
const LOST_MS = 1000;
let holderLost = false;
h.socket.on('close', () => {
  if (exiting) return;
  holderLost = true;
  log('holder-gone', { pid: process.pid });
  setTimeout(() => {
    if (exiting) return;
    writeAlive({ lost: true });
    process.exit(1);
  }, LOST_MS);
});
const holderPid = (await h.request({ op: 'ping' })).pid;
// What the holder runs, when the server that started it said; a holder
// started before that is unknown to an update.
let holderInfo = { pid: holderPid };
try {
  const x = JSON.parse(fs.readFileSync(holderFile, 'utf8'));
  if (x.pid === holderPid) holderInfo = x;
} catch {}
const sessions = new Map();
// The editors of messages, which hold no place (lib/message-server.mjs).
const aside = new Map();
// The session the window shows on its stage, as the window last said.
let staged = null;
// The session whose card the window types into: the owner may be typing
// there, as on the stage.
let typing = null;
const records = restore.load(dir);
// $VISUAL of the sessions here, and where its orders go (draftOrder); an
// order an earlier server left is nobody's.
const editorScript = path.join(here, 'draft-editor.sh');
const ordersDir = path.join(dir, 'orders');
fs.rmSync(ordersDir, { recursive: true, force: true });
fs.mkdirSync(ordersDir, { mode: 0o700 });
// Drafts on their way back, with copies of their images (keepDraft).
const draftsDir = path.join(dir, 'drafts');
// Those no record waits on, left by a server that died before it could.
for (const id of fs.existsSync(draftsDir) ? fs.readdirSync(draftsDir) : []) if (!records[id]?.kept && !records[id]?.whole) drafts.drop(path.join(draftsDir, id));
const restoreFile = path.join(dir, 'restore.json');
const savedNow = () => fs.statSync(restoreFile, { throwIfNoEntry: false })?.mtimeMs ?? null;
let savedAt = savedNow();
let unsaved = false;
// Returns whether the records are on disk. A failed write (a full disk) is
// logged and tried again with the next save or tick, and never ends the
// server. A server on its way out leaves the file alone once the next one
// has written it.
function saveRecords(opts) {
  if (holderLost) return false;
  try {
    if (exiting === true && savedNow() !== savedAt) return false;
    restore.save(dir, records, opts);
    savedAt = savedNow();
    unsaved = false;
  } catch (e) {
    unsaved = true;
    logError('records-not-saved', e);
  }
  return !unsaved;
}
// A sign of life, so that what a later server finds stopped says when it
// last ran: before the machine started, or since (lib/comeback.mjs).
const aliveFile = path.join(dir, 'alive.json');
const ALIVE_MS = 10000;
let lastAlive = {};
try {
  lastAlive = JSON.parse(fs.readFileSync(aliveFile, 'utf8')) ?? {};
} catch {}
function writeAlive(fields = {}) {
  try {
    restore.writeWhole(aliveFile, JSON.stringify({ at: Date.now(), ...fields }) + '\n');
  } catch (e) {
    logError('alive-not-saved', e);
  }
}
const bootedAt = () => Date.now() - os.uptime() * 1000;
const notesFile = editors.notesFile(dir);
const hooksDir = path.join(dir, 'hooks');
fs.mkdirSync(hooksDir, { recursive: true, mode: 0o700 });
const pluginDir = claude.hooksPlugin(dir, [node, path.join(here, 'hook.mjs')]);
const accountFile = path.join(dir, 'restore-account.json');
let account = null;
try {
  account = JSON.parse(fs.readFileSync(accountFile, 'utf8'));
} catch {}
// The line for the window while Hammerspoon is not running.
const keysWatch = hammerspoon.watch();
const run = async (cmd, a) => (await promisify(execFile)(cmd, a, { encoding: 'utf8' })).stdout;

// Writes to one pty go through one queue, so a read-then-send never
// interleaves with another send to the same session.
function enqueue(s, fn) {
  const run = s.queue.then(fn, fn);
  s.queue = run.catch(() => {});
  return run;
}

// The pictures the last server on this state dir knew when it ended, which a
// trimmed ring no longer holds: written as it exits, read and removed as
// this one starts, since they are what was pasted. A server that crashed
// leaves none; the page then draws a dashed frame until one is sent again.
// Handed on here rather than kept by the holder, a change to which restarts
// every session.
const picturesFile = path.join(dir, 'pictures.json');
let keptPictures = {};
try {
  keptPictures = JSON.parse(fs.readFileSync(picturesFile, 'utf8'));
} catch {}
fs.rmSync(picturesFile, { force: true });
function savePictures() {
  const all = Object.fromEntries([...sessions.values()].filter((s) => s.pictures.pictures.size && !s.exited).map((s) => [s.id, { pid: s.meta.pid, pictures: [...s.pictures.pictures] }]));
  if (!Object.keys(all).length) return;
  try {
    fs.writeFileSync(picturesFile, JSON.stringify(all), { mode: 0o600 });
  } catch (e) {
    logError('pictures-save-failed', e);
  }
}

// Said once per terminal and Claude Code started in it: one asked for
// pictures (settings, terminalImages) that has sent none though a picture
// was just pasted, its preview due: a newer Claude Code that dropped or
// changed the variables, or sends them another way.
const PICTURE_TICKS = 5;
function checkPictures(s, rec, c) {
  if (!rec?.images || s.picturesSaid) return;
  const due = s.term.rows >= 18 && c.state === 'idle' && c.vim === 'INSERT' && /\[Image #\d+\]$/.test(c.box?.text ?? '') && s.pictures.sent() === (s.picturesBefore ?? 0);
  s.pictureTicks = due ? (s.pictureTicks ?? 0) + 1 : 0;
  if (s.pictureTicks < PICTURE_TICKS) return;
  s.picturesSaid = true;
  log('pictures-not-sent', { id: s.id });
}
// A claude starts in the terminal: judged anew, on what it sends itself.
function judgePictures(s) {
  s.picturesBefore = s.pictures.sent();
  s.picturesSaid = false;
}

function attachLocal(meta, ring) {
  const term = new Terminal({
    cols: meta.cols,
    rows: meta.rows,
    allowProposedApi: true,
    scrollback: 2000,
  });
  // Character widths as Claude Code counts them, as the window's terminals
  // do (README, Decisions): a screen read at other widths misplaces text.
  term.loadAddon(new UnicodeGraphemesAddon());
  const s = {
    id: meta.id,
    meta,
    term,
    queue: Promise.resolve(),
    replaying: true,
    lastData: Date.now(),
    // Characters of output the holder has sent for this pty, counted the
    // same way it counts them; a write carries it to say what was seen.
    out: meta.out,
    // The sizes the pty had, from which output on (lib/stage.mjs,
    // ringSizes), for a window replaying its ring.
    sizes: [{ at: meta.out, cols: meta.cols, rows: meta.rows }],
    exited: meta.exited,
    // The pictures it has sent, for a window whose ring has lost them: Claude
    // Code sends one again when its size changes, not on every redraw.
    pictures: reader(),
    // Whether it has sent any cannot be told from a ring that lost its
    // start (checkPictures), until a claude starts in it again.
    picturesSaid: !!meta.trimmed,
    title: '',
    bells: 0,
    kind: records[meta.id]?.kind ?? (meta.id === editors.NOTES_ID ? 'editor' : 'claude'),
    // Whether the terminal's shell outlives what runs in it (lib/launch.mjs);
    // a session started before terminals stayed ends with its claude, and
    // a notes pty from before ran the editor itself.
    terminal: records[meta.id]?.terminal ?? records[meta.id]?.kind === 'shell',
    hookOff: 0,
    hook: null,
  };
  term.onTitleChange((t) => (s.title = t));
  term.onBell(() => {
    if (!s.replaying) s.bells++;
  });
  // The notes review open in this terminal's editor, or the review key
  // finding nothing waiting (lib/editor.mjs, reviewVar). A replayed ring
  // gives the review's last word again, but no second "nothing waiting".
  // What nvim says of itself, and when the shell at the prompt read its
  // files, for a restart of the editor and the shell's mark once their
  // config changes (lib/configs.mjs); the last word again after a replay.
  term.parser.registerOscHandler(1337, (data) => {
    const u = editors.userVar(data);
    if (u?.name === editors.EDITOR_VAR) {
      const st = editors.editorState(u.value);
      if (st) s.editorSaid = st.gone ? null : st;
      return true;
    }
    if (u?.name === configs.SHELL_VAR) {
      s.shellLoaded = configs.shellLoaded(u.value) ?? s.shellLoaded;
      return true;
    }
    const v = editors.reviewVar(data);
    if (v == null) return false;
    s.review = v === 'open';
    if (v === 'none' && !s.replaying) s.nothingWaiting = (s.nothingWaiting ?? 0) + 1;
    return true;
  });
  // The emulator answers terminal queries (cursor position, device
  // attributes, colours). Answers to queries replayed from the ring are
  // stale and would land in the prompt box as typed text, so they are
  // dropped until the replay has been parsed.
  term.onData((data) => {
    if (s.replaying || s.exited) return;
    h.request({ op: 'write', id: s.id, data })
      .then((r) => r.ok || logError('pty-write-failed', new Error(r.error), { id: s.id, what: 'terminal report' }))
      .catch((e) => logError('pty-write-failed', e, { id: s.id, what: 'terminal report' }));
  });
  s.sizing = sizing({ size: () => ({ cols: term.cols, rows: term.rows }), resize: (cols, rows) => resize(s, cols, rows) });
  (isEditor(s.id) ? aside : sessions).set(s.id, s);
  if (keptPictures[s.id]?.pid === meta.pid) s.pictures.add(keptPictures[s.id].pictures);
  delete keptPictures[s.id];
  s.pictures.feed(ring);
  return new Promise((resolve) => {
    term.write(ring, () => {
      s.replaying = false;
      resolve(s);
    });
  });
}

h.onEvent((msg) => {
  const s = sessions.get(msg.id) ?? aside.get(msg.id);
  if (!s) return;
  if (msg.ev === 'data') {
    s.lastData = Date.now();
    s.out += msg.data.length;
    s.pictures.feed(msg.data);
    s.term.write(msg.data);
  } else if (msg.ev === 'exit') {
    s.exited = { exitCode: msg.exitCode, signal: msg.signal, at: msg.at };
    if (aside.has(s.id)) return void messageEditors.exited(s.id);
    const rec = records[s.id];
    log('exit', { id: s.id, kind: s.kind, exitCode: msg.exitCode, signal: msg.signal, reason: exitReason(rec, s.exited), upMs: msg.at - s.meta.startedAt });
    if (rec && !rec.exited) {
      rec.exited = s.exited;
      saveRecords();
    }
    if (s.kind === 'editor' && !s.terminal && rec && !rec.closed) shellAfterEditor(s, rec).catch((e) => log('shell-after-editor-failed', { id: s.id, error: e.message }));
  }
});

async function attach(id) {
  const r = await h.request({ op: 'attach', id });
  if (!r.ok) throw new Error(r.error);
  return attachLocal(r.session, r.ring);
}

const typeAside = async (id, data) => {
  const s = aside.get(id);
  if (s) await enqueue(s, () => write(s, data));
};
const messageEditors = messageOps({ dir, h, attach, aside, type: typeAside, seats: claudeSeats, launch: () => launches.config(dir), log });

const parsed = (s) => new Promise((resolve) => s.term.write('', resolve));

// `lines` is the text; `bright` is the same text with dim cells blanked,
// which is how a placeholder in the prompt box tells itself apart from typed
// text.
function screenOf(s) {
  const buf = s.term.buffer.active;
  const lines = [];
  const bright = [];
  const cell = buf.getNullCell();
  for (let y = 0; y < s.term.rows; y++) {
    const line = buf.getLine(buf.viewportY + y);
    let text = '';
    let lit = '';
    if (line) {
      for (let x = 0; x < s.term.cols; x++) {
        line.getCell(x, cell);
        if (cell.getWidth() === 0) continue;
        const ch = withoutCells(cell.getChars()) || ' ';
        text += ch;
        lit += cell.isDim() ? ' '.repeat(ch.length) : ch;
      }
    }
    lines.push(text.trimEnd());
    bright.push(lit.trimEnd());
  }
  return {
    lines,
    bright,
    cursor: { x: buf.cursorX, y: buf.cursorY },
    buffer: buf.type,
    cols: s.term.cols,
    rows: s.term.rows,
    title: s.title,
    bells: s.bells,
  };
}

// `out` is taken before parsing, so the screen shows at least that much
// output; anything later makes a write carrying it fail, never pass.
async function readScreen(s) {
  const out = s.out;
  await parsed(s);
  return { ...screenOf(s), out };
}

// Waits until the pty has been quiet for `quietMs`, so a screen read does not
// land mid-render. Gives up after `maxMs` and reads anyway.
// With `since`, first waits (up to `echoMs`) for output newer than that, so a
// read right after a keystroke does not see the screen from before it.
async function settle(s, quietMs = 250, maxMs = 3000, since = 0, echoMs = 1500) {
  const start = Date.now();
  while (since && s.lastData <= since && Date.now() - start < echoMs) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const quietFrom = Date.now();
  while (Date.now() - quietFrom < maxMs) {
    if (Date.now() - s.lastData >= quietMs) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return readScreen(s);
}

async function write(s, data, ifOut) {
  const r = await h.request({ op: 'write', id: s.id, data, ifOut });
  if (!r.ok) throw new Error(r.error);
}

async function resize(s, cols, rows) {
  s.term.resize(cols, rows);
  s.sizes.push({ at: s.out, cols, rows });
  if (s.sizes.length > 500) s.sizes.splice(0, s.sizes.length - 500);
  const r = await h.request({ op: 'resize', id: s.id, cols, rows });
  if (!r.ok) throw new Error(r.error);
}

// A paste of up to ten lines typed at Claude Code's prompt box, as the pieces
// that show as text there (lib/draft.mjs, unfolded); any other input, and a
// paste anywhere else, as it came.
async function pasteAt(s, data) {
  if (s.kind !== 'claude' || drafts.unfolded(data, s.term.rows) === data) return data;
  const screen = await readScreen(s);
  const c = claude.classify(screen);
  return screen.buffer === 'alternate' && (c.box || c.cut) ? drafts.unfolded(data, screen.rows) : data;
}

// The keystroke recipe is Claude Code's (lib/claude.mjs); this executes it
// step by step, re-reading the screen before each group and refusing when the
// screen no longer says what the step expects.
// Each attempt is one `act` line in the log: what was asked (a reply's
// length, never its text), the outcome, and why it was refused.
async function runRecipe(s, kind, params) {
  const t = Date.now();
  const asked = { chars: params.text?.length, choice: params.choice, option: params.option };
  return enqueue(s, async () => {
    // The box goes through states nobody typed while a recipe runs (empty
    // after a stash, the reply before its Enter); none of them is saved.
    s.acting = true;
    try {
      const r = await recipe(s, kind, params);
      log('act', { id: s.id, kind, ...asked, outcome: r.ok ? 'sent' : 'refused', step: r.step, reason: r.reason, steps: r.steps, ms: Date.now() - t });
      return r;
    } catch (e) {
      log('act', { id: s.id, kind, ...asked, outcome: 'error', error: e.message, ms: Date.now() - t });
      throw e;
    } finally {
      s.acting = false;
    }
  });
}

async function recipe(s, kind, params) {
  const steps = [];
  const before = await settle(s);
  // A card never writes to the session on the stage or the one typed into
  // from its card: the owner may be typing there. Putting unsent text back
  // is not a card's write, and only goes into an empty box.
  if (s.kind !== 'claude') return { ok: false, refused: true, reason: `the ${{ editor: 'editor', cloud: 'cloud session\'s view' }[s.kind] ?? 'shell'} is not a Claude Code session`, before };
  const putsBack = kind === 'restore' || kind === 'attach';
  if (s.id === staged && !putsBack) {
    return { ok: false, refused: true, reason: 'on the stage', before };
  }
  if (s.id === typing && !putsBack) return { ok: false, refused: true, reason: 'typed into from its card', before };
  if (restarting.has(s.id) && !putsBack) return { ok: false, refused: true, reason: 'restarting', before };
  const plan = claude.plan(kind, params, before);
  if (!plan.ok) {
    return { ok: false, refused: true, reason: plan.reason, before };
  }
  let screen = before;
  let sentAt = 0;
  for (const step of plan.steps) {
    if (step.expect) {
      screen = await settle(s, step.quietMs ?? 250, 3000, sentAt);
      let check = step.expect(claude.classify(screen), screen);
      for (const end = Date.now() + (step.withinMs ?? 0); check !== true && Date.now() < end; ) {
        screen = await settle(s, step.quietMs ?? 250, 1000);
        check = step.expect(claude.classify(screen), screen);
      }
      if (check !== true) {
        return { ok: false, refused: true, step: step.name, reason: check, before, at: screen, steps };
      }
    }
    sentAt = Date.now();
    if (step.keys) {
      // The holder refuses the write if the pty printed anything after the
      // screen this step checked, which closes the read-then-send race at
      // the one place that sees both.
      try {
        await write(s, step.keys, step.expect ? screen.out : undefined);
      } catch (e) {
        if (!/output since read/.test(e.message)) throw e;
        return { ok: false, refused: true, step: step.name, reason: 'screen changed after it was read', before, at: screen, steps };
      }
    }
    steps.push(step.name);
    if (step.waitMs) await new Promise((r) => setTimeout(r, step.waitMs));
  }
  const after = await settle(s, 400, 4000, sentAt);
  return { ok: true, steps, before, after };
}

function sessionInfo(s) {
  // `held`: typing to it is dropped now (`hold`).
  return { id: s.id, pid: s.meta.pid, cwd: s.meta.cwd, exited: s.exited, startedAt: s.meta.startedAt, bells: s.bells, cols: s.term.cols, rows: s.term.rows, held: !!s.hold };
}

// A session's name from its transcript (lib/claude.mjs,
// titleFromTranscript): its last megabyte first, then the whole file, read
// once when the session is opened.
function titleOf(file) {
  try {
    const size = fs.statSync(file).size;
    const tail = Math.min(size, 1024 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(tail);
    fs.readSync(fd, buf, 0, tail, size - tail);
    fs.closeSync(fd);
    return claude.titleFromTranscript(buf.toString('utf8')) ?? (size > tail ? claude.titleFromTranscript(fs.readFileSync(file, 'utf8')) : null);
  } catch {
    return null;
  }
}

// The transcript's last message: its first paragraph (`last`) and the whole
// as plain text (`message`). Undefined without a transcript. Re-read only
// when the file has changed, and only its tail: transcripts grow to many
// megabytes.
function lastFromTranscript(holder, rec) {
  let st;
  try {
    st = fs.statSync(rec.transcript);
  } catch {
    return undefined;
  }
  const c = holder.lastCache;
  if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.said;
  const len = Math.min(st.size, 512 * 1024);
  const fd = fs.openSync(rec.transcript, 'r');
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, st.size - len);
  fs.closeSync(fd);
  const text = claude.lastFromTranscript(buf.toString('utf8'));
  const said = { last: claude.firstParagraph(text), message: claude.plainText(text) };
  holder.lastCache = { size: st.size, mtimeMs: st.mtimeMs, said };
  return said;
}

// The session's own reports (lib/claude.mjs, hooks): read on from where the
// last read stopped. A hook file is emptied when its session is started.
function readHooks(s) {
  let st;
  try {
    st = fs.statSync(path.join(hooksDir, `${s.id}.ndjson`));
  } catch {
    return;
  }
  if (st.size < s.hookOff) s.hookOff = 0;
  if (st.size === s.hookOff) return;
  const from = Math.max(s.hookOff, st.size - 64 * 1024);
  const buf = Buffer.alloc(st.size - from);
  const fd = fs.openSync(path.join(hooksDir, `${s.id}.ndjson`), 'r');
  fs.readSync(fd, buf, 0, buf.length, from);
  fs.closeSync(fd);
  const text = buf.toString('utf8');
  const end = text.lastIndexOf('\n') + 1;
  s.hookOff = from + Buffer.byteLength(text.slice(0, end));
  const h = claude.lastHook(text.slice(0, end));
  if (h) s.hook = h;
  const seen = claude.sessionOfHooks(text.slice(0, end));
  if (seen) hookSession(s, seen);
}

// What the hooks say runs in a terminal. A session that started in a shell's
// terminal (`claude` typed there) makes it a Claude Code terminal; one that moved
// to another session id (/clear, /resume) is followed; one that ended is
// looked for at once rather than on the next process check.
function hookSession(s, seen) {
  const rec = records[s.id];
  if (seen.ended) {
    s.endedAt = Date.now();
    return;
  }
  if (!rec) return;
  if ((s.kind === 'shell' || s.kind === 'editor') && s.terminal && !s.exited) return claudeArrived(s, rec, seen);
  if (s.kind === 'claude' && rec.seat && seen.sid !== rec.sessionId) {
    log('session-moved', { id: s.id, from: rec.sessionId, to: seen.sid, by: 'hook' });
    adoptSession(rec, seen.sid);
    saveRecords();
  }
  // The shell that resumes it after a restart, from its start's hook.
  if (s.kind === 'claude' && seen.shell && (rec.shell !== seen.shell || rec.restartDir !== seen.restartDir)) {
    Object.assign(rec, { shell: seen.shell, restartDir: seen.restartDir });
    saveRecords();
  }
  // Whether it hands its draft over (readDraft).
  if (s.kind === 'claude' && seen.handsDraft != null && rec.handsDraft !== seen.handsDraft) {
    rec.handsDraft = seen.handsDraft;
    saveRecords();
  }
}

function claudeArrived(s, rec, seen) {
  const seat = seen.seat || path.join(os.homedir(), '.claude');
  const cwd = seen.cwd || rec.cwd;
  let transcript = seen.transcript;
  try {
    transcript ||= claude.transcriptFile(seat, fs.realpathSync(cwd), seen.sid);
  } catch {}
  // A restore resumes it in a fresh shell in its terminal, with launch.json's
  // arguments, as `open` would.
  const args = launches.viaShell(rec.file, [...launches.config(dir).args, '--resume', seen.sid]).args;
  dropDraft(rec);
  Object.assign(rec, { kind: 'claude', editing: null, sessionId: seen.sid, seat, cwd, transcript, args, shell: seen.shell ?? null, restartDir: seen.restartDir ?? null, handsDraft: seen.handsDraft ?? null, name: null, unsent: '', unsentAt: null, unrestored: null, state: null, stateTool: null, stateAt: null, autoRestart: null, restartFailed: null });
  Object.assign(s, { kind: 'claude', editorPid: null, claudeAt: Date.now(), claudeSeen: true, endedAt: null, goneSince: null, stale: null, lastCache: null });
  judgePictures(s);
  log('claude-arrived', { id: s.id, sessionId: seen.sid });
  saveRecords();
}

// Claude has ended in a terminal whose shell lives on: /exit, Ctrl+C twice, a
// crash. The terminal is a shell again, and comes back as one.
function claudeLeft(s) {
  const rec = records[s.id];
  log('claude-left', { id: s.id, sessionId: rec?.sessionId ?? null });
  Object.assign(s, { kind: 'shell', hook: null, screenState: null, cardState: null, stale: null, claudePid: null, claudeSeen: false, goneSince: null, endedAt: null, lastCache: null, hookOff: 0 });
  fs.writeFileSync(path.join(hooksDir, `${s.id}.ndjson`), '', { mode: 0o600 });
  if (rec) dropDraft(rec);
  if (rec) Object.assign(rec, { kind: 'shell', sessionId: null, seat: null, transcript: null, args: ['-l', '-i'], shell: null, restartDir: null, handsDraft: null, name: null, unsent: '', unsentAt: null, unrestored: null, state: null, stateTool: null, stateAt: null, autoRestart: null });
  saveRecords();
}

// Looks under each terminal that runs Claude Code for its claude
// process: gone for two seconds while the shell lives means it ended there.
// Only once it has been seen, so a shell still loading its profile before
// claude starts is not taken for one it left. Every other second, and at
// once after a SessionEnd hook.
const LEFT_AFTER_MS = 2000;
function checkLeft() {
  const now = Date.now();
  const due = [...sessions.values()].filter((s) => s.kind === 'claude' && s.terminal && !s.exited && !restarting.has(s.id) && (ticks % 2 === 0 || s.endedAt || s.goneSince));
  if (!due.length) return;
  const table = claude.processTable();
  for (const s of due) {
    const pid = claude.claudeUnder(s.meta.pid, table);
    if (pid) {
      Object.assign(s, { claudePid: pid, claudeSeen: true, goneSince: null, endedAt: null });
      continue;
    }
    if (!s.claudeSeen && !s.endedAt) continue;
    s.goneSince ??= now;
    if (now - s.goneSince >= LEFT_AFTER_MS) claudeLeft(s);
  }
}

const ASKS_BY_HOOK = new Set(['permission', 'choice']);

// The card's state: hooks first, the screen where no hook reports
// (claude.cardState). Each change is logged with what decided it, and kept
// in the restore file, which is what a restore says was lost.
function track(s, c) {
  readHooks(s);
  // The box is gone for a moment while its draft is handed over (readDraft).
  if (s.handing && s.cardState) return { state: s.cardState, from: s.stateFrom };
  const now = Date.now();
  s.screenCut = !!c.cut && c.turn === 'idle' && !!records[s.id]?.handsDraft;
  // What it asks waits above a box with text in it: the hook's word stands.
  const shows = c.asksBehind && ASKS_BY_HOOK.has(s.hook?.state) ? s.hook.state : c.state;
  if (shows !== s.screenState) {
    s.screenState = shows;
    s.screenSince = now;
  }
  const r = s.exited ? { state: 'exited', from: 'holder' } : claude.cardState(s.hook, { state: s.screenState, since: s.screenSince }, now);
  if (r.state !== s.cardState) {
    s.cardState = r.state;
    s.cardSince = now;
    log('state', { id: s.id, state: r.state, from: r.from, screen: c.state, hook: s.hook?.state ?? null });
    const rec = records[s.id];
    // "Restarted for …" and "restart failed: …" go from the card at the
    // next turn, or an hour after (restarts.noteShown).
    if (rec?.autoRestart && r.state === 'working') rec.autoRestart = null;
    if (rec?.restartFailed && r.state === 'working') rec.restartFailed = null;
    if (rec && !s.exited) {
      rec.state = r.state;
      rec.stateTool = r.state === 'permission' ? (s.hook?.tool ?? null) : null;
      rec.stateAt = now;
      saveRecords();
    }
  }
  s.stateFrom = r.from;
  return r;
}

// From spawn to an idle prompt box with its vim mode drawn, per Claude Code
// session this server started: a start-up timing in the log, read every
// quarter second until it comes or two minutes pass.
async function checkReady() {
  for (const s of sessions.values()) {
    if (!s.startingAt) continue;
    const ms = Date.now() - s.startingAt;
    if (s.exited) {
      log('session-not-ready', { id: s.id, ms, why: 'exited' });
      s.startingAt = null;
      continue;
    }
    const c = claude.classify(await readScreen(s));
    if (c.state === 'idle' && c.vim) {
      log('session-ready', { id: s.id, ms });
      s.startingAt = null;
    } else if (ms > 120000) {
      log('session-not-ready', { id: s.id, ms, why: c.reason ?? c.state });
      s.startingAt = null;
    }
  }
}

const HOOK_NOW = { permission: (h) => `wants to use ${h?.tool ?? 'a tool'}`, choice: () => 'asks a question', working: () => 'working', idle: () => 'nothing running' };

// A card per session, with the time its state last changed. Read without
// waiting for the screen to settle: a card is redrawn on the next poll.
// "last" comes from the transcript when there is one: the screen shows only
// what has not scrolled off.
async function cardOf(s) {
  if (s.kind === 'cloud') return cloudCard(s);
  if (s.kind === 'editor') return editorCard(s);
  if (s.kind === 'shell') return shellCard(s);
  const screen = await readScreen(s);
  const c = claude.card(screen);
  const at = claude.classify(screen);
  const { state, from } = track(s, at);
  // The screen's words for what it shows, also for a question no card
  // answers; the hook's when the screen has not caught up.
  if (state !== c.state && HOOK_NOW[state]) Object.assign(c, (ASKS_BY_HOOK.has(state) && claude.asks(screen)) || { now: HOOK_NOW[state](s.hook), detail: [] });
  // A question it stops at before its prompt box, which its hooks say
  // nothing of: the folder's trust, or any on its way back.
  const first = state !== 'other' ? null : at.trust ? 'Trust this folder?' : asking.has(s.id) && at.dialog ? claude.asks(screen).now : null;
  if (first) c.now = `asks: ${first.replace(/^asks: /, '')}`;
  c.needsYou = state === 'permission' || state === 'choice' || !!first;
  const rec = records[s.id];
  if (rec) {
    Object.assign(c, lastFromTranscript(s, rec));
    // A screen too narrow for the name (a card typed into) shows none, or
    // a cut one: the name recorded stands.
    const named = claude.nameFromScreen(c.name, rec.name);
    if (named && rec.name !== named) {
      rec.name = named;
      saveRecords();
    }
    c.name = rec.name || c.name;
    c.unrestored = rec.unrestored ?? null;
    // Also one its screen shows no whole box for, as it was last read.
    c.draft = at.box ? c.unsent : (rec.unsent ?? '');
    c.restarted = restarts.noteShown(rec.autoRestart);
    c.restartFailed = restarts.noteShown(rec.restartFailed);
  }
  c.stale = s.stale?.reasons.length ? s.stale.reasons : null;
  return { ...sessionInfo(s), kind: 'claude', ...c, state: first ? 'asking' : state, from, since: s.cardSince, staged: s.id === staged, ...heatOf(s, state, s.cardSince) };
}

// A directory as a card line has room for it: ~ for home, and only its
// last two parts when it is long.
function shortPath(p) {
  const home = process.env.HOME;
  const t = home && (p === home || p.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p;
  const parts = t.split('/');
  return t.length > 40 && parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : t;
}

// Each card's folder in short (lib/folder.mjs), for its head: where its
// session works, its shell is, or its editor's file is. Where git works for
// a directory is looked up once; a terminal's directory changes seldom.
const tops = new Map();
function withFolder(c) {
  // A cloud session's terminal is in the desk's own dir, which says nothing.
  if (c.kind === 'cloud') return c;
  const rec = records[c.id];
  const file = c.kind === 'editor' ? rec?.editing?.file : null;
  const dir = file ? path.dirname(file) : (rec?.cwd ?? c.cwd ?? null);
  if (!dir) return c;
  if (!tops.has(dir)) tops.set(dir, gitTop(dir, fs.existsSync));
  return { ...c, folder: shortFolder(dir, { home: process.env.HOME, top: tops.get(dir) }) };
}

// The seat a session runs on, as the seats' line names it (w1, w2, p;
// lib/tiles.mjs, seatName). Shells and editors have none.
function withSeat(c) {
  const seat = c.kind === 'claude' ? records[c.id]?.seat : null;
  return seat ? { ...c, seat: tiles.seatName(path.basename(seat)) } : c;
}

// A cloud session's: what the last reads of it say (lib/cloud.mjs, view).
function cloudCard(s) {
  const rec = records[s.id];
  const r = cloud.record(rec?.cloud) ?? {};
  const { is } = cloudView(r, Date.now());
  const { state: read, readAt, failedAt, unseenAt, lastAt } = r;
  return {
    ...sessionInfo(s),
    kind: 'cloud',
    name: rec?.name,
    state: is === 'working' ? 'working' : is === 'idle' || is === 'quiet' ? 'idle' : 'unknown',
    needsYou: false,
    now: '',
    last: null,
    message: r.message ?? null,
    tail: [],
    detail: [],
    unsent: '',
    since: lastAt ?? null,
    staged: s.id === staged,
    cloud: { state: read, readAt, failedAt, unseenAt, lastAt },
  };
}

// The directory a terminal's shell is in now, else the one last recorded.
async function whereIs(id) {
  const s = sessions.get(id);
  const now = s && !s.exited ? await launches.cwdOf(s.meta.pid, run) : null;
  return now ?? records[id]?.cwd ?? s?.meta.cwd ?? null;
}

// A plain shell: its directory and its last rows.
async function shellCard(s) {
  const { lines } = await readScreen(s);
  const rec = records[s.id];
  return {
    ...sessionInfo(s),
    kind: 'shell',
    name: rec?.name || 'shell',
    state: s.exited ? 'exited' : 'shell',
    needsYou: false,
    now: shortPath(rec?.cwd ?? s.meta.cwd),
    last: null,
    tail: lines.map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-8),
    detail: [],
    unsent: '',
    since: s.meta.startedAt,
    staged: s.id === staged,
    restartFailed: restarts.noteShown(rec?.restartFailed),
    configChanged: s.configChanged ? { files: s.configChanged.files } : null,
  };
}

// Sessions being started, by restore.sessionKey, with their terminal's id:
// taken in spawnSession in the same tick as its last look for a process on
// them, and given up once the record says the terminal runs them, or the
// start failed.
const claims = new Map();
// The other terminal here that has a session, or null (comeback.deskHas).
function deskHas(key, id = null) {
  const live = [...sessions.values()].filter((s) => !s.exited && s.kind === 'claude').map((s) => s.id);
  return comeback.deskHas({ key, id, records, live: [...live, ...restarting], claims });
}
const placeOf = (id) => `the desk's terminal ${records[id]?.slot ?? restore.nameOf(records[id]) ?? id}`;

// Which program a stopped session is running in, when a process still holds
// it: { host } (null when it is none known), else null. Read at most every
// few seconds, for the cards' polls.
const ELSEWHERE_MS = 3000;
const elsewhereSeen = new Map();
function elsewhereOf(rec, { fresh = false } = {}) {
  if (!restore.isClaude(rec) || !rec.seat) return null;
  const twin = deskHas(restore.sessionKey(rec), rec.id);
  if (twin) return { host: placeOf(twin) };
  const seen = elsewhereSeen.get(rec.id);
  if (!fresh && seen && Date.now() - seen.at < ELSEWHERE_MS) return seen.in;
  const pids = claude.runningOn(rec.seat, rec.sessionId);
  const host = pids.length ? comeback.hostOf(pids[0], claude.processTable()) : null;
  const found = pids.length ? { host } : null;
  elsewhereSeen.set(rec.id, { at: Date.now(), in: found });
  return found;
}

// A terminal the restore file has and the holder does not: stopped, and
// `back` says whether it is on its way back ('waiting', 'coming'), was tried
// ('failed'), runs elsewhere or waits to be asked for ('stopped').
function goneState(rec) {
  const on = coming.get(rec.id) ?? (inflight.has(rec.id) ? 'coming' : null);
  if (on) return { back: on };
  const there = elsewhereOf(rec);
  if (there) return { back: 'elsewhere', host: there.host };
  return { back: rec.restoreFailed ? 'failed' : 'stopped' };
}

function goneNow(rec, { back, host }) {
  if (back === 'waiting') return 'waiting to come back';
  if (back === 'coming') return 'coming back';
  if (back === 'elsewhere') return `${comeback.elsewhereIn(host)}: end it there, then click to bring it back`;
  if (back === 'failed') return `not back: ${rec.restoreFailed} · click to try again`;
  const lost = restore.lostOf(rec);
  return `stopped${lost ? `; lost ${lost}` : ''} · click to bring it back`;
}

function goneCard(rec, state) {
  const cache = (goneCard.cache[rec.id] ??= {});
  const claudes = restore.isClaude(rec);
  return {
    id: rec.id,
    kind: rec.kind ?? 'claude',
    cwd: rec.cwd,
    name: claudes ? rec.name || undefined : restore.nameOf(rec),
    state: 'gone',
    back: state.back,
    host: state.host ?? null,
    why: state.back === 'failed' ? rec.restoreFailed : null,
    needsYou: false,
    now: goneNow(rec, state),
    last: null,
    ...(claudes ? lastFromTranscript(cache, rec) : {}),
    tail: [],
    detail: [],
    unsent: rec.unsent || rec.unrestored || '',
    // Beside the draft that goes back, only what is not in it.
    unrestored: rec.unsent && rec.unsent === rec.unrestored ? null : (rec.unrestored ?? null),
    since: null,
    staged: false,
    ...(claudes ? heatOf(cache, 'gone') : {}),
  };
}
goneCard.cache = {};

// A session's warmth on its card (lib/heat.mjs), from its last reading
// (checkHeat); each change is logged, with what decided it. At rest with no
// reading since its state last changed (a turn just ended), it keeps what it
// showed until one comes, rather than looking cold for a few seconds; with
// none ever, it has none.
function heatOf(s, state, since = null) {
  const unread = !heats.BUSY.has(state) && (!s.bg || (since != null && s.bgAt < since));
  const w = unread ? (s.heatLast ?? { heat: null, why: null, until: null }) : heats.warmth({ state, bg: s.bg });
  s.heatLast = w;
  if (w.heat && w.heat !== s.heatWas) {
    if (s.id) log('heat', { id: s.id, heat: w.heat, from: s.heatWas ?? null, state, bg: s.bg?.kind ?? undefined, cacheAt: s.bg?.at ?? undefined });
    s.heatWas = w.heat;
  }
  return { heat: w.heat, heatWhy: w.why, heatWhyLong: w.whyLong ?? null, warmUntil: w.until };
}

// Each resting session's reading for its warmth (lib/heat.sh): what it runs
// in the background and its prompt cache's clock. Read again when its
// transcript has changed (a turn ended, a subagent or wakeup started), while
// it last ran something in the background, and once a minute anyway (a
// shell it started may end without a word); a session mid-turn is running
// whatever it reads. A gone one, with no process, only for its clock. One
// bash for all of them, one at a time.
const heatBin = path.join(here, 'lib', 'heat.sh');
const deskLib = path.join(here, '..', 'claude', 'desk-lib');
const HEAT_AGAIN_MS = 60000;
let heatRunning = false;
async function checkHeat(now = Date.now()) {
  if (heatRunning) return;
  const due = [];
  const ask = (holder, id, rec, pid) => {
    let key = null;
    try {
      const st = fs.statSync(rec.transcript);
      key = `${st.size}:${st.mtimeMs}`;
    } catch {}
    const again = pid !== '-' && (holder.bg?.kind || now - (holder.bgAt ?? 0) >= HEAT_AGAIN_MS);
    if (holder.bgAt && key === holder.bgKey && !again) return;
    due.push({ holder, key, args: [id, rec.seat, pid, rec.transcript || '-'] });
  };
  for (const s of sessions.values()) {
    const rec = records[s.id];
    if (s.kind !== 'claude' || s.exited || !rec?.seat || ['working', 'permission', 'choice'].includes(s.cardState)) continue;
    ask(s, s.id, rec, s.claudePid ? String(s.claudePid) : '-');
  }
  for (const rec of Object.values(records)) {
    if (sessions.has(rec.id) || rec.closed || !rec.seat || !restore.isClaude(rec)) continue;
    ask((goneCard.cache[rec.id] ??= {}), rec.id, rec, '-');
  }
  if (!due.length) return;
  heatRunning = true;
  try {
    const { stdout } = await promisify(execFile)('/bin/bash', [heatBin, deskLib, ...due.flatMap((x) => x.args)], { timeout: 30000, encoding: 'utf8' });
    const got = heats.parseHeat(stdout);
    for (const x of due) {
      x.holder.bg = got.get(x.args[0]) ?? null;
      x.holder.bgKey = x.key;
      x.holder.bgAt = now;
    }
  } catch (e) {
    logError('heat-failed', e);
  } finally {
    heatRunning = false;
  }
}

// An editor on a file: its name, and the question it stops at after a
// crash; the window shows the lines around its cursor. Whether its config
// changed since it started (`configChanged`, with what a restart waits
// for), and a restart it had on its own, said until it is typed into or
// for an hour (restarts.noteShown), as a session's until its next turn.
async function editorCard(s) {
  const asks = editors.asks(await readScreen(s));
  const rec = records[s.id];
  const file = rec?.editing?.file ?? null;
  if (rec?.autoRestart && (s.typedAt ?? 0) > rec.autoRestart.at) rec.autoRestart = null;
  return {
    ...sessionInfo(s),
    kind: 'editor',
    name: file ? path.basename(file) : 'editor',
    state: s.exited ? 'exited' : asks ? 'asking' : 'editing',
    needsYou: !!asks,
    now: asks ?? (file ? shortPath(path.dirname(file)) : ''),
    tail: [],
    detail: [],
    since: s.meta.startedAt,
    staged: s.id === staged,
    notes: !!file && !!notesFile && path.resolve(file) === notesFile,
    review: !!s.review && !s.exited,
    nothingWaiting: s.nothingWaiting ?? 0,
    configChanged: s.configChanged ? { files: s.configChanged.files, waits: s.configWaits ?? null } : null,
    restarted: restarts.noteShown(rec?.autoRestart),
    restartFailed: restarts.noteShown(rec?.restartFailed),
  };
}

// Saves what each prompt box holds, when it changes, read off the screen the
// server already keeps. Only a box read confidently counts; a dialog or an
// unreadable screen keeps the text saved before it.
// Also keeps each card's state current without a window, and each plain
// shell's and editor's directory and what editor runs in each terminal
// (every few seconds: lsof is not free).
let ticks = 0;
async function tick() {
  let changed = false;
  ticks++;
  if (ticks % 5 === 0) changed = followSessionIds() || changed;
  syncCloudTabs();
  try {
    checkLeft();
    if (ticks % 3 === 0) changed = (await checkEditors()) || changed;
  } catch (e) {
    logError('ps-failed', e);
  }
  for (const s of sessions.values()) {
    const rec = records[s.id];
    const plain = s.kind === 'shell' || s.kind === 'editor';
    // A `claude` typed in a shell's terminal says so through its hooks.
    if (plain && s.terminal && !s.exited) readHooks(s);
    if (plain) {
      if (!rec || s.exited || ticks % 3) continue;
      const cwd = await launches.cwdOf(s.meta.pid, run);
      if (cwd && cwd !== rec.cwd) (rec.cwd = cwd), (changed = true);
      continue;
    }
    if (s.kind !== 'claude' || s.exited) continue;
    const c = claude.classify(await readScreen(s));
    track(s, c);
    checkPictures(s, rec, c);
    if (!rec || s.acting || s.restoring || restarting.has(s.id)) continue;
    if (c.state !== 'idle' && c.state !== 'working') continue;
    if (c.box.text === rec.unsent) continue;
    if (rec.whole === 'unsent') dropDraft(rec);
    rec.unsent = c.box.text;
    rec.unsentAt = Date.now();
    changed = true;
  }
  if (changed || unsaved) saveRecords();
}

// Which terminals run an editor on a file (lib/editor.mjs): a shell's
// terminal is an editor's while one runs there, and a shell's again once
// it quits, so a restore brings back what runs now. An editor process's
// command line and directory are read once. Returns whether a record
// changed.
async function checkEditors() {
  const due = [...sessions.values()].filter((s) => (s.kind === 'shell' || s.kind === 'editor') && !s.exited && records[s.id]);
  if (!due.length) return false;
  const table = claude.processTable();
  let changed = false;
  for (const s of due) {
    const rec = records[s.id];
    const pid = editors.editorPid(s.meta.pid, table);
    if (pid && pid === s.editorPid) continue;
    // Another editor than the one seen before has no review open yet, even
    // when the one before ended without saying its review closed.
    if (s.editorPid != null && pid !== s.editorPid) s.review = false;
    s.editorPid = pid;
    if (!pid) {
      // One the desk started is given the time its shell's profile takes.
      if (s.kind !== 'editor' || !s.terminal || (!s.editorSeen && Date.now() - s.meta.startedAt < 10000)) continue;
      s.editorSeen = false;
      Object.assign(s, { kind: 'shell', review: false });
      Object.assign(rec, { kind: 'shell', editing: null });
      log('editor-left', { id: s.id });
      changed = true;
      continue;
    }
    s.editorSeen = true;
    const [args, cwd] = await Promise.all([run('ps', ['-o', 'args=', '-p', String(pid)]).catch(() => ''), launches.cwdOf(pid, run)]);
    const file = args && cwd ? editors.fileOf(args, cwd) : null;
    // An editor on no file has nothing a restore could open again.
    if (!file) continue;
    const cmd = path.basename(table.find((p) => p.pid === pid).comm);
    if (s.kind === 'editor' && rec.editing?.file === file && rec.editing?.cmd === cmd) continue;
    s.kind = 'editor';
    Object.assign(rec, { kind: 'editor', editing: { cmd, file } });
    log('editor-arrived', { id: s.id, cmd });
    changed = true;
  }
  return changed;
}

// What runs in a launch's terminal.
const kindOf = (launch) => (['shell', 'editor', 'cloud'].includes(launch.kind) ? launch.kind : 'claude');

function startedRecord(id, launch, meta) {
  for (const [key, of] of claims) if (of === id) claims.delete(key);
  const kind = kindOf(launch);
  const sessionId = claude.sessionIdOf(launch.args || []);
  if (kind === 'claude' && !sessionId) return;
  const env = launch.env || process.env;
  const seat = kind === 'claude' ? env.CLAUDE_CONFIG_DIR : null;
  records[id] = {
    ...records[id],
    id,
    kind,
    sessionId,
    cwd: launch.cwd,
    seat,
    transcript: seat ? claude.transcriptFile(seat, fs.realpathSync(launch.cwd), sessionId) : null,
    slot: records[id]?.slot ?? null,
    editing: kind === 'editor' ? launch.editing : null,
    unsent: records[id]?.unsent ?? '',
    unsentAt: records[id]?.unsentAt ?? null,
    file: launch.file,
    args: records[id]?.args ?? launch.kept ?? launch.args,
    terminal: launches.isTerminal(launch),
    env: records[id]?.env ?? restore.envDelta(env, launches.loginBase(process.env)),
    images: settings().images,
    cols: launch.cols,
    rows: launch.rows,
    pid: meta.pid,
    startedAt: meta.startedAt,
    goneAt: null,
    ranAt: null,
    // One that came up while the desk was being stopped ends with it.
    stoppedBy: exiting === 'stop' ? 'stop' : null,
    autoTried: records[id]?.autoTried ?? null,
    restoreFailed: null,
    exited: null,
    closed: null,
    shell: null,
    restartDir: null,
    handsDraft: null,
    state: null,
    stateTool: null,
    stateAt: null,
  };
  saveRecords();
}

// The owner's /exit: not brought back unasked (lib/restore.mjs).
const { isEnd } = restore;

function exitReason(rec, exited) {
  if (rec?.closed) return 'closed from the desk';
  if (isEnd(exited)) return 'ended in the session';
  if (exited.signal) return `signal ${exited.signal}`;
  if (exited.exitCode === 143) return 'SIGTERM (as at a logout)';
  return `exit code ${exited.exitCode}`;
}

// Every terminal is told its desk id, where hooks go, the hooks plugin and
// the editor that hands a draft over, which the owner's `claude` wrapper
// passes on to a claude typed there; its hook file is emptied. A Claude Code session the desk starts gets the
// plugin directly. The record keeps the launch as given.
//
// Every start goes through here, so this is where two on one transcript are
// kept apart: the look and the claim are one tick, and the caller's
// startedRecord ends the claim. One whose spawn got no answer keeps it, since
// it may be running.
async function spawnSession(launch) {
  let { args = [], env = process.env } = launch;
  const isClaude = kindOf(launch) === 'claude' && !!claude.sessionIdOf(args);
  if (exiting && !restarting.has(launch.id)) throw new Error('the desk is stopping');
  const sid = isClaude ? claude.sessionIdOf(args) : null;
  const key = restore.keyOf(env.CLAUDE_CONFIG_DIR, sid);
  if (key) {
    const other = claims.get(key) ?? deskHas(key, launch.id);
    if (other) throw new Error(`session ${sid} is in ${placeOf(other)}; close it there first`);
    const pids = claude.runningOn(env.CLAUDE_CONFIG_DIR, sid);
    if (pids.length) throw new Error(`session ${sid} is still running (pid ${pids.join(', ')}); end it there first`);
  }
  fs.writeFileSync(path.join(hooksDir, `${launch.id}.ndjson`), '', { mode: 0o600 });
  env = { ...env, DESK_SURFACE_ID: launch.id, DESK_SURFACE_HOOKS: hooksDir, DESK_SURFACE_PLUGIN: pluginDir, DESK_SURFACE_EDITOR: editorScript, ...(settings().images ? IMAGES_ENV : {}) };
  // After what can throw here, which would leave the claim for good.
  if (key) claims.set(key, launch.id);
  // One that is claude itself has no wrapper to set its editor.
  if (isClaude && !launches.isTerminal(launch)) env = { ...env, __DESK_OWNER_VISUAL: env.VISUAL ?? '', VISUAL: editorScript };
  if (isClaude) args = [...args, '--plugin-dir', pluginDir];
  const startingAt = Date.now();
  const argv = launches.scoped({ file: launch.file, args }, ghostty.memoryLimit());
  const r = await h.request({ op: 'spawn', id: launch.id, ...argv, cwd: launch.cwd, env, cols: launch.cols, rows: launch.rows });
  if (!r.ok) {
    if (key) claims.delete(key);
    log('session-start-failed', { id: launch.id, error: r.error });
    throw new Error(r.error);
  }
  const s = await attach(launch.id);
  s.kind = kindOf(launch);
  s.terminal = launches.isTerminal(launch);
  if (isClaude) s.startingAt = s.claudeAt = startingAt;
  log('session-start', { id: launch.id, kind: s.kind, pid: r.session.pid, how: args.includes('--resume') ? 'resume' : 'new' });
  return r.session;
}

async function until(s, pred, timeoutMs) {
  const start = Date.now();
  for (;;) {
    const c = claude.classify(await readScreen(s));
    if (pred(c)) return c;
    if (s.exited || Date.now() - start > timeoutMs) return null;
    await new Promise((r) => setTimeout(r, 250));
  }
}

// Brings one session back from its record: resumed by its session id in its
// own directory and seat, then its unsent text put back. Refuses while any
// process still runs with that session id.
// `waitMs` is how long a session has to reach its prompt box. `onAsks` is
// called where it stops at a question first, for the owner to answer: its
// draft goes back once they have.
// `hold`: typing to it is dropped, and counted, until it is back.
async function restoreOne(rec, { waitMs = 60000, onAsks = null, hold = false } = {}) {
  const t0 = Date.now();
  const held = () => {
    const s = hold && sessions.get(rec.id);
    if (s) s.hold = { since: Date.now(), keys: 0, chars: 0, comingBack: true };
  };
  const text = rec.unsent || rec.unrestored || '';
  const out = { id: rec.id, unsent: text };
  const live = sessions.get(rec.id);
  if (live && !live.exited) return { ...out, skipped: 'running' };
  // Closed by the owner and asked for again: its terminal is made as any is.
  if (rec.kind === 'cloud') {
    rec.closed = null;
    saveRecords();
    cloudStarts.delete(rec.id);
    await syncCloudTabs();
    return { ...out, how: 'shown again' };
  }
  const wasClosed = rec.closed;
  // A session whose holder just went takes a few seconds to exit (started
  // through the shell, Claude Code outlives the shell the holder ran), so a
  // process on its transcript gets ten seconds to go; one still there runs
  // elsewhere.
  const onIt = () => (restore.isClaude(rec) ? claude.runningOn(rec.seat, rec.sessionId) : []);
  let running = onIt();
  for (let i = 0; running.length && i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    running = onIt();
  }
  if (rec.closed !== wasClosed) return { ...out, refused: 'closed meanwhile' };
  const twin = deskHas(restore.sessionKey(rec), rec.id);
  if (twin) return { ...out, refused: `its session is in ${placeOf(twin)}` };
  if (running.length) return { ...out, refused: `still running as pid ${running.join(', ')}` };
  let real;
  try {
    real = fs.realpathSync(rec.cwd);
  } catch {
    return { ...out, refused: 'its directory is gone' };
  }
  if (live) {
    await h.request({ op: 'forget', id: rec.id });
    sessions.delete(rec.id);
  }
  if (rec.kind === 'shell') {
    const launch = { id: rec.id, kind: 'shell', ...launches.relaunch(rec), cwd: rec.cwd, env: restore.sessionEnv(rec), cols: rec.cols || 120, rows: rec.rows || 40 };
    startedRecord(rec.id, launch, await spawnSession(launch));
    log('restore-spawn', { id: rec.id, how: 'shell' });
    return { ...out, how: `started again in ${rec.cwd}`, upMs: Date.now() - t0 };
  }
  // An editor comes back on its file, in a shell in its directory; after a
  // crash it stops at the swap file the killed one left, which the account
  // says.
  if (rec.kind === 'editor') {
    const launch = { id: rec.id, kind: 'editor', ...launches.relaunch(rec), cwd: rec.cwd, editing: rec.editing, env: restore.sessionEnv(rec), cols: rec.cols || 120, rows: rec.rows || 40 };
    const meta = await spawnSession(launch);
    held();
    startedRecord(rec.id, launch, meta);
    log('restore-spawn', { id: rec.id, how: 'editor' });
    // The login shell may go quiet before the editor draws: wait for the
    // editor's screen or its swap-file question.
    const until = Date.now() + 8000;
    let screen;
    do screen = await settle(sessions.get(rec.id), 400, 1500, meta.startedAt);
    while (!editors.asks(screen) && screen.buffer !== 'alternate' && Date.now() < until);
    const asks = editors.asks(screen);
    return { ...out, how: `reopened ${path.basename(rec.editing.file)}`, asks, upMs: Date.now() - t0 };
  }
  const hasTranscript = !!rec.seat && fs.existsSync(claude.transcriptFile(rec.seat, real, rec.sessionId));
  // Before the new process starts, which may write over them.
  const images = rec.unsent && rec.whole !== 'unsent' ? keepDraft(rec, text) : (rec.kept ?? {});
  out.how = hasTranscript ? 'resumed' : 'started again (no transcript)';
  const launch = { id: rec.id, kind: 'claude', ...launches.relaunch(rec, hasTranscript), cwd: rec.cwd, env: restore.sessionEnv(rec), cols: rec.cols || 120, rows: rec.rows || 40 };
  const meta = await spawnSession(launch);
  held();
  startedRecord(rec.id, launch, meta);
  log('restore-spawn', { id: rec.id, how: out.how });
  return { ...out, ...(await backToBox(sessions.get(rec.id), text, images, waitMs, t0, onAsks)) };
}

// Brings `rec` back once: a second ask while it is on its way gets the same
// answer, never a second process on one transcript.
const inflight = new Map();
// Typing reaches a terminal coming back again, what was dropped said in
// the log.
function releaseHold(id) {
  const s = sessions.get(id);
  if (!s?.hold?.comingBack) return;
  if (s.hold.keys) log('restore-typing-dropped', { id, keys: s.hold.keys, chars: s.hold.chars, ms: Date.now() - s.hold.since });
  s.hold = null;
}

// The same for one that stopped at a question, once nothing is on its way
// from the keyboard (comeback.quiet).
async function releaseWhenQuiet(id) {
  for (const askedAt = Date.now(); ; await sleep(50)) {
    const hold = sessions.get(id)?.hold;
    if (!hold?.comingBack) return;
    if (comeback.quiet(hold, askedAt, Date.now())) return releaseHold(id);
  }
}

function restoreShared(rec, opts) {
  let p = inflight.get(rec.id);
  if (!p) {
    p = restoreOne(rec, opts)
      .catch((e) => ({ id: rec.id, unsent: rec.unsent || '', error: e.message }))
      .finally(() => {
        releaseHold(rec.id);
        inflight.delete(rec.id);
      });
    inflight.set(rec.id, p);
  }
  return p;
}

// The terminals on their way back without a command: a few at a time, since
// the machine is busiest just after it starts, the next once one is ready or
// has failed. `coming` says of each whether it is 'waiting' or 'coming'.
const AT_ONCE = 2;
const READY_MS = 120000;
const coming = new Map();
let queue = [];
// Those that stopped at a question on their way back, until they are back or
// given up.
const asking = new Set();
let starting = 0;
// The results since the queue was last empty, for the window's line.
let batch = null;

// Queues records that are stopped (comeback.queued).
function bringBack(recs, { auto = false } = {}) {
  queue = comeback.queued(queue, recs.map((r) => r.id), { auto, busy: (id) => coming.has(id) || inflight.has(id) || sessions.has(id) });
  for (const { id } of queue) coming.set(id, 'waiting');
  pump();
}

function pump() {
  while (!exiting && starting < AT_ONCE && queue.length) {
    const job = queue.shift();
    starting++;
    carryOut(job)
      .catch((e) => logError('come-back-error', e, { id: job.id }))
      .finally(() => {
        starting--;
        coming.delete(job.id);
        pump();
        if (!starting && !queue.length) accountBatch();
      });
  }
}

async function carryOut({ id, auto }) {
  const rec = records[id];
  if (!rec || rec.closed || sessions.has(id)) return;
  batch ??= { results: [], before: {} };
  batch.before[id] = structuredClone(rec);
  coming.set(id, 'coming');
  const { autoTried } = rec;
  if (auto) rec.autoTried = Date.now();
  rec.restoreFailed = null;
  // On the disk before it starts: it may take the machine down.
  if (!saveRecords({ sync: auto }) && auto) {
    Object.assign(rec, { autoTried, restoreFailed: 'its try could not be noted on disk' });
    batch.results.push({ id, refused: rec.restoreFailed });
    return;
  }
  log('come-back', { id, auto });
  // Done with when it is ready, has failed, or waits for the owner to answer
  // it, which frees its turn and its typing while its draft still waits.
  let asked;
  const atQuestion = new Promise((resolve) => (asked = resolve));
  const onAsks = () => {
    asking.add(id);
    releaseWhenQuiet(id);
    asked({ id, asks: ASKS });
  };
  const whole = restoreShared(rec, { waitMs: READY_MS, onAsks, hold: true });
  const r = await Promise.race([whole, atQuestion]);
  if (!records[id]?.closed) batch.results.push(r);
  whole.then(({ unsent, ...out }) => {
    asking.delete(id);
    // One that is back with its draft left on its card has not failed.
    const why = out.refused || out.error || (out.restored === false ? null : out.reason);
    if (why && records[id] && !exiting) {
      records[id].restoreFailed = why;
      saveRecords();
    }
    log('restore-result', out);
  });
}

function accountBatch() {
  if (!batch) return;
  log('restore', { asked: 'window', account: tell(batch.results, batch.before).line });
  batch = null;
}

// Keeps the window's line of what a restore brought back and what it lost.
function tell(results, before) {
  account = { at: Date.now(), line: restore.account(results, before) };
  try {
    restore.writeWhole(accountFile, JSON.stringify(account) + '\n');
  } catch (e) {
    logError('account-not-saved', e);
  }
  return account;
}

// What the window asks for as it starts: the terminals the machine's restart
// stopped come back by themselves, the staged one first (lib/comeback.mjs,
// plan), and the others wait to be asked for.
function comeBackUnasked({ stage = null, typing = null, pinned = [] } = {}) {
  const running = new Set([...sessions.keys(), ...coming.keys(), ...inflight.keys()]);
  const elsewhere = new Set(Object.values(records).filter((r) => !running.has(r.id) && restore.comesBack(r) && elsewhereOf(r, { fresh: true })).map((r) => r.id));
  const args = { records, running, stage, typing, pinned };
  const p = comeback.plan({ ...args, elsewhere });
  if (!p.length) return;
  log('come-back-plan', { boot: Math.round(bootedAt()), plan: p.map((x) => ({ ...x, ranAt: records[x.id].ranAt })) });
  // One that would have come back but runs elsewhere is said, and has had
  // its try: ended there later, it waits to be asked for.
  const there = comeback.plan(args).filter((x) => x.how === 'auto' && elsewhere.has(x.id));
  for (const { id } of there) {
    batch ??= { results: [], before: {} };
    batch.before[id] = structuredClone(records[id]);
    records[id].autoTried = Date.now();
    batch.results.push({ id, refused: comeback.elsewhereIn(elsewhereSeen.get(id)?.in?.host) });
  }
  if (there.length) saveRecords();
  bringBack(p.filter((x) => x.how === 'auto').map((x) => records[x.id]), { auto: true });
  if (!starting && !queue.length) accountBatch();
}

// A draft on its way back (lib/draft.mjs), kept on the record until it is
// back in its box, a new session takes the terminal or it closes: its images,
// copied while Claude Code's own files are the ones it shows ({ N: file }),
// and, where the session handed it over, the draft in full beside them.
// `whole` says which of the record's texts that is, `unsent` or `unrestored`.
function keepDraft(rec, text, draft = null) {
  const to = path.join(draftsDir, rec.id);
  const images = drafts.keep(text ? drafts.find(text, drafts.imageDir(rec)) : {}, to);
  if (draft) drafts.save(to, draft);
  rec.kept = Object.keys(images).length ? images : null;
  rec.whole = draft ? 'unsent' : null;
  return images;
}
function dropDraft(rec) {
  if (!rec.kept && !rec.whole) return;
  drafts.drop(path.join(draftsDir, rec.id));
  rec.kept = rec.whole = null;
}
// What of a session's saved draft a restart could not bring back now.
const draftLost = (rec) => (rec.unsent ? drafts.lost(rec.unsent, drafts.find(rec.unsent, drafts.imageDir(rec)), { pastes: !rec.handsDraft }) : []);

// Has Claude Code's editor key (Ctrl+G) carry out one order on the draft in
// its box (draft-editor.sh, which the session's $VISUAL is): `read` returns
// the draft as text, `write` puts `text` in its place and returns ''. Null
// when it was not taken in time. An order not taken is replaced by one that
// does nothing, for a while: with none there, an editor starting late would
// be the owner's own.
const TAKE_MS = 2500;
const ORDER_MS = 5000;
const LATE_MS = 15000;
const REDRAWN_MS = 3000;
async function draftOrder(s, what, text = '') {
  const order = path.join(ordersDir, s.id);
  const end = (ext) => `${order}${ext}`;
  const clear = () => ['', '.taken', '.part', '.done'].forEach((e) => fs.rmSync(end(e), { force: true }));
  clearTimeout(s.lateOrder);
  clear();
  fs.writeFileSync(order, `${what}\n${text}`, { mode: 0o600, flag: 'wx' });
  const t = Date.now();
  let got = null;
  try {
    await write(s, '\x07');
    while (!fs.existsSync(end('.done')) && Date.now() - t < (fs.existsSync(order) ? TAKE_MS : ORDER_MS)) await sleep(15);
    if (fs.existsSync(end('.done'))) got = fs.readFileSync(end('.done'), 'utf8');
  } finally {
    clear();
    if (got == null) {
      fs.writeFileSync(order, 'nothing\n', { mode: 0o600 });
      s.lateOrder = setTimeout(clear, LATE_MS);
      s.lateOrder.unref();
    }
  }
  log('draft-order', { id: s.id, what, ms: Date.now() - t, taken: got != null });
  // The box is drawn again once the editor has ended, on a loaded machine a
  // while after; a quiet pty is read at once, so the wait is here.
  for (const until = Date.now() + REDRAWN_MS; Date.now() < until; await sleep(50)) {
    const c = claude.classify(await settle(s, 60, 200));
    if (c.box || c.cut) break;
  }
  return got;
}

// The comment key's reference, put after what the box of the session on the
// stage holds, unsent (lib/claude.mjs, commentKeys): { ok }, `unseen` where the
// box does not show it, or { refused }, also where something else has taken the
// box's place by then and may have taken the text.
// Read and written with the terminal's queue held, so what is typed next
// follows it. A session at work writes all the time, and one write in between
// has the screen read again.
const COMMENT_TRIES = 40;
const COMMENT_SHOWN_MS = 2000;
function comment(s, text) {
  if (s.kind !== 'claude' || s.exited) return { refused: 'no Claude Code session runs there' };
  if (typeof text !== 'string' || !text.trim() || /[\x00-\x1f\x7f-\x9f]/.test(text)) return { refused: 'it is not plain text' };
  return enqueue(s, async () => {
    s.acting = true;
    try {
      for (let i = 0; ; i++) {
        if (s.hold || restarting.has(s.id)) return { refused: 'it is restarting' };
        const screen = i ? await readScreen(s) : await settle(s, 40, 200);
        const { keys, reason } = claude.commentKeys(text, screen);
        if (!keys) return { refused: reason };
        try {
          await write(s, keys, screen.out);
          break;
        } catch (e) {
          if (!/output since read/.test(e.message)) throw e;
          if (i >= COMMENT_TRIES) return { refused: 'its screen does not hold still' };
          await sleep(10);
        }
      }
      s.typedAt = Date.now();
      for (const until = Date.now() + COMMENT_SHOWN_MS; Date.now() < until; await sleep(20)) if (claude.hasComment(text, await readScreen(s))) return { ok: true };
      return claude.commentCame(text, await readScreen(s));
    } finally {
      s.acting = false;
    }
  });
}

// The draft in a session's box as the session itself hands it over, every
// row and each folded paste in full: { full, draft, at }, `draft` with its
// pastes told apart (drafts.whole) when `carry` asks for it, null where that
// did not work, and `at` when the read began, for whatever was typed since.
// Null when there is nothing to read, the session does not hand it over, or
// the owner is typing. Without `carry` only a draft taller than its box is
// read: what else there is to lose shows on the screen. The box blinks for a
// moment; for a tall one's pastes the pty is made as tall as the draft, for
// one redraw.
const TYPING_MS = 800;
async function readDraft(s, { carry = false } = {}) {
  if (!records[s.id]?.handsDraft) return null;
  const due = (c) => c.cut || (carry && !!c.box?.text);
  if (!due(claude.classify(await readScreen(s)))) return null;
  for (let i = 0; Date.now() - (s.typedAt ?? 0) < TYPING_MS; i++) {
    if (i >= 60) return null;
    await sleep(50);
  }
  return enqueue(s, async () => {
    const at = Date.now();
    s.acting = s.handing = true;
    try {
      const c = claude.classify(await settle(s, 100, 400));
      if (!due(c)) return null;
      const full = await draftOrder(s, 'read');
      if (full == null) return null;
      const shown = !carry ? null : c.cut ? await tallBox(s, full) : c.box.text;
      const draft = shown == null ? null : drafts.whole(full, shown);
      if (carry && !draft) log('draft-plain', { id: s.id, cut: !!c.cut });
      return { full, draft, at };
    } finally {
      s.acting = s.handing = false;
    }
  });
}

// The whole of a draft taller than its box as the box shows it, or null.
async function tallBox(s, full) {
  let t;
  const tall = ({ cols, rows }) => {
    t = Date.now();
    return { cols, rows: Math.min(1000, rows + 20 + full.split('\n').reduce((n, l) => n + 1 + Math.ceil((l.length * 1.2) / Math.max(10, cols - 4)), 0)) };
  };
  try {
    return await s.sizing.borrow(tall, async () => {
      try {
        await settle(s, 60, 600, t);
        for (let i = 0; i < 10; i++) {
          const c = claude.classify(await readScreen(s));
          if (c.box) return c.box.text;
          await sleep(50);
        }
        return null;
      } finally {
        t = Date.now();
      }
    });
  } finally {
    await settle(s, 60, 600, t);
  }
}

// Saves a session's whole draft where it would else end with its holder;
// restoreOne puts it back.
async function keepWhole(s) {
  const rec = records[s.id];
  if (s.kind !== 'claude' || s.exited || !rec) return;
  const r = await readDraft(s, { carry: true });
  if (!r || (s.typedAt ?? 0) > r.at) return;
  s.restoring = true;
  keepDraft(rec, r.full, r.draft ?? drafts.plain(r.full));
  Object.assign(rec, { unsent: r.full, unsentAt: Date.now() });
}

// Puts a whole draft back into the empty box of a session just started: its
// folded pastes and images first, each as a paste, so that Claude Code folds
// and attaches them anew, then through its editor the text with their new
// placeholders in their places. Checked by reading it back.
async function refill(s, draft, images) {
  const { rows } = s.term;
  const items = drafts.attachments(draft, images, rows);
  let given = [];
  let holds = '';
  if (items.length) {
    const r = await runRecipe(s, 'attach', { items });
    if (!r.ok) return r;
    holds = claude.classify(r.after).box?.text ?? '';
    given = drafts.placeholders(holds) ?? [];
    if (given.length !== items.length) return { ok: false, reason: 'its pastes and images did not all attach' };
  }
  const { box, full } = drafts.written(draft, images, given, rows);
  return enqueue(s, async () => {
    s.acting = s.handing = true;
    try {
      // The order replaces all the box holds. What is typed from here on
      // waits in this queue.
      if (claude.classify(await settle(s, 100, 1000)).box?.text !== holds) return { ok: false, reason: 'something else was typed in the box' };
      if ((await draftOrder(s, 'write', box)) == null) return { ok: false, reason: 'its editor did not take the draft' };
      const back = await draftOrder(s, 'read');
      return back?.trimEnd() === full.trimEnd() ? { ok: true } : { ok: false, reason: back == null ? 'it could not be read back' : 'the prompt box does not hold the saved draft' };
    } finally {
      s.acting = s.handing = false;
    }
  });
}

// A session just started or resumed: waits for its prompt box, then puts
// the draft `text` back with its `images`, what cannot come back marked in
// its place: the whole draft where one was saved, else what the screen
// showed of it. A draft that does not make it back is kept apart from what
// the box holds now, which the saver keeps current, and shown on the card.
// Returns { restored, reason, lost, plain, upMs, textMs } (restored null when
// there was none; `plain` when pastes came back as typed text), timed from
// `t0`.
const EDITOR_KNOWN_MS = 5000;
// From then on a restored terminal with no claude process has failed.
const NO_CLAUDE_MS = 20000;
// How long a draft waits for the owner to answer what a session asks.
const ASKED_MS = 15 * 60000;
const ASKS = 'a question before it goes on';
async function backToBox(s, text, images, waitMs, t0 = Date.now(), onAsks = null) {
  const rec = records[s.id];
  const draft = text && rec.whole === (rec.unsent ? 'unsent' : 'unrestored') ? drafts.load(path.join(draftsDir, s.id)) : null;
  // Text an earlier restore could not put back stays kept beside this one's,
  // but for a draft saved whole that does not go back either, which takes its
  // place.
  const older = comeback.olderText(rec);
  const keep = (ok, reason) => {
    rec.unrestored = ok ? older : older && !rec.whole ? `${older}\n\n${text}` : text;
    if (ok) dropDraft(rec);
    else if (rec.whole) rec.whole = 'unrestored';
    saveRecords();
    if (!ok) log('restore-text-kept', { id: s.id, reason });
  };
  judgePictures(s);
  s.restoring = !!text;
  try {
    // The status line, which carries the vim mode, is drawn a moment after
    // the box.
    // With `onAsks`, also until it asks something, or its claude has ended
    // (the terminal is a shell again).
    const ready = (c) => c.state === 'idle' && !!c.vim;
    let looked = t0 + NO_CLAUDE_MS;
    let ended = false;
    const noClaude = () => {
      if (s.kind !== 'claude') return true;
      if (Date.now() >= looked) {
        looked = Date.now() + 2000;
        ended = !claude.claudeUnder(s.meta.pid, claude.processTable());
      }
      return ended;
    };
    let at = await until(s, (c) => ready(c) || (!!onAsks && (!!c.dialog || !!c.trust || noClaude())), waitMs);
    const upMs = Date.now() - t0;
    if (at && !ready(at) && !ended && s.kind === 'claude') {
      onAsks();
      if (!text) return { restored: null, asks: ASKS, upMs };
      // Kept on the card meanwhile, so it survives a server started again.
      keep(false, 'it asked something first');
      at = await until(s, (c) => ready(c) || noClaude(), ASKED_MS);
    }
    if (!at || !ready(at)) {
      const reason = at ? 'its claude ended as it started' : 'never reached an idle prompt box';
      if (text) keep(false, reason);
      return { reason, upMs };
    }
    if (!text) return { restored: null, upMs };
    // Its first hook says whether it takes a draft.
    for (const end = Date.now() + EDITOR_KNOWN_MS; draft && rec.handsDraft == null && Date.now() < end; await sleep(50)) readHooks(s);
    const whole = draft && rec.handsDraft;
    const typed = draft ? drafts.written(draft, images).full : drafts.marked(text, images);
    const r = whole ? await refill(s, draft, images) : await runRecipe(s, 'restore', { text: typed, images });
    keep(r.ok, r.reason);
    const lost = draft ? draft.filter((p) => p.image && !images[p.image]).map((p) => p.shown) : drafts.lost(text, images);
    const plain = !!draft && !whole && draft.some((p) => p.fold != null);
    return { restored: r.ok, ...(r.ok ? { ...(lost.length ? { lost } : {}), ...(plain ? { plain } : {}) } : { reason: r.reason }), upMs, textMs: Date.now() - t0 };
  } finally {
    s.restoring = false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Each session's claude process, and the session it is on now: /clear and
// /resume move it off the one it was started with, and a restore or a
// restart must resume the one it is on. Returns whether a record changed.
function followSessionIds() {
  let table;
  try {
    table = claude.processTable();
  } catch (e) {
    logError('ps-failed', e);
    return false;
  }
  let changed = false;
  for (const s of sessions.values()) {
    const rec = records[s.id];
    if (s.kind !== 'claude' || s.exited || !rec?.seat) continue;
    s.claudePid = claude.claudeUnder(s.meta.pid, table);
    const sid = s.claudePid && claude.sessionOfPid(rec.seat, s.claudePid);
    if (sid && sid !== rec.sessionId) {
      log('session-moved', { id: s.id, from: rec.sessionId, to: sid });
      adoptSession(rec, sid);
      changed = true;
    }
  }
  return changed;
}

function adoptSession(rec, sid) {
  rec.sessionId = sid;
  rec.args = claude.withSessionId(rec.args, sid);
  try {
    rec.transcript = claude.transcriptFile(rec.seat, fs.realpathSync(rec.cwd), sid);
  } catch {}
}

// <state dir>/settings.json: { autoRestart (default true),
// autoRestartIdleMinutes (60), editorRestartQuietMinutes (5),
// staleCheckSeconds (60), autoUpdate (true),
// autoUpdateQuietMinutes (5), dashboardSource (a file, relative to the
// state dir or absolute, an http(s) URL, or { command, everyMinutes (5) },
// lib/tiles.mjs, sourceOf; none by default), dashboardEverySeconds (60),
// alerts (the alerts tile from Slack, read by claude/desk-alerts, which says
// what it takes; none by default), cloudSessions (the cloud sessions with a
// terminal each, lib/cloud.mjs, cloudValue; none by default), terminalImages (false; a session's
// terminal has it from its start, lib/images.mjs) }. Read on each use, so
// a change applies without a restart.
function settings() {
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  } catch {}
  return {
    autoRestart: s.autoRestart !== false,
    idleMs: (s.autoRestartIdleMinutes ?? 60) * 60000,
    editorQuietMs: (s.editorRestartQuietMinutes ?? 5) * 60000,
    staleMs: (s.staleCheckSeconds ?? 60) * 1000,
    autoUpdate: s.autoUpdate !== false,
    images: s.terminalImages === true,
    quietMs: (s.autoUpdateQuietMinutes ?? 5) * 60000,
    dashboard: s.dashboardSource ?? null,
    dashboardMs: Math.max(10, Number(s.dashboardEverySeconds) || 60) * 1000,
    alerts: Array.isArray(s.alerts?.channels) && s.alerts.channels.length ? s.alerts : null,
    alertsMs: Math.max(2, Number(s.alerts?.everyMinutes) || 10) * 60000,
  };
}

// The tile area (lib/tiles.mjs): the dashboard source, read every
// dashboardEverySeconds, and the seats' usage, read as often. The window
// gets it with a cards poll when it has changed (tilesSeen). A command
// source is read from the file its last run left (runDashboard). `keys` is the
// Hammerspoon line, set by the window's polls. The version starts at the
// server's start, so a window that has seen a former server's tiles takes this
// one's.
let tileState = { version: Date.now(), source: null, data: null, error: null, readAt: null, seats: null, keys: null };
let tilesRunning = false;
let tilesReadAt = 0;
const seatsDir = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'claude');
const paceScript = path.join(here, '..', 'claude', 'usage-pace.sh');

async function readSource(src) {
  if (src.command) return fs.promises.readFile(dashboardFile, 'utf8');
  if (src.file) return fs.promises.readFile(src.file, 'utf8');
  const r = await fetch(src.url, { signal: AbortSignal.timeout(10000), redirect: 'follow' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const body = await r.text();
  if (body.length > 1_000_000) throw new Error('over a megabyte');
  return body;
}

// Every account's config dir the desk knows of: its sessions', then those
// with a usage file.
function claudeSeats() {
  let files = [];
  try {
    files = fs.readdirSync(seatsDir).map((f) => /^usage-(\.[a-z0-9-]+)\.json$/i.exec(f)?.[1]).filter(Boolean);
  } catch {}
  return [...new Set([...Object.values(records).map((r) => r.seat), ...files.map((f) => path.join(os.homedir(), f))])].filter((d) => d && fs.existsSync(d));
}

// The seats' line: each seat's five-hour and week windows, as the
// statusline shows them (time left, the week's in the seat's basis, used,
// "!" ahead of pace by claude/usage-pace.sh), and, when on
// (tiles.modelLimitsOn), each model's own week from the reading the statusline
// shows (f:29%), or null with no usage files.
async function readSeats(now = Date.now()) {
  let names = [];
  try {
    names = fs.readdirSync(seatsDir).filter((f) => /^usage-\.[a-z0-9-]+\.json$/i.test(f));
  } catch {
    return null;
  }
  const seats = [];
  // In the owner's order: w1, w2, …, then the rest.
  const order = (f) => tiles.seatName(f.slice('usage-'.length, -'.json'.length)).replace(/^w(\d+)$/, (_, n) => `w${n.padStart(3, '0')}`);
  for (const f of names.sort((a, b) => order(a).localeCompare(order(b)))) {
    const seat = f.slice('usage-'.length, -'.json'.length);
    const w = tiles.seatWindows(fs.readFileSync(path.join(seatsDir, f), 'utf8'), now);
    const models = tiles.seatModels(path.join(seatsDir, `model-usage-${seat}.json`), now);
    if (w && (w.five || w.week)) seats.push({ seat, name: tiles.seatName(seat), ...w, models });
  }
  if (!seats.length) return null;
  // One bash for every window's pace mark, so the desk and the statusline
  // never disagree about it, and each week's reset (tiles.PACE_SCRIPT).
  const args = [];
  for (const x of seats) {
    for (const [k, len] of [['five', 18000], ['week', 604800]]) if (x[k]) args.push(x.seat, String(x[k].used), String(x[k].resetsAt), String(len), String(Math.floor(now / 1000)));
    // A model's week is paced in the seat's basis, as the week is.
    for (const m of x.models) args.push(x.seat, String(m.usedRaw), String(m.resetsAt), '604800', String(Math.floor(now / 1000)));
  }
  let marks = [];
  if (fs.existsSync(paceScript)) {
    try {
      marks = (await promisify(execFile)('/bin/bash', ['-c', tiles.PACE_SCRIPT, 'pace', paceScript, ...args], { timeout: 15000 })).stdout.trim().split('\n');
    } catch (e) {
      // Its message is the command and its stderr, which a timeout leaves
      // empty: the code and signal tell the two apart.
      log('seats-pace-failed', { code: e.code ?? null, signal: e.signal ?? null, stderr: String(e.stderr ?? '').slice(0, 400), windows: args.length / 5 });
    }
  }
  let i = 0;
  const nowS = now / 1000;
  return seats.map((x) => {
    // The week is labelled by when it resets, the five hours by the time
    // left; without the shell's label (the script failed) the page's own.
    const part = (k, week) => {
      if (!x[k]) return null;
      const [, mark, label] = /^(\d?) ?(.*)$/.exec(marks[i++] ?? '');
      return `${mark === '1' ? '!' : ''}${week ? label || tiles.resetLabel(x[k].resetsAt) : tiles.left(x[k].resetsAt - nowS)}:${100 - x[k].used}%`;
    };
    const old = x.seenAt && nowS - x.seenAt > 6 * 3600 ? ` (${Math.floor((nowS - x.seenAt) / 3600)}h old)` : '';
    // In the order the marks were asked for.
    const parts = [part('five', false), part('week', true)];
    for (const m of x.models) parts.push(tiles.modelPart(m, (marks[i++] ?? '').startsWith('1')));
    return `${x.name} ${parts.filter(Boolean).join(' ')}${old}`;
  });
}

async function readTiles(force = false) {
  const set = settings();
  if (tilesRunning || (!force && Date.now() - tilesReadAt < set.dashboardMs)) return;
  tilesRunning = true;
  tilesReadAt = Date.now();
  try {
    const src = tiles.sourceOf(set.dashboard, dir);
    let data = null;
    let error = src?.error ?? null;
    if (src && !error) {
      try {
        const parsed = tiles.parse(await readSource(src));
        if (parsed.error) error = parsed.error;
        else data = parsed;
      } catch (e) {
        // A command that has not answered yet is no error.
        if (!(src.command && e.code === 'ENOENT')) error = e.message;
      }
      // What it last answered stays, beside why there is nothing newer.
      if (src.command && dashboardError) error = dashboardError;
      if (data && (error || data.note)) data = tiles.stale(data);
    }
    // The alerts from Slack go beside the dashboard's health.
    if (set.alerts) {
      let slack = { health: { title: 'alerts', summary: 'not read yet', url: null } };
      try {
        const a = tiles.parse(await fs.promises.readFile(alertsFile, 'utf8'));
        if (a.error) throw new Error(a.error);
        if (a.health) slack = a;
      } catch (e) {
        if (e.code !== 'ENOENT') slack.health.summary = `alerts.json: ${e.message}`;
      }
      data = tiles.merge(data, slack);
    }
    const seats = await readSeats().catch((e) => (log('seats-failed', { error: e.message }), null));
    const next = { source: src ? (src.url ?? src.file ?? src.command?.join(' ') ?? 'dashboardSource') : set.alerts ? 'alerts' : null, data, error, seats };
    const { version, readAt, keys, ...was } = tileState;
    if (JSON.stringify(next) !== JSON.stringify(was)) {
      if (next.error !== was.error) log('tiles', { source: next.source, error: next.error ?? undefined });
      tileState = { ...next, keys, version: version + 1, readAt: Date.now() };
    } else tileState.readAt = Date.now();
  } finally {
    tilesRunning = false;
  }
}

// A command source's runs: every everyMinutes while a window is open, never
// two at once, at once for a command just set.
const dashboardFile = path.join(dir, 'dashboard.json');
let dashboardError = null;
let dashboardRunning = false;
let dashboardRan = { at: 0, command: null };
async function runDashboard() {
  const src = tiles.sourceOf(settings().dashboard, dir);
  if (!src?.command || dashboardRunning || !windowUp()) return;
  const command = JSON.stringify(src.command);
  if (command === dashboardRan.command && Date.now() - dashboardRan.at < src.everyMs) return;
  dashboardRunning = true;
  dashboardRan = { at: Date.now(), command };
  try {
    dashboardError = await tiles.runSource(src.command, dashboardFile);
    log('dashboard', { ms: Date.now() - dashboardRan.at, error: dashboardError ?? undefined });
  } finally {
    dashboardRunning = false;
  }
  await readTiles(true);
}

// The alerts tile's reads (claude/desk-alerts): every alerts.everyMinutes
// (10) while a window is open, never two at once. Its line of counts and
// cost is logged; it writes no message text, nor does this.
const alertsBin = process.env.DESK_SURFACE_ALERTS_BIN || path.join(here, '..', 'claude', 'desk-alerts');
const alertsFile = path.join(dir, 'alerts.json');
let alertsRunning = false;
let alertsRanAt = 0;
function readAlerts() {
  const set = settings();
  if (!set.alerts || alertsRunning || !windowUp() || Date.now() - alertsRanAt < set.alertsMs) return;
  alertsRunning = true;
  alertsRanAt = Date.now();
  const t0 = Date.now();
  execFile('/bin/bash', [alertsBin, '--dir', dir], { timeout: 15 * 60000, encoding: 'utf8', maxBuffer: 1 << 20 }, (err, stdout) => {
    alertsRunning = false;
    let said = {};
    try {
      said = JSON.parse(stdout.trim().split('\n').at(-1) || '{}');
    } catch {}
    log('alerts', { ms: Date.now() - t0, code: err ? (err.code ?? err.signal) : 0, ...said });
    readTiles(true).catch((e) => logError('tiles-error', e));
  });
}

// `cloudSessions` as last read from a settings file that parses, as { value },
// so that one half written takes no tab away; undefined until one has been.
let cloudSet;
function cloudValue() {
  try {
    cloudSet = { value: JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).cloudSessions };
  } catch {}
  return cloudSet;
}

// The cloud sessions' reads (lib/cloud-read.mjs): only while a window is open
// and in front, looked at with each of its polls, so a read that is due when
// it comes to the front starts then. One whose tab is large, as the window
// says, is read more often.
const cloudTab = (id) => `cloud-${id}`;
const largeTabs = () => lastWindow?.shown ?? [staged, typing];
const cloud = cloudReader({
  dir,
  log,
  list: () => cloudValue()?.value,
  inFront: () => windowUp() && !!lastWindow.focused,
  every: (id) => (largeTabs().includes(cloudTab(id)) ? CLOUD_SHOWN_MS : CLOUD_EVERY_MS),
  closed: (id) => !!records[cloudTab(id)]?.closed,
  clock: () => lastWindow?.clock,
  bin: process.env.DESK_SURFACE_CLOUD_BIN || 'claude',
});
process.on('exit', cloud.stop);

// Each cloud session in the setting has a terminal showing it
// (cloud-view.mjs): made where there is none, again where it ended or runs
// code since changed, and gone, with what was kept, once its session leaves
// the setting. One the owner closed stays closed, until asked for by id
// (restore).
const cloudViewer = path.join(here, 'cloud-view.mjs');
const cloudCode = JSON.stringify(update.code(here, 'viewer'));
const cloudStarts = new Map();
let cloudQueue = Promise.resolve();
let cloudWaiting = false;
function syncCloudTabs() {
  if (!cloudWaiting) {
    cloudWaiting = true;
    cloudQueue = cloudQueue.then(() => ((cloudWaiting = false), cloudTabs())).catch((e) => logError('cloud-tabs-error', e));
  }
  return cloudQueue;
}

async function cloudTabs() {
  const set = cloudValue();
  if (exiting || !set) return;
  const { sessions: entries } = sessionsOf(set.value);
  // Every id still named, however badly its entry reads: null, and nothing
  // goes, where the setting is no list.
  const named = set.value == null ? [] : Array.isArray(set.value) ? set.value.map((e) => e?.id) : null;
  if (named) {
    for (const rec of Object.values(records).filter((r) => r.kind === 'cloud' && !named.includes(r.cloud))) {
      await endPty(rec.id);
      delete records[rec.id];
      saveRecords();
      log('cloud-tab-gone', { id: rec.id });
    }
    cloud.prune(named.map((id) => ({ id })));
  }
  for (const entry of entries) {
    const id = cloudTab(entry.id);
    const rec = records[id];
    if (rec && rec.name !== entry.name) {
      rec.name = entry.name;
      saveRecords();
    }
    const s = sessions.get(id);
    if (s && !s.exited && Date.now() - cloudStarts.get(id)?.at >= CLOUD_SETTLED_MS) cloudStarts.delete(id);
    if (rec?.closed || (s && !s.exited && rec?.viewer === cloudCode)) continue;
    const start = viewerStart(cloudStarts.get(id), Date.now());
    if (!start) continue;
    cloudStarts.set(id, start);
    await startCloudTab(entry, id);
  }
}

async function startCloudTab({ id: session, name }, id) {
  await endPty(id);
  const was = records[id];
  const size = { cols: was?.cols || 120, rows: was?.rows || 40 };
  const args = [cloudViewer, '--file', viewFile(dir, session), '--id', session];
  const launch = { id, kind: 'cloud', file: node, args, cwd: dir, env: { ...launches.baseEnv(), ...launches.config(dir).env }, ...size };
  // Before the start, which reads its kind from here, and so that a close
  // during it holds.
  const rec = (records[id] = { id, kind: 'cloud', cloud: session, name, slot: was?.slot ?? null, cwd: dir, file: node, args, ...size, closed: was?.closed ?? null, viewer: cloudCode });
  await spawnSession(launch);
  if (rec.closed) await endPty(id);
  saveRecords();
}

// Ends what runs in a terminal and takes it from the holder, where it has one.
async function endPty(id, signal = 'SIGHUP') {
  const s = sessions.get(id);
  if (!s) return;
  for (const with_ of [signal, 'SIGKILL']) {
    if (s.exited) break;
    const r = await h.request({ op: 'kill', id, signal: with_ });
    if (!r.ok) throw new Error(r.error);
    for (let i = 0; i < 20 && !s.exited; i++) await sleep(250);
  }
  if (!s.exited) throw new Error(`${id} did not end`);
  await h.request({ op: 'forget', id });
  sessions.delete(id);
}

// Why a session is worth restarting, as claude/session-stale.sh says
// (a newer Claude Code, a changed login-shell file, another account), and
// whether its restart checks pass: { code, reasons, why }. The code is
// session-stale.sh's exit: 0 restartable, 4 the same reasons as `known`
// (checks not run), 5 only subagents in the way, 1 not now (why), 3 a tab
// that would close, which a desk session has none of. Asked with the
// session's seat, this state dir, so it knows the desk hosts it, and the
// desk's plugin dir, which the `claude` function adds again on a resume.
const staleBin = process.env.DESK_SURFACE_STALE_BIN || path.join(here, '..', 'claude', 'session-stale.sh');
// A force or inside-flag the server inherited would wave the checks through.
const NOT_FOR_CHECKS = ['RESTART_SESSION_FORCE', 'RESTARTABLE_FROM_INSIDE'];
const { LIMITS } = restarts;
function staleRun(rec, args) {
  return new Promise((resolve) => {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: rec.seat, DESK_SURFACE_DIR: dir, DESK_SURFACE_PLUGIN: pluginDir };
    for (const k of NOT_FOR_CHECKS) delete env[k];
    execFile(staleBin, args, { env, timeout: LIMITS.checkMs, encoding: 'utf8' }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      resolve({ code, out: stdout || '', why: (stderr || '').replace(/^session-stale: /gm, '').trim() || err?.message || '' });
    });
  });
}
async function stale(rec, sid, known = '') {
  const r = await staleRun(rec, [sid, ...(known ? [known] : [])]);
  return { code: r.code, reasons: r.out.split('\n').filter(Boolean), why: r.why };
}

// Keeps each idle session's restart hint current, one session at a time:
// the reasons a restart in the desk takes in (restarts.deskReasons), with
// all of them kept to pass back as known.
async function checkStale() {
  const every = settings().staleMs;
  for (const s of [...sessions.values()]) {
    const rec = records[s.id];
    if (s.kind !== 'claude' || s.exited || !rec?.seat || s.cardState !== 'idle') continue;
    if (s.staleAt && Date.now() - s.staleAt < every) continue;
    s.staleAt = Date.now();
    const r = await stale(rec, rec.sessionId, s.stale?.all.join('\n'));
    if ([0, 3, 4, 5].includes(r.code)) {
      if (r.reasons.join('\n') !== (s.stale?.all ?? []).join('\n')) log('stale', { id: s.id, reasons: r.reasons });
      s.stale = { reasons: restarts.deskReasons(r.reasons), all: r.reasons, code: r.code };
    } else if (r.code !== 1) logError('stale-failed', new Error(r.why), { id: s.id });
  }
}

// What a session is doing and what its box holds, for a restart: the
// screen's reading where it says more than the hooks' idle, but for a
// spinner after the turn's end was reported, which waits for background
// work (`waiting`). The draft is the one the session hands over
// (readDraft; `draft` with `carry`, when it is about to be restarted), else
// the one its box shows, else, with no box (a dialog is up) or one it is
// too tall for, the one last read. `handed` says its long pastes come back,
// `plain` that they do as typed text, `typed` that the owner typed while it
// was read.
async function look(s, rec, { carry = false } = {}) {
  const r = await readDraft(s, { carry });
  // A turn's output never goes quiet, so it is read as it stands, and again
  // where that caught it half drawn.
  let c;
  for (let i = 0; i < 4; i++) {
    c = claude.classify(await settle(s, 250, 500));
    if (c.state !== 'other' || c.cut) break;
  }
  const { state } = track(s, c);
  const shows = c.cut && r ? c.turn : c.state;
  const waiting = shows === 'working' && s.hook?.state === 'idle';
  return {
    state: waiting ? 'waiting' : state === 'idle' || state === 'exited' ? shows : state,
    tool: s.hook?.tool ?? null,
    reason: c.reason ?? null,
    cut: !!c.cut && !r,
    text: r ? r.full : c.box ? c.box.text : (rec.unsent ?? ''),
    draft: r && carry ? (r.draft ?? drafts.plain(r.full)) : null,
    plain: !!r && carry && !r.draft,
    handed: !!r || (!carry && !!rec.handsDraft && !!c.box),
    typed: !!r && (s.typedAt ?? 0) > r.at,
  };
}

// The messages queued behind a turn (restarts.queuedMessages), with this
// claude process.
function queuedIn(rec, pid) {
  try {
    const since = JSON.parse(fs.readFileSync(path.join(rec.seat, 'sessions', `${pid}.json`), 'utf8')).startedAt;
    const size = fs.statSync(rec.transcript).size;
    const buf = Buffer.alloc(Math.min(size, 1024 * 1024));
    const fd = fs.openSync(rec.transcript, 'r');
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    fs.closeSync(fd);
    return restarts.queuedMessages(buf.toString('utf8'), since);
  } catch {
    return 0;
  }
}

const NOT_RUNNING = 'its Claude Code is still starting, or has ended';

// Whether a session can be restarted, and all a restart would lose now:
// { refused } when nothing could resume it, else { losses, reasons, said,
// pid, command }, the losses from the screen, the hooks, the transcript and
// session-stale.sh (restarts.losses). Changes nothing.
async function examine(s) {
  const rec = records[s.id];
  if (s.kind !== 'claude' || !rec) return { refused: 'not a Claude Code session' };
  if (s.exited) return { refused: 'not running' };
  followSessionIds();
  const pid = s.claudePid;
  if (!pid) return { refused: NOT_RUNNING };
  const [r, f, now] = await Promise.all([staleRun(rec, ['--losses', rec.sessionId]), s.terminal ? staleRun(rec, ['--flags', String(pid), rec.cwd]) : null, look(s, rec)]);
  if (r.code !== 0) return { refused: r.code === 1 ? (r.why === 'no live process holds it' ? NOT_RUNNING : r.why) : `session-stale.sh: ${r.why || `exit ${r.code}`}` };
  let command = null;
  const { images } = settings();
  if (s.terminal) {
    const by = `/exit it and type \`claude --resume ${rec.sessionId}\` once, and restarts work from then on`;
    if (!rec.shell || !rec.restartDir) return { refused: `no shell is known to resume it (not started through the \`claude\` function, or before restarts kept the shell): ${by}` };
    const parent = claude.processTable().find((p) => p.pid === pid)?.ppid;
    if (parent !== rec.shell) return { refused: `its claude (pid ${pid}) is not a child of the shell that started it (pid ${rec.shell}): ${by}` };
    if (f.code !== 0) return { refused: f.why || `session-stale.sh --flags: exit ${f.code}` };
    command = restarts.resumeCommand({ cwd: rec.cwd, seat: rec.seat, flags: f.out.trim(), sessionId: rec.sessionId, hasTranscript: fs.existsSync(rec.transcript), editor: editorScript, images });
  }
  const { reasons, said } = restarts.parseLosses(r.out);
  const lost = drafts.lost(now.text, drafts.find(now.text, drafts.imageDir(rec)), { pastes: !now.handed });
  return { losses: restarts.losses({ ...now, lost, queued: queuedIn(rec, pid), said }), reasons: restarts.deskReasons(reasons), said, pid, command, images };
}

// Restarts one Claude Code session in place (examine says whether it can
// be). It is refused while that would lose something not in `agreed`, the
// keys of what the owner has been shown (restarts.losses), unless forced;
// `fresh` then says what. Then its draft, whole where the session hands it
// over (readDraft), and the draft's images are saved and its claude process
// gets SIGTERM, as restart-session.sh sends, mid-turn too: the transcript holds each finished step, so the resumed session has
// the turn up to there, a call with no result shown as interrupted. In a
// terminal only claude ends: the shell that started it through the `claude`
// function resumes it there, from a marker left for it (lib/restart.mjs),
// and keeps its jobs, variables and history. A terminal whose pty is claude
// itself (one started before terminals stayed, a measurement's) ends with it
// and is started again (restoreOne). Either way the draft is put back. From
// the last look until the session is back nothing typed reaches the
// terminal, and how much was dropped is logged. One at a time.
const restarting = new Set();
const BUSY_ELSEWHERE = 'another restart is under way';
async function restartSession(s, { force = false, agreed = [], auto = null, pickedAt = null } = {}) {
  const t = Date.now();
  const rec = records[s.id];
  const out = (r) => {
    log('restart', { id: s.id, auto: auto ?? undefined, ms: Date.now() - t, ...r });
    // A restart that failed after the signal says why on the card until the
    // next turn; the log line is the same.
    if (r.outcome === 'failed') rec.restartFailed = { at: Date.now(), why: r.why, auto: !!auto };
    else if (r.outcome === 'restarted') rec.restartFailed = null;
    if (r.outcome !== 'refused') saveRecords();
    return r;
  };
  if (restarting.size) return out({ outcome: 'refused', why: BUSY_ELSEWHERE });
  restarting.add(s.id);
  try {
    const x = await examine(s);
    if (x.refused) return out({ outcome: 'refused', why: x.refused });
    const { pid, command, images: withPictures, reasons } = x;
    const over = (losses) => {
      const fresh = force ? [] : restarts.unseen(losses, agreed);
      return fresh.length ? out({ outcome: 'refused', why: `it would lose ${restarts.lossText(fresh)}; --force restarts over it`, losses, fresh, reasons }) : null;
    };
    const no = over(x.losses);
    if (no) return no;
    // Again, as close to the signal as it gets: the checks took a moment.
    const now = await look(s, rec, { carry: true });
    if (now.typed) return out({ outcome: 'refused', why: 'typed in while its draft was read' });
    if (auto) {
      const why = restarts.autoBlock(s, rec, { staged, typing, now: Date.now(), idleMs: settings().idleMs, pickedAt, lost: drafts.lost(now.text, drafts.find(now.text, drafts.imageDir(rec)), { pastes: !now.handed }) });
      if (why) return out({ outcome: 'refused', why: `${why} (at the last look)` });
    }
    const images = keepDraft(rec, now.text, now.draft);
    const late = over(restarts.losses({ ...now, lost: drafts.lost(now.text, images, { pastes: !now.handed }), queued: queuedIn(rec, pid), said: x.said }));
    if (late) {
      dropDraft(rec);
      return late;
    }
    // Set in the same tick as the last look, so no keystroke falls between.
    s.hold = { since: Date.now(), keys: 0, chars: 0 };
    rec.unsent = now.text;
    rec.unsentAt = Date.now();
    saveRecords();
    let marker = null;
    if (command) {
      try {
        marker = restarts.writeMarker({ dir: rec.restartDir, shellPid: rec.shell, claudePid: pid, sessionId: rec.sessionId, command });
      } catch (e) {
        dropDraft(rec);
        return out({ outcome: 'refused', why: `could not leave the resume for its shell: ${e.message}` });
      }
    }
    const { handsDraft, images: hadPictures } = rec;
    // The next process says for itself.
    rec.handsDraft = null;
    rec.images = withPictures;
    const unmark = () => {
      rec.handsDraft = handsDraft;
      rec.images = hadPictures;
      if (marker) fs.rmSync(marker, { force: true });
      dropDraft(rec);
    };
    try {
      process.kill(pid, 'SIGTERM');
    } catch (e) {
      unmark();
      return out({ outcome: 'failed', why: `could not signal pid ${pid}: ${e.message}` });
    }
    for (let i = 0; i < LIMITS.stopMs / 250 && alive(pid); i++) await sleep(250);
    if (alive(pid)) {
      unmark();
      return out({ outcome: 'failed', why: `pid ${pid} did not end; nothing more done` });
    }
    const stopMs = Date.now() - t;
    let r;
    if (command) r = await resumedInShell(s, rec, pid, marker, command, images);
    else {
      for (let i = 0; i < 20 && !s.exited; i++) await sleep(250);
      r = s.exited ? await restoreOne(rec) : { reason: `its pty outlived claude (pid ${pid})` };
    }
    // Back at its prompt with its text not put back is restarted: the text
    // is kept on its card (backToBox).
    const ok = !r.refused && !r.error && (!r.reason || r.restored === false);
    if (ok && auto) rec.autoRestart = { at: Date.now(), reason: auto };
    return out({ outcome: ok ? 'restarted' : 'failed', why: r.refused || r.error || r.reason, reasons, stopMs, upMs: r.upMs, textBack: r.restored ?? null, lost: r.lost, plain: r.plain || now.plain || undefined, how: r.how });
  } finally {
    if (s.hold) {
      if (s.hold.keys) log('restart-typing-dropped', { id: s.id, keys: s.hold.keys, chars: s.hold.chars, ms: Date.now() - s.hold.since });
      s.hold = null;
    }
    restarting.delete(s.id);
  }
}

// After a restart's signal in a terminal: the terminal's shell takes the
// marker and runs the resume; then the new claude, on the same session,
// reaches its prompt box and gets its text back.
async function resumedInShell(s, rec, oldPid, marker, command, images) {
  const t0 = Date.now();
  for (let i = 0; i < LIMITS.pickupMs / 250 && fs.existsSync(marker); i++) await sleep(250);
  if (fs.existsSync(marker)) {
    fs.rmSync(marker, { force: true });
    return { reason: `its shell did not take up the resume within ${LIMITS.pickupMs / 1000} s; at its prompt: ${command}` };
  }
  let pid = null;
  while (!pid && Date.now() - t0 < LIMITS.readyMs) {
    await sleep(250);
    pid = claude.claudeUnder(rec.shell, claude.processTable());
    if (pid === oldPid) pid = null;
  }
  if (!pid) return { reason: `the resume started no claude under its shell within ${LIMITS.readyMs / 1000} s` };
  Object.assign(s, { claudePid: pid, claudeAt: Date.now(), startingAt: Date.now() });
  return { how: 'resumed in its shell', ...(await backToBox(s, rec.unsent || '', images, LIMITS.readyMs - (Date.now() - t0), t0)) };
}

// Restarts, on its own, one session that is worth it and that nobody is
// using: session-stale.sh gives a reason a restart in the desk takes in;
// idle, with the turn done by its hooks and the prompt on screen, for
// autoRestartIdleMinutes; not on the stage and not typed into in that time
// (restarts.autoBlock, asked again at the last look before the signal);
// and at most once in six hours, so a reason a restart does not clear
// cannot loop. Its checks (restartSession) cover what runs in it. The
// desk's own code is never a reason: that is `update`, which leaves
// sessions running.
const AUTO_AGAIN_MS = 6 * 3600000;
async function autoRestart() {
  const set = settings();
  if (!set.autoRestart || restarting.size) return;
  const now = Date.now();
  for (const s of sessions.values()) {
    const rec = records[s.id];
    if (s.kind !== 'claude' || s.exited || !rec || !s.stale?.reasons.length || s.stale.code === 5) continue;
    if (restarts.autoBlock(s, rec, { staged, typing, now, idleMs: set.idleMs, lost: draftLost(rec) })) continue;
    if (rec.autoRestart?.at && now - rec.autoRestart.at < AUTO_AGAIN_MS) continue;
    if (rec.autoTriedAt && now - rec.autoTriedAt < set.idleMs) continue;
    rec.autoTriedAt = now;
    await restartSession(s, { auto: s.stale.reasons.join('; '), pickedAt: now });
    return;
  }
}

// Each editor's and shell's config against when its program read it
// (lib/configs.mjs): an editor's under the directory its nvim names, a
// shell's files from start-state.sh's list. `configChanged` is { files,
// at } while something has changed, at the newest change's time. A
// directory is walked once a pass.
const shellFileList = configs.shellFiles(process.env.HOME);
function checkConfigs() {
  const walked = new Map();
  let shellTimes = null;
  for (const s of sessions.values()) {
    let changed = null;
    if (s.exited) changed = null;
    else if (s.kind === 'editor' && s.editorSaid?.config && s.editorSaid.loaded) {
      const d = s.editorSaid.config;
      if (!walked.has(d)) walked.set(d, configs.configFiles(d));
      changed = configs.changedSince(walked.get(d), s.editorSaid.loaded);
    } else if (s.kind === 'shell' && s.shellLoaded) {
      shellTimes ??= configs.fileTimes(shellFileList);
      changed = configs.changedSince(shellTimes, s.shellLoaded, { grain: 1000 });
      if (changed) changed.files = changed.files.map((f) => configs.tilde(f));
    }
    const was = s.configChanged ? `${s.kind}:${s.configChanged.files.join('\n')}` : null;
    if ((changed ? `${s.kind}:${changed.files.join('\n')}` : null) !== was) log('config-changed', { id: s.id, kind: s.kind, files: changed?.files ?? [] });
    s.configChanged = changed;
  }
}

// Why an editor must not be restarted now, or null (lib/editor.mjs,
// restartBlock and lineage). An automatic restart also waits for the
// editor to be left alone; one asked for by key or command does not.
async function editorBlock(s, { auto }) {
  const why = editors.restartBlock({
    st: s.editorSaid,
    review: s.review,
    asks: editors.asks(await readScreen(s)),
    target: auto && (typing ?? staged) === s.id,
    focused: windowUp() && !!lastWindow?.focused,
    typedAt: auto ? s.typedAt : 0,
    now: Date.now(),
    quietMs: auto ? settings().editorQuietMs : 0,
  });
  return why ?? editors.lineage(s.editorSaid, s.meta.pid, claude.processTable());
}

// Restarts an editor in place, onto its changed config: nvim, sent
// SIGUSR1, looks once more, leaves its file and view for the shell that
// started it and quits, and that shell's `nvim` function starts it again
// with the same arguments, on the same file and view
// (nvim/lua/desk/surface.lua, .shellrc). Refused while a restart would
// lose anything (editorBlock, then nvim's own last look). From the last
// look until it is back nothing typed reaches the terminal, and how much
// was dropped is logged. One restart at a time, a session's included.
// A signal, since nvim 0.11 has no `:restart` and keys typed to ask for one
// would race the owner's.
const EDITOR_LIMITS = { answerMs: 5000, backMs: 20000 };
async function restartEditor(s, { auto = null } = {}) {
  const t = Date.now();
  const rec = records[s.id];
  const out = (r) => {
    log('restart', { id: s.id, kind: 'editor', auto: auto ?? undefined, ms: Date.now() - t, ...r });
    if (rec && r.outcome === 'failed') rec.restartFailed = { at: Date.now(), why: r.why, auto: !!auto };
    else if (rec && r.outcome === 'restarted') rec.restartFailed = null;
    if (rec && r.outcome !== 'refused') saveRecords();
    return r;
  };
  if (s.kind !== 'editor' || !rec) return out({ outcome: 'refused', why: 'not an editor' });
  if (s.exited) return out({ outcome: 'refused', why: 'not running' });
  if (restarting.size) return out({ outcome: 'refused', why: BUSY_ELSEWHERE });
  restarting.add(s.id);
  try {
    const why = await editorBlock(s, { auto: !!auto });
    if (why) return out({ outcome: 'refused', why });
    // Set in the same tick as the last look, so no keystroke falls between.
    s.hold = { since: Date.now(), keys: 0, chars: 0 };
    const old = s.editorSaid;
    const ui = editors.editorPid(s.meta.pid, claude.processTable());
    try {
      process.kill(old.pid, 'SIGUSR1');
    } catch (e) {
      return out({ outcome: 'failed', why: `could not signal nvim (pid ${old.pid}): ${e.message}` });
    }
    // nvim answers by quitting, or by saying why not.
    for (let i = 0; i < EDITOR_LIMITS.answerMs / 100 && alive(ui); i++) {
      await sleep(100);
      const said = s.editorSaid;
      if (said?.pid === old.pid && said.refused && said.refused.at !== old.refused?.at) return out({ outcome: 'refused', why: `${said.refused.why} (its own last look)` });
    }
    if (alive(ui)) return out({ outcome: 'failed', why: `nvim (pid ${old.pid}) neither quit nor said why within ${EDITOR_LIMITS.answerMs / 1000} s` });
    // Back once a new nvim under the same shell has said it read its config.
    for (let i = 0; i < EDITOR_LIMITS.backMs / 100; i++) {
      await sleep(100);
      const said = s.editorSaid;
      if (said && said.pid !== old.pid && said.loaded > old.loaded) {
        if (auto) rec.autoRestart = { at: Date.now(), reason: auto };
        s.configChanged = null;
        return out({ outcome: 'restarted', upMs: Date.now() - t });
      }
      if (s.exited) return out({ outcome: 'failed', why: 'its terminal ended' });
    }
    return out({ outcome: 'failed', why: `nvim quit, and its shell started none again within ${EDITOR_LIMITS.backMs / 1000} s` });
  } finally {
    if (s.hold) {
      if (s.hold.keys) log('restart-typing-dropped', { id: s.id, keys: s.hold.keys, chars: s.hold.chars, ms: Date.now() - s.hold.since });
      s.hold = null;
    }
    restarting.delete(s.id);
  }
}

// Restarts, on its own, an editor whose config changed, once the change
// has held a minute (a pull or a save still landing is left to land) and
// the editor has been left alone: editorBlock with the quiet time,
// editorRestartQuietMinutes, and nvim's own look. What waits is kept on
// the editor (`configWaits`) for its card. One that failed waits for the
// config to change again; one refused at the last look, for the quiet
// time.
const CONFIG_SETTLE_MS = 60000;
async function autoRestartEditor() {
  const set = settings();
  const now = Date.now();
  for (const s of sessions.values()) {
    const rec = records[s.id];
    if (s.kind !== 'editor' || s.exited || !rec || !s.configChanged) {
      s.configWaits = null;
      continue;
    }
    const failedFor = rec.editorRestartFor === s.configChanged.at;
    s.configWaits = !set.autoRestart
      ? 'automatic restarts are off'
      : failedFor
        ? 'a restart for this change failed'
        : now - s.configChanged.at < CONFIG_SETTLE_MS
          ? 'the change is under a minute old'
          : await editorBlock(s, { auto: true });
    if (s.configWaits || restarting.size) continue;
    if (s.editorTriedAt && now - s.editorTriedAt < set.editorQuietMs) continue;
    s.editorTriedAt = now;
    const { files } = s.configChanged;
    const r = await restartEditor(s, { auto: `config: ${files[0]}${files.length > 1 ? ` and ${files.length - 1} more` : ''} changed since it started` });
    if (r.outcome === 'failed') rec.editorRestartFor = s.configChanged.at;
    return;
  }
}

// New desk code in the checkout this server runs from, applied on its own
// when nobody is using the desk (lib/update.mjs, auto): `cli.mjs update
// --auto`, detached, which restarts this server and reloads the window's
// page, and leaves the holder and a window that would have to start again.
// Each apply is logged, and each deferral when its reason changes. The same
// code is tried once in half an hour, so a failing update does not loop.
const AUTO_UPDATE_EVERY_MS = 15000;
const AUTO_UPDATE_SETTLE_MS = 60000;
const AUTO_UPDATE_AGAIN_MS = 30 * 60000;
let autoSeen = null;
let autoWhy = null;
let autoTried = null;
async function autoUpdate() {
  const set = settings();
  const win = windowUp() ? lastWindow : null;
  const p = update.plan(here, { server: myCode, holder: holderInfo.code ?? null, window: win?.code?.window ?? null, page: win?.code?.page ?? null });
  const key = JSON.stringify(p);
  const now = Date.now();
  if (autoSeen?.key !== key) autoSeen = { key, at: now };
  const parts = Object.keys(p).filter((k) => p[k] && k !== 'holder' && (win || (k !== 'window' && k !== 'page')));
  if (!parts.length) return void (autoWhy = null);
  if (autoTried?.key === key && now - autoTried.at < AUTO_UPDATE_AGAIN_MS) return;
  const r = update.auto(p, { now, windowUp: !!win, focused: !!win?.focused, usedAt: lastWindow?.usedAt ?? null, seenAt: autoSeen.at, clean: await checkoutClean(), pageCompat: win?.compat ?? null, diskCompat: update.diskCompat(here) }, { ...set, settleMs: AUTO_UPDATE_SETTLE_MS });
  if (!r) return;
  if (!r.apply.length) {
    if (r.why !== autoWhy) log('auto-update-deferred', { why: r.why, words: r.words, parts });
    autoWhy = r.why;
    return;
  }
  autoWhy = null;
  autoTried = { key, at: now };
  log('auto-update', { apply: r.apply, waits: r.waits ?? undefined, parts, usedAgoS: lastWindow?.usedAt ? Math.round((now - lastWindow.usedAt) / 1000) : null, windowUp: !!win });
  spawnChild(process.execPath, [path.join(here, 'cli.mjs'), 'update', '--dir', dir, '--auto'], { detached: true, stdio: 'ignore' }).unref();
}

// Whether the desk's code in the checkout is all committed: an edit in
// progress there is no update to take in on its own.
async function checkoutClean() {
  try {
    return !(await run('git', ['-C', here, 'status', '--porcelain', '--', '.'])).trim();
  } catch {
    return false;
  }
}

// The window's asks, which it picks up with the cards: an update to take
// in, a session to show. Kept for a while by time; the window acts on those
// newer than the last it saw.
const asks = [];
function ask(kind, fields = {}) {
  asks.push({ at: Date.now(), kind, ...fields });
  while (asks.length && Date.now() - asks[0].at > 60000) asks.shift();
}
let lastWindow = null;
const windowUp = () => !!lastWindow && Date.now() - lastWindow.polledAt < 3000;

// The desk id a request names: by desk id, or by Claude Code's session id
// when the desk runs that session now.
function resolveId(msg) {
  if (msg.id) return msg.id;
  const id = msg.sessionId && restore.runningId(records, msg.sessionId, runningIds());
  if (!id) throw new Error(`the desk does not host session ${msg.sessionId ?? '(none given)'}`);
  return id;
}
const runningIds = () => new Set([...sessions.values()].filter((s) => !s.exited).map((s) => s.id));

// Ends this server on purpose and leaves the holder, and every session,
// running: what an update does before starting the new code. Waits for
// what is typing (card answers, a restart) to finish, at most as long as
// the longest restart and a little more (restarts.EXIT_WAIT_MS).
let control = null;
async function exitGracefully(why) {
  if (exiting) return;
  exiting = true;
  log('server-exit', { pid: process.pid, why });
  cloud.stop();
  // The window starts a new server as soon as this one stops answering, so
  // the records are saved before that; from then on only while the new
  // server has not written them (saveRecords).
  saveRecords();
  savePictures();
  control?.close();
  const busy = [...sessions.values()].map((s) => s.queue);
  const wait = async () => {
    await Promise.all(busy);
    while (restarting.size) await sleep(100);
    // One waiting for the owner's answer has its draft on its card.
    await Promise.all([...inflight].filter(([id]) => !asking.has(id)).map(([, p]) => p));
  };
  await Promise.race([wait(), sleep(restarts.EXIT_WAIT_MS)]);
  saveRecords();
  h.socket.end();
  setTimeout(() => process.exit(0), 50);
}
process.on('SIGTERM', () => exitGracefully('SIGTERM'));

// The notes, opened on a state dir's first start (nothing in the restore
// file, nothing the holder runs): an editor on the notes file, in a
// terminal like any other. From then on it is one: quitting the editor
// leaves its shell, a restore brings the editor back, and closed it stays
// closed.
async function openNotes() {
  if (!notesFile) return;
  const cfg = launches.config(dir);
  const launch = { ...launches.editorLaunch({ id: editors.NOTES_ID, file: notesFile, shell: cfg.shell, setEnv: cfg.env }), cols: 120, rows: 40 };
  startedRecord(launch.id, launch, await spawnSession(launch));
  log('notes-open', {});
}

// COMPAT: a notes pty started before the notes were a terminal like any
// other runs the editor itself and has no record. It gets one, as an editor
// on the notes file, so it comes back on a restore as any editor does (in a
// shell), and when its editor quits a shell takes its place
// (shellAfterEditor), as quitting one does now. Goes once no holder runs
// such a pty: after the owner's next holder restart.
function adoptOldNotes() {
  const s = sessions.get(editors.NOTES_ID);
  if (!s || records[s.id] || !notesFile) return;
  const cfg = launches.config(dir);
  const launch = { ...launches.editorLaunch({ id: s.id, file: notesFile, shell: cfg.shell, cmd: path.basename(s.meta.file), setEnv: cfg.env }), cols: s.meta.cols, rows: s.meta.rows };
  startedRecord(s.id, launch, s.meta);
  Object.assign(s, { kind: 'editor', terminal: false });
  log('notes-adopted', { id: s.id, exited: !!s.exited });
  if (s.exited) shellAfterEditor(s, records[s.id]).catch((e) => log('shell-after-editor-failed', { id: s.id, error: e.message }));
}

async function shellAfterEditor(s, rec) {
  await h.request({ op: 'forget', id: s.id });
  sessions.delete(s.id);
  const cfg = launches.config(dir);
  const launch = { ...launches.shellLaunch({ id: s.id, cwd: rec.cwd, shell: cfg.shell, setEnv: cfg.env }), cols: s.term.cols, rows: s.term.rows };
  startedRecord(s.id, launch, await spawnSession(launch));
  log('shell-after-editor', { id: s.id });
}

// A ring the holder has trimmed starts mid-stream, so a screen rebuilt from
// it, this server's or a window's, lacks what was drawn before the cut. A
// resize there and back makes the program draw its whole screen again.
async function redraw(s, why) {
  await s.sizing.borrow(
    ({ cols, rows }) => ({ cols: cols - 1, rows }),
    () => new Promise((r) => setTimeout(r, 150)),
  );
  log('redraw', { id: s.id, why });
}

function redrawIfTrimmed(s, trimmed, why) {
  if (s && trimmed && !s.exited) redraw(s, why).catch((e) => log('redraw-failed', { id: s.id, error: e.message }));
}

// A window's view of one pty: its ring, then its output as it comes. Each
// view has its own holder connection, on which the holder sends the ring and
// subscribes in one tick, so nothing falls between or arrives twice.
function watch(sock, id) {
  const v = net.createConnection(holderSock);
  v.on('error', () => {});
  sock.on('close', () => v.destroy());
  v.on('connect', () => {
    lines(v, (m) => {
      if (m.re === 1) {
        if (!m.ok) return send(sock, { ev: 'gone', id, error: m.error });
        const s = sessions.get(id) ?? aside.get(id);
        const sizes = s ? ringSizes(s.sizes, m.session.out, m.ring.length) : [];
        send(sock, { ev: 'ring', id, data: m.ring, cols: m.session.cols, rows: m.session.rows, sizes, exited: m.session.exited, pictures: s && m.session.trimmed ? [...s.pictures.pictures] : undefined });
        redrawIfTrimmed(s, m.session.trimmed, 'view');
        return;
      }
      if (m.ev === 'data' || m.ev === 'exit') send(sock, m);
    });
    send(v, { op: 'attach', id, seq: 1 });
  });
}

async function handle(sock, msg) {
  const reply = (body) => send(sock, { re: msg.seq, ok: true, ...body });
  const get = (id) => {
    const s = sessions.get(id) ?? (['watch', 'keys', 'resize', 'screen'].includes(msg.op) ? aside.get(id) : null);
    if (!s) throw new Error(`no such session: ${id}`);
    return s;
  };
  try {
    switch (msg.op) {
      case 'ping':
        // What runs, for `update`: this server's code and root, the
        // holder's as its starter noted it, and the window's as it said.
        return reply({ pid: process.pid, startedAt: t0, attached: sessions.size, root: here, code: myCode, compat: COMPAT, holder: holderInfo, window: windowUp() ? lastWindow : null });
      case 'exit':
        reply({});
        await exitGracefully(msg.why || 'asked');
        return;
      case 'window-hello':
        // A screenshot run says so: one never drives a desk a window is
        // open on (app/main.mjs, attach).
        lastWindow = { pid: msg.pid, code: msg.code, compat: msg.compat ?? null, shot: !!msg.shot, polledAt: Date.now() };
        sock.window = true;
        sock.shot = !!msg.shot;
        log('window-hello', { pid: msg.pid, shot: !!msg.shot });
        reply({ asks: asks.map((a) => a.at) });
        if (msg.desk) comeBackUnasked(msg.desk);
        return;
      case 'ask':
        // update: the window checks its own code; show: it stages `id`
        // and comes forward; front: it comes forward; quit: it closes.
        if (msg.kind === 'show') msg.id = resolveId(msg);
        ask(msg.kind, msg.id ? { id: msg.id } : {});
        log('ask', { kind: msg.kind, id: msg.id, windowUp: windowUp() });
        return reply({ id: msg.id ?? null, windowUp: windowUp() });
      case 'where': {
        const w = restore.where(records, msg.sessionId, runningIds());
        return reply({ where: w });
      }
      case 'restart': {
        const s = get(resolveId(msg));
        if (s.kind === 'editor') return reply({ result: await restartEditor(s) });
        return reply({ result: await restartSession(s, { force: !!msg.force, agreed: msg.agreed }) });
      }
      case 'restart-check': {
        // A restart's first press: { refused } or { losses, reasons }.
        const s = get(resolveId(msg));
        if (restarting.size) return reply({ result: { refused: BUSY_ELSEWHERE } });
        if (s.kind === 'editor') {
          const why = await editorBlock(s, { auto: false });
          return reply({ result: why ? { refused: why } : { losses: [], reasons: s.configChanged ? [`${s.configChanged.files.join(', ')} changed since it started`] : [] } });
        }
        const t0 = Date.now();
        const { refused, losses, reasons } = await examine(s);
        log('restart-check', { id: s.id, ms: Date.now() - t0, refused, losses: losses && restarts.keysOf(losses) });
        return reply({ result: refused ? { refused } : { losses, reasons } });
      }
      case 'spawn': {
        const launch = { id: msg.id, kind: msg.kind, file: msg.file, args: msg.args, cwd: msg.cwd, env: msg.env, cols: msg.cols, rows: msg.rows };
        const session = await spawnSession(launch);
        startedRecord(msg.id, launch, session);
        return reply({ session });
      }
      case 'open': {
        // A Claude Code session as a terminal on this seat starts one
        // (lib/launch.mjs): resumed by id, or new.
        if (!msg.seat) throw new Error('a seat (config dir) is needed');
        const id = msg.id || `c${Date.now().toString(36)}`;
        const cfg = launches.config(dir);
        const launch = { ...launches.claudeLaunch({ id, seat: msg.seat, cwd: msg.cwd, shell: cfg.shell, args: cfg.args, setEnv: cfg.env, sessionId: msg.resume ? null : randomUUID(), resume: msg.resume, name: msg.name, prompt: msg.prompt }), cols: msg.cols || 120, rows: msg.rows || 40 };
        const running = msg.resume ? claude.runningOn(msg.seat, msg.resume) : [];
        if (running.length) {
          log('open-refused', { id, sessionId: msg.resume, pids: running });
          throw new Error(`session ${msg.resume} is still running (pid ${running.join(', ')}); end it there first`);
        }
        const session = await spawnSession(launch);
        startedRecord(id, launch, session);
        // Resumed without a name, it keeps the one its transcript has.
        const name = msg.name || (msg.resume ? titleOf(records[id]?.transcript) : null);
        if (name && records[id]) {
          records[id].name = name;
          saveRecords();
        }
        return reply({ session });
      }
      case 'shell': {
        // A new terminal, a shell: in `cwd`, else where terminal `from` is now (the
        // window's Cmd + t), else home.
        const id = msg.id || `sh${Date.now().toString(36)}`;
        const cfg = launches.config(dir);
        const cwd = msg.cwd || (msg.from && (await whereIs(msg.from))) || process.env.HOME;
        const launch = { ...launches.shellLaunch({ id, cwd, shell: cfg.shell, setEnv: cfg.env }), cols: msg.cols || 120, rows: msg.rows || 40 };
        const session = await spawnSession(launch);
        startedRecord(id, launch, session);
        return reply({ session });
      }
      case 'list':
        return reply({ sessions: [...sessions.values()].map(sessionInfo) });
      case 'cards': {
        // The window says with each poll whether it is focused and when it
        // was last used, for the automatic update.
        // `shown`: those drawn large, and `clock`, the hours it writes times in.
        if (msg.window && lastWindow) Object.assign(lastWindow, { polledAt: Date.now(), focused: !!msg.focused, usedAt: msg.usedAt ?? lastWindow.usedAt ?? null, compat: msg.compat ?? null, shown: msg.shown ?? null, clock: msg.clock });
        if (msg.window) cloud.tick();
        const gone = Object.values(records).filter((r) => !sessions.has(r.id) && restore.comesBack(r));
        // A cloud session's terminal is made again at once: its place is kept.
        const away = Object.values(records).filter((r) => r.kind === 'cloud' && !r.closed && !sessions.has(r.id));
        const { problems } = sessionsOf(cloudValue()?.value);
        const leftOut = msg.window && problems.length ? `${problems.length === 1 ? 'A cloud session in settings.json is' : `${problems.length} cloud sessions in settings.json are`} left out: ${problems.join(' · ')}` : null;
        const stopped = gone.map((rec) => ({ rec, ...goneState(rec) }));
        const live = (await Promise.all([...sessions.values()].map(cardOf))).map((c) => (coming.has(c.id) ? { ...c, back: 'coming', now: 'coming back' } : c));
        // Only the window is told that the keys are dead. The page draws it
        // with the tiles' warnings and takes it out of `gone`. A page that
        // draws no warnings shows `gone`, which its window puts under the
        // restore's account, so the account waits meanwhile.
        const keysDown = msg.window ? keysWatch.line() : null;
        if (msg.window && keysDown !== tileState.keys) tileState = { ...tileState, keys: keysDown, version: tileState.version + 1 };
        const goneText = comeback.goneLine([...stopped, ...[...coming.keys()].filter((id) => sessions.has(id)).map((id) => ({ rec: records[id], back: 'coming' }))]);
        return reply({
          cards: [...live, ...stopped.map((x) => goneCard(x.rec, x)), ...away.map((r) => goneCard(r, { back: 'coming' }))].map(withFolder).map(withSeat),
          gone: [goneText, keysDown, leftOut].filter(Boolean).join(' · ') || null,
          account: keysDown ? null : account,
          asks,
          ...(msg.tilesSeen !== tileState.version ? { tiles: tileState } : {}),
        });
      }
      case 'watch':
        get(msg.id);
        watch(sock, msg.id);
        return reply({});
      case 'stage':
        staged = msg.id ?? null;
        typing = msg.typing ?? null;
        log('stage', { id: staged, typing: typing ?? undefined });
        if (msg.slots) {
          let changed = false;
          for (const rec of Object.values(records)) {
            const i = msg.slots.indexOf(rec.id);
            const slot = i < 0 ? null : placeAt(i);
            if (rec.slot !== slot) (rec.slot = slot), (changed = true);
          }
          if (changed) saveRecords();
        }
        return reply({});
      case 'restore': {
        // Every session in the restore file the holder does not run, or the
        // ids asked for. One the desk closed, or that exited while the
        // holder lived, comes back only when asked for by id.
        const want = msg.ids ? msg.ids.map((id) => records[id]).filter(Boolean) : Object.values(records).filter(restore.comesBack);
        const before = structuredClone(records);
        const results = await Promise.all(want.map((rec) => restoreShared(rec)));
        tell(results, before);
        for (const { unsent, ...r } of results) log('restore-result', r);
        log('restore', { asked: msg.ids ?? 'all', account: account.line });
        return reply({ results, account });
      }
      case 'bring-back': {
        // The window's ask, for one stopped terminal or for all: queued as
        // an automatic one is, without waiting for them.
        const want = Object.values(records).filter((r) => !sessions.has(r.id) && restore.comesBack(r) && (!msg.ids || msg.ids.includes(r.id)));
        const there = want.filter((r) => elsewhereOf(r, { fresh: true }));
        // In the order they come back unasked.
        const planned = comeback.plan({ records, stage: staged, typing, pinned: msg.pinned });
        const order = planned.map((x) => x.id);
        // Of several on one session the first, unless one was asked for.
        const twins = msg.ids ? [] : planned.filter((x) => x.why === 'twin').map((x) => x.id);
        const go = want.filter((r) => !there.includes(r) && !twins.includes(r.id)).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
        log('bring-back', { asked: msg.ids ?? 'all', ids: go.map((r) => r.id), elsewhere: there.length ? there.map((r) => r.id) : undefined });
        bringBack(go);
        return reply({ ids: go.map((r) => r.id), elsewhere: there.map((r) => ({ id: r.id, name: restore.nameOf(r), where: comeback.elsewhereIn(elsewhereSeen.get(r.id)?.in?.host) })) });
      }
      case 'screen': {
        const s = get(msg.id);
        const screen = msg.settle ? await settle(s) : await readScreen(s);
        return reply({ screen, state: claude.classify(screen) });
      }
      case 'keys': {
        // Raw keystrokes, for probing and for the measurement scripts'
        // provocations. Card answers go through `act`.
        const s = get(msg.id);
        const focus = /^\x1b\[[IO]$/.test(msg.data);
        // During a restart nothing reaches the terminal: it would land at the
        // shell prompt between claude ending and the resume, or in the box
        // the resume draws. Typing is counted and logged (restartSession).
        if (s.hold) {
          if (!focus && !isMouseReport(msg.data)) (s.hold.keys++, (s.hold.chars += msg.data.length), (s.hold.typedAt = Date.now()));
          return reply({ held: true, comingBack: !!s.hold.comingBack });
        }
        // Typing, not a focus report, holds off an automatic restart.
        if (!focus) s.typedAt = Date.now();
        await enqueue(s, async () => write(s, await pasteAt(s, msg.data)));
        return reply({});
      }
      case 'comment': {
        const s = get(msg.id);
        const t = Date.now();
        const r = await comment(s, msg.text);
        log('comment', { id: s.id, chars: msg.text?.length, ...r, ms: Date.now() - t });
        return reply({ result: r });
      }
      case 'act': {
        const s = get(msg.id);
        const r = await runRecipe(s, msg.kind, msg.params || {});
        return reply({ result: r });
      }
      case 'resize': {
        // A window sends every size on each change of its layout: one the
        // pty already has is no change.
        const s = get(msg.id);
        return reply((await s.sizing.ask({ cols: msg.cols, rows: msg.rows })) ? {} : { same: true });
      }
      case 'kill': {
        // Closes a terminal, as Cmd + w does: what runs there is hung up, which
        // counts as closed on purpose, and its place is freed. A restore
        // brings it back only when asked for by id. A stopped one has only its
        // record to close; one on its way back is not started, or is ended
        // as soon as it is there.
        const rec = records[msg.id];
        if (!rec || rec.closed) get(msg.id);
        if (rec) {
          rec.closed = Date.now();
          dropDraft(rec);
          saveRecords();
        }
        if (queue.some((x) => x.id === msg.id)) {
          queue = queue.filter((x) => x.id !== msg.id);
          coming.delete(msg.id);
        }
        while (inflight.has(msg.id) && !sessions.has(msg.id)) await sleep(50);
        const s = sessions.get(msg.id);
        log('close', { id: msg.id, kind: s?.kind ?? rec.kind, running: !!s && !s.exited });
        if (!s) return reply({});
        await endPty(msg.id, msg.signal);
        // Its start, when it was on its way, has made its record anew.
        if (records[msg.id] && !records[msg.id].closed) {
          records[msg.id].closed = Date.now();
          saveRecords();
        }
        return reply({});
      }
      // A message's editor, and placing it (lib/message-server.mjs).
      case 'message-edit': {
        const r = await messageEditors.edit(msg);
        return reply({ result: r });
      }
      case 'message-ready':
        return reply({ result: await messageEditors.ready(msg) });
      case 'message-done':
        return reply({ result: await messageEditors.done(msg) });
      case 'message-place':
        // On the owner's key or click, so from a connection that said it is
        // a window: a guard against mistakes, since any program of this user
        // can say so. A screenshot run only with a stand-in for claude.
        if (!sock.window || (sock.shot && !process.env.DESK_SURFACE_CLAUDE_BIN)) throw new Error('only the window places a message');
        return reply({ result: messageEditors.place(msg) });
      case 'message-tell':
        return reply({ result: await messageEditors.tell(msg) });
      case 'holder-list': {
        const r = await h.request({ op: 'list' });
        return reply({ sessions: r.sessions });
      }
      case 'holder-shutdown': {
        exiting = 'stop';
        queue = [];
        await Promise.all([...sessions.values()].map((s) => keepWhole(s).catch((e) => logError('draft-not-kept', e, { id: s.id }))));
        // Stopped on purpose: offered later, never brought back unasked.
        const marked = comeback.stopMarks(records).map((rec) => [rec, rec.stoppedBy]);
        for (const [rec] of marked) rec.stoppedBy = 'stop';
        saveRecords();
        try {
          await h.request({ op: 'shutdown' });
        } catch (e) {
          // It may have ended without an answer, and then so does this.
          if (h.socket.destroyed) setTimeout(() => process.exit(1), 100);
          else {
            exiting = false;
            for (const [rec, was] of marked) rec.stoppedBy = was;
            saveRecords();
          }
          throw e;
        }
        reply({});
        setTimeout(() => process.exit(0), 100);
        return;
      }
      default:
        throw new Error(`unknown op: ${msg.op}`);
    }
  } catch (e) {
    // A failed `keys` is typing that never reached the session.
    log(msg.op === 'keys' ? 'key-dropped' : 'op-failed', { op: msg.op, id: msg.id, error: e.message });
    send(sock, { re: msg.seq, ok: false, error: e.message });
  }
}

// Attach to whatever the holder already has, then take requests. A session
// in the restore file that the holder does not have went with an earlier
// holder.
const existing = await h.request({ op: 'list' });
const firstStart = existing.sessions.every((m) => isEditor(m.id)) && !Object.keys(records).length;
await Promise.all(existing.sessions.map(async (m) => redrawIfTrimmed(await attach(m.id), m.trimmed, 'attach')));
const attachedAt = Date.now();
let gone = 0;
for (const rec of Object.values(records)) {
  // One that runs has no reason to have stopped, whatever an earlier server
  // wrote down.
  if (sessions.has(rec.id)) rec.stoppedBy = null;
  if (sessions.has(rec.id) || rec.goneAt) continue;
  rec.goneAt = attachedAt;
  rec.ranAt = lastAlive.at ?? null;
  // Of a try before it last ran.
  rec.restoreFailed = null;
  rec.stoppedBy ??= comeback.stopCause({ ranAt: rec.ranAt, boot: bootedAt(), lost: !!lastAlive.lost });
  gone++;
}
if (gone) saveRecords();
writeAlive();
setInterval(() => !exiting && writeAlive(), ALIVE_MS);
// Before a window can ask, so that none of their places is lost.
await syncCloudTabs();
try {
  control = await listen(serverSock, (sock) => {
    sock.on('error', () => {});
    lines(sock, (msg) => handle(sock, msg));
  });
} catch (e) {
  if (e.code === 'EINUSE') refuse(`a server already runs on ${dir}; not starting a second`);
  throw e;
}
claim.release();
log('server-start', { pid: process.pid, node, holderStarted, holderMs, attached: existing.sessions.length, attachMs: attachedAt - t0, upMs: Date.now() - t0, gone });
messageEditors.recover().catch((e) => logError('message-place-error', e));
adoptOldNotes();
if (firstStart) await openNotes().catch((e) => log('notes-error', { error: e.message }));
setInterval(() => tick().catch((e) => logError('tick-error', e)), 1000);
setInterval(() => checkReady().catch((e) => logError('ready-error', e)), 250);
setInterval(() => !exiting && checkHeat().catch((e) => logError('heat-error', e)), 3000);
// The restart hint and the automatic restart, a session's and an
// editor's, and each shell's and editor's config: one pass at a time.
let staleRunning = false;
setInterval(async () => {
  if (staleRunning || exiting) return;
  staleRunning = true;
  try {
    await checkStale();
    await autoRestart();
    checkConfigs();
    await autoRestartEditor();
  } catch (e) {
    logError('stale-error', e);
  } finally {
    staleRunning = false;
  }
}, 5000);
setInterval(() => !exiting && readTiles().catch((e) => logError('tiles-error', e)), 5000);
readTiles(true).catch((e) => logError('tiles-error', e));
setInterval(() => !exiting && readAlerts(), 30000);
setInterval(() => !exiting && runDashboard().catch((e) => logError('tiles-error', e)), 5000);
const lookForHammerspoon = () => !exiting && keysWatch.check().catch((e) => logError('hammerspoon-error', e));
setInterval(lookForHammerspoon, 5000);
lookForHammerspoon();
setInterval(() => !exiting && autoUpdate().catch((e) => logError('auto-update-error', e)), AUTO_UPDATE_EVERY_MS);
