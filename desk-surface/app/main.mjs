// The window: the stage (the session in focus, drawn as a terminal) and the
// numbered places with their cards, over the server on a state dir. The
// window holds no session; closing it leaves every session running under the
// holder, and it reattaches when started again.
//
//   electron app/main.mjs [--dir D] [--size WxH] [--log-keys F] [--pid-file F]
//   electron app/main.mjs --dir D --shot F.png --size WxH [--scale 2] [--wait ms] [--open 2,3] [--live]
//                         [--press Cmd+KeyM,Digit8,Text:abc,Click:x:y,...] [--gap ms]
//                         [--after ms] [--frames DIR] [--frame-times MS] [--clipboard ROW] [--copy] [--paste TEXT]
//   electron app/main.mjs --dir D --shot F.png --placement [--set-bounds x,y,w,h]
//
// The state dir defaults to ~/.local/state/desk-surface (lib/client.mjs).
// The window opens where it last was, on that screen (lib/placement.mjs),
// unless --size is given; where it is goes to desk.json as it moves.
// Keys are taken in `before-input-event`, before the page sees them, by
// physical position (lib/keys.mjs). Everything else goes to the stage.
// --log-keys appends every press with Ctrl, Opt or Cmd held, every Tab and
// every plain key the window takes (a move's place key) to F as NDJSON, with
// the action it made; plain typing and lone modifiers are never logged. The
// log goes to the file only, never on screen.
// --shot draws the window at WxH (in CSS px; --scale sets the pixels per
// px, 1 by default), saves it and quits. With --placement it
// opens where desk.json says instead and prints where that was; with
// --set-bounds it then moves there and saves that to desk.json, as a move
// by hand would. --press first sends
// those presses through the window's own input path (sendInputEvent, so
// before-input-event sees them as typed), which needs no focus; Click:x:y
// is a left click there (Click:x:y:Cmd with Cmd held, DblClick:x:y a double
// click, Down:x:y and Up:x:y a press and a release apart, Hover:x:y the
// pointer moved there, Drag:x:y:x2:y2 a drag (:hold, not released), DblDrag:x:y:x2:y2 one by words), Wheel:x:y:deltaY[:p] a wheel tick or a trackpad
// move, Drop:x:y:path|path files dropped there, Hold:Code:N a key held down
// through N repeats, Caps:key a Caps chord as
// Hammerspoon sends it (Caps:review) (main.mjs, press). --clipboard
// then selects the stage's row ROW and copies and pastes through it
// (clipboardCheck); --copy copies as Cmd + c does, into a clipboard of its
// own, and prints what it took; --paste TEXT pastes TEXT as Cmd + v does,
// from a clipboard of its own.
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, screen, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect, listen, lines, send as sendLine } from '../lib/ndjson.mjs';
import { startServer, defaultDir, testDir } from '../lib/client.mjs';
import { identity } from '../lib/desks.mjs';
import { nodeBinary } from '../lib/node.mjs';
import * as updates from '../lib/update.mjs';
import { windowBounds } from '../lib/placement.mjs';
import { action, chord, readKey, typedText, STRIP_KEY, MOVE_KEY, SECOND_KEY, ARM_KEYS, HOLDER_KEY, NEW_KEY, CLOSE_KEY, STAGE_KEY, PIN_KEY, MARK_KEY, REVIEW_KEY, MESSAGE_KEY, editKey } from '../lib/keys.mjs';
import * as desk from '../lib/desk.mjs';
import { goTarget, DIRS, LIST } from '../lib/spatial.mjs';
import { noComment } from '../lib/topics.mjs';
import { shownNames } from '../lib/names.mjs';
import { layout, splitStep } from '../lib/layout.mjs';
import { NOTES_ID, REVIEW_KEYS, notesEditor } from '../lib/editor.mjs';
import { listTyping, G_MS, STILL_MS, readTyping } from '../lib/list.mjs';
import { isReport, fit, typeahead, ptySizes, backlog } from '../lib/stage.mjs';
import { RESTART_MAX_MS, LIMITS, armText, keysOf, lossText, restartStep } from '../lib/restart.mjs';
import { logger, logFile, pageNote } from '../lib/log.mjs';
import { hourCycle } from '../lib/clock.mjs';
import { openable, isWheelData, isMouseReport } from '../lib/input.mjs';
import * as ghostty from '../lib/ghostty.mjs';
import { feed } from '../lib/overview-file.mjs';
import { messagesMain, isEditor } from './messages-main.mjs';
import { iconFiles, drawIcon, electronApp, brand } from '../lib/bundle.mjs';
import { CMD } from '../lib/mods.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const opt = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) continue;
  if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) opt[argv[i].slice(2)] = true;
  else opt[argv[i].slice(2)] = argv[i + 1], i++;
}
const shot = opt.shot ? path.resolve(opt.shot) : null;
const mac = process.platform === 'darwin';
// A screenshot run is a test: on a state dir it is given, never the desk in
// real use (lib/client.mjs, testDir).
let dir;
try {
  dir = shot ? testDir(opt.dir, { live: opt.live === true }) : path.resolve(opt.dir || defaultDir());
} catch (e) {
  console.error(`shot run refused: ${e.message}`);
  app.exit(2);
  process.exit(2);
}
const deskFile = path.join(dir, 'desk.json');
const me = identity(dir);
// A screenshot run is a test: a failure in it ends it with the error on
// stderr and a non-zero exit, never with Electron's error dialog on the
// owner's screen.
if (shot) {
  dialog.showErrorBox = (title, content) => console.error(`${title}: ${content}`);
  process.on('uncaughtException', (e) => {
    console.error(`shot run failed: ${e?.stack ?? e}`);
    app.exit(1);
  });
  process.on('unhandledRejection', (e) => {
    console.error(`shot run failed: ${e?.stack ?? e}`);
    app.exit(1);
  });
}
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
// The window's part of the event log (lib/log.mjs): its start-up, the keys
// it acts on by name, keys it drops and why, and failures. Errors that
// repeat every poll are logged when they change.
const log = logger(logFile(dir), 'window');
const lastError = new Map();
function logError(event, e, fields = {}) {
  const key = `${event}:${fields.id ?? ''}`;
  if (lastError.get(key) === e.message) return;
  lastError.set(key, e.message);
  log(event, { ...fields, error: e.message });
}
const ms = () => Math.round(process.uptime() * 1000);

// Drawn as Ghostty draws beside it. By Chromium's own choice, Linux gets text
// with coloured edges, and colours tagged in a way that has GNOME show the
// dark ones lighter than they are (#1d2021 as #232526).
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('disable-lcd-text');
  app.commandLine.appendSwitch('disable-features', 'WaylandWpColorManagerV1');
}

// One window per state dir: started again (the launcher, `cli.mjs window`),
// it brings the open one forward instead, and hands it a session to stage.
// A screenshot run is its own.
app.setPath('userData', path.join(dir, 'electron'));
const single = shot || app.requestSingleInstanceLock({ argv: process.argv.slice(2) });
if (!single) app.exit(0);
app.on('second-instance', (_e, _argv, _cwd, extra) => {
  const a = extra?.argv ?? [];
  const i = a.indexOf('--stage');
  if (i >= 0 && a[i + 1]) {
    update(desk.stageId(d, a[i + 1]));
  }
  front('second start');
});

// The code this window and its page run, for `cli.mjs update`, which asks
// the window to take in what changed (an ask newer than its start).
const startedAt = Date.now();
let lastAskAt = startedAt;
let ownCode = { window: updates.code(updates.ROOT, 'window'), page: updates.code(updates.ROOT, 'page') };

// The update line: every few seconds the code on disk is compared with what
// the window, the server and the holder run (lib/update.mjs), and the line
// says what differs, what taking it in costs and the key. The server applies
// the window's page and itself on their own while the window is left alone
// (lib/update.mjs, auto). After an update it says what was done
// (update-done.json, written by `cli.mjs update`) until clicked away.
// A poll that hashes files rather than a file watch: it covers every part
// and the package versions at once, and sees a pull of many files once.
const CODE_EVERY_MS = 5000;
const BUSY = new Set(['working', 'permission', 'choice']);
const armKey = (what) => Object.keys(ARM_KEYS).find((k) => ARM_KEYS[k] === what);
const KEY_LABELS = { apply: `${CMD} + ${armKey('update')}, ${armKey('update')}`, holder: `${CMD} + ${armKey('update')}, ${HOLDER_KEY}`, restart: `${CMD} + ${armKey('restart')}, ${armKey('restart')}` };
let codePlan = null;
// What the page and the server declare they run (lib/compat.mjs): the page
// once it has loaded, the server in each ping; the window says when the two
// differ (lib/update.mjs, mismatch). The page's is passed on to the server
// with each poll, for its automatic update (lib/update.mjs, auto).
let pageCompat = null;
let serverCompat = null;
let updateDone = null;
let autoRestart = true;
let autoUpdate = true;
let updating = null;
let shownLine = null;
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

async function checkCode() {
  updateDone = readJson(path.join(dir, 'update-done.json'));
  const set = readJson(path.join(dir, 'settings.json'));
  autoRestart = set?.autoRestart !== false;
  autoUpdate = set?.autoUpdate !== false;
  const ping = server && (await server.request({ op: 'ping' }).catch(() => null));
  if (ping?.ok) {
    // A desk run from another checkout is `cli.mjs update`'s to explain.
    codePlan =
      ping.root === updates.ROOT
        ? updates.plan(updates.ROOT, { server: ping.code ?? {}, holder: ping.holder?.code ?? null, window: ownCode.window, page: ownCode.page })
        : null;
    serverCompat = ping.root === updates.ROOT ? (ping.compat ?? 0) : null;
  }
  updateLine();
}

// What the cards say an update would touch: the Claude Code sessions, those
// mid-turn or asking (what a holder restart loses), and those on an older
// Claude Code than the one installed.
function counts() {
  const live = lastCards.filter((c) => c.kind === 'claude' && c.state !== 'exited' && c.state !== 'gone');
  const busy = live.filter((c) => BUSY.has(c.state));
  const versions = live.map((c) => c.stale?.find((r) => r.startsWith('version:'))).filter(Boolean);
  return {
    sessions: live.length,
    busy: busy.length,
    busyNames: busy.map((c) => names().card(c)),
    outdated: versions.length,
    installed: versions[0]?.match(/, (\S+) installed$/)?.[1] ?? null,
    autoRestart,
    autoUpdate,
  };
}

const pendingNotice = () => codePlan && updates.notice(codePlan, counts(), KEY_LABELS);

// What an update did hides on its own after a while, or at a key
// (lib/update.mjs, doneHides), as a click hides it; a failure, or a part
// still waiting for the key, stays until clicked.
let doneShown = null;
let typedAt = null;
let shownKind = null;
function hidesNow(done) {
  if (doneShown?.at !== done.at) doneShown = { at: done.at, since: Date.now() };
  if (!updates.doneHides(done, { shownAt: doneShown.since, typedAt })) return false;
  log('update-line-hidden', { at: done.at, why: typedAt != null && typedAt >= doneShown.since ? 'key' : 'time' });
  d = { ...d, updateSeen: done.at };
  save();
  return true;
}

function updateLine() {
  const n = pendingNotice();
  const doneUnseen = updateDone && updateDone.at !== d.updateSeen ? updateDone : null;
  let line = null;
  const done = (u) => ({
    kind: 'done',
    at: u.at,
    auto: !!u.auto,
    text: u.failed ? `failed: ${u.failed}` : [u.did.length ? u.did.join(' · ') : 'nothing new to take in', u.waiting].filter(Boolean).join(' · '),
  });
  // A page and a server out of step come first: a screen may be drawn
  // wrong until the key brings both onto the checkout's code. What applied
  // on its own is said next, even with a part still waiting for the key:
  // the owner was away when it happened.
  const off = serverCompat == null ? null : updates.mismatch({ server: serverCompat, page: pageCompat }, KEY_LABELS);
  if (updating) line = { kind: 'updating', text: updating };
  else if (off) line = { kind: 'mismatch', text: off.line, title: off.title };
  else if (doneUnseen && hidesNow(doneUnseen)) return updateLine();
  else if (doneUnseen?.auto) line = done(doneUnseen);
  else if (n && (n.apply || n.holder)) line = { kind: 'pending', text: n.line, title: n.title };
  else if (doneUnseen) line = done(doneUnseen);
  else if (n) line = { kind: 'pending', text: n.line, title: n.title };
  shownKind = line?.kind ?? null;
  const json = JSON.stringify(line);
  if (json === shownLine) return;
  shownLine = json;
  toPage('update', line);
}

