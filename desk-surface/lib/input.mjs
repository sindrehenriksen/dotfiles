// What the page's terminals send where xterm.js, left to itself, does not do
// what Ghostty does with the same gesture: Shift + Return in a Claude Code
// session, how far a wheel or a trackpad scrolls, and what a drop types;
// and what a click or a drag in the card column does.
// Pure, for the tests; the page loads it as a module (app/renderer.js), and
// lib/update.mjs counts it as the page's code.

// Ghostty answers Claude Code's query for the kitty keyboard protocol,
// Claude Code turns the protocol on, and Shift + Return then arrives as this:
// a newline in the prompt box. xterm.js has no kitty protocol and sends a
// plain CR, which submits. Claude Code reads the sequence with the protocol
// off too, so a terminal running Claude Code gets it; anywhere else (a shell, an
// editor) Shift + Return stays the CR Ghostty sends with the protocol
// off.
export const SHIFT_ENTER = '\x1b[13;2u';

export const isShiftEnter = (e) => e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing;

// Esc, as the kitty protocol sends it, for the same reason: a bare ESC with a
// key right behind it (Esc then b, fast, in the prompt's vim mode) reads as
// Alt + that key, so the prompt stays in insert mode and moves a word.
// Ghostty sends this once Claude Code turns the protocol on, and Claude Code
// reads it with the protocol off; it interrupts a turn, rewinds on a second
// press and closes a dialog as ESC does. An editor Claude Code opens in the
// terminal gets it too, which nvim reads as Esc.
export const ESCAPE = '\x1b[27u';

const isEscape = (e) => e.key === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing;

// What a key event in the terminal of `kind` sends instead of xterm.js's own
// encoding, or null for xterm.js's.
export function keyData(e, kind) {
  if (kind !== 'claude') return null;
  if (isShiftEnter(e)) return SHIFT_ENTER;
  if (isEscape(e)) return ESCAPE;
  return null;
}

// Chromium on macOS gives a mouse wheel 40 px per line of (accelerated)
// travel and wheelDeltaY 120 per whole tick, so a slow tick is a few px; a
// trackpad gives its travel in px, with wheelDeltaY three times deltaY. A
// trackpad move of exactly 40 px (or 80, ...) reads as a tick, a rare
// event that scrolls a row or two more than it would.
export function isTick(e) {
  if (e.deltaMode !== 0) return true;
  const w = Math.abs(e.wheelDeltaY ?? 0);
  return w > 0 && w % 120 === 0;
}

// Rows a wheel event scrolls (negative: towards the top), and the fraction
// left for the next one, as Ghostty's scrollCallback counts them: a wheel's
// lines, each tick at least one, times `scroll.discrete` rows; a trackpad's
// travel doubled (Ghostty's macOS view does that) times `scroll.precision`,
// in the screen's pixels, one row per cell height. So a trackpad moves a row
// per cell height of travel on a Retina screen and per half of one on a 1x
// screen, as it does in Ghostty. `cell` is the cell height in CSS px.
export function wheelRows(pending, e, { cell, dpr = 1, scroll = { discrete: 3, precision: 1 }, rows = 24 }) {
  if (!e.deltaY || !(cell > 0)) return { rows: 0, pending };
  const devCell = cell * dpr;
  let px;
  if (e.deltaMode === 1) px = Math.max(1, Math.abs(e.deltaY)) * devCell * scroll.discrete;
  else if (e.deltaMode === 2) px = Math.abs(e.deltaY) * rows * devCell;
  else if (isTick(e)) px = Math.max(1, Math.abs(e.deltaY) / 40) * devCell * scroll.discrete;
  else px = Math.abs(e.deltaY) * 2 * scroll.precision;
  const total = pending + (Math.sign(e.deltaY) * px) / devCell;
  const whole = Math.trunc(total);
  return { rows: whole, pending: total - whole };
}

// What the rows become, as in Ghostty: a wheel report per row to a program
// that asked for the mouse (Claude Code does); an arrow key per row to one on
// the alternate screen that did not; else the scrollback moves.
export function wheelAction(rows, { mouse, alternate, appCursor }) {
  if (!rows) return null;
  if (mouse) return { reports: Math.abs(rows), up: rows < 0 };
  if (alternate) return { keys: `\x1b${appCursor ? 'O' : '['}${rows < 0 ? 'A' : 'B'}`.repeat(Math.abs(rows)) };
  return { scroll: rows };
}

