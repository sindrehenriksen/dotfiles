// The window: the stage (the session in focus, drawn as a terminal) and the
// numbered places with their cards, over the server on a state dir. The
// window holds no session; closing it leaves every session running under the
// holder, and it reattaches when started again.
//
//   electron app/main.mjs --dir D [--size WxH] [--log-keys F] [--pid-file F]
//   electron app/main.mjs --dir D --shot F.png --size WxH [--wait ms] [--open 2,3]
//
// Keys are taken in `before-input-event`, before the page sees them, by
// physical position (lib/keys.mjs). Everything else goes to the stage.
// --log-keys appends every press with Ctrl, Opt or Cmd held, and every Tab,
// to F as NDJSON, with the action it made; plain typing is never logged.
// --shot draws the window at WxH, saves it and quits.
import { app, BrowserWindow, ipcMain, Menu } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../lib/wire.mjs';
import { startServer } from '../lib/client.mjs';
import { action, chord, SLOTS } from '../lib/keys.mjs';
import * as desk from '../lib/desk.mjs';
import { isReport, fit } from '../lib/stage.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const opt = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[i + 1], i++;
if (!opt.dir) {
  console.error('usage: electron app --dir <state dir> [--log-keys F] [--shot F --size WxH]');
  app.exit(2);
}
const dir = path.resolve(opt.dir);
const deskFile = path.join(dir, 'desk.json');
const shot = opt.shot ? path.resolve(opt.shot) : null;

let d = desk.empty();
try {
  d = { ...d, ...JSON.parse(fs.readFileSync(deskFile, 'utf8')), armed: null };
} catch {}
let win = null;
let server = null;
let grid = null;
const watched = new Set();

function save() {
  if (shot) return;
  fs.writeFileSync(deskFile, JSON.stringify({ slots: d.slots, stage: d.stage, open: d.open }), { mode: 0o600 });
}

const toPage = (channel, msg) => win && !win.isDestroyed() && win.webContents.send(channel, msg);

// Applies a change to the desk and tells the page and, when the stage moved,
// the server (which keeps card answers off the staged session).
function update(next) {
  const staged = d.stage;
  d = next;
  save();
  toPage('desk', d);
  if (d.stage !== staged) server?.request({ op: 'stage', id: d.stage }).catch(() => {});
}

async function connectServer() {
  try {
    return await connect(path.join(dir, 'server.sock'));
  } catch {
    await startServer(dir);
    return connect(path.join(dir, 'server.sock'));
  }
}

// Server events are the pty views asked for with `watch`: a ring, then data.
function onServerEvent(m) {
  if (m.ev === 'ring' || m.ev === 'data' || m.ev === 'exit' || m.ev === 'gone') toPage('pty', m);
}

async function attach() {
  server = await connectServer();
  watched.clear();
  server.onEvent(onServerEvent);
  server.socket.on('close', () => {
    server = null;
    toPage('status', 'server gone; reconnecting');
    setTimeout(reattach, 1000);
  });
  toPage('status', '');
  await server.request({ op: 'stage', id: d.stage });
}

async function reattach() {
  try {
    await attach();
    await poll();
  } catch {
    setTimeout(reattach, 1000);
  }
}

async function poll() {
  if (!server) return;
  const r = await server.request({ op: 'cards' });
  if (!r.ok) return;
  const ids = r.cards.map((c) => c.id);
  for (const id of ids) {
    if (watched.has(id)) continue;
    watched.add(id);
    await server.request({ op: 'watch', id });
    if (grid) await server.request({ op: 'resize', id, ...grid }).catch(() => {});
  }
  const next = desk.place(d, ids);
  if (JSON.stringify(next) !== JSON.stringify(d)) update(next);
  toPage('cards', r.cards);
}

function logKey(input, a) {
  if (!opt['log-keys'] || input.type !== 'keyDown') return;
  if (!(input.control || input.alt || input.meta || input.code === 'Tab')) return;
  const { type, code, key, control, alt, shift, meta, isAutoRepeat } = input;
  const line = { t: new Date().toISOString(), type, code, key, control, alt, shift, meta, isAutoRepeat, chord: chord(input), action: a, stage: d.stage, slots: d.slots };
  fs.appendFileSync(path.resolve(opt['log-keys']), JSON.stringify(line) + '\n');
  toPage('key', line);
}

function onInput(event, input) {
  const a = action(input);
  if (a) event.preventDefault();
  if (a && a.type !== 'none') update(desk.apply(d, a));
  logKey(input, a);
}

ipcMain.on('input', (_e, { id, data }) => {
  // Only the staged session takes typing; the other terminals only replay.
  if (!server || id !== d.stage || isReport(data)) return;
  server.request({ op: 'keys', id, data }).catch(() => {});
});

ipcMain.on('size', async (_e, { box, cell }) => {
  const next = fit(box, cell);
  if (grid && next.cols === grid.cols && next.rows === grid.rows) return;
  grid = next;
  toPage('grid', grid);
  // Every pty takes the stage's size, so a session comes on stage without
  // a redraw at a new width.
  for (const id of watched) await server?.request({ op: 'resize', id, ...grid }).catch(() => {});
});

ipcMain.on('click', (_e, { slot, kind }) => update(desk.apply(d, { type: kind, slot })));

function createWindow() {
  const [w, h] = (opt.size || '1512x982').split('x').map(Number);
  win = new BrowserWindow({
    width: w,
    height: h,
    useContentSize: true,
    show: false,
    backgroundColor: '#15181d',
    title: 'Desk',
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // A screenshot renders off screen and is never shown, so it appears
      // nowhere on the desktop.
      offscreen: !!shot,
    },
  });
  // No remote content: nothing navigates away, nothing opens a window.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('before-input-event', onInput);
  win.webContents.on('did-finish-load', () => {
    toPage('legend', SLOTS);
    toPage('desk', d);
    if (opt['log-keys']) toPage('key', null);
  });
  win.loadFile(path.join(here, 'index.html'));
  // Never takes focus: the window is clicked into when wanted, so nobody's
  // typing lands in it by surprise.
  if (!shot) win.once('ready-to-show', () => win.showInactive());
}

async function takeShot() {
  if (opt.open) d = { ...d, open: opt.open.split(',').map((n) => d.slots[Number(n) - 1]).filter(Boolean) };
  toPage('desk', d);
  await new Promise((r) => setTimeout(r, Number(opt.wait || 4000)));
  const img = await win.webContents.capturePage();
  fs.writeFileSync(shot, img.toPNG());
  console.log(JSON.stringify({ shot, size: img.getSize() }));
  app.quit();
}

Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]));
app.on('window-all-closed', () => app.quit());
app.whenReady().then(async () => {
  await attach();
  createWindow();
  win.webContents.once('did-finish-load', async () => {
    await poll();
    setInterval(() => poll().catch(() => {}), 700);
    if (shot) takeShot();
  });
  if (opt['pid-file']) fs.writeFileSync(path.resolve(opt['pid-file']), String(process.pid));
});
