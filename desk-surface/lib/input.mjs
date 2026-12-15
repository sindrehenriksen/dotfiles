// What the page's terminals send where xterm.js, left to itself, does not do
// what Ghostty does with the same gesture: Shift + Return in a Claude Code
// session. Pure, for the tests;
// the page loads it as a module (app/renderer.js), and lib/update.mjs counts
// it as the page's code.

// Ghostty answers Claude Code's query for the kitty keyboard protocol,
// Claude Code turns the protocol on, and Shift + Return then arrives as this:
// a newline in the prompt box. xterm.js has no kitty protocol and sends a
// plain CR, which submits. Claude Code reads the sequence with the protocol
// off too, so a slot running Claude Code gets it; anywhere else (a shell, the
// notes' editor) Shift + Return stays the CR Ghostty sends with the protocol
// off.
export const SHIFT_ENTER = '\x1b[13;2u';

export const isShiftEnter = (e) => e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing;

// What a key event in the slot of `kind` sends instead of xterm.js's own
// encoding, or null for xterm.js's.
export function keyData(e, kind) {
  return kind === 'claude' && isShiftEnter(e) ? SHIFT_ENTER : null;
}
