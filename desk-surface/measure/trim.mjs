#!/usr/bin/env node
// A session that has printed more than the holder's ring keeps: does a
// screen rebuilt from the trimmed ring read right? One scratch session under
// a holder with a small ring writes a story; then
//   ring      the trimmed ring alone, parsed as a fresh view would parse it
//             (what a reopened window, or a restarted server, had before
//             anything redraws)
//   view      a window's view after `watch`: the ring, then what follows
//   restart   the server killed and started again, its own screen
// each against the screen of the server that watched it all along.
//
//   node measure/trim.mjs [--ring 32768] [--out runs/<name>]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { connect } from '../lib/ndjson.mjs';
import { client, startServer } from '../lib/client.mjs';
import { classify } from '../lib/claude.mjs';
import { parseArgs, evidence, harness, scratchSession, scratchRoot, sleep, finish } from './rig.mjs';

const { Terminal } = createRequire(import.meta.url)('@xterm/headless');
const here = path.dirname(fileURLToPath(import.meta.url));
const opt = parseArgs(process.argv.slice(2), { ring: '32768' });
const root = fs.realpathSync(scratchRoot('trim'));
const stateDir = path.join(root, 'state');
const ev = evidence(opt.out || path.join(here, '..', 'runs', `trim-${Date.now()}`));
const id = 't1';

await startServer(stateDir, { ringBytes: Number(opt.ring) });
let c = await client(stateDir);
let h = harness(c);
const s = await scratchSession(h, root, id, ev, { shell: process.env.SHELL || '/bin/zsh' });
await h.act(id, 'reply', { text: 'Write a 700-word story about a lighthouse keeper. No tools.' });
await sleep(2000);
await h.until(id, (st) => st.state === 'idle', 180000, 500);
await sleep(1500);

const meta = (await c.call({ op: 'holder-list' })).sessions.find((x) => x.id === id);
const reading = (lines, buffer, cursor) => {
  const st = classify({ lines, bright: lines, cursor, buffer, title: '' });
  return { state: st.state, reason: st.reason, box: st.box?.text, vim: st.vim ?? null };
};
// A headless terminal fed like the window's stage terminal.
function term(cols, rows) {
  const t = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 2000 });
  const read = () =>
    new Promise((r) =>
      t.write('', () => {
        const b = t.buffer.active;
        const lines = [];
        for (let y = 0; y < rows; y++) lines.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? '');
        r(reading(lines, b.type, { x: b.cursorX, y: b.cursorY }));
      }),
    );
  return { t, read };
}
const truth = await h.read(id);
const expected = reading(truth.screen.lines, truth.screen.buffer, truth.screen.cursor);

// The ring alone, straight from the holder.
const hc = await connect(path.join(stateDir, 'holder.sock'));
const att = await hc.request({ op: 'attach', id });
hc.close();
const ringOnly = term(meta.cols, meta.rows);
ringOnly.t.write(att.ring);
const ring = await ringOnly.read();

// A window's view: watch on its own connection, ring then data.
const vc = await connect(path.join(stateDir, 'server.sock'));
let view = null;
vc.onEvent((m) => {
  if (m.id !== id) return;
  if (m.ev === 'ring') (view = term(m.cols, m.rows)), view.t.write(m.data);
  if (m.ev === 'data' && view) view.t.write(m.data);
});
await vc.request({ op: 'watch', id });
await sleep(2500);
const viewAfter = view ? await view.read() : null;
vc.close();

// The server killed and started again over the same holder.
const ping = await c.call({ op: 'ping' });
c.close();
process.kill(ping.pid, 'SIGKILL');
await sleep(300);
await startServer(stateDir);
c = await client(stateDir);
h = harness(c);
await sleep(2500);
const after = await h.read(id);
const restart = reading(after.screen.lines, after.screen.buffer, after.screen.cursor);
const log = fs.readFileSync(path.join(stateDir, 'events.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const summary = {
  ringBytes: Number(opt.ring),
  out: meta.out,
  trimmed: meta.trimmed,
  expected,
  ring,
  view: viewAfter,
  restart,
  redraws: log.filter((e) => e.event === 'redraw').map((e) => e.why),
};
ev.log('summary', summary);
console.log(JSON.stringify(summary, null, 1));
console.log(JSON.stringify(await finish(c, root, [s.cwd])));
c.close();
