// The window's own keys, read from Electron's `before-input-event` input
// (`code` is KeyboardEvent.code: the physical key, whatever the layout makes
// it type). Every other press goes on to the terminal on the stage,
// or to the card typed into (lib/desk.mjs, typing).
//
// Places follow where the digits live on Programmer Dvorak, pressed without
// Shift: place N is the key whose shifted character is N. Read off
// /Library/Keyboard Layouts/Programmer Dvorak.bundle: the number row types
// $ & [ { } ( = * ) + ] ! # unshifted, and its shifted digits are the places
// below, 1 to 9 and 0 (Digit7, *), the tenth. Digit1 (&) carries no digit
// and takes the strip.
//
//   Ctrl + place key         that place's terminal on the stage
//   Ctrl+Tab, Ctrl+Shift+Tab type into the next / previous terminal where
//                            it is, the staged one first, then the cards
//                            by place (lib/desk.mjs, step); nothing is
//                            staged (the owner's Left Ctrl and Left Shift
//                            taps send these through Hammerspoon). With a
//                            second stage, round the stage and the pinned
//                            cards, the second stage staying
//   Cmd + Return             the card typed into becomes the second stage,
//                            its card taking the column; on either stage,
//                            that ends (lib/desk.mjs, toggleSecond)
//   Cmd + Shift + Return     the card typed into goes on the stage; on the
//                            stage, the one staged before comes back; with
//                            a second stage, the two trade (lib/desk.mjs,
//                            swap)
//   Cmd + m, then place key  move the terminal typed in (the card typed
//                            into, else the staged one) to that place, trading
//                            with whoever holds it: like the Hammerspoon
//                            layout picker, a combo enters the mode and one
//                            plain key acts and leaves it. Esc cancels; any
//                            other key cancels and does what it always does
//   Opt + place key          type into that place's terminal where it is
//                            (the staged one on the stage); on the card
//                            typed into, pin or unpin it (lib/desk.mjs,
//                            goTo; action `open`).
//                            Taken here before the page, so from a
//                            terminal too, and never typed into it
//   Ctrl + & (Digit1)        show or hide the key strip
//   Cmd + r, then r          restart the session typed in, in place; the first
//                            press shows what that would lose and why it
//                            is worth it, Esc cancels. With something to
//                            lose r only says so, and Cmd + r again
//                            restarts (lib/restart.mjs, restartStep)
//   Cmd + u, then u          take in new desk code (cli.mjs update): the
//                            window and the server, never the holder; the
//                            first press shows what it would restart
//   Cmd + u, then h, then h  restart the holder too (update --holder), which
//                            restarts every session; the second h confirms,
//                            and with a session mid-turn a third is asked
//   Cmd + o                  the overview over the stage and the cards, or back
//                            (lib/overview-file.mjs)
//   Cmd + t                  a new terminal, in the typed-in terminal's
//                            folder, in the next free place; starts nothing
//   Cmd + w, then Cmd + w    close the terminal typed in, ending what runs
//                            there; the first press names it, any other key
//                            cancels
//
// None of these is a menu key of the window (its menu has the app's and the
// Edit menu's keys only: Cmd + c and Cmd + v reach the stage as copy and
// paste), and a program in a terminal never sees Cmd. Ctrl + c, like every
// Ctrl + letter, is no key of the window's and always reaches the stage.

export const PLACES = [
  { place: 1, symbol: '(', code: 'Digit5' },
  { place: 2, symbol: ')', code: 'Digit8' },
  { place: 3, symbol: '}', code: 'Digit4' },
  { place: 4, symbol: '+', code: 'Digit9' },
  { place: 5, symbol: '{', code: 'Digit3' },
  { place: 6, symbol: ']', code: 'Digit0' },
  { place: 7, symbol: '[', code: 'Digit2' },
  { place: 8, symbol: '!', code: 'Minus' },
  { place: 9, symbol: '=', code: 'Digit6' },
  { place: 0, symbol: '*', code: 'Digit7' },
];

