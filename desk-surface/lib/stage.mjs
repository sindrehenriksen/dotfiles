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
// fills it from the top rather than showing the stage's screen re-flowed: a
// shell or an editor whenever it sits in a card, a Claude Code session only
// while its card is typed into (its card shows a summary otherwise, and the
// screen reading behind that summary is done at the stage's size). On the
// stage, and without a measured card, it is the stage's size.
//
//   kind     the card's kind: 'claude', 'editor' or 'shell'
//   grid     the stage's { cols, rows }
//   card     its card's { cols, rows } as the page measured them, or null
export function ptySize({ id, kind, stage, typing, grid, card }) {
  if (!grid) return null;
  if (id === stage || !card) return grid;
  if (kind === 'shell' || kind === 'editor' || (kind === 'claude' && id === typing)) return card;
  return grid;
}

// What changed since `applied`: the ptys to resize, as [id, size], one each.
// `applied` is a Map of the sizes last sent, which the caller updates.
export function resizes(ids, applied, sizeOf, actual = null) {
  const out = [];
  for (const id of ids) {
    const want = sizeOf(id);
    const had = actual?.get(id) ?? applied.get(id);
    if (!want || (had && had.cols === want.cols && had.rows === want.rows)) continue;
    out.push([id, want]);
  }
  return out;
}

// The ptys found at a size other than the one the window gave them
// (`applied`): another window resized them, or a resize was lost. One is
// given its size again once the same difference has held for two polls
// (`seen` from the last call), since the server's redraw nudge
// (server.mjs, redraw) resizes there and back between two. `cards` carry
// each pty's size as the server has it. Returns { heal: [[id, found]],
// seen } for the next call.
export function strayed(cards, applied, seen) {
  const heal = [];
  const next = new Map();
  for (const c of cards) {
    const want = applied.get(c.id);
    if (!want || !Number.isInteger(c.cols) || !Number.isInteger(c.rows) || (c.cols === want.cols && c.rows === want.rows)) continue;
    const found = `${c.cols}x${c.rows}`;
    if (seen.get(c.id) === found) heal.push([c.id, found]);
    else next.set(c.id, found);
  }
  return { heal, seen: next };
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
