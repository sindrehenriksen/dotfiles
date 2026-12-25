// What a press comes to in the topics' list while it has the typing
// (app/main.mjs, listKey), beyond what each key means (lib/keys.mjs, inList):
// whether the presses are a hand on the list's keys, or a sentence meant for a
// terminal, which must act nowhere. Pure but for the state it keeps, for the
// tests; the times are given to it.
//
// They are typing once a letter with no meaning there is pressed, once g is
// followed at once by anything but g, or once a comment was refused, whose
// words are then on their way. From there every press but Esc is stray, until
// the hand has been still for STILL_MS; a Return is stray after that too, since
// one stops before ending a sentence. g waits G_MS to be told from a word's
// first letter, and a slow word's next letters, up to STILL_MS after it, reach
// nothing where g went.
export const G_MS = 300;
export const STILL_MS = 700;
// How long the key that left the list, pressed again, is still meant for it:
// an Esc or a Return would answer what the terminal asks.
export const AGAIN_MS = 1000;
const ANSWERS = new Set(['Escape', 'Enter', 'NumpadEnter']);

export function listTyping() {
  let waits = false;
  let strayUntil = 0;
  // The sentence's own Return is still to come.
  let unended = false;
  let went = false;
  let acting = null;
  let left = null;
  const straying = (now) => now < strayUntil;
  const reset = () => ((waits = false), (strayUntil = 0), (unended = false), (went = false), (acting = null));
  const astray = (now) => ((strayUntil = now + STILL_MS), (unended = true));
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
      went = false;
      const ends = unended && key === 'open';
      unended = false;
      if (ends || straying(now) || empty || (g && key !== 'go') || (key == null && types && !held)) {
        astray(now);
        unended = !ends;
        return 'stray';
      }
      if (g) return 'first';
      if (key !== 'go') return key;
      waits = true;
      return 'wait';
    },
    // G_MS after 'wait': whether that g still stands alone.
    due: () => waits && ((waits = false), (went = true)),
    straying,
    refused: (now) => void astray(now),
    // Another way of acting than typing: a chord of the window's or Caps'.
    reset,
    // What the last key pressed did is done, and the list has the typing still.
    stayed: () => void ((acting = null), (went = false)),
    // The list lost the typing, to that key if it was still at work.
    leave(now) {
      left = acting == null ? null : { code: acting, at: now, wordUntil: went ? now + STILL_MS - G_MS : 0 };
      reset();
    },
    // Whether a press after that is still of the key that left it: 'again' if
    // held, or pressed again where that would answer; 'word' if that key was a
    // g and this goes on with a word it began. Any other key ends it.
    again({ code, isAutoRepeat, types = false }, now) {
      if (!left) return false;
      if (code === left.code && (isAutoRepeat || (ANSWERS.has(code) && now - left.at < AGAIN_MS))) return 'again';
      if (types && now < left.wordUntil) {
        left.wordUntil = now + STILL_MS;
        return 'word';
      }
      left = null;
      return false;
    },
  };
}
