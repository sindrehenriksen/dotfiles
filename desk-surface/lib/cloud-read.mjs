// Reads the cloud sessions of lib/cloud.mjs, for the server: one headless
// Claude Code run at a time, on the session's account, whose mod (cloud-mod/)
// calls the one tool that lists a session's events. It costs nothing, as long
// as no model is asked: the run names one that does not exist, so where the
// mod fails to load and "/desk-cloud" goes to the model as a prompt, the model
// call fails.
//
// What was read is kept in <dir>/cloud.json, the last message with it, so a
// restart shows it. The log never holds any of that.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { environment, run as headless } from './headless.mjs';
import { sessionsOf, due, after } from './cloud.mjs';

const MOD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cloud-mod');
// A run takes about 5 seconds.
const RUN_MS = 45000;
export const NO_MODEL = 'desk-no-model';
const TOOL = 'mcp__claude-code-remote__list_events';

export const args = (id, mod = MOD) => ['-p', `/desk-cloud ${id}`, '--plugin-dir', mod, '--setting-sources', 'project', '--allowedTools', TOOL, '--permission-mode', 'dontAsk', '--no-session-persistence', '--model', NO_MODEL];

// `list`: the setting as it stands. `inFront`: whether a window is open and in
// front, the only time anything is read. `tick` starts the read that is due,
// if none is under way, and gives its promise (else null).
export function cloudReader({ dir, list, inFront, log, bin = 'claude', env = process.env, runMs = RUN_MS, now = Date.now }) {
  const file = path.join(dir, 'cloud.json');
  const cwd = path.join(dir, 'cloud');
  let records = {};
  try {
    records = JSON.parse(fs.readFileSync(file, 'utf8')).sessions ?? {};
  } catch {}
  let running = false;
  // Aborted when the server ends: a run does not outlive it.
  const ending = new AbortController();

  function save(sessions) {
    records = Object.fromEntries(sessions.flatMap((s) => (records[s.id] ? [[s.id, records[s.id]]] : [])));
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, sessions: records }), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  function prune(sessions) {
    if (Object.keys(records).every((id) => sessions.some((s) => s.id === id))) return;
    try {
      save(sessions);
    } catch (e) {
      log('cloud-read-failed', { error: e.code ?? e.name });
    }
  }

  // { text } or { unseen } of the answer, or { outcome, why }.
  async function ask({ id, configDir }) {
    // Named for its session, so a run left from before answers for no other.
    const answer = path.join(cwd, `answer-${id}.json`);
    // Claude Code would make one that is not there, with no login.
    if (!fs.existsSync(configDir)) return { outcome: 'no-config-dir', why: `there is no ${configDir}` };
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    fs.rmSync(answer, { force: true });
    const ran = await headless(bin, args(id), { cwd, env: environment(path.resolve(configDir), env, { DESK_CLOUD_DIR: cwd }), runMs, signal: ending.signal });
    let got = null;
    try {
      got = JSON.parse(fs.readFileSync(answer, 'utf8'));
    } catch {}
    fs.rmSync(answer, { force: true });
    if (ran.error) return { outcome: 'no-start', why: `claude could not be started (${ran.error.code ?? ran.error.name})` };
    if (!got && ran.timedOut) return { outcome: 'timeout', why: `no answer in ${Math.round(runMs / 1000)} s` };
    if (!got) return { outcome: 'no-answer', why: 'Claude Code ended without an answer' };
    if (typeof got.failed === 'string') return { outcome: 'refused', why: got.failed || 'the call failed' };
    return got.unseen ? { outcome: 'unseen', unseen: true } : { text: got.text };
  }

  async function read(session, sessions) {
    const t0 = now();
    let got;
    try {
      got = await ask(session);
    } catch (e) {
      got = { outcome: 'no-start', why: `the read could not be run (${e.code ?? e.name})` };
    }
    if (ending.signal.aborted) return;
    records[session.id] = { ...after(records[session.id], got, now()), configDir: session.configDir };
    const outcome = got.outcome ?? (records[session.id].fails ? 'no-events' : 'ok');
    log('cloud-read', { id: session.id, ms: now() - t0, outcome, state: outcome === 'ok' ? records[session.id].state : undefined });
    save(sessions);
  }

  return {
    tick() {
      if (running || ending.signal.aborted || !inFront()) return null;
      const { sessions } = sessionsOf(list());
      const next = due(sessions, records, now());
      if (!next) return null;
      running = true;
      return read(next, sessions)
        .catch((e) => log('cloud-read-failed', { error: e.code ?? e.name }))
        .finally(() => (running = false));
    },
    stop: () => ending.abort(),
    // What the window draws, or null with nothing configured.
    payload() {
      const { sessions, problems } = sessionsOf(list());
      prune(sessions);
      if (!sessions.length && !problems.length) return null;
      return { rows: sessions.map(({ id, name }) => ({ ...records[id], id, name })), problems };
    },
  };
}
