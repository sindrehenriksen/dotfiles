// The window's side of messages (lib/messages.mjs) in the main process: which
// is open, whether the typing is in it, its editor, and what its keys do. The
// page (app/messages.js) draws what this sends and reports what it drew.
//
// Apart from the desk's own state (lib/desk.mjs) since a message holds no
// place: while the typing is in one, no card is typed into, and anything that
// moves the typing leaves it (`leave`), which ends an edit too: a message
// being edited takes no change from a session, and the owner has gone to ask
// for one.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { store } from '../lib/messages-file.mjs';
import { signature } from '../lib/signature.mjs';
import { callFor } from '../lib/placing.mjs';
import { EDITOR, EDITOR_READY_MS, changeWords, current, endedRows, nextId, placingState, webLink } from '../lib/messages.mjs';
import { CMD } from '../lib/mods.mjs';

const UNKNOWN_OP = /^unknown op/;
const WAITS_FOR_SERVER = `that needs the desk's new server: ${CMD} + u, then u`;
// An editor that ends this soon, not on being asked to, did not start.
const START_MS = 1500;
// A change the owner didn't make is on screen this long before a press places
// it: one sooner was meant for the text before.
const SETTLE_MS = 1000;
// An Esc this soon after an edit ends was meant for the editor.
const ESC_MS = 1000;
// Placing takes about five seconds; past this it is said to be slow.
const SLOW_MS = 10_000;
const SWEEP_EVERY_MS = 600_000;

// How long a page at work has to hand over the keys it got before an edit ends.
const PAGE_MS = 500;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
export const isEditor = (id) => typeof id === 'string' && id.startsWith(EDITOR);

