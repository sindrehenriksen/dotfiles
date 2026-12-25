// The stage: the window's terminal for the session in focus.

// The server's own headless terminal already answers a session's terminal
// queries (cursor position, device attributes, colours). The stage terminal
// answers them too, and those answers must not reach the pty a second time,
// so what the stage emits is filtered to what the owner did: keys, pastes,
// focus changes and mouse reports.
const REPORTS = [
  /^\x1b\[\d+;\d+R$/, // cursor position (also Ctrl+F3 in xterm's encoding; F3 is not used here)
  /^\x1b\[[?>][\d;]*c$/, // device attributes
  /^\x1b\]\d+;rgb:[0-9a-f/]+(?:\x07|\x1b\\)$/i, // colour
  /^\x1b\[\??[\d;]+\$y$/, // mode
  /^\x1bP[\s\S]*\x1b\\$/, // version, setting
  /^\x1b\[\d+;\d+;\d+t$/, // window and text area size
];

export function isReport(data) {
  return REPORTS.some((re) => re.test(data));
}

// Columns and rows that fit `box` (px) at `cell` (px per character).
export function fit(box, cell) {
  return {
    cols: Math.max(20, Math.floor(box.width / cell.width)),
    rows: Math.max(5, Math.floor(box.height / cell.height)),
  };
}

// The size a terminal's pty is given. One whose card shows its screen is
// drawn for that card, so an editor wraps its lines at the card's width and
// fills it from the top rather than showing the stage's screen re-flowed,
// and a session's screen shows whole: any terminal while its card is open
// (lib/desk.mjs, isOpen). The page measures a card only while it is open
// (app/renderer.js, measureCards), so a measured card is one that is; a
// closed card's pty keeps the stage's size, ready to be staged without a
// redraw. On the stage, and without a measured card, it is the stage's
// size.
//
//   grid     the stage's { cols, rows }
//   card     its card's { cols, rows } as the page measured them, or null
export function ptySize({ id, stage, grid, card }) {
  if (!grid) return null;
  return id === stage || !card ? grid : card;
}

// What each running terminal's pty is sent (`send`, by id), and the size the
// page's terminal for it takes (`show`). With `keep` (the topics view, which
// shows no closed cards), a terminal neither on the stage nor in a shown card
// is sent nothing and stays as it is: a resize disturbs what runs there, and
// it takes the stage's size when it is staged.
//
//   terms    the running terminals, each { id, cols, rows } as its pty is now
//   cards    { id: { cols, rows } } of the cards shown, as the page measured
export function ptySizes({ terms, stage, grid, cards, keep = false }) {
  const send = {};
  const show = {};
  for (const { id, cols, rows } of terms) {
    const card = cards[id] ?? null;
    if (keep && id !== stage && !card) show[id] = { cols, rows };
    else {
      const size = ptySize({ id, stage, grid, card });
      if (size) send[id] = show[id] = size;
    }
  }
  return { send, show };
}

// Where in a ring the pty changed size, so that a window replaying it
// draws each stretch at the size it was written at: a shell's output and
// its prompt, redrawn at each resize, garble when replayed at one size.
// `known` is the server's record, [{ at, cols, rows }] with `at` the pty's
// output count from which that size held; `out` the count at the ring's end
// and `length` the ring's. Offsets into the ring, the first at 0 with the
// size the ring starts at, as far as the record reaches back; [] when it
// does not reach the ring at all.
export function ringSizes(known, out, length) {
  const start = out - length;
  const res = [];
  for (const k of known) {
    const at = k.at - start;
    if (at >= length) break;
    if (at <= 0) res.splice(0, res.length, { at: 0, cols: k.cols, rows: k.rows });
    else res.push({ at, cols: k.cols, rows: k.rows });
  }
  return res;
}

// Typing that arrives while a new terminal is being made (Cmd + t, until the
// terminal exists): held, then sent on to the new terminal in order, never to the
// terminal staged before it. `hold` says whether it took the input.
export function typeahead() {
  let held = null;
  return {
    start: () => void (held = []),
    hold: (data) => held !== null && (held.push(data), true),
    end: () => {
      const out = held ?? [];
      held = null;
      return out;
    },
  };
}

// Typing that arrives while it cannot be sent: the server gone (an update
// restarting it, a crash), or back but its terminals not yet watched
// again. Held per terminal in the order typed, and sent there once it can
// be, so nothing typed in that gap is lost or reordered. Bounded, since a
// server that stays away should not get a minute-old Return: past
// `maxChars` held in all, what comes after is lost until the queue is sent,
// keeping what was typed before it; past `maxMs` since it was typed, a
// chunk is lost. Each loss is returned, by terminal and count, for the
// window to say.
export function backlog({ maxChars = 4096, maxMs = 60000 } = {}) {
  let held = [];
  let chars = 0;
  // Terminals whose typing overflowed, cut off until the queue is sent.
  let full = new Map();
  const lost = (list) => {
    const by = new Map();
    for (const x of list) by.set(x.id, (by.get(x.id) ?? 0) + x.data.length);
    return [...by].map(([id, n]) => ({ id, chars: n }));
  };
  const expire = (now) => {
    const old = held.filter((x) => now - x.at > maxMs);
    if (!old.length) return [];
    held = held.filter((x) => now - x.at <= maxMs);
    chars = held.reduce((n, x) => n + x.data.length, 0);
    return lost(old);
  };
  return {
    has: (id) => held.some((x) => x.id === id) || full.has(id),
    size: () => held.length,
    // Holds `data` for `id`; returns what was lost, [] when nothing.
    push(id, data, now = Date.now()) {
      const gone = expire(now);
      if (full.has(id) || chars + data.length > maxChars) {
        full.set(id, (full.get(id) ?? 0) + data.length);
        return gone;
      }
      held.push({ id, data, at: now });
      chars += data.length;
      return gone;
    },
    // What can go now, in order, for the terminals `ready(id)` takes, and
    // what is lost: expired, cut off by the bound, or for a terminal that
    // is not ready (`final`, once the window knows it never will be).
    take(ready, { now = Date.now(), final = false } = {}) {
      const out = { send: [], lost: expire(now) };
      const keep = [];
      for (const x of held) {
        if (ready(x.id)) out.send.push({ id: x.id, data: x.data, ms: now - x.at });
        else keep.push(x);
      }
      if (final) out.lost.push(...lost(keep));
      held = final ? [] : keep;
      chars = held.reduce((n, x) => n + x.data.length, 0);
      for (const [id, n] of full) {
        if (held.some((x) => x.id === id)) continue;
        out.lost.push({ id, chars: n, cut: true });
        full.delete(id);
      }
      return out;
    },
  };
}