// Comes forward and takes focus: the owner asked for it (the launcher, a
// jump from an editor). A screenshot run only logs it.
function front(why) {
  log('window-front', { why, shot: !!shot });
  if (shot || !win || win.isDestroyed()) return;
  win.show();
  app.focus({ steal: true });
}

// The topics view unless the cards view was chosen.
let d = { ...desk.empty(), view: 'topics' };
try {
  d = { ...d, ...desk.fromSaved(JSON.parse(fs.readFileSync(deskFile, 'utf8')), NOTES_ID), moving: false, said: null };
} catch {}
let win = null;
let server = null;
// Typing while the server is away (an update restarting it), or back but
// its terminals not yet watched again: held, and sent on to the terminal it
// was typed into once that can take it (lib/stage.mjs, backlog). What is
// lost past its bounds is said in the stage's head, not only logged.
const waiting = backlog();
// Set by the first poll after (re)connecting, once it has watched the
// terminals.
let watching = false;
// The terminals the typing left in the last moment, by when: keys typed
// just before a switch (Ctrl + Tab, a Caps chord, which reach the window
// ahead of keys still on their way through the page) arrive after it, and
// go where they were typed.
const LEFT_MS = 500;
const leftAt = new Map();
// The stage the topics' list was last left from, where leaving it put another
// terminal there, with that one and when.
let leftList = null;
let grid = null;
// The view the page measured that stage in: no pty takes a size until the page
// has measured the stage of the view shown.
let gridView = null;
// Each card's { cols, rows } as the page measured it, for the terminals whose
// card shows their screen, and the size each pty was last sent
// (lib/stage.mjs, ptySizes).
let cardGrids = {};
const applied = new Map();
let lastCards = [];
// The setting that shortens the names drawn (lib/names.mjs), read with each
// poll, and what the page was last told of it.
let hidePrefix = null;
let prefixSent;
const names = () => shownNames(lastCards, hidePrefix);
// A terminal's name as drawn, by its desk id.
const drawn = (id) => names().card(lastCards.find((c) => c.id === id), id);
// The tile area's data the page has (its version), from the server's polls.
let tilesSeen = null;
// The pty watched for each session id, by pid: a session started again
// under the same id (a restore, a shell after an old notes pty) is a new
// pty to watch.
const watched = new Map();

// A screenshot run saves nothing, except where --set-bounds asks it to
// show that a moved window is saved.
function save() {
  if (shot && !opt['set-bounds']) return;
  fs.writeFileSync(deskFile, JSON.stringify({ v: 4, view: d.view, slots: d.slots, stage: d.stage, open: d.open, second: d.second, strip: d.strip, win: d.win, accountSeen: d.accountSeen, updateSeen: d.updateSeen, rung: d.rung, bellHand: d.bellHand ?? {}, split: d.split ?? 0, heights: d.heights ?? {} }), { mode: 0o600 });
}

function placement() {
  const displays = screen.getAllDisplays().map((x) => ({ id: x.id, workArea: x.workArea }));
  return windowBounds(d.win ?? null, displays, screen.getPrimaryDisplay().id);
}

let winTimer = null;
function windowMoved() {
  clearTimeout(winTimer);
  winTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    applySizes('window');
    // In a window made narrow an open message covers the list.
    if (d.list) update(d);
    const bounds = win.getBounds();
    d = { ...d, win: { bounds, display: screen.getDisplayMatching(bounds).id } };
    save();
  }, 300);
}

const toPage = (channel, msg) => win && !win.isDestroyed() && win.webContents.send(channel, msg);

// The file the topics view draws (lib/overview-file.mjs), looked at each
// second while that view is shown.
const topicsFile = feed({ dir, toPage });
const FILE_EVERY_MS = 1000;
setInterval(() => d.view === 'topics' && topicsFile.check(), FILE_EVERY_MS);

// The messages sessions wrote for Slack and Gmail (messages-main.mjs).
const messages = messagesMain({
  dir,
  toPage,
  request: (msg, ms) => (server ? server.request(msg, ms) : Promise.reject(new Error('the desk\'s server is not there'))),
  say: (text) => say(text),
  // The typing goes into a message, from the list or a card, and when that is
  // closed back to where it was.
  untype() {
    reader.reset();
    beforeMessage = d.list ? { type: 'list' } : d.typing != null ? { id: d.typing } : null;
    if (beforeMessage) update(desk.apply(d, { type: 'untype' }));
  },
  back() {
    if (messageKey && Date.now() - messageKey.at < LEFT_MS) hand.movedBy(messageKey.code, Date.now());
    const to = beforeMessage;
    beforeMessage = null;
    if (to?.type === 'list' && listRows) act({ type: 'list' }, 'message');
    else if (to?.id && !untypable().includes(to.id) && d.slots.includes(to.id)) act({ type: 'type', place: desk.placeOfId(d, to.id) }, 'message');
  },
  inList: () => !!d.list,
  openLink: (uri) => openLink(uri, 'message'),
  log,
});
setInterval(() => messages.check(), FILE_EVERY_MS);
ipcMain.on('message', (_e, m) => messages.page(m));
let beforeMessage = null;
// The last key that acted on a message.
let messageKey = null;
// Whether an open message lies over the topics, rather than beside them.
const overTopics = () => messages.open() != null && !layout(shared()).wide;
ipcMain.on('view', () => act({ type: 'view' }, 'click'));

// Applies a change to the desk and tells the page and, when the stage or a
// place moved, the server (which keeps card answers off the staged session
// and each session's place in the restore file).
function update(next) {
  const was = d;
  if (next.list && (!desk.listable(next) || overTopics())) next = { ...next, list: false };
  if (next.stray && !next.list) next = { ...next, stray: null };
  if ((next.typing != null && next.typing !== was.typing) || (next.list && !was.list)) messages.leave();
  // When a pin was said, so the page shows it over its card for a moment.
  if (next.pinNote && next.pinNote !== was.pinNote) next = { ...next, pinNoteAt: Date.now() };
  d = desk.unmark(desk.remember(was, next.armed ? next : { ...next, armedText: null, armedAgain: false }), { focused: isFocused() });
  save();
  toPage('desk', d);
  marks();
  for (const id of [was.typing, was.stage]) if (id != null && id !== d.typing && id !== d.stage) leftAt.set(id, Date.now());
  if (was.list && !d.list) {
    const to = desk.focusedId(d);
    leftList = to === was.stage ? null : { stage: was.stage, to, at: Date.now() };
    clearTimeout(goTimer);
    hand.leave(Date.now());
  }
  if (d.typing !== was.typing) typingChanged(was.typing);
  if (d.second !== was.second) {
    log('second-stage', { id: d.second, from: was.second });
    // Ended with the typing on the stage: Cmd + Return there brings it back.
    if (was.second != null && d.second == null && d.typing == null) lastTyped = was.second;
  }
  if (d.stage !== was.stage || d.typing !== was.typing || JSON.stringify(d.slots) !== JSON.stringify(was.slots)) tellServer();
  if (d.view !== was.view) {
    log('view', { view: d.view });
    if (d.view === 'topics') topicsFile.check();
  } else if (d.stage !== was.stage || d.typing !== was.typing) applySizes();
}

// Each pty at the size its terminal is shown at (lib/stage.mjs, ptySizes):
// the stage's, or its card's. Every one is sent its size on each change of
// layout (the window's size, the stage, the cards, a new terminal, a page
// load), whatever it was last sent, so one resized behind the window's back
// is put right by the next; the server skips one already at its size. One
// that is not shown is sent none. The page is told the sizes its own terminals
// take.
// A window being dragged to a new size, or a card column settling, resizes
// once it has held still for a moment (applySoon), not on every frame.
let sizing = Promise.resolve();
function applySizes(why = 'desk') {
  sizing = sizing.then(() => sizeNow(why).catch((e) => logError('sizing-failed', e)));
  return sizing;
}
let sizeTimer = null;
function applySoon(why) {
  clearTimeout(sizeTimer);
  sizeTimer = setTimeout(() => applySizes(why), 120);
}
async function sizeNow(why) {
  if (!server || !grid || gridView !== d.view) return;
  const byId = new Map(lastCards.map((c) => [c.id, c]));
  const terms = [...watched.keys()].flatMap((id) => {
    const c = byId.get(id);
    if (!c || c.state === 'gone' || c.state === 'exited') return [];
    // The size it was last sent, which the cards may not show yet.
    return [{ id, ...(applied.get(id) ?? { cols: c.cols, rows: c.rows }) }];
  });
  const { send, show } = ptySizes({ terms, stage: d.stage, grid, cards: cardGrids });
  for (const [id, size] of Object.entries(show)) applied.set(id, size);
  const sized = Object.entries(send);
  // The page's terminals take their sizes first, so what a program draws
  // once its pty is resized lands in a terminal already at that size.
  toPage('sizes', { grid, byId: Object.fromEntries(applied) });
  const resized = [];
  for (const [id, size] of sized) {
    const r = await server.request({ op: 'resize', id, ...size }).catch((e) => (logError('resize-failed', e, { id }), null));
    if (r && !r.same) resized.push(`${id} ${size.cols}x${size.rows}`);
  }
  if (resized.length) log('pty-size', { why, resized });
}

// Typing into a card, logged as it starts and ends, with how much went to
// the session, never what.
let typed = null;
// The card typed into last, where Caps + s from the stage goes back to
// (lib/spatial.mjs) and which Cmd + Return there makes the second stage.
let lastTyped = null;
function typingChanged(from) {
  if (d.typing) lastTyped = d.typing;
  if (typed) log('card-typing', { id: typed.id, on: false, keys: typed.keys, chars: typed.chars, ms: Date.now() - typed.since, stage: d.stage });
  typed = d.typing ? { id: d.typing, keys: 0, chars: 0, since: Date.now() } : null;
  if (typed) log('card-typing', { id: d.typing, on: true, from, stage: d.stage });
}

// The bell, from the server's count on each card, does what Ghostty's
// bell-features says (README, Decisions). What is unseen: the marked cards,
// and the staged session when it rang while the window was not focused,
// until it is. Nothing comes forward or takes focus.
let bell = ghostty.FALLBACK.bell;
let bellCounts = null;
let stageUnseen = false;
let shownBadge = '';

// Whether what the stage and the open cards show is seen.
const isFocused = () => !!win && !win.isDestroyed() && win.isFocused();

function onBells(ids) {
  const focused = isFocused();
  const staged = ids.includes(d.stage);
  if (staged && !focused) stageUnseen = true;
  update(desk.rang(d, ids, { focused }));
  const sound = bell.system && !shot;
  if (sound) shell.beep();
  const bounce = bell.attention && !focused && !shot;
  if (bounce) app.dock?.bounce('informational');
  log('bell', { ids, staged, focused, marked: d.rung.length, sound, bounce });
}

function marks() {
  const n = (d.rung?.length ?? 0) + (stageUnseen && !d.rung?.includes(d.stage) ? 1 : 0);
  const badge = n ? String(n) : '';
  if (badge !== shownBadge) {
    shownBadge = badge;
    if (mac) app.dock.setBadge(badge);
    else if (!shot) app.setBadgeCount(n);
    log('bell-badge', { badge, dock: app.dock?.getBadge() });
  }
  const title = bell.title && n ? `🔔 ${me.title}` : me.title;
  if (win && !win.isDestroyed() && win.getTitle() !== title) win.setTitle(title);
}

