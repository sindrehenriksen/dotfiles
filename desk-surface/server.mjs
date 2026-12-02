#!/usr/bin/env node
// The server: one headless terminal per pty the holder keeps, the screen
// reading and the reply recipe, and a control socket for the driver and the
// window (cards, pty views, which session is staged). It holds no state the
// holder does not, so it can be killed and started again; on start it
// attaches to every pty the holder has and rebuilds each screen.
//
//   node server.mjs --dir <state dir>
//
// <state dir> holds holder.sock, server.sock and events.log. The holder is
// started (detached) when its socket does not answer.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn as spawnChild } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { lines, send, listen, connect } from './lib/wire.mjs';
import * as claude from './lib/claude.mjs';

const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless');
const here = path.dirname(fileURLToPath(import.meta.url));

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
const serverSock = path.join(dir, 'server.sock');
const eventsLog = path.join(dir, 'events.log');
const t0 = Date.now();

function log(event, fields = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), event, ...fields });
  fs.appendFileSync(eventsLog, line + '\n', { mode: 0o600 });
}

async function holder() {
  try {
    return await connect(holderSock);
  } catch {}
  const child = spawnChild(
    process.execPath,
    [path.join(here, 'holder.mjs'), '--socket', holderSock, '--log', eventsLog],
    { detached: true, stdio: 'ignore' },
  );
  child.unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      return await connect(holderSock);
    } catch {}
  }
  throw new Error('holder did not come up');
}

const h = await holder();
const sessions = new Map();
// The session the window shows on its stage, as the window last said.
let staged = null;

// Writes to one pty go through one queue, so a read-then-send never
// interleaves with another send to the same session.
function enqueue(s, fn) {
  const run = s.queue.then(fn, fn);
  s.queue = run.catch(() => {});
  return run;
}

function attachLocal(meta, ring) {
  const term = new Terminal({
    cols: meta.cols,
    rows: meta.rows,
    allowProposedApi: true,
    scrollback: 2000,
  });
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
    exited: meta.exited,
    title: '',
    bells: 0,
  };
  term.onTitleChange((t) => (s.title = t));
  term.onBell(() => {
    if (!s.replaying) s.bells++;
  });
  // The emulator answers terminal queries (cursor position, device
  // attributes, colours). Answers to queries replayed from the ring are
  // stale and would land in the prompt box as typed text, so they are
  // dropped until the replay has been parsed.
  term.onData((data) => {
    if (s.replaying || s.exited) return;
    h.request({ op: 'write', id: s.id, data }).catch(() => {});
  });
  sessions.set(s.id, s);
  return new Promise((resolve) => {
    term.write(ring, () => {
      s.replaying = false;
      resolve(s);
    });
  });
}

h.onEvent((msg) => {
  const s = sessions.get(msg.id);
  if (!s) return;
  if (msg.ev === 'data') {
    s.lastData = Date.now();
    s.out += msg.data.length;
    s.term.write(msg.data);
  } else if (msg.ev === 'exit') {
    s.exited = { exitCode: msg.exitCode, signal: msg.signal, at: msg.at };
    log('exit', { id: s.id, exitCode: msg.exitCode, signal: msg.signal });
  }
});

async function attach(id) {
  const r = await h.request({ op: 'attach', id });
  if (!r.ok) throw new Error(r.error);
  return attachLocal(r.session, r.ring);
}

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
        const ch = cell.getChars() || ' ';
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
  const r = await h.request({ op: 'resize', id: s.id, cols, rows });
  if (!r.ok) throw new Error(r.error);
}

// The keystroke recipe is Claude Code's (lib/claude.mjs); this executes it
// step by step, re-reading the screen before each group and refusing when the
// screen no longer says what the step expects.
async function runRecipe(s, kind, params) {
  return enqueue(s, async () => {
    const steps = [];
    const before = await settle(s);
    // A card never writes to the session on the stage: the owner may be
    // typing there.
    if (s.id === staged) {
      log('refusal', { id: s.id, kind, reason: 'on the stage' });
      return { ok: false, refused: true, reason: 'on the stage', before };
    }
    const plan = claude.plan(kind, params, before);
    if (!plan.ok) {
      log('refusal', { id: s.id, kind, reason: plan.reason });
      return { ok: false, refused: true, reason: plan.reason, before };
    }
    let screen = before;
    let sentAt = 0;
    for (const step of plan.steps) {
      if (step.expect) {
        screen = await settle(s, step.quietMs ?? 250, 3000, sentAt);
        const check = step.expect(claude.classify(screen), screen);
        if (check !== true) {
          log('refusal', { id: s.id, kind, step: step.name, reason: check });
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
          log('refusal', { id: s.id, kind, step: step.name, reason: 'screen changed after it was read' });
          return { ok: false, refused: true, step: step.name, reason: 'screen changed after it was read', before, at: screen, steps };
        }
      }
      steps.push(step.name);
      if (step.waitMs) await new Promise((r) => setTimeout(r, step.waitMs));
    }
    const after = await settle(s, 400, 4000, sentAt);
    log('sent', { id: s.id, kind, steps });
    return { ok: true, steps, before, after };
  });
}

