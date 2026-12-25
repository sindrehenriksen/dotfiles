// What the server does for a message (lib/messages.mjs): its editor, placing
// it as a draft, and telling the session that wrote it that it was
// discarded. The rest is the window's, on the files.
//
// The editor is a pty like any other to the holder, but it has no place: the
// server keeps it apart from the sessions (`aside`), so no list, search,
// restore, restart or round of the places meets it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { store } from './messages-file.mjs';
import { EDITOR, EDITOR_READY_MS, problems, refusal } from './messages.mjs';
import { signature } from './signature.mjs';
import * as placings from './placing.mjs';
import { baseEnv } from './launch.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(root, 'message.lua');
// The key that saves and ends it (message.lua), as a terminal sends it.
const FINISH = '\x1b[24;6~';
// Before the owner's config and the file: a line of a message that reads as
// an editor's settings is text.
const NO_MODELINES = 'set nomodeline modelines=0 | autocmd BufReadPre * setlocal nomodeline';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const isEditor = (id) => id.startsWith(EDITOR);

const children = (pid) => new Promise((done) => execFile('/usr/bin/pgrep', ['-P', String(pid)], (_e, out) => done(String(out ?? '').split('\n').filter(Boolean).map(Number))));
const signalled = (pid, signal) => {
  try {
    return process.kill(pid, signal);
  } catch {
    return false;
  }
};