const tellServer = () => server?.request({ op: 'stage', id: d.stage, typing: d.typing, slots: d.slots }).catch(() => {});

async function connectServer() {
  const t = Date.now();
  try {
    const c = await connect(path.join(dir, 'server.sock'));
    log('server-connect', { started: false, ms: Date.now() - t });
    return c;
  } catch {
    const up = await startServer(dir);
    log('server-connect', { started: true, ms: Date.now() - t, serverPid: up.pid, node: up.node, nodeMs: up.nodeMs });
    return connect(path.join(dir, 'server.sock'));
  }
}

// Server events are the pty views asked for with `watch`: a ring, then data.
function onServerEvent(m) {
  messages.event(m);
  if (m.ev === 'ring' || m.ev === 'data' || m.ev === 'exit' || m.ev === 'gone') toPage('pty', m);
}

async function attach() {
  server = await connectServer();
  watching = false;
  watched.clear();
  applied.clear();
  server.onEvent(onServerEvent);
  server.socket.on('close', () => {
    server = null;
    // A page reload drops the connection on purpose, to watch afresh.
    if (!reconnecting) {
      log('server-gone');
      toPage('status', 'server gone; reconnecting');
    }
    setTimeout(reattach, reconnecting ? 0 : 1000);
    reconnecting = false;
  });
  toPage('status', '');
  // A screenshot run never drives a desk a window is open on: it would
  // stage, resize and poll as that window's rival.
  if (shot) {
    const p = await server.request({ op: 'ping' }).catch(() => null);
    if (p?.window && !p.window.shot && p.window.pid !== process.pid) {
      console.error(`shot run refused: a window (pid ${p.window.pid}) is open on ${dir}`);
      app.exit(3);
      return;
    }
  }
  await server.request({ op: 'window-hello', pid: process.pid, code: ownCode, compat: pageCompat, shot: !!shot, desk: { stage: d.stage, typing: d.typing, pinned: d.open } }).catch(() => {});
  await tellServer();
  await messages.attached();
  await listenKeys();
}
let reconnecting = false;

async function reattach() {
  try {
    await attach();
    await poll();
  } catch (e) {
    logError('reattach-failed', e);
    setTimeout(reattach, 1000);
  }
}

async function poll() {
  if (!server) return;
  // Those drawn large, and the clock: what the server reads and writes for a
  // cloud session's terminal goes by them.
  const shown = [d.stage, ...d.slots.filter((id) => id != null && desk.isOpen(d, id))];
  const r = await server.request({ op: 'cards', window: true, focused: !!win && !win.isDestroyed() && win.isFocused(), usedAt, tilesSeen, compat: pageCompat, shown, clock });
  if (!r.ok) return;
  if (ownFontSize() !== fontSize) sendLook();
  hidePrefix = readJson(path.join(dir, 'settings.json'))?.hideNamePrefix ?? null;
  if (JSON.stringify(hidePrefix) !== prefixSent) {
    prefixSent = JSON.stringify(hidePrefix);
    toPage('names', hidePrefix);
  }
  if (r.tiles) {
    tilesSeen = r.tiles.version;
    toPage('tiles', r.tiles);
  }
  for (const a of r.asks ?? []) {
    if (a.at <= lastAskAt) continue;
    lastAskAt = a.at;
    onAsk(a);
  }
  const ids = r.cards.map((c) => c.id);
  // A session gone with the holder has no pty to watch until it is restored;
  // a closed one none at all.
  for (const id of watched.keys()) if (!r.cards.some((c) => c.id === id)) (watched.delete(id), applied.delete(id));
  for (const { id, state, pid } of r.cards) {
    if (watched.get(id) === pid || state === 'gone') continue;
    watched.set(id, pid);
    applied.delete(id);
    await server.request({ op: 'watch', id });
    applySoon('new');
  }
  // One notice line: what is stopped and on its way or how to bring it back,
  // else the last restore's account until it is clicked away, which waits
  // while any is still stopped or on its way.
  const unseen = r.account && r.account.at !== d.accountSeen ? r.account : null;
  const coming = r.cards.some((c) => c.back === 'waiting' || c.back === 'coming');
  const offering = coming || r.cards.some((c) => c.back === 'stopped');
  toPage('account', unseen && !offering ? unseen : r.gone ? { gone: r.gone } : null);
  let next = desk.place(d, ids, r.cards.filter((c) => c.state === 'gone' || c.state === 'exited').map((c) => c.id), r.cards.filter((c) => c.kind === 'cloud').map((c) => c.id));
  // A second stage whose terminal has ended is over; one gone with the
  // holder waits for its restore, as its place does.
  if (r.cards.some((c) => c.id === next.second && c.state === 'exited')) next = { ...next, second: null };
  if (typeNext && next.slots.includes(typeNext)) {
    next = desk.arrived(next, typeNext);
    typeNext = null;
  }
  if (JSON.stringify(next) !== JSON.stringify(d)) update(next);
  const rung = desk.bellsRung(bellCounts, r.cards);
  bellCounts = rung.counts;
  if (rung.ids.length) onBells(rung.ids);
  reviewing(r.cards);
  stopped(r.cards);
  lastCards = r.cards;
  if (!watching) {
    watching = true;
    sendWaiting();
  }
  toPage('cards', r.cards);
  updateLine();
  if (!poll.first) {
    poll.first = true;
    log('window-cards', { ms: ms(), cards: r.cards.length });
    if (opt.stage) update(desk.stageId(d, opt.stage));
    if (opt.typing) update(desk.typeId(d, opt.typing));
  }
  if (reloadedAt) {
    log('window-reloaded', { ms: Date.now() - reloadedAt });
    reloadedAt = null;
  }
}

function logKey(input, a) {
  if (!opt['log-keys'] || input.type !== 'keyDown') return;
  if (!(input.control || input.alt || input.meta || input.code === 'Tab' || (a && !a.pass && a.type !== 'list'))) return;
  const name = chord(input);
  if (!name) return;
  const { type, code, key, control, alt, shift, meta, isAutoRepeat } = input;
  const line = { t: new Date().toISOString(), type, code, key, control, alt, shift, meta, isAutoRepeat, chord: name, action: a, stage: d.stage, slots: d.slots };
  fs.appendFileSync(path.resolve(opt['log-keys']), JSON.stringify(line) + '\n');
}

function onInput(event, input) {
  if (input.type === 'keyDown' && !input.isAutoRepeat) pressedAt = Date.now();
  if (input.type === 'keyDown' && chord(input) && shownKind === 'done') {
    typedAt = Date.now();
    updateLine();
  }
  // The key that left the topics' list, held or pressed again.
  if (input.type === 'keyDown' && !d.list && chord(input) && afterList(input)) return event.preventDefault();
  let a = action(input, { moving: d.moving, armed: d.armed, list: !!d.list, message: messages.mode() });
  if (d.list && a && a.type !== 'list' && a.type !== 'none') {
    // A chord of the window's among keys gone astray is one of them.
    if (hand.straying(Date.now())) a = { type: 'list', key: null };
    else hand.reset();
  }
  if (a && !a.pass) event.preventDefault();
  if (strayInMessage(input, a)) {
    event.preventDefault();
    if (a?.type === 'cancel') act(a);
    return;
  }
  // What had the typing changed, and the page has yet to follow.
  if (!a && input.type === 'keyDown' && messages.behind() && typedAhead(input)) return event.preventDefault();
  const edit = !a && !mac && editKey(input);
  if (edit) {
    event.preventDefault();
    return win.webContents[edit]();
  }
  if (a?.type === 'message') pressedInMessage(a, input);
  // The page never sees an Esc taken here, and may have a drag to end.
  if (a?.type === 'cancel' && !a.pass) toPage('esc');
  if (a?.type === 'list') listKey(a.key, input);
  else if (a && a.type !== 'none') act(a);
  logKey(input, a);
}

// The topics' list while it has the typing (lib/desk.mjs, list): its keys
// come here, so none reaches a terminal, and go to the page, which holds the
// marked row (app/topics.js). `listRows`: how many the page has to mark; with
// none left the list keeps the typing all the same, since a hand on its keys
// would otherwise go on in a terminal. What each press comes to is
// lib/list.mjs's. `listOpen`: the page has something open, which Esc closes.
//
// A key that acts there may end with the typing in a terminal, so the keys
// after it wait for the page to say what it came to (`listWaits`): for the
// list again, or typed where the typing then is.
const LIST_WAITS_MS = 1000;
const LIST_MOVES = new Set(['down', 'up', 'halfdown', 'halfup', 'first', 'last']);
const STRAY = 'your typing is in the topics · Esc goes back';
const hand = listTyping();
let listRows = 0;
let listOpen = false;
let listWaits = null;
let goTimer = null;
let strayTimer = null;
function listKey(key, input = null) {
  if (listWaits) return void listWaits.keys.push([key, input]);
  clearTimeout(goTimer);
  const does = hand.press({ key, code: input?.code, types: !!input && typedText(input) != null, held: !!input?.isAutoRepeat, empty: !listRows, open: listOpen }, Date.now());
  if (does === 'stray') return stray();
  if (does === 'wait') goTimer = setTimeout(() => hand.due() && toList('go'), G_MS);
  else if (does === 'leave' || does === 'out') act({ type: 'untype' }, 'list');
  else if (does != null) toList(does);
}
function toList(key) {
  // What was said gives the keys their line back.
  if (d.said) update({ ...d, said: null });
  toPage('list', { key });
  if (LIST_MOVES.has(key)) return;
  log('list-key', { key });
  // An Esc the page does not answer leaves the list. The keys after it were
  // meant for the list, so they go nowhere.
  const lost = key === 'close';
  listWaits = { keys: [], timer: setTimeout(() => listDone({ leave: lost, lost }), LIST_WAITS_MS) };
}
// Whether a press after the list was left is no key for the terminal.
function afterList(input) {
  const of = hand.again({ ...input, types: typedText(input) != null }, Date.now());
  if (of === 'word') say('what you typed right after g went nowhere');
  return !!of;
}
// A press with nothing on the page to take it yet: typed where the typing is.
// Whether it types anything.
function typedAhead(input) {
  const mode = messages.mode();
  const data = mode === 'edit' && chord(input) === 'Esc' ? '\x1b[27u' : typedText(input);
  if (data == null) return false;
  if (mode === 'edit') messages.type(data);
  else if (!mode && !d.list) typedInto(desk.focusedId(d), data);
  return true;
}
function pressedInMessage(a, input) {
  messageKey = { code: input.code, at: Date.now() };
  // Held, it types nothing in the editor it opened.
  if (a.what === 'edit') hand.movedBy(input.code, Date.now());
}
// A sentence typed with a finished message open is no use of its keys, and
// must not edit it, and a chord of the message's in the middle of it (Cmd +
// Backspace, to erase the line) must not discard or place it. Esc and the
// window's other chords are no part of one.
const reader = readTyping();
let readerTimer = null;
function strayInMessage(input, a) {
  if (input.type !== 'keyDown' || messages.mode() !== 'read' || (a && a.type !== 'message' && !a.pass)) return false;
  if (!chord(input)) return false;
  if (input.control || input.alt || input.meta) {
    if (a?.type !== 'message' || !reader.chord(Date.now())) return false;
  } else {
    const key = readKey(input, { unknown: messages.unknown() });
    if (!reader.stray({ key, code: input.code, types: typedText(input) != null, held: !!input.isAutoRepeat }, Date.now())) return false;
  }
  clearTimeout(readerTimer);
  readerTimer = setTimeout(() => messages.stray(null), STILL_MS);
  messages.stray('your typing is in the message · Esc closes it');
  return true;
}
// Said for as long as such keys keep coming.
function stray() {
  clearTimeout(strayTimer);
  strayTimer = setTimeout(() => d.stray && update({ ...d, stray: null }), STILL_MS);
  if (!d.stray) update({ ...d, stray: STRAY });
}
function listDone({ say: words, comment: text, refused, leave, lost }) {
  if (!listWaits) return;
  const { keys, timer } = listWaits;
  clearTimeout(timer);
  listWaits = null;
  if (typeof words === 'string') say(words);
  if (refused) hand.refused(Date.now());
  if (typeof text === 'string' && d.list) comment(text);
  // Nothing was open for that Esc to close.
  if (leave && d.list) act({ type: 'untype' }, 'list');
  if (d.list) hand.stayed();
  if (lost) return void (keys.length && say('what you typed right after Esc went nowhere'));
  for (const [key, input] of keys) {
    if (d.list) listKey(key, input);
    else if (input && !afterList(input)) {
      // In a message, its keys; each acts before the next is read.
      const a = messages.mode() ? action(input, { message: messages.mode() }) : null;
      if (strayInMessage(input, a)) continue;
      if (a?.type === 'message') (pressedInMessage(a, input), act(a));
      else typedAhead(input);
    }
  }
}
ipcMain.on('list', (_e, m) => {
  if (Number.isInteger(m?.rows)) listRows = m.rows;
  if (typeof m?.open === 'boolean') listOpen = m.open;
  if (m?.enter && !d.list && listRows) update(desk.apply(d, { type: 'list' }));
  if (m?.done) listDone(m);
});

