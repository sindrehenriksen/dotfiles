// app/main.mjs as it is, for a test to drive while its window, never shown,
// runs: <dir>/drive.sock takes { click: [x, y] }, { move: [x, y] },
// { drag: [x, y, x2] }, a press at x, y let go at x2, with `shift`
// or not, { keys },
// pressed one after another ("Ctrl+5", "Enter", "a"; "held Escape" is the
// repeat of one held down) with `every` ms between them, else no wait, or
// { js }, a page expression, and answers with its value.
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
      if (m.keys) {
        for (const [i, spec] of m.keys.entries()) {
          if (i && m.every) await new Promise((r) => setTimeout(r, m.every));
          const held = spec.startsWith('held ');
          const parts = spec.replace('held ', '').split('+');
          const keyCode = parts.pop();
          const modifiers = parts.map((x) => ({ Ctrl: 'control', Cmd: 'meta', Shift: 'shift' })[x]).concat(held ? ['isAutoRepeat'] : []);
          page.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
          const types = { Space: ' ', Enter: '\r' }[keyCode] ?? (keyCode.length === 1 ? keyCode : null);
          if (types && !parts.some((x) => x !== 'Shift')) page.sendInputEvent({ type: 'char', keyCode: types });
          if (!held) page.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
        }
        return send(s, { value: null });
      }
      if (m.drag) {
        const [from, y, x] = m.drag;
        const held = m.shift ? ['shift'] : [];
        page.sendInputEvent({ type: 'mouseMove', x: from, y });
        page.sendInputEvent({ type: 'mouseDown', x: from, y, button: 'left', clickCount: 1, modifiers: held });
        page.sendInputEvent({ type: 'mouseMove', x, y, button: 'left', modifiers: ['leftButtonDown', ...held] });
        page.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1, modifiers: held });
        return send(s, { value: null });
      }
      const [x, y] = m.click ?? m.move;
      page.sendInputEvent({ type: 'mouseMove', x, y });
      if (m.click) for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
      send(s, { value: null });
    });
  })
  .listen(path.join(dir, 'drive.sock'));

await import('../../app/main.mjs');