// `attach(id)` takes a pty of the holder's `h` into `aside`; `type(id, data)`
// types into one of those, after what is on its way there; `seats()` are the
// Claude accounts' config dirs the desk knows; `launch()` is
// <state dir>/launch.json's.
export function messageOps({ dir, h, attach, aside, type, seats, launch, log, env = process.env }) {
  const s = store(dir, { log });
  const claudeBin = env.DESK_SURFACE_CLAUDE_BIN;
  const queueBin = env.DESK_SURFACE_QUEUE_BIN || path.join(root, '..', 'claude', 'desk-queue');
  const starting = new Map();

  async function forget(id) {
    aside.delete(id);
    await h.request({ op: 'forget', id }).catch(() => {});
  }

  const isUp = (pty) => aside.has(pty) && !aside.get(pty).exited;
  // How many pastes message `id`'s editor has taken in, asked until it takes
  // typing and has `pastes` of them; null if `ms` pass first. One line sent before is cut at 1,024 bytes: the terminal is still in
  // line mode, and drops what its buffer has no room for.
  async function taken(id, pastes, ms) {
    for (const until = Date.now() + ms; isUp(`${EDITOR}${id}`); await sleep(10)) {
      const m = s.get(id);
      const n = m ? s.taken(m) : null;
      if (n != null && n >= pastes) return n;
      if (Date.now() > until) break;
    }
    return null;
  }
  // Ends an editor, asked to first with `asking`. nvim edits in a child of the
  // process in the terminal, which passes no signal on and lingers a second
  // after it.
  async function end(pty, asking) {
    const kids = isUp(pty) ? await children(aside.get(pty).meta.pid) : [];
    // Without a child to be seen, the terminal's own end tells.
    const runs = () => (kids.length ? kids.some((pid) => signalled(pid, 0)) : isUp(pty));
    const each = (signal) => async () => kids.forEach((pid) => signalled(pid, signal));
    // The key comes after all that was typed, and a busy machine takes its time
    // with a long paste: ended before the key's turn, the rest of it is lost.
    const steps = [...(asking ? [[() => type(pty, FINISH), 3000], [each('SIGUSR1'), 1000]] : []), [each('SIGKILL'), 1000]];
    for (const [ask, ms] of steps) {
      if (!runs()) break;
      await ask().catch(() => {});
      for (const until = Date.now() + ms; runs() && Date.now() < until;) await sleep(10);
    }
    if (isUp(pty)) await h.request({ op: 'kill', id: pty, signal: 'SIGKILL' }).catch(() => {});
    for (let t = 0; t < 1000 && isUp(pty); t += 10) await sleep(10);
    await forget(pty);
  }

  async function edit({ id, cols, rows }) {
    const pty = `${EDITOR}${id}`;
    const was = s.get(id);
    // One left on a file that has been taken in since has an old text.
    if (was && isUp(pty) && !s.editing(was)) await end(pty, false);
    const r = s.startEdit(id);
    if (r.refused) return r;
    if (isUp(pty)) return { pty };
    await forget(pty);
    s.notReady(was);
    const cfg = launch();
    // The server's PATH is the login shell's (lib/client.mjs).
    const started = await h.request({
      op: 'spawn',
      id: pty,
      file: '/usr/bin/env',
      args: ['nvim', '-n', '-i', 'NONE', '--cmd', NO_MODELINES, '-S', SCRIPT, '--', r.file],
      cwd: path.dirname(r.file),
      env: { ...baseEnv(env), PATH: env.PATH, ...cfg.env },
      cols,
      rows,
    });
    if (!started.ok) throw new Error(started.error);
    await attach(pty);
    log('message', { id, what: 'editor-start', pid: started.session.pid });
    return { pty };
  }

  async function settled({ id, via, seat }, at, r) {
    log('message-place', { id, via, outcome: r.state, ms: Date.now() - at });
    const account = r.seat && seat && r.seat !== seat ? path.basename(r.seat) : null;
    if (r.state === 'placed') s.end(id, 'placed', { link: r.link, account });
    else s.placing(id, { state: r.state, at, ...(r.why ? { why: r.why } : {}) });
  }

  return {
    // Its editor, started on its file, or the one already on it.
    edit(msg) {
      if (!starting.has(msg.id)) starting.set(msg.id, edit(msg).finally(() => starting.delete(msg.id)));
      return starting.get(msg.id);
    },
    async ready({ id, pastes = 0 }) {
      await starting.get(id)?.catch(() => {});
      const n = await taken(id, pastes, EDITOR_READY_MS);
      return { ready: n != null, pastes: n, gone: !isUp(`${EDITOR}${id}`) };
    },
    // Ends its editor: asked to save and quit once it has taken what was
    // typed, then made to. The file is saved at every change besides.
    async done({ id }) {
      await starting.get(id)?.catch(() => {});
      await end(`${EDITOR}${id}`, true);
      return {};
    },
    exited: (id) => forget(id),
    // `shown`: the call as the window makes it from what it drew
    // (placing.mjs, callFor). Answers once it is under way; how it went is
    // written to the message.
    place({ id, shown }) {
      const run = placings.newRun();
      const at = Date.now();
      let call = null;
      const r = s.placing(id, { state: 'placing', at, run }, (m) => {
        const no = refusal(m, { editing: s.editing(m), own: true, now: at }) ?? problems(m)[0];
        if (no) return { refused: no };
        call = placings.callFor(m, m.via === 'mail' ? signature(dir) : null);
        return isDeepStrictEqual(call, shown) ? null : { refused: 'it has changed since you were shown it: look again' };
      });
      if (r.refused) return r;
      const m = r.message;
      const all = seats();
      // The default account's folder is known without a session of the desk on it.
      const known = m.seat && (all.includes(m.seat) || (m.seat === path.join(env.HOME || os.homedir(), '.claude') && fs.existsSync(m.seat)));
      const mine = known ? [m.seat] : [];
      placings
        .place({ dir, run, via: m.via, call, shown, seats: [...mine, ...all.filter((x) => x !== m.seat)], ...(claudeBin ? { bin: claudeBin } : {}), env })
        .catch((e) => (log('message-place-error', { id, error: e.code ?? e.name }), { state: 'unknown' }))
        .then((out) => settled(m, at, out))
        .catch((e) => log('message-place-error', { id, error: e.code ?? e.name }));
      return {};
    },
    // Runs an earlier server left under way.
    async recover() {
      const all = s.all();
      placings.tidy(dir, all.filter((m) => !m.end && m.placing?.state === 'placing').map((m) => m.placing.run));
      for (const m of all) {
        if (m.end || m.placing?.state !== 'placing' || !m.placing.run) continue;
        for (let r; !r; ) {
          r = placings.settle(dir, m.placing, m.via, Date.now());
          if (r) await settled(m, m.placing.at, r);
          else await sleep(1000);
        }
      }
    },
    // Tells the writer it was discarded, or brought back after that. At its
    // next prompt, so it starts no turn there.
    tell({ id }) {
      const m = s.get(id);
      const back = !m?.end && !!m?.back;
      if (!back && (m?.end?.state !== 'discarded' || m.end.told)) return {};
      s.told(id);
      if (!m.session) return {};
      const what = `the ${m.via === 'mail' ? 'mail' : 'Slack message'} you put in the desk (${m.id}: "${m.title}")`;
      return new Promise((resolve) => {
        const child = spawn('/bin/bash', [queueBin, 'put', m.session, '-', '--from', 'desk', '--anyway'], { env, stdio: ['pipe', 'ignore', 'ignore'], timeout: 20000 });
        const done = (code) => (log('message', { id, what: 'writer-told', code }), resolve({}));
        child.on('error', (e) => done(e.code));
        child.on('exit', done);
        child.stdin.on('error', () => {});
        child.stdin.end(back ? `The owner brought back ${what}, which they had discarded. It waits in their list again.\n` : `The owner discarded ${what}. Don't write it again unless they ask.\n`);
      });
    },
  };
}