// The comment key: a reference to the marked row into the prompt box of the
// session on the stage (server.mjs, comment), and the typing with it. What is
// typed until it is there waits, and goes in after it. Where it could not be
// put, that typing goes nowhere, nor what follows it: what took the prompt's
// place could act on it, and so could the list.
let commenting = null;
async function comment(text) {
  const id = d.stage;
  const refuse = (why) => {
    say(`no comment put in: ${why}`);
    hand.refused(Date.now());
  };
  const staged = lastCards.find((c) => c.id === id);
  const no = noComment(staged, names().card(staged)) ?? (server && watching ? null : 'the server is away');
  if (no) return refuse(no);
  act({ type: 'untype' }, 'list');
  commenting = { id, typed: typeahead() };
  commenting.typed.start();
  const r = await server.request({ op: 'comment', id, text }).catch((e) => ({ ok: false, error: e.message }));
  const typed = commenting.typed.end();
  commenting = null;
  const why = r.ok ? r.result.refused : /unknown op/.test(r.error) ? `the server is older than this window; ${CMD} + u, then u, brings it up to date` : r.error;
  if (!why) {
    for (const data of typed) deliver(id, data);
    return;
  }
  if (typed.length) dropped(id, typed.join(''), 'no comment put in');
  if (d.stage === id && d.typing == null && !messages.mode()) act({ type: 'list' }, 'list');
  refuse(`${why}${typed.length ? '. What you typed after it is lost' : ''}`);
  if (typed.length && d.list) stray();
}

// The terminals that cannot take typing (ended, gone with the holder, not
// yet shown), which Ctrl + Tab and Caps + h/t/n/s pass over.
const untypable = () => lastCards.filter((c) => c.state === 'gone' || c.state === 'exited' || !watched.has(c.id)).map((c) => c.id);

const stoppedAt = (id) => lastCards.find((c) => c.id === id)?.state === 'gone';

// Asks the server to start stopped terminals, those named or all. One whose
// session runs elsewhere is not, and that is said.
async function bringBack(ids) {
  try {
    const r = await server.request({ op: 'bring-back', ids, pinned: d.open });
    if (!r.ok) return say(`not brought back: ${r.error}`);
    if (r.elsewhere.length) say(r.elsewhere.map((x) => `${drawn(x.id)} is ${x.where}: end it there first`).join(' · '));
    await poll();
  } catch (e) {
    say(`not brought back: ${e.message}`);
  }
}

// Typing with a stopped terminal in focus goes nowhere, and says so.
function nowhere(c) {
  log('key-dropped', { id: c.id, chars: 1, reason: c.back === 'waiting' || c.back === 'coming' ? 'coming back' : 'stopped' });
  if (Date.now() - (d.saidAt ?? 0) < 3000) return;
  const name = names().card(c);
  const click = d.view === 'topics' ? 'click its name' : 'click here';
  say(c.back === 'waiting' || c.back === 'coming' ? `${name} is not back yet: typing goes nowhere` : `${name} is stopped: typing goes nowhere · ${click} to bring it back`);
}

const OF_A_TERMINAL = new Set(['second', 'swap', 'pin', 'mark', 'height', 'restart', 'close']);
const GOES = new Set(['focus', 'open', 'cycle', 'type', 'untype', 'list', 'new']);
// One of the window's keys, pressed (onInput), sent by Hammerspoon (capsKey,
// `via`) or done with the mouse in the card column.
function act(a, via) {
  if (a.type === 'message') {
    log('key', { action: 'message', what: a.what, via, stage: d.stage });
    return void messages.act(a.what, { key: !via });
  }
  // From an open message, a key that acts on the terminal typed in has none,
  // and one that goes somewhere leaves the message.
  if (messages.mode()) {
    if (OF_A_TERMINAL.has(a.type) || (a.type === 'arm' && a.what !== 'update') || (a.type === 'move' && a.id == null)) return say('that key is for a terminal, and the typing is in a message');
    if (GOES.has(a.type)) messages.leave();
  }
  // Opt + N types into that terminal where it is, and refuses one that
  // cannot take typing (typeInto). The topics view types into what it shows
  // and stages the rest (lib/desk.mjs, goTo).
  const opened = a.type === 'open' ? desk.idAt(d, a.place) : null;
  if (opened != null && opened !== d.typing && (d.view !== 'topics' || opened === d.stage || desk.isOpen(d, opened))) {
    log('key', { action: 'open', place: a.place, via, stage: d.stage });
    return typeInto(a.place);
  }
  // Cmd + r on a stopped terminal brings every stopped one back: there is
  // nothing to lose by it, so it takes no second press. Going to one has
  // begun with that one: there it brings back the rest.
  if (a.type === 'arm' && a.what === 'restart') {
    const c = lastCards.find((x) => x.id === desk.focusedId(d));
    const coming = c?.back === 'coming' || c?.back === 'waiting';
    if (coming || c?.state === 'gone') {
      log('key', { action: 'bring-back', via, stage: d.stage });
      if (coming && !lastCards.some((x) => x.back === 'stopped' || x.back === 'failed')) return say(`${names().card(c)} is on its way back`);
      return void bringBack();
    }
  }
  const again = d.armedAgain;
  // While a restart waits, r and Cmd + r again answer what it has shown.
  if (d.armed === 'restart' && (a.type === 'restart' || (a.type === 'arm' && a.what === 'restart'))) {
    const key = a.type === 'arm' ? 'chord' : 'letter';
    const step = restartStep({ key, arm: restartArm, id: desk.focusedId(d), now: Date.now() });
    if (step === 'wait' || step === 'blocked') {
      log('key', { action: 'restart', what: step, key, via });
      if (step === 'blocked') hold(armText({ name: restartArm.name, losses: restartArm.losses, blocked: true }));
      return;
    }
    a = step === 'restart' ? { type: 'restart' } : { type: 'arm', what: 'restart' };
  }
  const next = desk.apply(d, a.type === 'cycle' || a.type === 'second' ? { ...a, skip: untypable(), last: lastTyped } : a);
  // When it was said, so the page shows each saying for a moment.
  update(next.said ? { ...next, saidAt: Date.now() } : next);
  log('key', { action: a.type, what: a.what, place: a.place, dir: a.dir, via, stage: d.stage, open: a.type === 'open' || a.type === 'pin' ? d.open.length : undefined, marked: a.type === 'mark' ? d.rung.includes(desk.focusedId(d)) : undefined });
  if (a.type === 'arm') armed(a.what).catch((e) => logError('arm-error', e));
  if (a.type === 'restart') restartFocused();
  if (a.type === 'update') runUpdate();
  if (a.type === 'holder') holderConfirmed(again);
  if (a.type === 'new') newTerminal();
  if (a.type === 'close') closeFocused();
  // A stopped terminal asked for by its place comes back, as it does for a
  // click on it. Opt + N on the card typed into only pins it.
  const asked = a.type === 'focus' || (a.type === 'open' && opened === d.stage) ? desk.idAt(d, a.place) : null;
  if (stoppedAt(asked)) bringBack([asked]);
}

// The terminals with the notes review open in their editor, whose card
// takes the column while shown (lib/desk.mjs, taking), and the review
// key's "nothing waiting", said over the editor's card. Counted as bells
// are, so a word is said once, and not for one from before the window.
let nothingCounts = null;
function reviewing(cards) {
  const ids = cards.filter((c) => c.review).map((c) => c.id);
  if (JSON.stringify(ids) !== JSON.stringify(d.reviewing ?? [])) {
    log('review', { open: ids });
    update({ ...d, reviewing: ids });
  }
  const said = desk.bellsRung(nothingCounts, cards.map((c) => ({ id: c.id, bells: c.nothingWaiting })));
  nothingCounts = said.counts;
  if (said.ids.length) update({ ...d, pinNote: { id: said.ids[0], what: 'no-suggestions' } });
}

// The terminals with no screen to make room for (lib/desk.mjs, crowded).
function stopped(cards) {
  const ids = desk.stoppedIn(cards);
  if (JSON.stringify(ids) !== JSON.stringify(d.stopped ?? [])) update({ ...d, stopped: ids });
}

// Caps + p, from any app (hammerspoon/init.lua, DeskKeys.review): the
// window comes forward, the typing goes to the notes' editor, and that
// editor opens its review of staged suggestions, whose card then takes the
// column. The editor says whether anything waits (lib/editor.mjs,
// reviewVar): with nothing, the card says so and the notes stay open.
function reviewKey() {
  front('review');
  const id = notesEditor(lastCards);
  log('review-key', { to: id });
  if (id == null) return say('no editor has the notes open');
  if (id === d.stage) {
    if (d.typing) update(desk.apply(d, { type: 'untype' }));
  } else if (id !== d.typing) typeInto(desk.placeOfId(d, id));
  if (id !== d.typing && id !== d.stage) return;
  send(id, REVIEW_KEYS);
}

// Caps chords, from Hammerspoon's Caps layer (hammerspoon/init.lua,
// DeskKeys). Caps is F18 held by Hammerspoon's event tap and never reaches
// the page, so a chord with it comes as a request on window.sock in the
// state dir: one line of JSON in, one out, then the connection closes. A
// unix socket rather than a key Hammerspoon types at the window, since a
// window that does not answer (not started, older code, busy) must leave
// Caps + h/t/n/s moving the window focus, and a typed key that nobody took
// would reach the terminal instead.
//
//   { key: 'go', dir }   Caps + h/t/n/s: the typing that way (lib/spatial.mjs),
//                        in the topics' list the mark up and down;
//                        { edge: true } where nothing lies that way, and
//                        Hammerspoon moves the window focus instead
//   { key: 'open' }      Caps + Return: pin or unpin the card typed into
//                        (lib/desk.mjs, keepOpen)
//   { key: 'split', dir }   Caps + Shift + h/s: the line between the stage
//                        and the column beside it a step west or east
//                        (lib/layout.mjs), in both views
//   { key: 'height', dir }  Caps + Shift + t/n: the card typed into a step
//                        less or more height (lib/desk.mjs, height)
//   { key: 'bell' }      Caps + b: the 🔔 on the terminal typed in put on by hand,
//                        or taken off (lib/desk.mjs, toggleMark)
//   { key: 'review' }    Caps + p, sent with the desk in front or not: the
//                        notes' review in their card (reviewKey)
//
// A request naming another process (`pid`, the focused app's) is answered as
// an edge, so a scratch desk focused while this one listens gets the window
// focus move.
const keysSock = path.join(dir, 'window.sock');
let keysListening = false;
async function listenKeys() {
  if (keysListening) return;
  keysListening = true;
  try {
    await listen(keysSock, (sock) => {
      sock.on('error', () => {});
      lines(sock, (m) => {
        let r;
        try {
          r = capsKey(m);
        } catch (e) {
          logError('caps-key-error', e);
          r = { ok: false, error: e.message };
        }
        sendLine(sock, r);
        sock.end();
      });
    });
  } catch (e) {
    keysListening = false;
    logError('keys-listen-failed', e);
  }
}