// Whether `data` is only what wheelAction makes of the wheel: wheel reports
// (buttons 64 and 65, any modifiers, in the SGR, urxvt or X10 encoding) or
// up and down arrow keys. What the wheel sends a terminal that is neither
// staged nor typed into (a card scrolled) is held to this, so the wheel
// there can type nothing else.
const WHEEL = /^(?:\x1b\[<(?:6[4-9]|[78]\d|9[0-5]);\d+;\d+M|\x1b\[(?:9[6-9]|1[01]\d|12[0-7]);\d+;\d+M|\x1b\[M[\x60-\x7f][\x21-\uffff][\x21-\uffff]|\x1b[[O][AB])+$/;
export const isWheelData = (data) => typeof data === 'string' && WHEEL.test(data);

// Whether `data` is a mouse report, any button, in the SGR, urxvt or X10
// encoding: what a press or a move over a terminal sends a program that
// asked for the mouse. A press on a card not typed into only types into it,
// so its reports go nowhere (app/renderer.js).
const MOUSE = /^(?:\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[\d+;\d+;\d+M|\x1b\[M[\x20-\uffff]{3})+$/;
export const isMouseReport = (data) => typeof data === 'string' && MOUSE.test(data);

// A drop, as Ghostty 1.4 takes one (NSPasteboard.getOpinionatedStringContents
// and Ghostty.Shell.escape): each file as its path with a backslash before
// every character a shell reads specially, several joined by one space and
// nothing after the last; dropped text as it is. It then goes in as a paste
// (pasteData), so Claude Code attaches an image whose path is pasted.
const SHELL_SPECIAL = /[\\ ()[\]{}<>"'`!#$&;|*?\t]/g;
export const shellEscape = (p) => p.replace(SHELL_SPECIAL, '\\$&');

export function dropText({ paths = [], text = '' }) {
  return paths.length ? paths.map(shellEscape).join(' ') : text;
}

// What a paste sends, as xterm.js's own paste does: newlines as CR, and
// wrapped as a bracketed paste when the program turned that mode on.
export function pasteData(text, bracketed) {
  const t = text.replace(/\r?\n/g, '\r');
  return bracketed ? `\x1b[200~${t}\x1b[201~` : t;
}

// A link Cmd + click opens in the default browser or mail app, as in
// Ghostty: http, https and mailto only, never a file or an app's own
// scheme a link in a session's output could name. Returns what the log may
// keep of it (the scheme and the host, never the path or query), or null.
const OPENABLE = new Set(['http:', 'https:', 'mailto:']);
export function openable(uri) {
  let u;
  try {
    u = new URL(uri);
  } catch {
    return null;
  }
  if (!OPENABLE.has(u.protocol)) return null;
  if (u.protocol !== 'mailto:' && !u.hostname) return null;
  return { scheme: u.protocol.slice(0, -1), host: u.protocol === 'mailto:' ? u.pathname.split('@').pop().toLowerCase() : u.hostname };
}

// The card a click in the card column acts on: the one its press started
// on (`down`, as the page noted it at mousedown), whatever is under the
// pointer when it is released, since the column can move in between; and
// none for the second click of a double click (`detail`, the click count),
// which the first click's change of typing may have put over another card.
export function clickTarget({ down, detail = 1 }) {
  if (!down || detail > 1) return null;
  return down;
}

// What that click does (app/renderer.js): 'fold' on the card's pin; 'type',
// into its terminal where it is, for a click below the head of a card showing
// it (`open`); 'stage', as Ctrl + its place does, for any other: a closed
// card, a stopped one, which has no terminal to show and which that brings
// back, an open card's head. `head`: the press was on the head or above it.
export function cardClick({ pin, head, open }) {
  if (pin) return 'fold';
  return open && !head ? 'type' : 'stage';
}

// Whether a press is a double click's second whose first click moved what
// is under the pointer (the cards, or the overview gone from over them), so
// it may be over something else: such a press selects nothing and reaches no
// terminal. `last`: what the first did, { id, kind }; `id`: the card under
// the pointer now. Only typing into a card's terminal leaves that
// card to be pressed again, as a double click that selects a word there does.
export const strayPress = ({ detail, last, id }) => detail > 1 && !!last && (last.kind !== 'type' || last.id !== id);

// Whether the pointer has gone far enough from its press to drag rather than
// click: less is a hand's jitter. A head (`down.head`) is dragged to move its
// card, so it takes more than a selection does: a sloppy click swaps nothing.
export const dragged = (down, at) => Math.abs(at.x - down.x) + Math.abs(at.y - down.y) >= (down.head ? 10 : 4);

// The place a card dragged from place `from` would take, let go over the
// card of place `over` (null: over none); null where it would move nothing.
export const landing = (from, over) => (over == null || over === from ? null : over);
