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