function capsKey(m) {
  if (m?.pid != null && m.pid !== process.pid) return { ok: true, edge: true, why: 'another window' };
  // A chord ends typing gone astray in the topics' list, and is no key of its.
  hand.reset();
  reader.reset();
  if (d.stray) update({ ...d, stray: null });
  if (m?.key === 'review') {
    reviewKey();
    return { ok: true, done: true };
  }
  if (m?.key === 'go' && DIRS.includes(m.dir)) {
    // An open message lies east of the stage, where the topics are, or on a big
    // screen between the two.
    const inside = !!messages.mode();
    const toList = inside && m.dir === 'east' && listRows > 0 && desk.listable(d) && !overTopics();
    if (inside && m.dir !== 'west' && !toList) return { ok: true, edge: true };
    const enters = messages.open() && (d.list ? m.dir === 'west' : m.dir === 'east' && d.typing == null);
    if (inside || enters) {
      log('caps-go', { dir: m.dir, from: inside ? 'message' : d.list ? 'list' : 'stage', to: toList ? 'list' : inside ? 'stage' : 'message' });
      if (toList) act({ type: 'list' }, 'caps');
      else if (inside) messages.leave();
      else messages.enter();
      return { ok: true, done: true };
    }
    const target = goTarget(d, m.dir, { skip: untypable(), level, last: lastTyped, shown: columnShown(), list: listRows > 0 });
    log('caps-go', { dir: m.dir, from: d.list ? 'list' : (d.typing ?? 'stage'), to: target == null ? null : target === LIST ? 'list' : target === d.stage ? 'stage' : target });
    if (target == null) return { ok: true, edge: true };
    if (target === LIST && d.list) listKey(m.dir === 'south' ? 'down' : 'up');
    else if (target === LIST) act({ type: 'list' }, 'caps');
    else act(target === d.stage ? { type: 'untype' } : { type: 'type', place: desk.placeOfId(d, target) }, 'caps');
    return { ok: true, done: true };
  }
  if (m?.key === 'split' && (m.dir === 'west' || m.dir === 'east')) {
    const dir = m.dir === 'east' ? 1 : -1;
    act({ type: 'split', dir, to: splitStep(shared(), d.split ?? 0, dir) }, 'caps');
    return { ok: true, done: true };
  }
  if (m?.key === 'height' && (m.dir === 'north' || m.dir === 'south')) {
    act({ type: 'height', dir: m.dir === 'south' ? 1 : -1 }, 'caps');
    return { ok: true, done: true };
  }
  const plain = { open: { type: 'pin' }, bell: { type: 'mark' } }[m?.key];
  if (plain) {
    act(plain, 'caps');
    return { ok: true, done: true };
  }
  return { ok: false, error: `unknown key ${JSON.stringify(m?.key)}` };
}

// What the page shares out between the stage and the column beside it
// (lib/layout.mjs), and whether there is such a column.
let cellWidth;
function shared() {
  const { width, height } = win.getContentBounds();
  return { width, height, cell: cellWidth };
}
const columnShown = () => !win || win.isDestroyed() || layout(shared()).cards > 0;

// Cmd + t: a new terminal, a shell in the typed-in terminal's folder, in
// the first empty place, opened as a card typed into once the next poll
// gives it its place (lib/desk.mjs, arrived); the stage keeps what it
// shows. What is typed meanwhile goes to it, in order, once it exists
// (lib/stage.mjs, typeahead).
let typeNext = null;
const ahead = typeahead();
async function newTerminal() {
  ahead.start();
  let id = null;
  try {
    const r = await server.request({ op: 'shell', from: desk.focusedId(d), ...(grid ?? {}) });
    if (!r.ok) return say(`new terminal failed: ${r.error}`);
    id = typeNext = r.session.id;
    await poll();
  } catch (e) {
    say(`new terminal failed: ${e.message}`);
  } finally {
    const held = ahead.end();
    if (held.length && id) {
      log('typeahead', { id, chunks: held.length, chars: held.join('').length });
      // Sent without waiting between, so typing after this lands behind it.
      for (const data of held) send(id, data);
    } else if (held.length) dropped(d.stage, held.join(''), 'new terminal failed');
  }
}

// Cmd + w, Cmd + w: the terminal typed in closes, ending what runs there.
// A card's gives the typing back to the stage; the staged one's stage goes
// to place 1's terminal, else the lowest place left (lib/desk.mjs, closed).
async function closeFocused() {
  const id = desk.focusedId(d);
  if (id == null) return;
  const name = drawn(id);
  say(`closing ${name}…`);
  try {
    const r = await server.request({ op: 'kill', id }, 15000);
    if (!r.ok) return say(`close failed: ${r.error}`);
    update({ ...desk.closed(d, id, untypable()), said: `closed ${name}`, saidAt: Date.now() });
    await poll();
  } catch (e) {
    say(`close failed: ${e.message}`);
  }
}

// Something the stage's head says until the next action (`armedText`), or
// for a moment (`said`).
const say = (text) => update({ ...d, said: text, saidAt: Date.now() });
const hold = (text) => update({ ...d, armedText: text });

// How much of a draft a question quotes.
const DRAFT_START = 60;
// The first press of a restart or update: what the second would do. An
// armed update offers the holder on its own letter, whose confirmation
// repeats what it costs.
async function armed(what) {
  if (what === 'close') {
    const c = lastCards.find((x) => x.id === desk.focusedId(d));
    if (!c) return hold('nothing to close');
    const draft = (c.draft || c.unsent || c.unrestored || '').replace(/\s+/g, ' ').trim();
    const start = draft.length > DRAFT_START ? `${draft.slice(0, DRAFT_START).trimEnd()}…` : draft;
    return hold(`${CMD} + ${CLOSE_KEY} again to close ${names().card(c)}${start && ` and lose its unsent draft "${start}"`} · any other key cancels`);
  }
  if (what === 'restart') {
    const c = lastCards.find((x) => x.id === desk.focusedId(d));
    if (!c || (c.kind !== 'claude' && c.kind !== 'editor')) {
      restartArm = null;
      return hold('Only a Claude Code session or an editor restarts');
    }
    return armRestart();
  }
  if (what === 'holder') {
    const s = counts();
    const same = codePlan && !codePlan.holder ? 'The holder is unchanged. ' : '';
    // The key leads, so a narrow head never cuts it off.
    return hold(`${same}${HOLDER_KEY} restarts the holder: ${updates.holderCost(s)}`);
  }
  hold('Update: checking what changed…');
  await checkCode();
  if (d.armed !== 'update') return;
  const n = pendingNotice();
  const parts = n?.applies.length ? `${n.applies.join(' · ')}: ${armKey('update')} applies` : `nothing to apply on ${armKey('update')}`;
  hold(`Update: ${parts}${n?.holder ? ` · ${HOLDER_KEY}: the holder too, which restarts every session` : ''} · Esc cancels`);
}

// The holder's confirmation: refused while a session is mid-turn or asking,
// unless confirmed once more.
function holderConfirmed(again) {
  const s = counts();
  if (s.busy && !again) {
    log('holder-refused', { busy: s.busy });
    const one = s.busy === 1;
    return update({
      ...d,
      armed: 'holder',
      armedAgain: true,
      armedText: `Refused, ${s.busyNames.join(', ')} ${one ? 'is' : 'are'} mid-turn or asking: ${HOLDER_KEY} again restarts the holder anyway, losing ${one ? 'it' : 'those'} · Esc cancels`,
    });
  }
  runUpdate({ holder: true });
}

// A restart waiting for its key (lib/restart.mjs, restartStep): { id, name,
// losses, ready, refused, shownAt }, `losses` what it was said to lose.
let restartArm = null;
let pressedAt = 0;

// A restart's first press: asks the server what a restart would lose, which
// takes a second or so, and says it. No key restarts until then.
async function armRestart() {
  const id = desk.focusedId(d);
  const name = drawn(id);
  const mine = (restartArm = { id, name, losses: [], ready: false, refused: false });
  hold(`Restart ${name}? Checking what it would lose…`);
  let x;
  try {
    const r = await server.request({ op: 'restart-check', id }, 2 * LIMITS.checkMs + 10000);
    x = r.ok ? r.result : { refused: r.error };
  } catch (e) {
    x = { refused: e.message };
  }
  // Cancelled, or pressed again, meanwhile.
  if (restartArm !== mine || d.armed !== 'restart') return;
  showRestart(mine, x);
}

function showRestart(mine, x) {
  Object.assign(mine, { refused: !!x.refused, ready: !x.refused, losses: x.losses ?? [], shownAt: Date.now() });
  restartArm = mine;
  update({ ...d, armed: 'restart', armedText: armText({ name: mine.name, ...x }) });
}

// Restarts over what was said. Something new to lose since then is said, and
// the restart waits for Cmd + r once more; where the owner has pressed
// anything meanwhile it is only said, since their next key may be meant for
// the terminal.
async function restartFocused() {
  const mine = restartArm;
  const { id, name, losses } = mine;
  restartArm = null;
  // Said until it is back.
  const restarting = { id, name };
  update({ ...d, restarting, said: null });
  const t0 = Date.now();
  try {
    const r = await server.request({ op: 'restart', id, agreed: keysOf(losses) }, RESTART_MAX_MS + 10000);
    const x = r.ok ? r.result : { outcome: 'failed', why: r.error };
    if (x.fresh?.length && pressedAt <= t0 && !d.armed && desk.focusedId(d) === id) return showRestart(mine, x);
    if (x.fresh?.length) return say(`${name} not restarted: it would also lose ${lossText(x.fresh)}`);
    const secs = ` in ${((Date.now() - t0) / 1000).toFixed(1)} s`;
    const draft = x.textBack ? `, unsent text put back${x.lost?.length ? ` but for ${x.lost.join(', ')}` : ''}` : x.textBack === false ? ', its unsent text kept on its card' : '';
    say(x.outcome === 'restarted' ? `${name} restarted${secs}${draft}` : `restart ${x.outcome}: ${x.why}`);
  } catch (e) {
    say(`restart failed: ${e.message}`);
  } finally {
    if (d.restarting === restarting) update({ ...d, restarting: null });
  }
}

// `cli.mjs update` under node, as a terminal would run it, detached, so it
// goes on when the window closes part way; its lines show on the update
// line while it runs, and what it did once it ends (update-done.json).
let nodePath = null;
function runUpdate({ holder = false } = {}) {
  try {
    nodePath ??= nodeBinary();
  } catch (e) {
    return say(e.message);
  }
  const p = spawn(nodePath, [path.join(updates.ROOT, 'cli.mjs'), 'update', '--dir', dir, ...(holder ? ['--holder'] : [])], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const progress = (l) => {
    updating = l;
    updateLine();
  };
  progress(holder ? 'restarting the holder…' : 'updating…');
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (chunk) => {
    for (const l of chunk.split('\n').filter(Boolean)) progress(l);
  });
  p.stderr.on('data', (chunk) => log('update-stderr', { line: String(chunk).trim().split('\n').pop() }));
  p.on('close', () => {
    updating = null;
    checkCode().catch((e) => logError('code-check-error', e));
  });
}

// An ask from the server (lib/update.mjs, cli.mjs): take in new code, show
// a session, come forward, or close.
function onAsk(a) {
  log('window-ask', { kind: a.kind, id: a.id });
  if (a.kind === 'show') {
    update(desk.stageId(d, a.id));
    front('show');
  } else if (a.kind === 'front') front('asked');
  else if (a.kind === 'quit') app.quit();
  else if (a.kind === 'update') takeUpdate();
}

