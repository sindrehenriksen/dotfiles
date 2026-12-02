// The window's own keys, read from Electron's `before-input-event` input
// (`code` is KeyboardEvent.code: the physical key, whatever the layout makes
// it type). Every other press goes on to the session on the stage.
//
// Slots follow where the digits live on Programmer Dvorak, pressed without
// Shift: slot N is Ctrl + the key whose shifted character is N (0 for 10).
// Read off /Library/Keyboard Layouts/Programmer Dvorak.bundle: the number
// row types $ & [ { } ( = * ) + ] ! # unshifted, and its shifted digits are
// the slots below. Digit1 (&) and Equal (#) carry no digit and are not slots;
// they sit at either end of the slot keys and take the notes and the strip.
//
//   Ctrl + slot key          that slot on the stage
//   Ctrl+Tab, Ctrl+Shift+Tab next / previous slot (the owner's Left Ctrl and
//                            Left Shift taps send these through Hammerspoon)
//   Cmd + m, then slot key   move the staged session to that place, trading
//                            with whoever holds it: like the Hammerspoon
//                            layout picker, a combo enters the mode and one
//                            plain key acts and leaves it. Esc cancels; any
//                            other key cancels and does what it always does
//   Opt + slot key           open or close that card's last lines
//   Ctrl + # (Equal)         the notes on the stage
//   Ctrl + & (Digit1)        show or hide the key strip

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
  { slot: 10, symbol: '*', code: 'Digit7' },
];

export const NOTES_KEY = { symbol: '#', code: 'Equal' };
export const STRIP_KEY = { symbol: '&', code: 'Digit1' };
// Cmd is the one modifier a session in a terminal never sees, and Cmd + m
// (KeyM on Dvorak and QWERTY alike) is taken by no menu of the window and
// by no Hammerspoon hotkey. Rebinding the move is this line.
export const MOVE_KEY = { label: 'Cmd + m', code: 'KeyM', meta: true };

const BY_CODE = new Map(SLOTS.map((s) => [s.code, s.slot]));
const MODIFIERS = new Set(['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight', 'CapsLock', 'Fn']);

export function slotOf(code) {
  return BY_CODE.get(code) ?? null;
}

const isMoveKey = ({ code, control, alt, shift, meta }) => code === MOVE_KEY.code && meta === MOVE_KEY.meta && !control && !alt && !shift;

function bound(input, moving) {
  const { code, control: ctrl, alt: opt, shift, meta } = input;
  const slot = slotOf(code);
  if (moving) {
    if (slot && !ctrl && !opt && !shift && !meta) return { type: 'move', slot };
    if (code === 'Escape' && !ctrl && !opt && !shift && !meta) return { type: 'cancel' };
  }
  if (isMoveKey(input)) return { type: 'move' };
  if (meta) return null;
  if (code === 'Tab') return ctrl && !opt ? { type: 'cycle', dir: shift ? -1 : 1 } : null;
  if (ctrl && !opt && !shift && code === NOTES_KEY.code) return { type: 'notes' };
  if (ctrl && !opt && !shift && code === STRIP_KEY.code) return { type: 'strip' };
  if (!slot || shift || (ctrl && opt)) return null;
  if (ctrl) return { type: 'focus', slot };
  if (opt) return { type: 'open', slot };
  return null;
}

// null: not the window's, pass it on. { type: 'none' }: the window's chord,
// but its key-up or a held repeat, swallowed so it never reaches the session.
// `pass`: the window acts on it and the key still goes on to the stage.
// `moving`: a move waits for its slot key.
export function action(input, { moving = false } = {}) {
  const a = bound(input, moving);
  if (!a) {
    if (moving && input.type === 'keyDown' && !MODIFIERS.has(input.code)) return { type: 'cancel', pass: true };
    return null;
  }
  if (input.type !== 'keyDown' || input.isAutoRepeat) return { type: 'none' };
  return a;
}

export function chord(input) {
  const mods = [input.control && 'Ctrl', input.alt && 'Opt', input.shift && 'Shift', input.meta && 'Cmd'].filter(Boolean);
  return [...mods, input.code].join('+');
}
