// The page's only way to the main process: named channels in, five sends out.
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = new Set(['pty', 'cards', 'desk', 'grid', 'legend', 'status', 'account', 'update', 'look']);

contextBridge.exposeInMainWorld('desk', {
  on(channel, fn) {
    if (CHANNELS.has(channel)) ipcRenderer.on(channel, (_e, msg) => fn(msg));
  },
  input: (id, data) => ipcRenderer.send('input', { id, data }),
  size: (box, cell) => ipcRenderer.send('size', { box, cell }),
  click: (slot, kind, at) => ipcRenderer.send('click', { slot, kind, at }),
  copy: (text) => ipcRenderer.send('copy', text),
  note: (event, fields) => ipcRenderer.send('note', { event, fields }),
});
