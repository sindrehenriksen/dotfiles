// The window's own keys, read from Electron's `before-input-event` input
// (`code` is KeyboardEvent.code: the physical key, whatever the layout makes
// it type). Every other press goes on to the session on the stage,
// or to the one whose card was clicked (lib/desk.mjs, typing).
//
// Places follow where the digits live on Programmer Dvorak, pressed without
// Shift: place N is the key whose shifted character is N. Read off
// /Library/Keyboard Layouts/Programmer Dvorak.bundle: the number row types
// $ & [ { } ( = * ) + ] ! # unshifted, and its shifted digits are the places
// below. Sessions hold places 1 to 9; place 0 is the notes'. Digit1 (&)
// carries no digit and takes the strip.
//
//   Ctrl + slot key          that slot on the stage
//   Ctrl+Tab, Ctrl+Shift+Tab next / previous slot (the owner's Left Ctrl and
//                            Left Shift taps send these through Hammerspoon)
//   Cmd + m, then slot key   move the staged session to that place, trading
//                            with whoever holds it: like the Hammerspoon
//                            layout picker, a combo enters the mode and one
//                            plain key acts and leaves it. Esc cancels; any
//                            other key cancels and does what it always does;
//                            the notes key moves nothing
//   Opt + slot key           open or close that card's last lines
//   Ctrl + 0 (Digit7, *)     the notes on the stage; Opt opens their card
//   Ctrl + & (Digit1)        show or hide the key strip
//   Cmd + r, then r          restart the staged session in place; the first
//                            press shows why it is worth it, Esc cancels
//   Cmd + u, then u          take in new desk code (cli.mjs update): the
//                            window and the server, never the holder; the
//                            first press shows what it would restart
//   Cmd + u, then h, then h  restart the holder too (update --holder), which
//                            restarts every session; the second h confirms,
//                            and with a session mid-turn a third is asked
//   Cmd + t                  a new terminal slot, in the staged slot's
//                            folder, in the next free place; starts nothing
//   Cmd + w, then Cmd + w    close the staged slot, ending what runs there;
//                            the first press names it, any other key cancels
//
// None of these is a menu key of the window (its menu has the app's and the
// Edit menu's keys only: Cmd + c and Cmd + v reach the stage as copy and
// paste), and a program in a terminal never sees Cmd. Ctrl + c, like every
// Ctrl + letter, is no key of the window's and always reaches the stage.

export const SLOTS = [
  { slot: 1, symbol: '(', code: 'Digit5' },
  { slot: 2, symbol: ')', code: 'Digit8' },
  { slot: 3, symbol: '}', code: 'Digit4' },
  { slot: 4, symbol: '+', code: 'Digit9' },
  { slot: 5, symbol: '{', code: 'Digit3' },
  { slot: 6, symbol: ']', code: 'Digit0' },
  { slot: 7, symbol: '[', code: 'Digit2' },
  { slot: 8, symbol: '!', code: 'Minus' },
  { slot: 9, symbol: '=', code: 'Digit6' },
];

export const NOTES_KEY = { slot: 0, symbol: '*', code: 'Digit7' };
export const STRIP_KEY = { symbol: '&', code: 'Digit1' };
// Cmd is the one modifier a session in a terminal never sees, and Cmd + m
// (KeyM on Dvorak and QWERTY alike) is taken by no menu of the window and
// by no Hammerspoon hotkey. Rebinding the move is this line.
export const MOVE_KEY = { label: 'Cmd + m', code: 'KeyM', meta: true };
// Restart and update arm the way a move does, Cmd + a letter, and act on
// that letter pressed again alone: the first press shows what would happen
// in the stage's head. Letters by what the layout types (`key`), which
// with Cmd held is the layout's own letter (Cmd + KeyX logs "q" on
// Dvorak), so the label holds on any layout.
export const ARM_KEYS = { r: 'restart', u: 'update' };
// Within an armed update, the holder's own letter: it arms a confirmation,
// and the same letter again confirms.
export const HOLDER_KEY = 'h';
// A new slot, and closing one: Cmd + these letters, as in a terminal's tabs.
// The close arms on the first press and acts on the same chord again.
export const NEW_KEY = 't';
export const CLOSE_KEY = 'w';

