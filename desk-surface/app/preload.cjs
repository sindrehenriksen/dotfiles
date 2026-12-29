// The page's only way to the main process: named channels in, sends by name out,
// and a dropped file's path, which the sandboxed page cannot read itself.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CHANNELS = new Set(['pty', 'cards', 'desk', 'sizes', 'legend', 'status', 'account', 'update', 'look', 'tiles', 'esc', 'topics', 'list', 'messages', 'names', 'cloud']);

contextBridge.exposeInMainWorld('desk', {
  platform: process.platform,
  on(channel, fn) {
    if (CHANNELS.has(channel)) ipcRenderer.on(channel, (_e, msg) => fn(msg));
  },
  input: (id, data) => ipcRenderer.send('input', { id, data }),
  wheelInput: (id, data) => ipcRenderer.send('wheel-input', { id, data }),
  size: (box, cell, view) => ipcRenderer.send('size', { box, cell, view }),
  cardSizes: (sizes) => ipcRenderer.send('card-sizes', sizes),
  room: (room) => ipcRenderer.send('room', room),
  click: (place, kind, at) => ipcRenderer.send('click', { place, kind, at }),
  copy: (text) => ipcRenderer.send('copy', text),
  note: (event, fields) => ipcRenderer.send('note', { event, fields }),
  drop: (msg) => ipcRenderer.send('drop', msg),
  openLink: (uri, kind) => ipcRenderer.send('open-link', { uri, kind }),
  level: (id) => ipcRenderer.send('level', id),
  // The topics' list: how many rows it has and whether something is open, that
  // it was given the focus, or what a key of it came to (app/main.mjs, listKey).
  list: (msg) => ipcRenderer.send('list', msg),
  // An open message's (app/messages-main.mjs, page).
  message: (msg) => ipcRenderer.send('message', msg),
  // To the other view (Cmd + o).
  view: () => ipcRenderer.send('view'),
  // What the page declares it runs (lib/compat.mjs), once it has loaded it.
  hello: (msg) => ipcRenderer.send('page-hello', msg),
  // '' for a File with no file behind it (one a page made, say).
  pathOf: (file) => webUtils.getPathForFile(file),
});