// The window's own part of an update: started again when its main code
// changed, keeping focus if it had it; its page reloaded when only that did.
function takeUpdate() {
  const now = { window: updates.code(updates.ROOT, 'window'), page: updates.code(updates.ROOT, 'page') };
  const w = updates.changed(ownCode.window, now.window);
  const p = updates.changed(ownCode.page, now.page);
  if (w?.length) {
    log('window-relaunch', { files: w });
    // A screenshot run's presses were made once, by the run that started.
    const once = ['--stage', '--press', '--typing'];
    const args = process.argv.slice(1).filter((x, i, all) => x !== '--focus' && !once.includes(x) && !once.includes(all[i - 1]));
    // The card typed into is the window's alone, never saved: it goes along.
    app.relaunch({ args: [...args, ...(win?.isFocused() ? ['--focus'] : []), ...(d.typing ? ['--typing', d.typing] : [])] });
    app.exit(0);
  } else if (p?.length) {
    log('window-reload', { files: p });
    ownCode = now;
    pageCompat = null;
    reloadedAt = Date.now();
    win.webContents.reloadIgnoringCache();
  }
}
let reloadedAt = null;

// The stage's focus reports, for the session that just left it too: an
// editor saves on losing focus and checks the file on gaining it.
const FOCUS = /^\x1b\[[IO]$/;

// Typing that does not reach a session is logged with why and how many
// characters, never what they were. A mouse report (a move or a press over
// a terminal that asked for the mouse) is marked as one: a pointer moving
// over a terminal sends one every frame, and losing those loses no typing.
const dropped = (id, data, reason) => log('key-dropped', { id, chars: data.length, reason, ...(isMouseReport(data) ? { mouse: true } : {}) });

const send = (id, data) =>
  server
    .request({ op: 'keys', id, data })
    .then((r) => {
      if (!r.ok) return dropped(id, data, r.error);
      // Held while it comes back or restarts: dropped there, and counted.
      if (!r.held || FOCUS.test(data) || isMouseReport(data)) return;
      const name = drawn(id);
      const text = r.comingBack ? `${name} is not back yet: typing goes nowhere` : `${name} is restarting: typing is lost`;
      if (d.said !== text || Date.now() - d.saidAt >= 2000) say(text);
    })
    .catch((e) => dropped(id, data, e.message));

function tellLost(lost, reason) {
  if (!lost.length) return;
  for (const x of lost) log('key-dropped', { id: x.id, chars: x.chars, reason: x.cut ? 'held past its bound' : reason });
  const n = lost.reduce((a, x) => a + x.chars, 0);
  const where = [...new Set(lost.map((x) => drawn(x.id)))].join(', ');
  say(`typing lost while the server was away: ${n} character${n === 1 ? '' : 's'} to ${where}`);
}

// Sends what was held to the terminals that can take it now; the rest is
// lost, with a word, since a terminal not watched once the poll has watched
// them all is gone or ended.
function sendWaiting() {
  if (!server || !watching || !waiting.size()) {
    if (server && watching) tellLost(waiting.take(() => false).lost, 'held too long');
    return;
  }
  const running = (id) => watched.has(id) && !['exited', 'gone'].includes(lastCards.find((c) => c.id === id)?.state);
  const { send: go, lost } = waiting.take(running, { final: true });
  if (go.length) log('keys-held', { ids: [...new Set(go.map((x) => x.id))], chunks: go.length, chars: go.reduce((a, x) => a + x.data.length, 0), ms: Math.max(...go.map((x) => x.ms)) });
  for (const x of go) deliver(x.id, x.data);
  tellLost(lost, 'not running once the server was back');
}

const justLeft = (id) => Date.now() - (leftAt.get(id) ?? 0) < LEFT_MS;

function deliver(id, data) {
  if (typed?.id === id) (typed.keys++, (typed.chars += data.length));
  send(id, data);
  // A line sent there (Return, not a paste that holds one) takes off a
  // 🔔 put on by hand (lib/desk.mjs, submitted).
  if (d.bellHand?.[id] && data.includes('\r') && !data.startsWith('\x1b[200~')) update(desk.submitted(d, id));
  // A message sent from a card at rest opens it, and it stays open.
  const c = lastCards.find((x) => x.id === id);
  if (id === d.typing && data === '\r' && c?.kind === 'claude' && c.state === 'idle' && !d.open.includes(id)) {
    log('card-sent', { id });
    update(desk.sent(d, id));
  }
}

ipcMain.on('input', (_e, { id, data }) => {
  // Typed once the list had been left, while the page still had the stage it
  // was left from: for where the typing is now.
  if (leftList && id === leftList.stage && Date.now() - leftList.at < LEFT_MS && !FOCUS.test(data) && !isMouseReport(data)) id = leftList.to;
  typedInto(id, data);
});
function typedInto(id, data) {
  // Only the staged session and the one whose card is typed into take
  // typing; the other terminals only replay.
  if (isReport(data)) return;
  if (isEditor(id)) return messages.input(id, data);
  const focus = FOCUS.test(data);
  const mouse = isMouseReport(data);
  // On its way through the page as a comment was refused, whose words it is of.
  if (!focus && !mouse && d.list && hand.straying(Date.now())) {
    hand.refused(Date.now());
    stray();
    return dropped(id, data, 'no comment put in');
  }
  if (!focus && !mouse && (ahead.hold(data) || (commenting?.id === id && commenting.typed.hold(data)))) return;
  const target = id === d.stage || id === d.typing;
  if (!target && !focus && !(justLeft(id) && !mouse)) {
    if (!mouse) say(`typing to ${drawn(id)} went nowhere: it is no longer typed into`);
    return dropped(id, data, 'not on the stage or typed into');
  }
  // A focus change or a pointer's report is of the moment: never held.
  if (!server || !watching || waiting.has(id)) {
    if (focus || mouse) return dropped(id, data, server ? 'session not shown' : 'no server');
    tellLost(waiting.push(id, data), 'held too long');
    return sendWaiting();
  }
  if (!watched.has(id)) return dropped(id, data, 'session not shown');
  // A terminal whose process ended takes nothing: said in the stage's head,
  // so typing never vanishes without a word.
  const c = lastCards.find((x) => x.id === id);
  if (!focus && (c?.state === 'exited' || c?.state === 'gone')) {
    dropped(id, data, c.state);
    if (Date.now() - (d.saidAt ?? 0) > 3000) say(`${drawn(id)} has ended: typing goes nowhere · ${c.state === 'gone' ? 'click it to bring it back' : `${CMD} + ${CLOSE_KEY}, ${CMD} + ${CLOSE_KEY} closes it`}`);
    return;
  }
  if (!target) log('keys-late', { id, chars: data.length });
  if (focus) return send(id, data);
  deliver(id, data);
}

// The card level with the stage's middle as the page lays the column out,
// which Caps + s from the stage types into when no card was typed into
// before (lib/spatial.mjs).
let level = null;
ipcMain.on('level', (_e, id) => {
  level = typeof id === 'string' ? id : null;
});

// The wheel over a card drawn as its terminal (app/renderer.js, wheel): to
// any terminal running, staged, typed into or not, but only wheel reports
// and up and down arrows (lib/input.mjs, isWheelData), so a card scrolled
// takes nothing typed.
ipcMain.on('wheel-input', (_e, { id, data } = {}) => {
  if (!isWheelData(data)) return dropped(id, String(data ?? ''), 'not wheel input');
  if (isEditor(id)) return messages.input(id, data);
  if (!server) return dropped(id, data, 'no server');
  if (!watched.has(id)) return dropped(id, data, 'session not shown');
  const c = lastCards.find((x) => x.id === id);
  if (c?.state === 'exited' || c?.state === 'gone') return dropped(id, data, c.state);
  send(id, data);
});

// What the page declares it runs (lib/compat.mjs), once it has loaded.
ipcMain.on('page-hello', (_e, m) => {
  pageCompat = Number.isInteger(m?.compat) ? m.compat : null;
  log('page-hello', { compat: pageCompat, server: serverCompat });
  checkCode().catch((e) => logError('code-check-error', e));
});

// The stage's size, which a session takes as it comes there (lib/stage.mjs,
// ptySizes).
ipcMain.on('size', (_e, { box, cell, view }) => {
  grid = fit(box, cell);
  cellWidth = cell.width;
  gridView = view ?? d.view;
  applySoon('stage');
});

// The cards that show their terminal's screen, each as { cols, rows } that
// fit it, measured by the page once its layout settles (it waits out a
// window being dragged to a new size), applied at once: a card that comes
// to show its screen shows nothing new until its pty has taken its size.
ipcMain.on('card-sizes', (_e, m) => {
  const ok = (x) => x && Number.isInteger(x.cols) && Number.isInteger(x.rows) && x.cols > 0 && x.rows > 0;
  cardGrids = Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {}).filter(([, x]) => ok(x)).map(([id, x]) => [id, { cols: x.cols, rows: x.rows }]));
  applySizes('cards');
});

// The column's height and what a card needs of it (lib/desk.mjs, crowded),
// when either changes: the window's size, the text's.
ipcMain.on('room', (_e, m) => {
  const room = Object.fromEntries(['height', 'open', 'closed', 'gap'].map((k) => [k, Number(m?.[k])]));
  if (Object.values(room).every((n) => Number.isFinite(n) && n >= 0)) update({ ...d, room });
});

ipcMain.on('click', (_e, { place, kind, at }) => {
  // A card's click: Ctrl + its place, which brings a stopped one back, or
  // into the terminal an open card shows.
  if (kind === 'stage') act({ type: 'focus', place }, 'click');
  if (kind === 'type') typeInto(place);
  // A card dragged by its head to that place (`at`: its terminal).
  if (kind === 'move') act({ type: 'move', place, id: at }, 'drag');
  if (kind === 'untype') messages.leave(), update(desk.apply(d, { type: 'untype' }));
  // The line over the stopped terminals, for all, or the stage, for its own.
  if (kind === 'bring-back') bringBack(at ? [at] : undefined);
  if (kind === 'nowhere') {
    const c = lastCards.find((x) => x.id === desk.focusedId(d));
    if (c?.state === 'gone') nowhere(c);
  }
  // A card's pin: open or close it, or pin the card typed into.
  if (kind === 'fold') {
    update(desk.apply(d, { type: 'fold', place }));
    log('fold', { place, open: desk.isOpen(d, desk.idAt(d, place)) });
  }
  // The restore account stays until clicked away.
  if (kind === 'account') {
    d = { ...d, accountSeen: at };
    save();
    toPage('account', null);
  }
  // So does what the last update did.
  if (kind === 'update' && at) {
    d = { ...d, updateSeen: at };
    save();
    updateLine();
  }
});

// Typing into the card of `place` where it is: its session takes the typing,
// and one without a pty to type into says so instead.
function typeInto(place) {
  const id = desk.idAt(d, place);
  const c = lastCards.find((x) => x.id === id);
  // A stopped one comes back on the click or key that would type into it.
  if (c?.state === 'gone') return bringBack([id]);
  if (id != null && id !== d.typing && id !== d.stage && (!c || !watched.has(id))) {
    log('card-typing-refused', { id, state: c?.state ?? null });
    return say(`${drawn(id)} is not running`);
  }
  update(desk.apply(d, { type: 'type', place }));
}

// A link Cmd + clicked in a terminal, opened in the default browser or mail
// app when it is http, https or mailto (lib/input.mjs, openable). Logged by
// scheme and host, never the rest of it. A screenshot run only logs it.
function openLink(uri, kind) {
  const to = typeof uri === 'string' ? openable(uri) : null;
  if (!to) {
    let scheme = null;
    try {
      scheme = new URL(uri).protocol.slice(0, -1);
    } catch {}
    return log('link-open', { kind, refused: 'not http, https or mailto', scheme });
  }
  log('link-open', { kind, ...to, shot: !!shot });
  if (!shot) shell.openExternal(uri).catch((e) => logError('link-open-failed', e));
}
ipcMain.on('open-link', (_e, { uri, kind } = {}) => openLink(uri, kind));

