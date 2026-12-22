// Shared by the measurement scripts: a driver for the server, scratch
// session setup, the transcript reader and the evidence log. Nothing here
// decides what a screen means; that is lib/claude.mjs, through the server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { client, startServer, testDir } from '../lib/client.mjs';
import { execFileSync } from 'node:child_process';
import { launch } from './scratch.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Pids of processes whose command line holds `text`: what a scratch run
// left running under its root.
export function runningWith(text) {
  return execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(text) && !l.includes('/bin/ps'))
    .map((l) => Number(l.trim().split(/\s+/)[0]));
}

export function parseArgs(argv, defaults) {
  const opt = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    // A flag with no value after it is true.
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) opt[argv[i].slice(2)] = true;
    else opt[argv[i].slice(2)] = next, i++;
  }
  return opt;
}

// One run's evidence: an NDJSON event log plus screen dumps for anything
// worth looking at by eye (every misfire and refusal).
export function evidence(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const logFile = path.join(dir, 'events.ndjson');
  let n = 0;
  return {
    dir,
    log(event, fields = {}) {
      fs.appendFileSync(logFile, JSON.stringify({ t: new Date().toISOString(), event, ...fields }) + '\n');
    },
    dump(name, ...screens) {
      const file = path.join(dir, `${String(++n).padStart(3, '0')}-${name}.txt`);
      const text = screens
        .filter(Boolean)
        .map(([label, s]) => `== ${label}\n${s.lines.map((l, i) => String(i).padStart(2) + '|' + l).join('\n')}\ncursor ${s.cursor.x},${s.cursor.y} title ${JSON.stringify(s.title)}\n`)
        .join('\n');
      fs.writeFileSync(file, text);
      return path.basename(file);
    },
  };
}

export async function connectServer(dir) {
  dir = testDir(dir);
  try {
    const c = await client(dir);
    await c.call({ op: 'ping' }, 2000);
    return c;
  } catch {
    await startServer(dir);
    return client(dir);
  }
}

export function harness(c) {
  const h = {
    call: c.call,
    async read(id, settle = true) {
      const r = await c.call({ op: 'screen', id, settle });
      return { screen: r.screen, state: r.state };
    },
    keys: (id, data) => c.call({ op: 'keys', id, data }),
    act: async (id, kind, params) => (await c.call({ op: 'act', id, kind, params }, 60000)).result,
    // Polls until `pred(state, screen)` holds; returns the last reading
    // either way, with `timedOut` set when it never did.
    async until(id, pred, timeoutMs = 60000, everyMs = 300) {
      const start = Date.now();
      let r;
      for (;;) {
        r = await h.read(id, false);
        if (pred(r.state, r.screen)) return r;
        if (Date.now() - start > timeoutMs) return { ...r, timedOut: true };
        await sleep(everyMs);
      }
    },
  };
  return h;
}

// Spawns a scratch session and walks it to an idle prompt box: trusts the
// folder it was given and closes start-up notices with Esc. Returns its
// launch description, or throws with the screen it stopped at.
export async function scratchSession(h, root, id, ev, opts = {}) {
  const l = launch({ root, id, ...opts });
  await h.call({ op: 'spawn', ...l, cols: 120, rows: 40 });
  const cwd = fs.realpathSync(l.cwd);
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const { state, screen } = await h.read(id);
    if (state.state === 'idle') return { ...l, cwd };
    if (state.trust) {
      const r = await h.act(id, 'trust', { path: l.cwd });
      ev?.log('trust', { id, ok: r.ok, reason: r.reason });
      continue;
    }
    // A notice ("Enter to confirm · Esc to close") is closed, never confirmed.
    if (state.state === 'other' && screen.lines.some((x) => /esc to close$/i.test(x.trim()))) {
      ev?.log('notice-closed', { id, text: screen.lines.find((x) => x.trim())?.trim() });
      await h.keys(id, '\x1b');
    }
  }
  const { screen } = await h.read(id);
  throw new Error(`${id} did not reach the prompt box:\n${screen.lines.join('\n')}`);
}

// A scratch notes file with invented content, marked as a notes file the
// way the editor config in these dotfiles looks for one, for a server on
// the state dir `state` that opens it on its first start. The editor runs
// in a terminal, under a fresh login shell, so what points its desk state,
// status file, window helper and its own state (swap, undo, shada) into
// `root` goes in that state dir's launch.json `env`, which every terminal
// gets, and nothing reaches the owner's real ones. The login profile still
// sets DESK_CONFIG, which the editor only reads.
export function scratchNotes(root, state, lines = ['# Notes', '', '- buy rope for the boat', '- call the harbour office about the berth', '- check the tide table for Saturday', '']) {
  const dir = path.join(root, 'notes');
  const file = path.join(dir, 'notes.md');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.desk-notes'), '');
  fs.writeFileSync(file, lines.join('\n'));
  const env = {
    DESK_STATE_DIR: path.join(root, 'desk-state'),
    DESK_STATUS_FILE: path.join(root, 'desk-status'),
    DESK_TICKET_CACHE: path.join(root, 'desk-tickets'),
    DESK_WINDOW_BIN: '/usr/bin/true',
    XDG_STATE_HOME: path.join(root, 'xdg-state'),
  };
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  const launchFile = path.join(state, 'launch.json');
  let launch = {};
  try {
    launch = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
  } catch {}
  fs.writeFileSync(launchFile, JSON.stringify({ ...launch, env: { ...launch.env, ...env } }));
  Object.assign(process.env, { DESK_SURFACE_NOTES: file, ...env });
  delete process.env.DESK_CONFIG;
  return file;
}

