// The messages on disk (lib/messages.mjs says what one is): one file each in
// <state dir>/messages/, readable by the owner alone. The command
// (lib/message-cli.mjs), the window and the server all write them through
// this, each change under that message's lock and whole or not at all.
//
// While the owner edits one, its text is in <id>.edit.md (.txt for a mail)
// beside it, which the editor keeps saved: that file being there is what
// "being edited" means, across a restart of anything. `foldEdit` makes it a
// version. With <that file>.dropped beside it, the owner left the editor
// without keeping the edit, and <that file>.ready says that the editor takes
// typing (message.lua).
//
// Any session can write in the folder, so a file that is not a whole message
// under its own id is passed over and counted, never used.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as messages from './messages.mjs';

const LOCK_STALE_MS = 10000;
const LOCK_WAIT_MS = 2000;
// How long a placed, discarded or sent one is kept after it ended.
const KEEP_MS = 24 * 3600000;
const ID = /^[a-z0-9]{8,32}$/;

export const folder = (dir) => path.join(dir, 'messages');
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// `log(event, fields)` gets ids, counts and words of this code, never a
// text, a name or an address.
export function store(dir, { log = () => {}, now = Date.now } = {}) {
  const root = folder(dir);
  const file = (id) => {
    if (!ID.test(id ?? '')) throw new Error('that is not the id of a message');
    return path.join(root, `${id}.json`);
  };
  const read = (id) => {
    let m;
    try {
      m = JSON.parse(fs.readFileSync(file(id), 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      if (e.code) throw e;
    }
    if (!messages.valid(m, id)) throw new Error('the file of that message is damaged');
    return m;
  };
  const damaged = new Set();
  const need = (id) => {
    const m = read(id);
    if (!m) throw new Error('there is no such message: it may have been cleared away after it ended');
    return m;
  };
  const write = (at, text) => {
    const tmp = `${at}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, at);
  };
  const editFile = (m) => file(m.id).replace(/json$/, `edit.${m.via === 'mail' ? 'txt' : 'md'}`);
  const editing = (m) => fs.existsSync(editFile(m));
  const isDropped = (m) => fs.existsSync(`${editFile(m)}.dropped`);
  const clearEdit = (m) => ['', '.dropped', '.ready'].forEach((x) => fs.rmSync(`${editFile(m)}${x}`, { force: true }));
  // The message with its edit taken in.
  const folded = (m) => (editing(m) ? unwrap(messages.rewrite(m, { own: true, dropped: isDropped(m), base: messages.current(m).n, source: fs.readFileSync(editFile(m), 'utf8'), now: now() })) : m);

  function locked(id, fn, waitMs = LOCK_WAIT_MS) {
    const lock = `${file(id)}.lock`;
    for (const t0 = Date.now(); ; ) {
      try {
        fs.closeSync(fs.openSync(lock, 'wx', 0o600));
        break;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        try {
          if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
        } catch {}
        if (Date.now() - t0 >= waitMs) throw new Error('the message is being written by something else: try again');
        pause(20);
      }
    }
    try {
      return fn();
    } finally {
      fs.rmSync(lock, { force: true });
    }
  }
  // `fn` gets the message and returns the one to keep, or { refused }.
  // `after` runs once that is on disk.
  const change = (id, what, fn, { after = () => {}, waitMs } = {}) =>
    locked(id, () => {
      const was = need(id);
      const next = fn(was);
      if (next?.refused) {
        log('message', { id, what, refused: true });
        return next;
      }
      if (next !== was) {
        write(file(id), JSON.stringify(next));
        if (what) log('message', { id, what, via: next.via, version: messages.current(next)?.n, chars: messages.current(next)?.text.length });
      }
      after(next);
      return { message: next };
    }, waitMs);
  const stop = (m, more = {}) => {
    const refused = messages.refusal(m, { editing: editing(m), now: now(), ...more });
    return refused && { refused };
  };

  return {
    root,
    editFile,
    editing,
    isDropped,
    // How many pastes its editor has taken in, or null before it takes typing.
    taken(m) {
      try {
        const said = /^(\d+)\n/.exec(fs.readFileSync(`${editFile(m)}.ready`, 'utf8'));
        return said && Number(said[1]);
      } catch {
        return null;
      }
    },
    notReady: (m) => fs.rmSync(`${editFile(m)}.ready`, { force: true }),
    get: read,
    // How many files `all` passed over.
    damaged: () => damaged.size,
    all() {
      let names = [];
      try {
        names = fs.readdirSync(root);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      const list = [];
      for (const f of names) {
        const id = f.slice(0, -5);
        if (!f.endsWith('.json') || !ID.test(id)) continue;
        try {
          const m = read(id);
          if (m) list.push(m);
          damaged.delete(id);
        } catch {
          if (!damaged.has(id)) log('message-unreadable', { id });
          damaged.add(id);
        }
      }
      for (const id of damaged) if (!names.includes(`${id}.json`)) damaged.delete(id);
      return list.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
    },
    put(raw, { session = null, seat = null } = {}) {
      const r = messages.fromInput(raw, { id: crypto.randomBytes(6).toString('hex'), now: now(), session });
      if (r.error) return r;
      if (seat) r.message.seat = path.resolve(seat);
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      write(file(r.message.id), JSON.stringify(r.message));
      log('message', { id: r.message.id, what: 'put', via: r.message.via, version: 1, chars: r.message.versions[0].text.length });
      return r;
    },
    rewrite: (id, { by, base, source }) => change(id, 'rewritten', (m) => stop(m) ?? unwrap(messages.rewrite(m, { by, base, source, now: now() }))),
    // The owner opens it for editing: its file, the one already there kept.
    startEdit(id) {
      return locked(id, () => {
        let m = need(id);
        const no = messages.refusal(m, { own: true, now: now() });
        if (no) return { refused: no };
        // One left without being kept is a version of its own first.
        if (isDropped(m)) {
          m = folded(m);
          write(file(id), JSON.stringify(m));
          clearEdit(m);
        }
        if (!editing(m)) {
          write(editFile(m), messages.source(m));
          log('message', { id, what: 'editing' });
        }
        return { file: editFile(m) };
      });
    },
    // What was edited becomes the owner's version. Safe to do twice.
    foldEdit: (id, waitMs) => change(id, 'edited', (m) => (m.end ? m : folded(m)), { after: clearEdit, waitMs }),
    // One version back (-1) or forward (1).
    step: (id, by) => change(id, by < 0 ? 'undone' : 'redone', (m) => stop(m, { own: true }) ?? messages.step(m, by) ?? m),
    shown: (id, n) => change(id, null, (m) => (m.versions.some((x) => x.n === n && !x.shownAt) ? { ...m, versions: m.versions.map((x) => (x.n === n ? { ...x, shownAt: now() } : x)) } : m)),
    // `check` may refuse on the message as it is under the lock.
    placing: (id, placing, check = () => null) => change(id, placing ? `placing-${placing.state}` : 'placing-cleared', (m) => (m.end ? { refused: 'it has ended' } : check(m) ?? { ...m, placing: placing ?? undefined })),
    // `session`: a session says so, which it can't while the owner edits it or
    // it is being placed. An edit under way when it is discarded is taken in,
    // so undo brings it back.
    end: (id, state, { by = null, link = null, base = null, account = null, session = false } = {}) =>
      change(
        id,
        state,
        (m) => {
          const was = messages.current(m)?.n;
          if (m.end && !(m.end.state === 'placed' && state === 'sent')) return { refused: messages.refusal(m, { now: now() }) };
          const no = !m.end && (session || state === 'discarded') ? messages.refusal(m, { editing: session && editing(m), own: true, now: now() }) : null;
          if (no) return { refused: no };
          if (base && was !== base) return { refused: `it has changed: it is at version ${was} now, not ${base}. Read it again, and tell the owner if what you sent is not what stands there` };
          const kept = state === 'discarded' ? folded(m) : m;
          if (kept.refused) return kept;
          const { placing, ...rest } = kept;
          const next = { ...rest, end: { state, at: now(), ...(by ? { by } : {}), ...(link ? { link } : {}), ...(account ? { account } : {}) } };
          return state === 'sent' ? messages.emptied(next) : next;
        },
        { after: clearEdit },
      ),
    // `back`: its writer was told it was discarded, and is to hear of this.
    undiscard: (id) => change(id, 'undiscarded', (m) => (m.end?.state === 'discarded' ? { ...m, end: undefined, ...(m.end.told ? { back: true } : {}) } : { refused: 'it is no longer there to bring back' })),
    told: (id) => change(id, 'told', (m) => (m.end ? { ...m, end: { ...m.end, told: true } } : { ...m, back: undefined })),
    // Takes an ended one off the list.
    dismiss: (id) => change(id, 'dismissed', (m) => (m.end && !m.end.cleared ? { ...m, end: { ...m.end, cleared: true } } : m)),
    sweep() {
      for (const m of this.all()) {
        if (!m.end || now() - m.end.at < KEEP_MS) continue;
        clearEdit(m);
        fs.rmSync(file(m.id), { force: true });
        log('message', { id: m.id, what: 'cleared' });
      }
      // What a crash left: a write never finished, an edit of no message.
      for (const f of fs.existsSync(root) ? fs.readdirSync(root) : []) {
        const at = path.join(root, f);
        const age = Date.now() - (fs.statSync(at, { throwIfNoEntry: false })?.mtimeMs ?? Infinity);
        const orphan = /^[a-z0-9]{8,32}\.edit\./.test(f) && !fs.existsSync(path.join(root, `${f.split('.')[0]}.json`));
        if (age > KEEP_MS && (f.endsWith('.tmp') || orphan)) fs.rmSync(at, { force: true });
      }
    },
  };
}
const unwrap = (r) => r.message ?? r;