export const STRIP_KEY = { symbol: '&', code: 'Digit1' };
// Cmd is the one modifier a session in a terminal never sees, and Cmd + m
// (KeyM on Dvorak and QWERTY alike) is taken by no menu of the window and
// by no Hammerspoon hotkey. Rebinding the move is this line.
export const MOVE_KEY = { label: 'Cmd + m', code: 'KeyM', meta: true };
// The second stage and, with Shift, the stage key: a pair on Return.
export const SECOND_KEY = { label: 'Cmd + Return', code: 'Enter' };
export const STAGE_KEY = { label: 'Cmd + Shift + Return', code: 'Enter' };
// Restart and update arm the way a move does, Cmd + a letter, and act on
// that letter pressed again alone: the first press shows what would happen
// in the stage's head. A restart that would lose something takes the whole
// chord again. Letters by what the layout types (`key`), which
// with Cmd held is the layout's own letter (Cmd + KeyX logs "q" on
// Dvorak), so the label holds on any layout.
export const ARM_KEYS = { r: 'restart', u: 'update' };
// Within an armed update, the holder's own letter: it arms a confirmation,
// and the same letter again confirms.
export const HOLDER_KEY = 'h';
// A new terminal, and closing one: Cmd + these letters, as in a terminal
// app's tabs.
// The close arms on the first press and acts on the same chord again.
export const NEW_KEY = 't';
export const CLOSE_KEY = 'w';
// The overview, and back from it.
export const OVERVIEW_KEY = 'o';
// The pin key is a Caps chord, which comes from Hammerspoon rather than as a
// press (app/main.mjs, capsKey). Named here for the strip and the stage's
// head.
export const PIN_KEY = { label: 'Caps + Return' };
// Caps + b: the 🔔 on the terminal typed in, put on by hand or taken off.
export const MARK_KEY = { label: 'Caps + b' };
// Caps + p, from any app: the notes' review of staged suggestions, in the
// notes' card (app/main.mjs, reviewKey).
export const REVIEW_KEY = { label: 'Caps + p' };

const BY_CODE = new Map(PLACES.map((s) => [s.code, s.place]));
const MODIFIERS = new Set(['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight', 'CapsLock', 'Fn']);

// The place a key stands for, 1 to 9 or 0, else null.
export function placeOf(code) {
  return BY_CODE.get(code) ?? null;
}

const isMoveKey = ({ code, control, alt, shift, meta }) => code === MOVE_KEY.code && meta === MOVE_KEY.meta && !control && !alt && !shift;

const letter = (input) => (typeof input.key === 'string' && input.key.length === 1 ? input.key.toLowerCase() : null);

function bound(input, moving, armed) {
  const { code, control: ctrl, alt: opt, shift, meta } = input;
  const place = placeOf(code);
  const plain = !ctrl && !opt && !shift && !meta;
  const cmd = meta && !ctrl && !opt && !shift;
  if (moving) {
    if (place != null && plain) return { type: 'move', place };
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
  if (cmd && letter(input) === OVERVIEW_KEY) return { type: 'overview' };
  if (cmd && code === SECOND_KEY.code) return { type: 'second' };
  if (meta && shift && !ctrl && !opt && code === STAGE_KEY.code) return { type: 'swap' };
  if (isMoveKey(input)) return { type: 'move' };
  if (meta) return null;
  if (code === 'Tab') return ctrl && !opt ? { type: 'cycle', dir: shift ? -1 : 1 } : null;
  if (ctrl && !opt && !shift && code === STRIP_KEY.code) return { type: 'strip' };
  if (place == null || shift || (ctrl && opt)) return null;
  if (ctrl) return { type: 'focus', place };
  if (opt) return { type: 'open', place };
  return null;
}

// null: not the window's, pass it on. { type: 'none' }: the window's chord,
// but its key-up or a held repeat, swallowed so it never reaches the session.
// `pass`: the window acts on it and the key still goes on to the stage.
// `moving`: a move waits for its place key. `armed`: a restart or an update
// waits for its letter. Cmd + r again while a restart waits is still 'arm'
// here; the window reads it as the answer.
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