// `request(msg, ms)` asks the server, or rejects without one; `say` shows a
// line in the stage's head; `untype` takes the typing from where it is and `back`
// puts it there again, once the message it went to is closed; `inList` says
// whether the topics' list has it; `openLink` opens one outside.
export function messagesMain({ dir, toPage, request, say, untype, back = () => {}, inList = () => false, openLink = () => {}, log = () => {}, now = Date.now }) {
  const s = store(dir, { log, now });
  // `sure`: it asks whether to place again one that may be there.
  const CALM = { note: null, calm: false, sure: false, gone: false, stray: null };
  let v = { open: null, typing: false, ...CALM };
  // { id, pty, size, at, held, ready, pastes, late, failed, ending }: `pty` null
  // until its editor runs; `held` what was typed until that takes typing and has
  // the `pastes` it was given (`ready`), `late` where it took too long and was
  // said to have; `ending` while it is being taken in, `shut` once no more goes in.
  let edit = null;
  const UNREADY = { pty: null, ready: false, pastes: 0, late: false };
  const begin = (id, held = []) => ({ id, size: null, at: 0, held, failed: false, ...UNREADY });
  // What is typed for an edit asked for while the last one is being taken in.
  let soon = null;
  let editEnded = 0;
  // Editors to end once there is a server again.
  const strays = new Set();
  // Edits not taken in yet, by message: why.
  const kept = new Map();
  let list = [];
  let order = [];
  let sig = { page: null, whole: null, error: null };
  // What the page was sent last, and what it said it drew: { id, call }.
  // `owned`: the owner made the change it draws next. `settles`: when one
  // they didn't make was drawn.
  let sent = null;
  let rev = 0;
  // Where the typing was in what the page was sent last, the first sending that
  // had it there, and the last one the page has drawn.
  let typedIn = null;
  let moved = 0;
  let seen = 0;
  let sentMessage = null;
  let drawn = null;
  let owned = false;
  let settles = 0;
  let swept = 0;
  let knows = false;

  const get = (id) => list.find((m) => m.id === id) ?? null;
  const op = async (msg, ms) => {
    const r = await request(msg, ms);
    if (!r.ok) throw new Error(UNKNOWN_OP.test(r.error) ? WAITS_FOR_SERVER : r.error);
    return r.result ?? {};
  };
  const isBusy = (m) => placingState(m, now()) === 'placing';

  function opened(m) {
    const placing = placingState(m, now());
    const editing = edit?.id === m.id;
    return {
      message: m,
      typing: v.typing,
      editing,
      pty: editing ? `${EDITOR}${m.id}` : null,
      kept: !editing && !m.end ? (kept.get(m.id) ?? null) : null,
      gone: v.gone,
      note: v.note,
      calm: v.calm,
      stray: v.stray,
      sure: v.sure && placing === 'unknown',
      placing,
      slow: placing === 'placing' && now() - m.placing.at > SLOW_MS,
      ...(m.via === 'mail' ? { signature: sig.page, signatureError: sig.error, signatureIs: sig.is } : {}),
    };
  }
  function push() {
    const m = v.open && get(v.open);
    const msg = { waiting: list.filter((x) => !x.end), ended: endedRows(list), damaged: s.damaged(), open: m ? opened(m) : null };
    const json = JSON.stringify(msg);
    if (json === sent) return;
    sent = json;
    sentMessage = m ? { m, sig: sig.whole } : null;
    toPage('messages', { ...msg, rev: ++rev });
    const at = msg.open?.typing ? `${v.open} ${msg.open.editing}` : null;
    if (at !== typedIn) (typedIn = at), (moved = rev);
  }
  function set(next) {
    v = { ...v, ...next };
    push();
  }
  // Closed, whoever did it: the typing in it goes back where it came from.
  function gone() {
    const { typing } = v;
    v = { open: null, typing: false, ...CALM };
    if (typing) back();
    push();
  }
  const note = (text, calm = false) => set({ note: text, calm });

  function readSignature() {
    try {
      const whole = signature(dir);
      sig = { page: whole?.page ?? null, whole, error: null, is: whole ? createHash('sha256').update(JSON.stringify(whole)).digest('hex').slice(0, 12) : null };
    } catch (e) {
      sig = { page: null, whole: null, error: e.message, is: null };
    }
  }
  function check() {
    if (now() - swept > SWEEP_EVERY_MS) {
      swept = now();
      s.sweep();
    }
    list = s.all();
    // An edit whose taking in failed, or that no window did.
    if (knows) {
      const left = list.filter((m) => m.id !== edit?.id && !strays.has(m.id) && !m.end && s.editing(m));
      for (const m of left) takeIn(m.id, 0);
      for (const id of kept.keys()) if (!left.some((m) => m.id === id)) kept.delete(id);
      if (left.length) list = s.all();
    }
    if (list.some((m) => m.via === 'mail' && !m.end)) readSignature();
    if (v.open && !get(v.open)) gone();
    push();
  }

  const shut = async (id) => {
    try {
      await op({ op: 'message-done', id }, 6000);
    } catch {
      strays.add(id);
    }
  };
  // Makes the edit a version, or keeps it and says why not.
  function takeIn(id, waitMs) {
    let why = null;
    try {
      why = s.foldEdit(id, waitMs).refused ?? null;
    } catch (e) {
      why = e.message;
    }
    if (why) kept.set(id, why);
    else kept.delete(id);
    return !why;
  }
  function fold(id) {
    const was = s.get(id);
    const dropped = !!was && s.isDropped(was);
    owned = true;
    if (takeIn(id) && dropped && v.open === id) v = { ...v, note: `That edit is dropped. ${CMD} + Shift + z brings it back.`, calm: true };
    check();
  }
  // Ends an edit. The editor stays on screen until its text is taken in, so
  // the one before is never shown as what stands.
  function done() {
    if (!edit) return undefined;
    const mine = edit;
    mine.ending ??= (async () => {
      // What was typed goes in first: what the page has yet to pass on, which it
      // has when it answers, and what is held.
      sent = null;
      push();
      for (const [want, until] = [rev, Date.now() + PAGE_MS]; seen < want && Date.now() < until; ) await pause(5);
      for (const until = Date.now() + EDITOR_READY_MS; mine.held.length && !mine.failed && Date.now() < until; ) await pause(10);
      mine.shut = true;
      await shut(mine.id);
      if (edit === mine) edit = null;
      editEnded = now();
      fold(mine.id);
      unheld(mine);
    })();
    return mine.ending;
  }

  const count = (held) => held.join('').replace(/\x1b\[20[01]~/g, '').length;
  const lost = (held) => `the ${count(held)} characters you typed are not in the text.`;
  // An edit that ended with typing still held: said, on the message or without it.
  function unheld({ id, held }) {
    if (!held.length) return;
    log('key-dropped', { id: `${EDITOR}${id}`, chars: count(held), reason: 'editor not ready' });
    const words = `The editor ended before it took all you typed: ${lost(held)}`;
    if (v.open === id) note(words);
    else say(words);
  }

  // The writer of a discarded one is told once the owner has left it, and
  // again if they bring it back after that.
  function tell(id) {
    const m = s.get(id);
    if ((m?.end?.state === 'discarded' && !m.end.told) || (m && !m.end && m.back)) op({ op: 'message-tell', id }).catch(() => {});
  }

  // Typing in the list, or in the one open before, goes along.
  async function show(id, asked) {
    const typing = asked || v.typing || inList();
    if (v.open === id) return typing ? enter() : undefined;
    const was = v.open;
    const ending = done();
    if (typing) enter();
    if (ending) await ending;
    const from = v.typing;
    set({ open: id, typing, ...CALM });
    if (typing && !from) untype();
    if (was) tell(was);
    log('message-open', { id, typing });
  }
  function enter() {
    if (!v.open || v.typing) return;
    set({ typing: true });
    untype();
  }
  async function leave() {
    if (!v.typing && !edit) return;
    set({ typing: false });
    await done();
  }
  async function close() {
    const { open } = v;
    if (!open) return;
    gone();
    await done();
    tell(open);
  }

  // Through the versions of the open one: `by` -1 back, 1 forward.
  async function step(by) {
    await done();
    const m = get(v.open);
    if (!m) return;
    if (m.end?.state === 'discarded') return by < 0 ? undiscard(m.id) : undefined;
    if (m.end || kept.has(m.id)) return;
    const r = s.step(m.id, by);
    if (r.refused) return note(`Not changed: ${r.refused}.`);
    if (current(r.message).n === current(m).n) return note(by < 0 ? 'This is the first version.' : 'This is the last version.', true);
    owned = true;
    v = { ...v, ...CALM };
    check();
  }
  function undiscard(id) {
    const r = s.undiscard(id);
    if (r.refused) return say(r.refused);
    if (v.open === id) v = { ...v, ...CALM };
    check();
    tell(id);
  }

  // The one the page drew, as it drew it: placing it is refused if it has
  // changed since (lib/message-server.mjs).
  async function place(m) {
    if (m.via === 'mail' && sig.error) return note(`The signature can't be read: ${sig.error}`);
    if (drawn?.id !== m.id || !isDeepStrictEqual(drawn.call, callFor(m, m.via === 'mail' ? sig.whole : null)) || now() - settles < SETTLE_MS) return note('Not placed: it changed just now. Read it, then press again.');
    set(CALM);
    try {
      const r = await op({ op: 'message-place', id: m.id, shown: drawn.call });
      if (r.refused) note(`Not placed: ${r.refused}.`);
    } catch (e) {
      note(`Not placed: ${e.message}`);
    }
    check();
  }

  const act = {
    async next() {
      const waiting = list.filter((m) => !m.end).map((m) => m.id);
      const ids = [...order.filter((id) => waiting.includes(id)), ...waiting.filter((id) => !order.includes(id))];
      const id = nextId(ids, v.open);
      if (!id) return say(v.open ? 'no other message is waiting' : 'no message is waiting');
      await show(id, true);
    },
    async edit() {
      if (soon) return;
      if (edit?.ending) (soon = []), await edit.ending;
      const held = soon ?? [];
      soon = null;
      const m = get(v.open);
      if (!m || m.end || edit || isBusy(m)) return held.length ? say(`It can't be edited now: ${lost(held)}`) : undefined;
      enter();
      edit = begin(m.id, held);
      kept.delete(m.id);
      set(CALM);
    },
    done,
    gone() {
      const m = get(v.open);
      if (m && !m.end && changeWords(m)?.gone) set({ gone: !v.gone });
    },
    back: () => step(-1),
    forward: () => step(1),
    // Of one that has ended: off the list.
    discard() {
      const m = get(v.open);
      if (!m || edit) return;
      if (m.end) return clear(m.id);
      const r = s.end(m.id, 'discarded');
      if (r.refused) return note(`Not discarded: ${r.refused}.`);
      set(CALM);
      check();
    },
    close: () => (v.sure ? set({ sure: false }) : close()),
    async place() {
      if (edit?.ending) await edit.ending;
      const m = get(v.open);
      if (!m || m.end || edit || isBusy(m)) return;
      if (kept.has(m.id)) return note('Not placed: your edit is not taken in yet.');
      if (placingState(m, now()) === 'unknown') return set({ sure: true });
      await place(m);
    },
    // The answer to whether to place it again.
    async again() {
      const m = get(v.open);
      if (m && !m.end && !edit && v.sure && placingState(m, now()) === 'unknown') await place(m);
    },
    // After no answer, the owner has looked, and it is there.
    there() {
      const m = get(v.open);
      if (!m || m.end || placingState(m, now()) !== 'unknown') return;
      s.end(m.id, 'placed');
      set(CALM);
      check();
    },
    link() {
      const m = get(v.open);
      const to = webLink(m?.end?.link ?? m?.link);
      if (to) openLink(to);
    },
  };
  async function clear(id) {
    if (v.open === id) await close();
    s.dismiss(id);
    check();
  }

  async function start(size) {
    const mine = edit;
    mine.size = size;
    mine.at = now();
    try {
      const r = await op({ op: 'message-edit', id: mine.id, ...size });
      if (r.refused) throw new Error(r.refused);
      if (edit !== mine) return;
      const watched = await request({ op: 'watch', id: r.pty });
      if (!watched.ok) throw new Error(watched.error);
      // One that was running already has its old size.
      request({ op: 'resize', id: r.pty, ...mine.size }).catch(() => {});
      if (edit !== mine) return;
      mine.pty = r.pty;
      if (v.note) set({ note: null });
      await takesTyping(mine);
    } catch (e) {
      mine.failed = true;
      if (edit !== mine || mine.ending) return;
      const held = mine.held.splice(0);
      // What did start is not left to run on.
      await done();
      note(`It can't be edited now: ${e.message}${held.length ? `, and ${lost(held)}` : ''}`);
    }
  }
  const isPaste = (data) => data.endsWith('\x1b[201~');
  const lateNote = (held) => note(`The editor takes no typing yet. ${held.length ? `What you type is kept and goes in when it does; ${CMD} + s ends the edit without it.` : 'What you press goes to it as it is.'}`);
  // Gives the editor what was held once it takes typing, in order: what comes
  // after a paste once that is in the text.
  async function takesTyping(mine) {
    while (edit === mine && !mine.ready) {
      const r = await op({ op: 'message-ready', id: mine.id, pastes: mine.pastes }, EDITOR_READY_MS + 2000);
      if (edit !== mine || r.gone) return;
      if (!r.ready) {
        if (!mine.late) lateNote(mine.held);
        mine.late = true;
        continue;
      }
      if (mine.late) set({ note: null });
      mine.late = false;
      mine.pastes = r.pastes ?? 0;
      mine.ready = true;
      while (mine.ready && mine.held.length) hand(mine, mine.held.shift());
    }
  }
  function hand(mine, data) {
    if (isPaste(data)) (mine.ready = false), mine.pastes++;
    keys(data);
  }
  const keys = (data) => {
    const { pty } = edit;
    const lost = (why, text) => {
      log('key-dropped', { id: pty, chars: data.length, reason: why });
      if (edit?.pty === pty) note(text);
    };
    return request({ op: 'keys', id: pty, data }).then(
      (r) => r.ok || lost(r.error, `What you type isn't taken: ${r.error}`),
      () => lost('no server', 'The desk\'s server is down: what you type isn\'t taken. It is on its way back.'),
    );
  };

  const typed = (data) => {
    if (soon) soon.push(data);
    if (soon || !edit || edit.shut) return;
    const mine = edit;
    if (mine.ready) {
      hand(mine, data);
      // With no server, the edit goes on from here when there is one again.
      if (!mine.ready) takesTyping(mine).catch(() => {});
    } else if (mine.late && !mine.held.length && !isPaste(data)) {
      // It may be asking something, which a key answers.
      keys(data);
    } else {
      mine.held.push(data);
      if (mine.late && mine.held.length === 1) lateNote(mine.held);
    }
  };

  return {
    check,
    // What the typing is in: null, 'read' or 'edit'.
    mode: () => (!knows || !v.typing || !v.open ? null : soon || (edit && !edit.ending) ? 'edit' : 'read'),
    open: () => (knows ? v.open : null),
    // Whether it asks if it was placed.
    unknown: () => !!get(v.open) && placingState(get(v.open), now()) === 'unknown',
    // Said while keys come that are no use to it, or null.
    stray: (text) => v.stray !== text && set({ stray: v.open ? text : null }),
    // Whether the page has yet to draw where the typing now is: what is typed
    // meanwhile it would take for something else.
    behind: () => knows && (moved > seen || !!soon),
    leave,
    enter,
    // One of its keys (`key`), or a click on what says the same. What it does to
    // where the typing is, it has done when this returns.
    act(what, { key = false } = {}) {
      if (!knows) return say('messages show once the window has started again');
      if (key && what === 'close' && !v.sure && (edit?.ending || now() - editEnded < ESC_MS)) return undefined;
      return (async () => act[what]?.())().catch((e) => {
        log('message-error', { what, error: e.code ?? e.name });
        note(`That did not work: ${e.message}`);
      });
    },
    // The page has loaded and can draw messages; one of before them never
    // says so.
    loaded() {
      knows = true;
      seen = rev;
      sent = null;
      drawn = null;
      if (!v.open) {
        const m = s.all().find((x) => !x.end && s.editing(x) && !s.isDropped(x));
        if (m) {
          edit = begin(m.id);
          v = { ...v, open: m.id };
        }
      } else if (edit) edit = { ...edit, ...UNREADY, size: null };
      check();
    },
    // There is a server (again): its views were lost with the last one.
    async attached() {
      for (const id of [...strays]) {
        strays.delete(id);
        if (edit?.id !== id) await shut(id);
      }
      for (const m of s.all()) if (m.id !== v.open) tell(m.id);
      if (edit?.size && !edit.ending) {
        Object.assign(edit, UNREADY);
        await start(edit.size);
      }
    },
    // From the page: { what, … }.
    page(m) {
      if (!m || typeof m !== 'object') return;
      if (m.what === 'ready') this.loaded();
      else if (m.what === 'has') seen = Number(m.rev);
      else if (m.what === 'order' && Array.isArray(m.ids)) order = m.ids.filter((x) => typeof x === 'string');
      else if (m.what === 'open') show(String(m.id), false);
      else if (m.what === 'paste' && typeof m.text === 'string') typed(`\x1b[200~${m.text.replace(/\x1b/g, '').replace(/\r?\n/g, '\r')}\x1b[201~`);
      else if (m.what === 'enter') enter();
      else if (m.what === 'leave') leave();
      else if (m.what === 'undo-row' && get(m.id)) undiscard(m.id);
      else if (m.what === 'clear-row' && get(m.id)?.end) clear(m.id);
      else if (m.what === 'drawn') {
        const is = sentMessage;
        if (!is || m.rev !== rev || is.m.id !== m.id || !current(is.m)) return;
        const call = callFor(is.m, is.sig);
        if (drawn?.id === m.id && !isDeepStrictEqual(drawn.call, call) && !owned) settles = now();
        drawn = { id: m.id, call };
        owned = false;
        const { n, shownAt } = current(is.m);
        if (!shownAt && !is.m.end) s.shown(m.id, n), check();
      } else if (m.what === 'size' && edit) {
        const size = { cols: Number(m.cols), rows: Number(m.rows) };
        if (!Object.values(size).every((n) => Number.isInteger(n) && n > 1 && n < 1000)) return;
        if (!edit.size) start(size);
        else {
          edit.size = size;
          if (edit.pty) request({ op: 'resize', id: edit.pty, ...size }).catch(() => {});
        }
      } else if (Object.hasOwn(act, m.what)) return this.act(m.what);
    },
    // Typing for the editor, the page's or what came before the page had it.
    type: typed,
    input: (id, data) => edit && id === `${EDITOR}${edit.id}` && typed(data),
    // A pty event the page gets too: the editor ended, by :q or otherwise.
    event(m) {
      if (!edit || edit.ending || m.id !== edit.pty || (m.ev !== 'exit' && m.ev !== 'gone')) return;
      const mine = edit;
      edit = null;
      editEnded = now();
      if (m.ev === 'exit' && m.exitCode && now() - mine.at < START_MS) v = { ...v, note: 'The editor did not start: nvim ended at once.', calm: false };
      fold(mine.id);
      unheld(mine);
    },
  };
}
