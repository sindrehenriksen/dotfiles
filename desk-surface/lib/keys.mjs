// The window's own keys, read from Electron's `before-input-event` input
// (`code` is KeyboardEvent.code: the physical key, whatever the layout makes
// it type). Every other press goes on to the session on the stage.
//
// Slots follow where the digits live on Programmer Dvorak, pressed without
// Shift: slot N is Ctrl + the key whose shifted character is N (0 for 10).
// Read off /Library/Keyboard Layouts/Programmer Dvorak.bundle: the number
// row types $ & [ { } ( = * ) + ] ! # unshifted, and its shifted digits are
// the slots below. Digit1 (&) and Equal (#) carry no digit and are not slots.
//
//   Ctrl + slot key          that slot on the stage
//   Ctrl+Tab, Ctrl+Shift+Tab next / previous slot (the owner's Left Ctrl and
//                            Left Shift taps send these through Hammerspoon)
//   Ctrl+Opt + slot key      swap: first press picks a place, second the other
//   Opt + slot key           open or close that card's last lines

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

const BY_CODE = new Map(SLOTS.map((s) => [s.code, s.slot]));

export function slotOf(code) {
  return BY_CODE.get(code) ?? null;
}

function bound(input) {
  const { code, control: ctrl, alt: opt, shift, meta } = input;
  if (meta) return null;
  if (code === 'Tab') return ctrl && !opt ? { type: 'cycle', dir: shift ? -1 : 1 } : null;
  const slot = slotOf(code);
  if (!slot || shift) return null;
  if (ctrl && opt) return { type: 'swap', slot };
  if (ctrl) return { type: 'focus', slot };
  if (opt) return { type: 'open', slot };
  return null;
}

// null: not the window's, pass it on. { type: 'none' }: the window's chord,
// but its key-up or a held repeat, swallowed so it never reaches the session.
export function action(input) {
  const a = bound(input);
  if (!a) return null;
  if (input.type !== 'keyDown' || input.isAutoRepeat) return { type: 'none' };
  return a;
}

export function chord(input) {
  const mods = [input.control && 'Ctrl', input.alt && 'Opt', input.shift && 'Shift', input.meta && 'Cmd'].filter(Boolean);
  return [...mods, input.code].join('+');
}