function sessionInfo(s) {
  return { id: s.id, pid: s.meta.pid, cwd: s.meta.cwd, exited: s.exited, startedAt: s.meta.startedAt };
}

// A card per session, with the time its state last changed. Read without
// waiting for the screen to settle: a card is redrawn on the next poll.
async function cardOf(s) {
  const c = claude.card(await readScreen(s));
  const state = s.exited ? 'exited' : c.state;
  if (state !== s.cardState) {
    s.cardState = state;
    s.cardSince = Date.now();
  }
  return { ...sessionInfo(s), ...c, state, since: s.cardSince, staged: s.id === staged };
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
        return send(sock, { ev: 'ring', id, data: m.ring, cols: m.session.cols, rows: m.session.rows, exited: m.session.exited });
      }
      if (m.ev === 'data' || m.ev === 'exit') send(sock, m);
    });
    send(v, { op: 'attach', id, seq: 1 });
  });
}

async function handle(sock, msg) {
  const reply = (body) => send(sock, { re: msg.seq, ok: true, ...body });
  const get = (id) => {
    const s = sessions.get(id);
    if (!s) throw new Error(`no such session: ${id}`);
    return s;
  };
  try {
    switch (msg.op) {
      case 'ping':
        return reply({ pid: process.pid, startedAt: t0, attached: sessions.size });
      case 'spawn': {
        const r = await h.request({
          op: 'spawn',
          id: msg.id,
          file: msg.file,
          args: msg.args,
          cwd: msg.cwd,
          env: msg.env,
          cols: msg.cols,
          rows: msg.rows,
        });
        if (!r.ok) throw new Error(r.error);
        await attach(msg.id);
        return reply({ session: r.session });
      }
      case 'list':
        return reply({ sessions: [...sessions.values()].map(sessionInfo) });
      case 'cards':
        return reply({ cards: await Promise.all([...sessions.values()].map(cardOf)) });
      case 'watch':
        get(msg.id);
        watch(sock, msg.id);
        return reply({});
      case 'stage':
        staged = msg.id ?? null;
        log('stage', { id: staged });
        return reply({});
      case 'screen': {
        const s = get(msg.id);
        const screen = msg.settle ? await settle(s) : await readScreen(s);
        return reply({ screen, state: claude.classify(screen) });
      }
      case 'keys': {
        // Raw keystrokes, for probing and for the measurement scripts'
        // provocations. Card answers go through `act`.
        const s = get(msg.id);
        await enqueue(s, () => write(s, msg.data));
        return reply({});
      }
      case 'act': {
        const s = get(msg.id);
        const r = await runRecipe(s, msg.kind, msg.params || {});
        return reply({ result: r });
      }
      case 'resize': {
        const s = get(msg.id);
        await resize(s, msg.cols, msg.rows);
        return reply({});
      }
      case 'nudge': {
        // A resize there and back makes the app redraw everything, for a
        // screen rebuilt from a trimmed ring.
        const s = get(msg.id);
        const { cols, rows } = s.term;
        await resize(s, cols - 1, rows);
        await new Promise((r) => setTimeout(r, 150));
        await resize(s, cols, rows);
        return reply({});
      }
      case 'kill': {
        const r = await h.request({ op: 'kill', id: msg.id, signal: msg.signal });
        if (!r.ok) throw new Error(r.error);
        return reply({});
      }
      case 'holder-list': {
        const r = await h.request({ op: 'list' });
        return reply({ sessions: r.sessions });
      }
      case 'holder-shutdown': {
        await h.request({ op: 'shutdown' });
        reply({});
        setTimeout(() => process.exit(0), 100);
        return;
      }
      default:
        throw new Error(`unknown op: ${msg.op}`);
    }
  } catch (e) {
    send(sock, { re: msg.seq, ok: false, error: e.message });
  }
}

// Attach to whatever the holder already has, then take requests.
const existing = await h.request({ op: 'list' });
for (const m of existing.sessions) await attach(m.id);
const attachedAt = Date.now();
await listen(serverSock, (sock) => {
  sock.on('error', () => {});
  lines(sock, (msg) => handle(sock, msg));
});
log('server-start', { pid: process.pid, attached: existing.sessions.length, attachMs: attachedAt - t0 });
