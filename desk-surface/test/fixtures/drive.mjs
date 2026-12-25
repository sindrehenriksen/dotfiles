// app/main.mjs as it is, for a test to drive while its window, never shown,
// runs: <dir>/drive.sock takes { click: [x, y] }, { move: [x, y] } or { js },
// a page expression, and answers with its value.
import { BrowserWindow } from 'electron';
import net from 'node:net';
import path from 'node:path';
import { lines, send } from '../../lib/ndjson.mjs';

const dir = process.argv[process.argv.indexOf('--dir') + 1];

net
  .createServer((s) => {
    s.on('error', () => {});
    lines(s, async (m) => {
      const page = BrowserWindow.getAllWindows()[0]?.webContents;
      if (!page) return send(s, { value: null });
      if (m.js) return send(s, { value: await page.executeJavaScript(m.js).catch(() => null) });
      const [x, y] = m.click ?? m.move;
      page.sendInputEvent({ type: 'mouseMove', x, y });
      if (m.click) for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
      send(s, { value: null });
    });
  })
  .listen(path.join(dir, 'drive.sock'));

await import('../../app/main.mjs');
