// What a press comes to in the topics' list while it has the typing
// (app/main.mjs, listKey), beyond what each key means (lib/keys.mjs, inList):
// whether the presses are a hand on the list's keys, or a sentence meant for a
// terminal, which must act nowhere. Pure but for the state it keeps, for the
// tests; the times are given to it.
//
// They are typing once a letter with no meaning there is pressed, once g is
// followed at once by anything but g, or once a comment was refused, whose
// words are then on their way. From there every press but Esc is stray, until
// the hand has been still for STILL_MS. g waits G_MS to be told from a word's
// first letter.
export const G_MS = 300;
export const STILL_MS = 700;
// How long the key that left the list, pressed again, is still meant for it:
// an Esc or a Return would answer what the terminal asks.
export const AGAIN_MS = 1000;
const ANSWERS = new Set(['Escape', 'Enter', 'NumpadEnter']);

export function listTyping() {
  let waits = false;
  let strayUntil = 0;
  let acting = null;
  let left = null;
  const straying = (now) => now < strayUntil;
  const reset = () => ((waits = false), (strayUntil = 0), (acting = null));
  return {
    // A press of `key`, or of none of the list's (null): what to do, a key of
    // the list's, 'first' for the second g, 'wait' for a first one, 'stray', or
    // null for nothing. `types`: it types something. `held`: its own repeat.
    // `empty`: the list has nothing to act on.
    press({ key, code, types = false, held = false, empty = false }, now) {
      if (key === 'leave') reset();
      acting = code ?? null;
      if (key === 'leave') return key;
      const g = waits;
      waits = false;
      if (straying(now) || empty || (g && key !== 'go') || (key == null && types && !held)) {
        strayUntil = now + STILL_MS;
        return 'stray';
      }
      if (g) return 'first';
      if (key !== 'go') return key;
      waits = true;
      return 'wait';
    },
    // G_MS after 'wait': whether that g still stands alone.
    due: () => waits && !(waits = false),
    straying,
    refused: (now) => void (strayUntil = now + STILL_MS),
    // Another way of acting than typing: a chord of the window's or Caps'.
    reset,
    // What the last key pressed did is done, and the list has the typing still.
    stayed: () => void (acting = null),
    // The list lost the typing, to that key if it was still at work.
    leave(now) {
      left = acting == null ? null : { code: acting, at: now };
      reset();
    },
    // Whether a press after that is still of the key that left it: held, or
    // pressed again where that would answer. Any other key ends it.
    again({ code, isAutoRepeat }, now) {
      if (!left) return false;
      if (code === left.code && (isAutoRepeat || (ANSWERS.has(code) && now - left.at < AGAIN_MS))) return true;
      left = null;
      return false;
    },
  };
}
