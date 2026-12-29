// Reads the cloud sessions of lib/cloud.mjs, for the server: one headless
// Claude Code run at a time, on the session's account, whose mod (cloud-mod/)
// calls the one tool that lists a session's events. It costs nothing, as long
// as no model is asked: the run names one that does not exist, so where the
// mod fails to load and "/desk-cloud" goes to the model as a prompt, the model
// call fails.
//
// What is kept of each session is a file of its own, <dir>/cloud/view-<id>.json,
// which its terminal shows (cloud-view.mjs) and a restart starts from. The log
// never holds any of it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { environment, run as headless } from './headless.mjs';
import { writeWhole } from './restore.mjs';
import { sessionsOf, due, after, EVERY_MS } from './cloud.mjs';

const MOD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cloud-mod');
// A run takes about 5 seconds, a few pages more.
const RUN_MS = 45000;
export const NO_MODEL = 'desk-no-model';
const TOOL = 'mcp__claude-code-remote__list_events';
// An event id, as it goes into the command line.
const EVENT_ID = /^[A-Za-z0-9_-]+$/;

export const viewFile = (dir, id) => path.join(dir, 'cloud', `view-${id}.json`);
export const args = (id, { mod = MOD, after: from } = {}) => ['-p', `/desk-cloud ${id}${EVENT_ID.test(from ?? '') ? ` ${from}` : ''}`, '--plugin-dir', mod, '--setting-sources', 'project', '--allowedTools', TOOL, '--permission-mode', 'dontAsk', '--no-session-persistence', '--model', NO_MODEL];

// `list`: the setting as it stands. `inFront`: whether a window is open and in
// front, the only time anything is read; `every`: how often a session is read,
// by its id; `closed`: whether its terminal was closed, which leaves it unread;
// `clock`: the window's, written with what is kept. `tick` starts
// the read that is due, if none is under way, and gives its promise (else
// null).
export function cloudReader({ dir, list, inFront, log, every = () => EVERY_MS, closed = () => false, clock = () => undefined, bin = 'claude', env = process.env, runMs = RUN_MS, now = Date.now }) {
  const cwd = path.join(dir, 'cloud');
  // The one file of before, which held the last messages.
  fs.rmSync(path.join(dir, 'cloud.json'), { force: true });
  const records = new Map();
  let running = false;
  // Aborted when the server ends: a run does not outlive it.
  const ending = new AbortController();

  function record(id) {
    if (!records.has(id)) {
      try {
        const { version, clock: _, ...kept } = JSON.parse(fs.readFileSync(viewFile(dir, id), 'utf8'));
        records.set(id, kept);
      } catch {}
    }
    return records.get(id);
  }

  function save(id) {
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    writeWhole(viewFile(dir, id), JSON.stringify({ version: 1, clock: clock(), ...records.get(id) }));
  }

  // { pages, fresh } of the answer, or { outcome, why }.
  async function ask({ id, configDir }) {
    // Named for its session, so a run left from before answers for no other.
    const answer = path.join(cwd, `answer-${id}.json`);
    // Claude Code would make one that is not there, with no login.
    if (!fs.existsSync(configDir)) return { outcome: 'no-config-dir', why: `there is no ${configDir}` };
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    fs.rmSync(answer, { force: true });
    const ran = await headless(bin, args(id, { after: record(id)?.lastId }), { cwd, env: environment(path.resolve(configDir), env, { DESK_CLOUD_DIR: cwd }), runMs, signal: ending.signal });
    let got = null;
    try {
      got = JSON.parse(fs.readFileSync(answer, 'utf8'));
    } catch {}
    fs.rmSync(answer, { force: true });
    if (ran.error) return { outcome: 'no-start', why: `claude could not be started (${ran.error.code ?? ran.error.name})` };
    if (!got && ran.timedOut) return { outcome: 'timeout', why: `no answer in ${Math.round(runMs / 1000)} s` };
    if (!got) return { outcome: 'no-answer', why: 'Claude Code ended without an answer' };
    if (typeof got.failed === 'string') return { outcome: 'refused', why: got.failed || 'the call failed' };
    return { pages: got.pages, fresh: !!got.fresh };
  }

  async function read(session, listed) {
    const t0 = now();
    let got;
    try {
      got = await ask(session);
    } catch (e) {
      got = { outcome: 'no-start', why: `the read could not be run (${e.code ?? e.name})` };
    }
    if (ending.signal.aborted) return;
    const next = { ...after(record(session.id), got, now()), configDir: session.configDir };
    // One that left the setting while it was read has nothing kept.
    if (!listed().some((s) => s.id === session.id)) return;
    records.set(session.id, next);
    const outcome = got.outcome ?? (next.fails ? 'no-events' : next.unseenAt ? 'unseen' : 'ok');
    log('cloud-read', { id: session.id, ms: now() - t0, outcome, state: outcome === 'ok' ? next.state : undefined, events: next.events?.length, fresh: got.fresh || undefined });
    save(session.id);
  }

  const listed = () => sessionsOf(list()).sessions;
  return {
    record,
    tick() {
      if (running || ending.signal.aborted || !inFront()) return null;
      const sessions = listed().filter((s) => !closed(s.id));
      const next = due(sessions, Object.fromEntries(sessions.map((s) => [s.id, record(s.id)])), now(), every);
      if (!next) return null;
      running = true;
      return read(next, listed)
        .catch((e) => log('cloud-read-failed', { error: e.code ?? e.name }))
        .finally(() => (running = false));
    },
    stop: () => ending.abort(),
    // Drops what is kept of every session not among `sessions`.
    prune(sessions) {
      const keep = new Set(sessions.map((s) => `view-${s.id}.json`));
      for (const f of fs.existsSync(cwd) ? fs.readdirSync(cwd) : []) if (f.startsWith('view-') && !keep.has(f)) fs.rmSync(path.join(cwd, f), { force: true });
      for (const id of records.keys()) if (!keep.has(`view-${id}.json`)) records.delete(id);
    },
  };
}