// A drop from the page (app/renderer.js): what Ghostty would type, already
// encoded for the session dropped on, typed into it. On a card neither
// staged nor typed into, its card says so and the typing stays where it
// was: a drop from another app leaves the window unfocused, so what was
// dropped waits in the card until a click stages it or types into it. Logged
// by how many files, or characters of text, and where, never what.
ipcMain.on('drop', (_e, m) => {
  usedAt = Date.now();
  const { place = null, id = null, data = '', files = 0, unread = 0, chars = 0, off = false } = m ?? {};
  const where = place == null ? d.stage : desk.idAt(d, place);
  const target = where != null && where === d.stage ? 'stage' : where != null && where === d.typing ? 'typing' : 'card';
  const fields = { place, id: where, target, files, unread, chars };
  const refuse = (why, text) => (log('drop', { ...fields, refused: why }), say(text));
  if (off) return refuse('no terminal there', 'drop on the stage or on a session\'s name');
  if (where == null) return refuse('nothing there', place == null ? 'nothing on the stage to drop into' : `place ${place} is empty`);
  if (where !== id) return refuse('desk changed', 'the desk changed under the drop; drop again');
  const c = lastCards.find((x) => x.id === where);
  if (!c || c.state === 'gone' || !watched.has(where)) return refuse('not running', `${drawn(where)} is not running`);
  if (c.kind === 'cloud') return refuse('read only', `${drawn(where)} is read only: write to it on claude.ai`);
  if (typeof data !== 'string' || !data) return refuse(unread ? 'no path' : 'nothing', unread ? `${unread > 1 ? 'those have' : 'that has'} no file path to type` : 'nothing to drop');
  log('drop', fields);
  send(where, data);
  if (target === 'card') update(desk.dropped(d, where, { files, text: !files }));
});

ipcMain.on('note', (_e, { event, fields }) => {
  // 'picture-odd' has 'card-shown''s fields. Said here rather than in
  // lib/log.mjs, which is the holder's code too: a change to it asks for a
  // restart of every session.
  const kept = pageNote(event === 'picture-odd' ? 'card-shown' : event, fields);
  if (kept) log(event, kept);
});

// The device's 12- or 24-hour clock (lib/clock.mjs), which every time the
// window shows follows: the Mac's, or GNOME's.
function deviceClock() {
  if (!mac) {
    try {
      const format = execFileSync('gsettings', ['get', 'org.gnome.desktop.interface', 'clock-format'], { encoding: 'utf8', timeout: 2000 });
      return hourCycle({ force24: format.includes('24h'), force12: format.includes('12h') });
    } catch {}
  }
  const pref = (k) => {
    try {
      return systemPreferences.getUserDefault(k, 'boolean') === true;
    } catch {
      return false;
    }
  };
  return hourCycle({ force24: pref('AppleICUForce24HourTime'), force12: pref('AppleICUForce12HourTime'), language: app.getPreferredSystemLanguages()[0], region: app.getLocaleCountryCode() });
}

// The device's clock as last read.
let clock;
// The stage's look, read from the Ghostty config each time the page loads
// (lib/ghostty.mjs), with where it came from in the log, and the device's
// clock beside it.
let fontSize;
const ownFontSize = () => Number(readJson(path.join(dir, 'settings.json'))?.fontSize) || undefined;
function sendLook() {
  fontSize = ownFontSize();
  let r;
  try {
    r = ghostty.read({ dark: nativeTheme.shouldUseDarkColors, fontSize });
  } catch (e) {
    logError('look-failed', e);
    r = { look: ghostty.look({}, null, { fontSize }), files: [], missing: [], theme: null, themeFile: null };
  }
  clock = deviceClock();
  log('look', { files: r.files, missing: r.missing.length ? r.missing : undefined, theme: r.theme, themeFound: !!r.themeFile, font: r.look.fontFamily[0], size: r.look.fontSize, ligatures: r.look.ligatures, copyOnSelect: r.look.copyOnSelect, bell: r.look.bell, clock });
  bell = r.look.bell;
  marks();
  toPage('look', { ...r.look, hourCycle: clock });
}

// Copy-on-select, when the Ghostty config asks for it: the page sends the
// selection, which goes to the system clipboard, logged by its length. A
// screenshot run only logs it, but while its --clipboard check runs, which
// puts the clipboard back after.
let clipboardChecking = false;
ipcMain.on('copy', (_e, text) => {
  if (typeof text !== 'string' || !text) return;
  log('copy', { chars: text.length, shot: !!shot });
  if (!shot || clipboardChecking) clipboard.writeText(text);
});

// When the window was last used: a key, a click, a scroll (a drop sets it
// too). New code applies on its own only when this is minutes old and the
// window is not focused (lib/update.mjs, auto); the server is told with
// every poll. Moving the pointer over the window is no use.
let usedAt = null;
const USED = new Set(['rawKeyDown', 'keyDown', 'char', 'mouseDown', 'mouseWheel', 'gestureScrollBegin', 'gestureScrollUpdate']);

let placed = null;
function createWindow() {
  const [w, h] = (opt.size || '1512x982').split('x').map(Number);
  placed = opt.size && !opt.placement ? null : placement();
  win = new BrowserWindow({
    ...(placed ? placed.bounds : { width: w, height: h, useContentSize: true }),
    show: false,
    backgroundColor: '#15181d',
    title: me.title,
    // The click that brings the window forward from another app also does
    // what it does in the window (the card or the stage clicked),
    // rather than only bringing it forward, which macOS does by default.
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // A screenshot renders off screen and is never shown, so it appears
      // nowhere on the desktop.
      offscreen: shot ? (opt.scale ? { deviceScaleFactor: Number(opt.scale) } : true) : false,
    },
  });
  // macOS fits a new window to the screen it is made on, the primary one,
  // whatever bounds it was given: a window saved on a larger screen came
  // back at the primary screen's size. Set again once it exists, it is fitted
  // to its own screen.
  if (placed) win.setBounds(placed.bounds);
  // No remote content: nothing navigates away, nothing opens a window.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('before-input-event', onInput);
  win.webContents.on('input-event', (_e, i) => USED.has(i.type) && (usedAt = Date.now()));
  win.on('move', windowMoved);
  win.on('resize', windowMoved);
  // The title is the window's (marks), not the page's.
  win.on('page-title-updated', (e) => e.preventDefault());
  // A card open in the window is seen once it is focused: its mark goes
  // (lib/desk.mjs, unmark).
  win.on('focus', () => {
    stageUnseen = false;
    update(d);
  });
  let loads = 0;
  win.webContents.on('did-finish-load', () => {
    sendLook();
    tilesSeen = null;
    toPage('legend', { strip: STRIP_KEY, move: MOVE_KEY, arm: ARM_KEYS, holder: HOLDER_KEY, newKey: NEW_KEY, closeKey: CLOSE_KEY, messageKey: MESSAGE_KEY, stageKey: STAGE_KEY.label, secondKey: SECOND_KEY.label, pinKey: PIN_KEY.label, markKey: MARK_KEY.label, reviewKey: REVIEW_KEY.label, capsGo: 'Caps + h/t/n/s', capsSize: 'Caps + Shift + h/t/n/s' });
    listRows = 0;
    toPage('desk', d);
    topicsFile.loaded();
    shownLine = null;
    prefixSent = undefined;
    updateLine();
    // A reloaded page has no terminals: every pty is watched again, on a
    // fresh connection, so none is streamed twice.
    if (loads++ && server) {
      reconnecting = true;
      watched.clear();
      applied.clear();
      server.socket.destroy();
    }
  });
  win.loadFile(path.join(here, 'index.html'));
  // Takes focus only when started to (--focus: the launcher, a jump from
  // an editor); otherwise it is clicked into when wanted, so nobody's
  // typing lands in it by surprise.
  win.once('ready-to-show', () => {
    log('window-shown', { ms: ms(), shot: !!shot, focus: !!opt.focus, bounds: win.getBounds() });
    if (shot) return;
    if (opt.focus) front('started to');
    else win.showInactive();
    checkPlaced();
  });
}

// Logs a shown window that is not where placement put it, and puts it
// there once more.
function checkPlaced() {
  if (!placed) return;
  const same = (b) => ['x', 'y', 'width', 'height'].every((k) => b[k] === placed.bounds[k]);
  const shown = win.getBounds();
  if (same(shown)) return;
  win.setBounds(placed.bounds);
  const after = win.getBounds();
  log('window-misplaced', { asked: placed.bounds, how: placed.how, shown, after, fixed: same(after) });
}

// "Ctrl+Opt+Digit9" as sendInputEvent wants it: modifiers, and the key as
// the US layout names it, from which Chromium derives the physical code.
// "Text:abc" types abc as characters.
const KEY_OF_CODE = { Minus: '-', Equal: '=', Escape: 'Escape', Tab: 'Tab', Backquote: '`', Enter: 'Return', Semicolon: ';', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Backspace: 'Backspace' };
async function press(spec) {
  // Caps:key, a Caps chord as Hammerspoon sends it on window.sock (capsKey):
  // Caps:review, Caps:bell, Caps:open, and Caps:go:east.
  if (spec.startsWith('Caps:')) return void capsKey({ key: spec.split(':')[1], dir: spec.split(':')[2] });
  // Drop:x:y:path|path, files dragged in from outside and dropped there,
  // through the DevTools protocol, which gives the page real files.
  if (spec.startsWith('Drop:')) {
    const [x, y, ...rest] = spec.slice(5).split(':');
    const data = { items: [], files: rest.join(':').split('|'), dragOperationsMask: 1 };
    const dbg = win.webContents.debugger;
    if (!dbg.isAttached()) dbg.attach('1.3');
    for (const type of ['dragEnter', 'dragOver', 'drop']) await dbg.sendCommand('Input.dispatchDragEvent', { type, x: Number(x), y: Number(y), data });
    return;
  }
  // Click:x:y, or Click:x:y:Cmd with Cmd held; DblClick:x:y a double click,
  // its second click 120 ms after the first, as a quick hand makes one.
  if (spec.startsWith('Click:') || spec.startsWith('DblClick:')) {
    const [x, y, mod] = spec.slice(spec.indexOf(':') + 1).split(':');
    const modifiers = mod === 'Cmd' ? ['meta'] : [];
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Number(x), y: Number(y), modifiers });
    const clicks = spec.startsWith('Dbl') ? [1, 2] : [1];
    for (const clickCount of clicks) {
      if (clickCount > 1) await new Promise((r) => setTimeout(r, 120));
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: Number(x), y: Number(y), button: 'left', clickCount, modifiers });
    }
    return;
  }
  // Drag:x:y:x2:y2, a press at x:y, the pointer moved to x2:y2 with the
  // button held, and its release there; DblDrag:x:y:x2:y2 the same from
  // the second press of a double click (a selection by words);
  // Drag:x:y:x2:y2:hold leaves the button down.
  if (spec.startsWith('Drag:') || spec.startsWith('DblDrag:')) {
    const parts = spec.slice(spec.indexOf(':') + 1).split(':');
    const [x, y, x2, y2] = parts.map(Number);
    const clickCount = spec.startsWith('Dbl') ? 2 : 1;
    win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    if (clickCount === 2) {
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 120));
    }
    win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount });
    for (let i = 1; i <= 8; i++) {
      await new Promise((r) => setTimeout(r, 15));
      win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(x + ((x2 - x) * i) / 8), y: Math.round(y + ((y2 - y) * i) / 8), button: 'left', modifiers: ['leftButtonDown'] });
    }
    if (parts[4] !== 'hold') win.webContents.sendInputEvent({ type: 'mouseUp', x: x2, y: y2, button: 'left', clickCount });
    return;
  }
  // Hover:x:y, the pointer moved there.
  if (spec.startsWith('Hover:')) {
    const [x, y] = spec.slice(6).split(':').map(Number);
    win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    return;
  }
  // Down:x:y and Up:x:y, a press and its release apart, with no move
  // between.
  if (spec.startsWith('Down:') || spec.startsWith('Up:')) {
    const [x, y] = spec.slice(spec.indexOf(':') + 1).split(':').map(Number);
    win.webContents.sendInputEvent({ type: spec.startsWith('Down') ? 'mouseDown' : 'mouseUp', x, y, button: 'left', clickCount: 1 });
    return;
  }
  // Wheel:x:y:deltaY, as the page's event has it (negative: up), a wheel
  // tick as Chromium on macOS makes one; Wheel:x:y:deltaY:p, a trackpad's.
  if (spec.startsWith('Wheel:')) {
    const [x, y, dy, p] = spec.slice(6).split(':');
    const deltaY = -Number(dy);
    const precise = p === 'p';
    win.webContents.sendInputEvent({ type: 'mouseWheel', x: Number(x), y: Number(y), deltaX: 0, deltaY, wheelTicksY: precise ? deltaY / 40 : Math.sign(deltaY), hasPreciseScrollingDeltas: precise, canScroll: true });
    return;
  }
  // Hold:Code:N, a key held down: its press, N repeats 30 ms apart as macOS
  // sends them, and its release; Enter and Space with the character each
  // press types, without which no button is pressed.
  if (spec.startsWith('Hold:')) {
    const [, code, n] = spec.split(':');
    const keyCode = KEY_OF_CODE[code] ?? code;
    const char = { Enter: '\r', Space: ' ' }[code];
    for (let i = 0; i <= Number(n); i++) {
      if (i) await new Promise((r) => setTimeout(r, 30));
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: i ? ['isAutoRepeat'] : [] });
      if (char) win.webContents.sendInputEvent({ type: 'char', keyCode: char, modifiers: i ? ['isAutoRepeat'] : [] });
    }
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    return;
  }
  if (spec.startsWith('Text:')) {
    for (const ch of spec.slice(5)) win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    return;
  }
  const parts = spec.split('+');
  const code = parts.pop();
  const modifiers = parts.map((m) => ({ Ctrl: 'control', Opt: 'alt', Shift: 'shift', Cmd: 'meta' })[m]);
  const keyCode = KEY_OF_CODE[code] ?? code.replace(/^Digit|^Key/, '');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