export function scratchRoot(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `desk-surface-${name}-`));
}

// The session's transcript: the one .jsonl Claude Code keeps for its cwd.
export function transcript(cwd) {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
  } catch {}
  if (files.length !== 1) return { records: [], dir, count: files.length };
  const text = fs.readFileSync(path.join(dir, files[0]), 'utf8');
  const records = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      records.push(JSON.parse(line));
    } catch {}
  }
  return { records, dir, file: path.join(dir, files[0]) };
}

// Text of every message the user (or a card) typed, in order.
export function typedMessages(cwd) {
  return transcript(cwd)
    .records.filter((r) => r.type === 'user' && typeof r.message?.content === 'string')
    .map((r) => r.message.content);
}

export function toolResults(cwd) {
  const out = [];
  for (const r of transcript(cwd).records) {
    if (r.type !== 'user' || !Array.isArray(r.message?.content)) continue;
    for (const c of r.message.content) {
      if (c.type !== 'tool_result') continue;
      const text = typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join('');
      out.push({ id: c.tool_use_id, text, isError: !!c.is_error });
    }
  }
  return out;
}

// Every tool call with its result, joined by id: what Claude Code asked to
// run and what it was told happened.
export function toolCalls(cwd) {
  const calls = [];
  for (const r of transcript(cwd).records) {
    if (r.type !== 'assistant' || !Array.isArray(r.message?.content)) continue;
    for (const c of r.message.content) if (c.type === 'tool_use') calls.push({ id: c.id, name: c.name, input: c.input });
  }
  const results = new Map(toolResults(cwd).map((t) => [t.id, t]));
  return calls.map((c) => ({ ...c, result: results.get(c.id) ?? null }));
}

export const REJECTED = /^The user doesn't want to proceed with this tool use\./;

// The status line's usage figures, read off a screen: "5h:95% w:34%".
export function usageOf(screen) {
  for (const l of screen.lines) {
    const m = /5h:(\d+)% w:(\d+)%/.exec(l);
    if (m) return { fiveHour: Number(m[1]), week: Number(m[2]) };
  }
  return null;
}

// The status line fills its usage in a moment after start, and is hidden
// while a dialog is up; this waits for it.
export async function readUsage(h, id) {
  const r = await h.until(id, (_, screen) => usageOf(screen), 20000, 250);
  return usageOf(r.screen);
}

export const modeRow = (screen) => screen.lines.slice(-3).map((l) => l.trim()).find((l) => /mode on|accept edits|auto mode/.test(l)) ?? null;

// Ends a run: every session and the holder, then the scratch root and the
// transcripts its sessions left in the seat's config dir. Evidence stays.
export async function finish(c, root, cwds) {
  const pids = (await c.call({ op: 'holder-list' })).sessions.map((s) => s.pid);
  await c.call({ op: 'holder-shutdown' }).catch(() => {});
  for (let i = 0; i < 50 && pids.some(alive); i++) await sleep(200);
  // Started through the shell, Claude Code outlives the pty's process for a
  // moment, and its SessionEnd hooks write into the root.
  for (let i = 0; i < 100 && runningWith(root).length; i++) await sleep(100);
  const left = [...pids.filter(alive), ...runningWith(root)];
  fs.rmSync(root, { recursive: true, force: true });
  forgetTranscripts(cwds);
  return { stillRunning: left };
}

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Removes what a scratch session leaves in the seat's config dir: its
// transcripts, and the trust its folder got in the seat's .claude.json,
// which claude-trust takes off under Claude Code's own lock. claude-trust
// handles work seats only, so on another seat that step does nothing.
export function forgetTranscripts(cwds) {
  const scratch = cwds.filter((cwd) => /-desk-surface-/.test(cwd.replace(/[^a-zA-Z0-9]/g, '-')));
  for (const cwd of scratch) fs.rmSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true, force: true });
  if (!scratch.length) return;
  try {
    execFileSync(path.join(import.meta.dirname, '../../claude/claude-trust'), ['forget', '--quiet', '--seat', process.env.CLAUDE_CONFIG_DIR, '--', ...scratch], { stdio: 'ignore' });
  } catch {}
}
