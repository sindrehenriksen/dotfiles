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
//
// Esc closes what is open in the list before it leaves it, but leaves at once
// in the middle of such a sentence.
export const G_MS = 300;
export const STILL_MS = 700;
// How long the key that left the list, pressed again, is still meant for it:
// an Esc or a Return would answer what the terminal asks.
export const AGAIN_MS = 1000;
const ANSWERS = new Set(['Escape', 'Enter', 'NumpadEnter']);

// An open message that is read has keys of its own (lib/keys.mjs, readKey), and
// a sentence is told from them in the same way. One more thing gives it away: i,
// which starts an edit, right after a key that hardly comes before it but in a
// word ("give", "old it").
const NOT_BEFORE_EDIT = new Set(['top', 'gone', 'link', 'page']);
export function readTyping() {
  const hand = listTyping();
  let last = null;
  return {
    // Whether a press is one of a sentence's, and does nothing.
    stray({ key, ...press }, now) {
      const word = key === 'edit' && NOT_BEFORE_EDIT.has(last?.key) && now - last.at < G_MS;
      last = { key, at: now };
      return hand.press({ ...press, key: word ? null : key }, now) === 'stray';
    },
    // A chord of the message's among them is one of them.
    chord: (now) => hand.straying(now) && !hand.refused(now),
    reset: hand.reset,
  };
}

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
    // the list's, 'first' for the second g, 'wait' for a first one, 'close' for
    // an Esc that closes, 'stray', or null for nothing. `types`: it types
    // something. `held`: its own repeat. `empty`: the list has nothing to act
    // on. `open`: something is open in it.
    press({ key, code, types = false, held = false, empty = false, open = false }, now) {
      const closes = key === 'leave' && open && !straying(now);
      if (key === 'leave') reset();
      acting = code ?? null;
      if (key === 'leave') return closes ? 'close' : key;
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
    // The typing went from an open message, or into its editor, by `code`.
    movedBy: (code, now) => void (left = { code, at: now, wordUntil: 0 }),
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