// --frames DIR: what moves on screen around the presses. paint.ndjson has
// every painted frame's dirty rectangle, ms from the first press; frames
// are saved as PNGs at most every 100 ms; page.ndjson has, every 50 ms, the
// running CSS animations and how many nodes the page replaced.
function recordFrames(framesDir, t0) {
  fs.mkdirSync(framesDir, { recursive: true });
  let lastSaved = -Infinity;
  win.webContents.on('paint', (_e, dirty, image) => {
    const ms = Date.now() - t0();
    fs.appendFileSync(path.join(framesDir, 'paint.ndjson'), JSON.stringify({ ms, dirty }) + '\n');
    if (ms - lastSaved < 100) return;
    lastSaved = ms;
    fs.writeFileSync(path.join(framesDir, `${String(ms + 100000).padStart(7, '0')}.png`), image.toPNG());
  });
  return win.webContents.executeJavaScript(`(() => {
    window.__frames = [];
    let replaced = 0;
    new MutationObserver((ms) => { for (const m of ms) replaced += m.addedNodes.length; }).observe(document.body, { childList: true, subtree: true });
    setInterval(() => {
      const anims = document.getAnimations().map((a) => (a.animationName || a.transitionProperty) + ' ' + (a.effect?.target?.closest?.('[data-place]')?.dataset.place ?? a.effect?.target?.id ?? ''));
      window.__frames.push({ at: Date.now(), anims, replaced });
      replaced = 0;
    }, 50);
  })()`);
}

// --clipboard: copy-on-select, then copy and paste through the stage as the
// Edit menu's Cmd + c and Cmd + v do (webContents.copy and paste are those
// menu items' own calls; a menu key never reaches a window that is never
// shown). The clipboard is put back afterwards; one that holds more than
// plain text is left alone and the check skipped.
async function clipboardCheck() {
  // Electron 45's clipboard is asynchronous: has, read, write and the text
  // calls, each a promise, taking MIME types.
  const other = [];
  for (const f of ['text/html', 'text/rtf', 'image/png', 'image/tiff', 'text/uri-list']) if (await clipboard.has(f)) other.push(f);
  if (other.length) return { skipped: `the clipboard holds ${other.join(', ')}` };
  const saved = await clipboard.readText();
  const js = (s) => win.webContents.executeJavaScript(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  clipboardChecking = true;
  try {
    await clipboard.writeText('');
    const row = Number(opt.clipboard) || 0;
    const selected = await js(`(() => { const t = terms.get(d.stage).term; t.focus(); t.selectLines(${row}, ${row}); return t.getSelection(); })()`);
    await wait(300);
    const onSelect = await clipboard.readText();
    await clipboard.writeText('');
    win.webContents.copy();
    await wait(300);
    const copied = await clipboard.readText();
    await js('terms.get(d.stage).term.clearSelection()');
    await clipboard.writeText('echo pasted-by-cmd-v');
    win.webContents.paste();
    await wait(800);
    return { stage: d.stage, selected, onSelect, copied, pasted: 'echo pasted-by-cmd-v' };
  } finally {
    clipboardChecking = false;
    await clipboard.writeText(saved);
  }
}

async function takeShot() {
  if (opt.open) d = { ...d, open: opt.open.split(',').map((n) => desk.idAt(d, Number(n))).filter(Boolean) };
  toPage('desk', d);
  let pressedAt = null;
  const framesDir = opt.frames && path.resolve(opt.frames);
  await new Promise((r) => setTimeout(r, Number(opt.wait || 4000)));
  if (framesDir) {
    pressedAt = Date.now() + 1000;
    await recordFrames(framesDir, () => pressedAt);
    await new Promise((r) => setTimeout(r, 1000));
  }
  for (const p of opt.press ? opt.press.split(',') : []) {
    await press(p);
    await new Promise((r) => setTimeout(r, Number(opt.gap || 300)));
  }
  if (opt.press) await new Promise((r) => setTimeout(r, Number(opt.after || 1000)));
  const clip = opt.clipboard ? await clipboardCheck().catch((e) => ({ error: String(e) })) : null;
  // --copy: Cmd + c's copy, into a clipboard of the run's own: what it
  // took, and which element had the focus (the terminal taking the typing,
  // as `xterm-helper-textarea`).
  const copy = opt.copy
    ? await win.webContents.executeJavaScript(`(() => {
        const data = new DataTransfer();
        const at = document.activeElement;
        at.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
        return { focus: at.className || at.tagName, typing: d.typing, text: data.getData('text/plain') };
      })()`)
    : null;
  // --paste TEXT: Cmd + v's paste of TEXT, from a clipboard of the run's
  // own, into whatever has the focus.
  const paste =
    typeof opt.paste === 'string'
      ? await win.webContents.executeJavaScript(`(() => {
        const data = new DataTransfer();
        data.setData('text/plain', ${JSON.stringify(opt.paste)});
        const at = document.activeElement;
        at.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        return { focus: at.className || at.tagName, typing: d.typing };
      })()`)
      : null;
  if (paste) await new Promise((r) => setTimeout(r, 800));
  if (framesDir) {
    const page = await win.webContents.executeJavaScript('window.__frames');
    fs.writeFileSync(path.join(framesDir, 'page.ndjson'), page.map((f) => JSON.stringify({ ms: f.at - pressedAt, anims: f.anims, replaced: f.replaced })).join('\n') + '\n');
  }
  let where = null;
  if (opt.placement) {
    where = { placed, opened: win.getBounds(), displays: screen.getAllDisplays().map((x) => ({ id: x.id, workArea: x.workArea })) };
    if (opt['set-bounds']) {
      const [x, y, width, height] = opt['set-bounds'].split(',').map(Number);
      win.setBounds({ x, y, width, height });
      await new Promise((r) => setTimeout(r, 800));
      where.moved = win.getBounds();
      where.saved = JSON.parse(fs.readFileSync(deskFile, 'utf8')).win ?? null;
    }
  }
  // --frame-times MS: how smoothly the page draws over MS, from its
  // animation frames (the gaps between them, in ms) and the tasks that held
  // its main thread over 50 ms.
  const frames = opt['frame-times']
    ? await win.webContents.executeJavaScript(`new Promise((done) => {
        const gaps = [];
        let long = 0, longMs = 0, last = performance.now();
        const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) { long++; longMs += e.duration; } });
        po.observe({ entryTypes: ['longtask'] });
        const end = last + ${Number(opt['frame-times'])};
        const tick = (t) => {
          gaps.push(t - last);
          last = t;
          if (t < end) return requestAnimationFrame(tick);
          po.disconnect();
          gaps.sort((a, b) => a - b);
          const at = (q) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(q * gaps.length))] * 10) / 10;
          done({ frames: gaps.length, p50: at(0.5), p95: at(0.95), max: at(1), longTasks: long, longMs: Math.round(longMs), visibleTerms: document.querySelectorAll('.live > .term').length, pictures: document.querySelectorAll('.pictures > div').length, missing: document.querySelectorAll('.pictures > .missing').length });
        };
        requestAnimationFrame(tick);
      })`)
    : null;
  const img = await win.webContents.capturePage();
  fs.writeFileSync(shot, img.toPNG());
  console.log(JSON.stringify({ shot, size: img.getSize(), ...(where ? { where } : {}), ...(clip ? { clipboard: clip } : {}), ...(copy ? { copy } : {}), ...(paste ? { paste } : {}), ...(frames ? { frames } : {}) }));
  app.quit();
}

// The Dock icon: the launcher's (launcher/icon.swift), drawn once per
// version of that script into the state dir, so a window started from any
// checkout, with or without the launcher built, shows it. Until it is drawn,
// or where it cannot be (no swift), Electron's own stays; logged either way.
// The Electron.app it runs from is given the same icon, for app switchers
// that read the bundle's (lib/bundle.mjs); that shows from its next start.
function dockIcon() {
  if (!app.dock) return;
  let files;
  try {
    files = iconFiles(dir);
  } catch (e) {
    return logError('dock-icon-failed', e);
  }
  const set = (made) => {
    try {
      app.dock.setIcon(files.png);
      log('dock-icon', { made, shot: !!shot });
    } catch (e) {
      logError('dock-icon-failed', e);
    }
    const bundle = electronApp(process.execPath);
    if (!bundle) return;
    const r = brand(bundle, files.icns);
    if (r.error) logError('bundle-icon-failed', new Error(r.error));
    else if (r.changed) log('bundle-icon', { signed: r.signed });
  };
  drawIcon(files, (e, made) => (e ? logError('dock-icon-failed', e) : set(made)));
}

// On Linux a menu would be a bar in the window, opened by Alt (Opt + N) and
// holding Ctrl + c and the like, which are the terminal's: there is none, and
// onInput takes its Cmd keys. GNOME and xremap know the window by the name of
// its launcher (linux/desk-surface.desktop, or a named desk's own).
if (!mac) app.setDesktopName(`${me.entry}.desktop`);
Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null);
// A screenshot run is no app on the desktop at all: no Dock icon, never
// active, so it cannot come in front of anything or take focus.
if (shot) app.dock?.hide();
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  if (typed) log('card-typing', { id: typed.id, on: false, keys: typed.keys, chars: typed.chars, ms: Date.now() - typed.since, why: 'window closed' });
  log('window-quit', { shot: !!shot });
});
app.whenReady().then(async () => {
  if (!single) return;
  log('window-start', { ms: ms(), shot: !!shot });
  dockIcon();
  // A server that cannot start (no node on the login shell's PATH, say)
  // still gets a window that says so, and keeps trying.
  let noServer = null;
  try {
    await attach();
  } catch (e) {
    noServer = e.message;
    logError('server-start-failed', e);
    setTimeout(reattach, 1000);
  }
  createWindow();
  win.webContents.once('did-finish-load', async () => {
    if (noServer && !server) toPage('status', `no server: ${noServer}`);
    await poll();
    setInterval(() => poll().catch((e) => logError('poll-error', e)), 700);
    await checkCode().catch((e) => logError('code-check-error', e));
    setInterval(() => checkCode().catch((e) => logError('code-check-error', e)), CODE_EVERY_MS);
    if (shot) takeShot();
  });
  if (opt['pid-file']) fs.writeFileSync(path.resolve(opt['pid-file']), String(process.pid));
});