const BY_CODE = new Map(SLOTS.map((s) => [s.code, s.slot]));
const MODIFIERS = new Set(['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight', 'CapsLock', 'Fn']);

export function slotOf(code) {
  return BY_CODE.get(code) ?? null;
}

// The place a key stands for: 1 to 9, 0 for the notes, else null.
const placeOf = (code) => (code === NOTES_KEY.code ? NOTES_KEY.slot : slotOf(code));

const isMoveKey = ({ code, control, alt, shift, meta }) => code === MOVE_KEY.code && meta === MOVE_KEY.meta && !control && !alt && !shift;

const letter = (input) => (typeof input.key === 'string' && input.key.length === 1 ? input.key.toLowerCase() : null);

function bound(input, moving, armed) {
  const { code, control: ctrl, alt: opt, shift, meta } = input;
  const slot = placeOf(code);
  const plain = !ctrl && !opt && !shift && !meta;
  const cmd = meta && !ctrl && !opt && !shift;
  if (moving) {
    if (slot != null && plain) return { type: 'move', slot };
    if (code === 'Escape' && plain) return { type: 'cancel' };
  }
  if (armed === 'close') {
    if (cmd && letter(input) === CLOSE_KEY) return { type: 'close' };
    if (code === 'Escape' && plain) return { type: 'cancel' };
  } else if (armed) {
    if (plain && ARM_KEYS[letter(input)] === armed) return { type: armed };
    if (plain && letter(input) === HOLDER_KEY && armed === 'update') return { type: 'arm', what: 'holder' };
    if (plain && letter(input) === HOLDER_KEY && armed === 'holder') return { type: 'holder' };
    if (code === 'Escape' && plain) return { type: 'cancel' };
  }
  if (cmd && ARM_KEYS[letter(input)]) return { type: 'arm', what: ARM_KEYS[letter(input)] };
  if (cmd && letter(input) === CLOSE_KEY) return { type: 'arm', what: 'close' };
  if (cmd && letter(input) === NEW_KEY) return { type: 'new' };
  if (isMoveKey(input)) return { type: 'move' };
  if (meta) return null;
  if (code === 'Tab') return ctrl && !opt ? { type: 'cycle', dir: shift ? -1 : 1 } : null;
  if (ctrl && !opt && !shift && code === STRIP_KEY.code) return { type: 'strip' };
  if (slot == null || shift || (ctrl && opt)) return null;
  if (ctrl) return slot === NOTES_KEY.slot ? { type: 'notes' } : { type: 'focus', slot };
  if (opt) return { type: 'open', slot };
  return null;
}

// null: not the window's, pass it on. { type: 'none' }: the window's chord,
// but its key-up or a held repeat, swallowed so it never reaches the session.
// `pass`: the window acts on it and the key still goes on to the stage.
// `moving`: a move waits for its slot key. `armed`: a restart or an update
// waits for its letter.
export function action(input, { moving = false, armed = null } = {}) {
  const a = bound(input, moving, armed);
  if (!a) {
    if ((moving || armed) && input.type === 'keyDown' && !MODIFIERS.has(input.code)) return { type: 'cancel', pass: true };
    return null;
  }
  if (input.type !== 'keyDown' || input.isAutoRepeat) return { type: 'none' };
  return a;
}

const NAMES = { Escape: 'Esc', Enter: 'Return', Backspace: 'Delete', Space: 'Space', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' };

// A press as the key log names it, the way the strip does: "Ctrl + 3",
// "Cmd + m". A place's key goes by its number; any other by what the layout
// made it type. A lone modifier is no press worth naming: null.
export function chord(input) {
  if (MODIFIERS.has(input.code)) return null;
  const mods = [input.control && 'Ctrl', input.alt && 'Opt', input.shift && 'Shift', input.meta && 'Cmd'].filter(Boolean);
  const place = placeOf(input.code);
  const key = input.key && input.key.length === 1 ? input.key.toLowerCase() : null;
  const name = place != null ? String(place) : (NAMES[input.code] ?? key ?? input.key ?? input.code);
  return [...mods, name].join(' + ');
}
