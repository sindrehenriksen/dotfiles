#!/usr/bin/env node
// The pty holder: owns the ptys and a capped output ring per pty, and nothing
// else. It knows no terminal emulation and nothing about Claude Code, so the
// server above it can restart freely while the sessions live on here.
//
//   node holder.mjs --socket <path> [--log <path>] [--ring-bytes <n>]
//
// Requests are NDJSON with a `seq`; replies carry `re: seq`. An `attach`
// sends the ring as one `ring` event and then streams `data` events on the
// same connection until it closes.
import { createRequire } from 'node:module';
import { lines, send, listen } from './lib/wire.mjs';
import { logger } from './lib/log.mjs';

const require = createRequire(import.meta.url);
const pty = require('node-pty');

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, []),
);
const socketPath = args.socket;
const logPath = args.log;
const ringBytes = Number(args['ring-bytes'] || 8 * 1024 * 1024);
if (!socketPath) {
  console.error('usage: holder.mjs --socket <path> [--log <path>] [--ring-bytes <n>]');
  process.exit(2);
}

const log = logPath ? logger(logPath, 'holder') : () => {};

const sessions = new Map();

function ringPush(s, data) {
  s.ring.push(data);
  s.ringLen += data.length;
  // Trimmed whole chunks at a time. A trimmed ring starts mid-stream, which
  // the server makes good with a resize nudge (server.mjs, redraw).
  while (s.ringLen > ringBytes && s.ring.length > 1) {
    s.ringLen -= s.ring.shift().length;
    if (!s.trimmed) log('ring-trimmed', { id: s.id, ringBytes });
    s.trimmed = true;
  }
}

function meta(s) {
  return {
    id: s.id,
    pid: s.pty.pid,
    file: s.file,
    args: s.args,
    cwd: s.cwd,
    cols: s.cols,
    rows: s.rows,
    startedAt: s.startedAt,
    exited: s.exited,
    trimmed: s.trimmed,
    out: s.out,
  };
}

function spawn(msg) {
  if (sessions.has(msg.id)) throw new Error(`id in use: ${msg.id}`);
  const cols = msg.cols || 120;
  const rows = msg.rows || 40;
  const p = pty.spawn(msg.file, msg.args || [], {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: msg.cwd,
    env: msg.env,
  });
  const s = {
    id: msg.id,
    pty: p,
    file: msg.file,
    args: msg.args || [],
    cwd: msg.cwd,
    cols,
    rows,
    startedAt: Date.now(),
    ring: [],
    ringLen: 0,
    trimmed: false,
    out: 0,
    exited: null,
    subscribers: new Set(),
  };
  p.onData((data) => {
    s.out += data.length;
    ringPush(s, data);
    for (const sock of s.subscribers) send(sock, { ev: 'data', id: s.id, data });
  });
  p.onExit(({ exitCode, signal }) => {
    s.exited = { exitCode, signal, at: Date.now() };
    log('exit', { id: s.id, exitCode, signal });
    for (const sock of s.subscribers) send(sock, { ev: 'exit', id: s.id, ...s.exited });
  });
  sessions.set(s.id, s);
  log('spawn', { id: s.id, pid: p.pid, cwd: s.cwd });
  return meta(s);
}

function get(id) {
  const s = sessions.get(id);
  if (!s) throw new Error(`no such session: ${id}`);
  return s;
}

function handle(sock, msg) {
  const reply = (body) => send(sock, { re: msg.seq, ok: true, ...body });
  try {
    switch (msg.op) {
      case 'ping':
        return reply({ pid: process.pid });
      case 'spawn':
        return reply({ session: spawn(msg) });
      case 'list':
        return reply({ sessions: [...sessions.values()].map(meta) });
      case 'attach': {
        const s = get(msg.id);
        // Snapshot and subscribe in the same tick, so no chunk falls between.
        reply({ session: meta(s), ring: s.ring.join('') });
        s.subscribers.add(sock);
        sock.on('close', () => s.subscribers.delete(sock));
        return;
      }
      case 'write': {
        const s = get(msg.id);
        if (s.exited) throw new Error(`exited: ${msg.id}`);
        // A conditional write: refused if the pty printed anything after
        // the `ifOut` characters the writer had seen when it decided.
        if (msg.ifOut != null && msg.ifOut !== s.out) throw new Error(`output since read: ${s.out - msg.ifOut}`);
        s.pty.write(msg.data);
        return reply({});
      }
      case 'resize': {
        const s = get(msg.id);
        s.cols = msg.cols;
        s.rows = msg.rows;
        if (!s.exited) s.pty.resize(msg.cols, msg.rows);
        return reply({});
      }
      case 'kill': {
        const s = get(msg.id);
        if (!s.exited) s.pty.kill(msg.signal || 'SIGHUP');
        return reply({});
      }
      case 'forget': {
        const s = get(msg.id);
        if (!s.exited) throw new Error(`still running: ${msg.id}`);
        sessions.delete(msg.id);
        return reply({});
      }
      case 'shutdown':
        reply({});
        for (const s of sessions.values()) if (!s.exited) s.pty.kill('SIGHUP');
        log('shutdown');
        setTimeout(() => process.exit(0), 200);
        return;
      default:
        throw new Error(`unknown op: ${msg.op}`);
    }
  } catch (e) {
    send(sock, { re: msg.seq, ok: false, error: e.message });
  }
}

// The holder outlives its parent and any terminal it was started from.
process.on('SIGHUP', () => {});
process.on('SIGPIPE', () => {});

try {
  await listen(socketPath, (sock) => {
    sock.on('error', () => {});
    lines(sock, (msg) => handle(sock, msg));
  });
} catch (e) {
  log('start-refused', { pid: process.pid, error: e.message });
  console.error(`holder: ${e.message}; another holder runs on it`);
  process.exit(1);
}
log('start', { pid: process.pid, socket: socketPath, upMs: Math.round(process.uptime() * 1000) });
