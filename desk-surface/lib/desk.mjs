// The desk's arrangement: which terminal holds which numbered place, which
// one is on the stage, a move half done, and which cards are open. Pure;
// the window process holds one and saves it.
//
// A place is the terminal's own: putting one on the stage moves nobody, and
// its place shows "on the stage". Places change only by a move, or when a
// terminal arrives (first free place) or is gone (its place stays empty).
// An empty place has no card, but keeps its number and key.
// Places follow the number row: 1 to 9, then 0, the tenth key; places past
// it have no key and are numbered by position, 11 and up. Place N is
// slots[indexOfPlace(N)].
//
//   { slots: [id | null, ...]   the places, by position
//     stage: id | null
//     moving: bool              a move waits for the place to go to
//     open:  [id, ...]          cards the owner pinned open (Opt + N, the
//                               pin, Caps + Return, a message sent
//                               from the card, a new terminal): kept open
//                               until unpinned; saved
//     typing: id | null         the card typed into: its terminal takes the
//                               typing while the stage keeps showing what
//                               it showed; staging anything ends it
//     second: id | null         the second stage: its card takes the column
//                               (taking) and Ctrl + Tab goes round the stage
//                               and the pinned cards (step), until it is
//                               ended
//                               (toggleSecond, an unpin) or its terminal is
//                               gone; never the staged one; saved
//     stray: str | null         what the list says while keys that are no use
//                               there are typed at it (lib/list.mjs)
//     list: bool                the topics' list has the typing: its keys mark
//                               a row there and act on it, and no key reaches
//                               a terminal (lib/keys.mjs, action); ended by
//                               anything that goes to a terminal, and where
//                               the list is not shown (listable); not saved
//     onSecond: bool            of the two stages, the second one had the
//                               typing last (remember), and has it again
//                               when another card typed into goes
//                               (typingAfter)
//     room: { height, open, closed, gap }
//                               the column's height and what an open and a
//                               closed card need of it, in px, as the page
//                               measures them (crowded); not saved
//     back: id | null           the terminal staged before this one, which
//                               the stage key on the stage brings back
//     strip: bool               the key strip shown
//     view: 'topics' | 'cards'  how the window shows the desk; saved. 'topics'
//                               has the stage and the work by topic, and no
//                               card but one typed into or the second
//                               stage's (panelCards); anything else, the
//                               stage and the cards
//     armed: 'restart' | 'update' | 'holder' | 'close' | null
//                               a restart, an update or the holder's
//                               confirmation waits for its letter (a restart
//                               also for its chord again), a close
//                               for its chord again
//     armedAgain: bool          the holder's confirmation was refused for a
//                               session mid-turn and asks once more
//     said:  text | null        what the last step did, for a moment
//     pinNote: { id, what } | null
//                               a card just pinned, unpinned or closed by
//                               its key ('pinned' | 'unpinned' | 'closed'),
//                               said over that card for a moment
//     rung:  [id, ...]          terminals marked with 🔔: their terminal
//                               rang the bell where the owner did not see
//                               it, until it is seen (unmark), or the
//                               owner put the mark on by hand (Caps + b)
//     bellHand: { id: true }    the marks put on by hand, which stay until
//                               taken off or a line is sent there
//                               (submitted); saved
//     drops: { id: { files, texts } }
//                               what was dropped into a card's terminal
//                               while it was not typed into, said on its
//                               card until it is typed into or staged
//     split: n                  steps the line between the stage and the
//                               column beside it has moved in both views,
//                               positive for a wider stage
//                               (lib/layout.mjs); saved
//     heights: { id: n }        steps a card's height has been given, more
//                               or less than its share (Caps + Shift + t/n);
//                               saved, and dropped when it closes or its
//                               terminal goes
//     fromCard: { stage, card } the card typed into as the topics view came
//                               up, which took the stage from `stage`: the
//                               cards view gives both back while it is still
//                               staged; not saved
//     reviewing: [id, ...]      terminals whose editor has the notes review
//                               open, as the server's cards say (taking);
//                               not saved
//     stopped: [id, ...]        terminals gone with the holder and not on
//                               their way back (stoppedIn), which have no
//                               screen to show (crowded); not saved
//   }
//
// In the topics view pins and heights are kept and show nothing: what they
// say holds in the cards view.
//
// A card is open (its terminal's screen, in its place in the column) or
// closed (its head, and a session's last message): open while typed into,
// and while the owner keeps it pinned open (isOpen), unless other cards have
// the column (taking) or it is too short for them all (crowded); a session
// running opens nothing. Opening a card moves no card. The keys that open and
// close a card only pin or unpin the one typed into: it stays open while
// the typing is in it, and the typing never moves for them.
//
// A terminal gone with the holder keeps its place until it is restored,
// since the server still lists it.

import { CMD } from './mods.mjs';

export function empty() {
  return { slots: [], stage: null, moving: false, armed: null, open: [], typing: null, second: null, strip: true, said: null, rung: [] };
}

export const indexOfPlace = (place) => (place === 0 ? 9 : place - 1);
export const placeAt = (i) => (i === 9 ? 0 : i + 1);
export const idAt = (d, place) => (place == null || place === 10 ? null : (d.slots[indexOfPlace(place)] ?? null));

export function placeOfId(d, id) {
  const i = d.slots.indexOf(id);
  return i < 0 ? null : placeAt(i);
}

// COMPAT: a desk.json saved before the notes were a terminal like any other
// (no `v`) has them in no place, or where a window of that time put them
// once the server called them a terminal: they go to place 0, the one they
// had, when it is free. Goes once the owner's desk has saved a desk.json
// with `v`, which its first run on this code does.
//
// COMPAT: before v 3, `open` also gave a shell's, an editor's or a running
// session's card more room, which Opt + N no longer does (toggleOpen): a
// desk saved then comes back with no card opened. Goes once the owner's
// desk has saved a desk.json with v 3, as its first run on this code does.
//
// COMPAT: before v 4, a card was secondary (pinned open), collapsed, or
// shown by its kind: the secondary and the sessions opened to their last
// lines come back open, the collapsed ones closed. Goes once the owner's
// desk has saved a desk.json with v 4.
//
// COMPAT: a desk saved while a running session's card was open on its own
// has `closed`, the running sessions the owner closed: dropped, since no
// card is open unless typed into or kept. Goes once the owner's desk has
// saved a desk.json on this code, as its first run on it does.
export function fromSaved(saved, notesId) {
  if (!Array.isArray(saved.slots)) return saved;
  let out = saved;
  if (!(saved.v >= 2)) {
    const slots = saved.slots.map((id) => (id === notesId ? null : id));
    while (slots.length < 10) slots.push(null);
    if (slots[9] == null) {
      slots[9] = notesId;
      out = { ...saved, slots: trim(slots) };
    }
  }
  if (!(saved.v >= 3) && out.open?.length) out = { ...out, open: [] };
  // A v3 desk's pinned secondary card comes back open, and the rest
  // closed, its collapsed ones included. Its `open`, sessions at rest
  // opened to their last lines, does not: a closed card shows its last
  // message already, and open now means its whole screen.
  if (saved.v === 3) {
    const { secondary, collapsed, ...rest } = out;
    out = { ...rest, open: secondary && !(collapsed ?? []).includes(secondary) ? [secondary] : [] };
  }
  if ('closed' in out) {
    out = { ...out };
    delete out.closed;
  }
  return out;
}

// Which terminals rang since the last poll, from the server's bell count on
// each card (`counts` as the last call returned it). The first poll only
// takes the counts in; a count lower than before is a server that started
// again, and a terminal not seen before counts from nothing.
export function bellsRung(counts, cards) {
  const next = {};
  const ids = [];
  for (const c of cards) {
    const n = c.bells ?? 0;
    next[c.id] = n;
    if (counts && n > (counts[c.id] ?? 0)) ids.push(c.id);
  }
  return { counts: next, ids };
}

// Whether the owner sees terminal `id`'s screen now: on the stage, or in
// its card while open (typed into or pinned) with the window focused.
const seen = (d, id, focused) => id === d.stage || (focused && isOpen(d, id));

// Marks the terminals that rang where the owner did not see it.
export function rang(d, ids, { focused = false } = {}) {
  const rung = d.rung ?? [];
  return { ...d, rung: [...rung, ...ids.filter((id) => !seen(d, id, focused) && !rung.includes(id))] };
}

// A bell's mark lasts until its terminal is seen (on the stage, typed into,
// or open while the window is focused) or leaves its place. One put on by
// hand (toggleMark) is for coming back to: seeing, staging or typing into
// its terminal leaves it, and only Caps + b again or a line sent there
// (submitted) takes it off. A drop's mark lasts until its card is typed
// into or staged.
export function unmark(d, { focused = false } = {}) {
  const hand = { ...(d.bellHand ?? {}) };
  const rung = (d.rung ?? []).filter((id) => d.slots.includes(id) && (hand[id] || !seen(d, id, focused)));
  for (const id of Object.keys(hand)) if (!rung.includes(id)) delete hand[id];
  const drops = Object.keys(d.drops ?? {}).filter((id) => id !== d.stage && id !== d.typing && d.slots.includes(id));
  const same = rung.length === (d.rung ?? []).length && drops.length === Object.keys(d.drops ?? {}).length && JSON.stringify(hand) === JSON.stringify(d.bellHand ?? {});
  if (same) return d;
  return { ...d, rung, bellHand: hand, drops: Object.fromEntries(drops.map((id) => [id, d.drops[id]])) };
}

// Caps + b: the 🔔 on the terminal typed in (the card typed into, else the
// staged one) put on by hand, to come back to it later, or taken off.
export function toggleMark(d) {
  const id = focusedId(d);
  if (id == null) return d;
  const place = placeOfId(d, id);
  const hand = { ...(d.bellHand ?? {}) };
  delete hand[id];
  if ((d.rung ?? []).includes(id)) return { ...d, rung: d.rung.filter((x) => x !== id), bellHand: hand, said: `🔔 taken off place ${place}` };
  return { ...d, rung: [...(d.rung ?? []), id], bellHand: { ...hand, [id]: true }, said: `🔔 on place ${place} until you take it off or send something there` };
}

// A line sent into terminal `id` (Return typed into it): its hand-put 🔔
// has done its job and goes.
export function submitted(d, id) {
  if (!d.bellHand?.[id]) return d;
  const { [id]: _, ...hand } = d.bellHand;
  return { ...d, rung: (d.rung ?? []).filter((x) => x !== id), bellHand: hand };
}

// Something dropped into the terminal `id` while neither staged nor typed
// into: its card says what (app/renderer.js).
export function dropped(d, id, { files = 0, text = false }) {
  const was = d.drops?.[id] ?? { files: 0, texts: 0 };
  return { ...d, drops: { ...d.drops, [id]: { files: was.files + files, texts: was.texts + (text ? 1 : 0) } } };
}

// The card typed into, by its id: what a window started again by an update
// had, unless that terminal is now staged or gone.
export function typeId(d, id) {
  return tidy({ ...d, typing: id });
}

function trim(slots) {
  const s = [...slots];
  while (s.length && s[s.length - 1] == null) s.pop();
  return s;
}

const held = (d) => d.slots.filter((id) => id != null);

// Brings the places in line with the terminals that exist. `skip`: those
// that cannot take typing.
export function place(d, ids, skip = [], last = []) {
  const live = new Set(ids);
  const slots = d.slots.map((id) => (id != null && live.has(id) ? id : null));
  // One in `last` comes after every terminal held, never into a place left.
  for (const id of [...ids.filter((x) => !last.includes(x)), ...ids.filter((x) => last.includes(x))]) {
    if (slots.includes(id)) continue;
    if (last.includes(id)) while (slots.length && slots.at(-1) == null) slots.pop();
    const free = last.includes(id) ? -1 : slots.indexOf(null);
    if (free >= 0) slots[free] = id;
    else slots.push(id);
  }
  const next = { ...d, slots: trim(slots), open: d.open.filter((id) => live.has(id)), heights: unsize(d.heights, (id) => !live.has(id)) };
  if (next.stage == null || !live.has(next.stage)) next.stage = heir(next, null);
  if (d.typing != null && !live.has(d.typing)) next.typing = typingAfter(next, d.typing, skip);
  return tidy(next);
}

// Terminal `id` on the stage. The second stage's trades with the one staged
// until now, so there are still two.
const onStage = (d, id) => ({ ...d, stage: id, second: id === d.second && id !== d.stage ? d.stage : d.second });

export function focus(d, place) {
  const id = idAt(d, place);
  if (id == null) return d;
  return { ...onStage(d, id), moving: false };
}

// What takes the stage when the staged terminal `id` closes: place 1's, the
// central session, else the lowest-numbered place left (0 after 9, as on
// the number row), or none. The second stage's only when nothing else is
// left.
export function heir(d, id) {
  const left = held(d).filter((x) => x !== id);
  return left.find((x) => x !== d.second) ?? left[0] ?? null;
}

// Where the typing goes when the card typed into, `id`, goes: to whichever
// of the two stages had it last, the stage's (null) when there is no second
// one, when that is the one going, or when it cannot take typing (`skip`).
function typingAfter(d, id, skip) {
  const two = secondOf(d);
  return d.onSecond && two !== id && !skip.includes(two) ? two : null;
}

// The terminal `id` closed: a card's gives the typing back to the stage it
// came from (typingAfter), the staged one's gives the stage to its heir, the
// second stage's ends that.
export function closed(d, id, skip = []) {
  const next = { ...d, typing: id === d.typing ? typingAfter(d, id, skip) : d.typing, second: id === d.second ? null : d.second };
  return tidy(id === d.stage ? { ...next, stage: heir(next, id) } : next);
}

// The cards that can be typed into, top to bottom: by place, 0 after 9, as
// the column shows them, without the staged terminal's entry and those that
// cannot take typing (`skip`: ended, gone with the holder, not yet shown).
export const cardsInOrder = (d, skip = []) => held(d).filter((id) => id !== d.stage && !skip.includes(id));

// Ctrl+Tab and Ctrl+Shift+Tab: the typing goes to the next or previous
// terminal as the window shows them, the stage first and then the cards
// (cardsInOrder), each typed into where it is; nothing is staged and
// nothing moves. With a second stage that can take typing, the round is the
// stage and the pinned cards, a pinned one opening beside the second stage
// while it is typed into; the second stage stays the one it is. From an
// unpinned card it goes to the next or previous pinned card by place, never
// to the stage.
export function step(d, dir, skip = []) {
  if (d.view === 'topics') return stepShown(d, dir, skip);
  const second = secondOf(d);
  const two = second != null && !skip.includes(second) ? second : null;
  const loose = two != null && d.typing != null && d.typing !== two && !d.open.includes(d.typing);
  const cards = cardsInOrder(d, skip).filter((id) => two == null || id === two || id === d.typing || d.open.includes(id));
  const order = [...(!loose && held(d).includes(d.stage) ? [d.stage] : []), ...cards];
  if (!order.length) return { ...d, moving: false };
  const at = order.indexOf(d.typing ?? d.stage);
  const next = order[at < 0 ? 0 : (at + dir + order.length) % order.length];
  return { ...d, typing: next === d.stage ? null : next, moving: false };
}

// The topics view shows the stage alone, so Ctrl + Tab stages the next or
// previous terminal by place; with a card beside it (panelCards), the typing
// goes round the stage and that.
function stepShown(d, dir, skip) {
  const beside = panelCards(d).filter((id) => !skip.includes(id));
  const order = beside.length ? [d.stage, ...beside] : held(d).filter((id) => id === d.stage || !skip.includes(id));
  if (!order.length) return { ...d, moving: false };
  const at = order.indexOf(beside.length ? (d.typing ?? d.stage) : d.stage);
  const next = order[at < 0 ? 0 : (at + dir + order.length) % order.length];
  if (!beside.length) return { ...onStage(d, next), typing: null, moving: false };
  return { ...d, typing: next === d.stage ? null : next, moving: false };
}

// The terminal typed in: the card typed into, else the staged one. The
// keys that act on one terminal (a move, a restart, a close, a new
// terminal's folder) act on this one.
export const focusedId = (d) => d.typing ?? d.stage;

// A move takes the terminal typed in, or `id`'s (a card dragged), to place
// `to`, trading places with whoever holds it. Without a place it is the
// first step, which waits.
export function move(d, to, id = focusedId(d)) {
  const from = placeOfId(d, id);
  if (from == null) return { ...d, moving: false, said: null };
  if (to == null) return { ...d, moving: true, said: null };
  if (to === from) return { ...d, moving: false, said: `already in place ${to}` };
  const slots = [...d.slots];
  const at = indexOfPlace(to);
  while (slots.length <= at) slots.push(null);
  const other = slots[at];
  [slots[indexOfPlace(from)], slots[at]] = [other, id];
  return { ...d, slots: trim(slots), moving: false, said: other == null ? `moved to place ${to}` : `swapped places ${from} and ${to}` };
}

// After every change: when the stage changed, what was on it is the one the
// stage key brings back; and which of the two stages had the typing last,
// which typing into another card leaves as it was.
export function remember(was, next) {
  const two = secondOf(next);
  const onSecond = two != null && (next.typing === two || (next.typing != null && !!was.onSecond));
  return { ...next, onSecond, ...(next.stage !== was.stage && was.stage != null ? { back: was.stage } : {}) };
}

// Cmd + Shift + Return, the stage key: the card typed into goes on the
// stage, and the typing with it; on the stage, the terminal staged before
// comes back (remember), so a second press undoes the first. With a second
// stage, a press on either stage trades the two.
export function swap(d) {
  const id = d.typing ?? secondOf(d);
  if (id != null) return { ...onStage(d, id), typing: null };
  if (d.back != null && d.back !== d.stage && d.slots.includes(d.back)) return { ...d, stage: d.back, typing: null };
  return { ...d, said: `${CMD} + Shift + Return stages the card typed into; nothing was on the stage before this one` };
}

export function cancel(d) {
  if (d.armed) return { ...d, armed: null, said: `${d.armed} cancelled` };
  return d.moving ? { ...d, moving: false, said: 'move cancelled' } : d;
}

// Typing into a card: its terminal takes what is typed, the stage shows
// what it showed. A click in the terminal of the card typed into keeps the
// typing there, as a click on the stage keeps it on the stage; a click on
// the stage or on the staged terminal's own card (the stage's) ends it,
// and so does anything that stages a terminal.
export function type(d, place) {
  const id = idAt(d, place);
  if (id == null || id === d.stage) return { ...d, typing: null };
  return { ...d, typing: id };
}

// The card typed into, or the second stage's, that is no longer a card: its
// terminal went, or is on the stage.
function tidy(d) {
  const isCard = (id) => id == null || (id !== d.stage && d.slots.includes(id));
  if (isCard(d.typing) && isCard(d.second)) return d;
  return { ...d, typing: isCard(d.typing) ? d.typing : null, second: isCard(d.second) ? d.second : null };
}

// The second stage's terminal, or null. A desk just loaded has one saved
// that may be gone.
export const secondOf = (d) => (d.second != null && d.second !== d.stage && d.slots.includes(d.second) ? d.second : null);

// The cards that have the whole column between them, the others showing
// their heads, or null when no card takes it. Never the staged terminal's,
// whose screen is the stage's.
//
// A terminal whose editor has the notes review open takes it alone, while
// its card is typed into, or pinned with no other card typed into: a review
// needs the room (its suggestions drawn over the notes, the hint line, the
// overview across the top). Else the second stage's has it, with any other
// card beside it only while that one is typed into.
export function taking(d) {
  for (const id of d.reviewing ?? []) {
    if (id === d.stage || !d.slots.includes(id)) continue;
    if (id === d.typing || (d.typing == null && d.open.includes(id))) return [id];
  }
  const two = secondOf(d);
  if (two == null) return null;
  return d.typing == null || d.typing === two ? [two] : [two, d.typing];
}

// Whether the column is too short to give every card that would be open the
// height it needs. Shared among them all, each would be cut to its last
// rows, too few for Claude Code to draw the line being typed. Only the one
// typed into is open then, and none while a stage is: the pinned cards all
// look the same, whichever was typed into last, keep their pins and show
// what a closed card does. A stopped terminal's card has no screen, so it
// takes a closed one's height. A height given by hand has no say.
export function crowded(d) {
  const { room } = d;
  if (!room || taking(d)) return false;
  const cards = cardsInOrder(d);
  const up = cards.filter((id) => (id === d.typing || d.open.includes(id)) && !d.stopped?.includes(id));
  if (up.length < 2) return false;
  const all = held(d).length;
  const need = up.length * room.open + (all - up.length) * room.closed + (all - 1) * room.gap;
  return need > room.height;
}

// The stopped terminals among the server's cards. One on its way back is left
// out: counted as open from the start, the first ones back do not open only to
// close again as the rest come.
export const stoppedIn = (cards) => cards.filter((c) => c.state === 'gone' && c.back !== 'waiting' && c.back !== 'coming').map((c) => c.id);

// The cards the topics view shows where its topics are: the second stage's,
// and the one typed into. Null in the cards view.
export function panelCards(d) {
  return d.view === 'topics' ? [...new Set([secondOf(d), d.typing].filter((id) => id != null))] : null;
}

// What a line that goes no further west says of the column beside the stage.
function beside(d) {
  if (secondOf(d) != null) return 'the second stage is as wide as it goes';
  const n = d.view === 'topics' ? panelCards(d).length : 2;
  return n === 1 ? 'the card is as wide as it goes' : `the ${n ? 'cards' : 'topics'} are as wide as they go`;
}

// Whether the topics' list is there to be typed into: nothing has its place.
export const listable = (d) => d.view === 'topics' && d.typing == null && !panelCards(d).length;

// Whether the card of terminal `id` is open: one that has the column
// (taking); else typed into, or pinned open by the owner where the column
// has room for every such card (crowded). Whether its session is mid-turn has
// no say.
export function isOpen(d, id) {
  const panel = panelCards(d);
  if (panel) return panel.includes(id);
  const have = taking(d);
  if (have) return have.includes(id);
  return id === d.typing || (d.open.includes(id) && !crowded(d));
}

// How many lines of its last message each closed card shows, when no card is
// open and the column has `total` lines for them: `cards` as { want,
// needsYou, since }, `want` the lines the whole message takes. A message
// that needs less than an even share gets what it needs, and the longer ones
// divide the rest evenly. Lines left over from that go one each, first to a
// session that needs the owner, then to those that changed last. Every card
// has one, however short the column.
export function shareLines(cards, total) {
  const lines = cards.map(() => 1);
  const order = cards.map((_c, i) => i).sort((a, b) => !!cards[b].needsYou - !!cards[a].needsYou || (cards[b].since ?? 0) - (cards[a].since ?? 0));
  let spare = total - cards.length;
  while (spare > 0) {
    const short = order.filter((i) => lines[i] < cards[i].want);
    if (!short.length) break;
    const each = Math.max(1, Math.floor(spare / short.length));
    for (const i of short) {
      const n = Math.min(each, cards[i].want - lines[i], spare);
      lines[i] += n;
      spare -= n;
    }
  }
  return lines;
}

// Whether the closed cards take the heights shareLines gives them now: when
// the column changed (`changed`: what is staged, open or in it, its size),
// when a line such as a restart's note has pushed the last card out
// (`overflows`), while the window is hidden, and once it has been out of focus
// and unused for five minutes, as for an update (lib/update.mjs, auto).
// Otherwise they keep the ones they have, so that a message arriving moves
// nothing in a window in view, in focus or beside another.
const QUIET_MS = 5 * 60000;
export const heightsDue = ({ changed, overflows, hidden, quietSince, now }) => changed || overflows || hidden || (quietSince != null && now - quietSince >= QUIET_MS);

// The tip for a message its card cuts, `shown` lines of it: how many lines of
// `line` px, and whether below the message (from `top` to `bottom` in a window
// of `height`) or above it. At least fourteen or twice the card's, where the
// window has room; null where it has none for more than the card shows.
const TIP_EDGES = 6 + 6 + 8; // to the message, to the window's edge, its own
export function tipLines({ top, bottom, height, line, shown }) {
  const want = Math.max(14, 2 * shown);
  const below = Math.floor((height - bottom - TIP_EDGES) / line);
  const above = Math.floor((top - TIP_EDGES) / line);
  const under = below >= want || below >= above;
  const lines = Math.min(want, under ? below : above);
  return lines > shown ? { lines, below: under } : null;
}

// Whether `id`'s card has the whole column to itself.
export const alone = (d, id) => {
  const have = taking(d);
  return have?.length === 1 && have[0] === id;
};

// Cmd + Return: the card typed into becomes the second stage; on either
// stage while there is one, that ends, its card as open as it was before.
// On the stage without one, the card typed into last (`last`) becomes it,
// the typing staying on the stage. One that cannot take typing (`skip`) is
// refused. In the topics view, where nothing but the stage is typed into,
// the one staged before becomes it first, and ending it ends the typing
// there too.
export function toggleSecond(d, { last = null, skip = [] } = {}) {
  const topics = d.view === 'topics';
  const two = secondOf(d);
  if (two != null && (d.typing == null || d.typing === two)) return { ...d, second: null, typing: topics ? null : d.typing, said: 'second stage ended' };
  const id = d.typing ?? (topics ? [d.back, last] : [last]).find((x) => x !== d.stage && d.slots.includes(x)) ?? null;
  if (id == null) return { ...d, said: topics ? `${CMD} + Return puts the terminal staged before this one beside the stage; stage another first` : `${CMD} + Return makes a card typed into a second stage; type into one first` };
  const place = placeOfId(d, id);
  if (skip.includes(id)) return { ...d, said: `place ${place} is not running: no second stage` };
  const round = topics ? 'Ctrl + (Shift +) Tab goes between the two' : 'Ctrl + (Shift +) Tab goes round the stage and the pinned cards';
  return { ...d, second: id, said: `second stage: place ${place} · ${round} · ${CMD} + Return ends it` };
}

// The second stage unpinned: it ends, and its card is no longer pinned, so
// it closes unless the typing is in it, and then once that leaves.
function unpinSecond(d) {
  const id = d.second;
  return { ...d, second: null, open: d.open.filter((x) => x !== id), moving: false, pinNote: { id, what: id === d.typing ? 'unpinned' : 'closed' } };
}

// What a card just pinned says: that it stays open, or, while another card
// takes the column once the typing leaves this one, that it opens after, or,
// on a column too short for every pinned card, that it opens when they fit.
const pinWord = (d, id) => {
  if (d.view === 'topics') return 'pinned-cards';
  const left = { ...d, typing: null };
  return crowded(left) ? 'pinned-crowded' : isOpen(left, id) ? 'pinned' : 'pinned-folded';
};

// A card's pin: the card at `place` opens, pinned, or closes, which
// drops a height given it. On the card typed into, which is open while
// typed into, it pins or unpins (togglePin): closing that card would send
// the typing elsewhere, out of the terminal being worked in. The staged
// terminal has no card to pin.
export function toggleOpen(d, place) {
  const id = idAt(d, place);
  if (id == null) return d;
  if (id === d.stage) return { ...d, said: `place ${place} is on the stage: a pin is for a card` };
  if (id === d.typing) return togglePin(d, id);
  if (id === secondOf(d)) return { ...unpinSecond(d), heights: unsize(d.heights, (x) => x === id) };
  const without = d.open.filter((x) => x !== id);
  if (d.open.includes(id)) return { ...d, open: without, heights: unsize(d.heights, (x) => x === id), moving: false, pinNote: { id, what: 'closed' } };
  const next = { ...d, open: [...without, id], moving: false };
  return { ...next, pinNote: { id, what: pinWord(next, id) } };
}

// The card typed into, pinned open or unpinned; unpinned, it stays open
// while the typing is in it and closes once the typing leaves. The second
// stage counts as pinned, so this ends it (unpinSecond).
function togglePin(d, id) {
  if (id === secondOf(d)) return unpinSecond(d);
  if (d.open.includes(id)) return { ...d, open: d.open.filter((x) => x !== id), moving: false, pinNote: { id, what: 'unpinned' } };
  const next = { ...d, open: [...d.open, id], moving: false };
  return { ...next, pinNote: { id, what: pinWord(next, id) } };
}

// Opt + N: the typing goes to place N's terminal where it is (type): its
// card opens while typed into, and the staged one takes it on the stage. On
// the card already typed into, it pins or unpins.
export function goTo(d, place) {
  const id = idAt(d, place);
  if (id == null) return { ...d, said: `nothing in place ${place}` };
  if (id === d.typing) return togglePin(d, id);
  // The topics view has no card to open for one it does not show.
  if (d.view === 'topics' && id !== d.stage && !isOpen(d, id)) return { ...focus(d, place), typing: null };
  return type(d, place);
}

// Caps + Return: the card typed into is pinned or unpinned (togglePin).
// Without one, the second stage is unpinned, which ends it; without that
// either, the terminal staged before this one (as the stage key would bring
// back) opens or closes.
export function keepOpen(d) {
  if (d.typing != null) return togglePin(d, d.typing);
  if (secondOf(d) != null) return toggleOpen(d, placeOfId(d, d.second));
  if (d.view === 'topics') return { ...d, said: `pins are for the cards view (${CMD} + o)` };
  const back = d.back != null && d.back !== d.stage && d.slots.includes(d.back) ? d.back : null;
  if (back == null) return { ...d, said: 'Caps + Return pins the card typed into, or opens the terminal staged before this one; there is neither' };
  return toggleOpen(d, placeOfId(d, back));
}

// A message sent from a card at rest opens it, and it stays open.
export function sent(d, id) {
  if (!d.slots.includes(id) || d.open.includes(id)) return d;
  return { ...d, open: [...d.open, id] };
}

// A new terminal (Cmd + t) opens as a card typed into, where it is; the
// stage keeps what it shows.
export function arrived(d, id) {
  if (!d.slots.includes(id) || id === d.stage) return d;
  const open = d.open.includes(id) ? d.open : [...d.open, id];
  // In the topics view it takes the stage, and the typing with it.
  return d.view === 'topics' ? { ...onStage(d, id), typing: null, open } : { ...d, typing: id, open };
}

// Caps + Shift + t, n: the card typed into a step less or more height
// than its share, which it keeps (`heights`) until it closes or its
// terminal goes. Each step is half as much again (app/renderer.js, `--grow`).
export const HEIGHT_STEPS = 3;
export function height(d, dir) {
  if (d.view === 'topics') return { ...d, said: 'the topics view keeps its heights: Caps + Shift + t, n size a card in the cards view' };
  const id = d.typing;
  if (id == null) return { ...d, said: 'Caps + Shift + t, n size the card typed into; type into one first' };
  if (alone(d, id)) return { ...d, said: 'this card has the whole column' };
  const n = (d.heights?.[id] ?? 0) + dir;
  if (Math.abs(n) > HEIGHT_STEPS) return { ...d, said: dir > 0 ? 'as tall as a card goes' : 'as short as a card goes' };
  const heights = { ...d.heights, [id]: n };
  if (n === 0) delete heights[id];
  return { ...d, heights };
}

// The heights kept, less those `drop` names.
function unsize(heights, drop) {
  if (!heights) return heights;
  return Object.fromEntries(Object.entries(heights).filter(([id]) => !drop(id)));
}

// A terminal staged by its id, as a jump from an editor asks: only one that
// holds a place.
export function stageId(d, id) {
  if (!d.slots.includes(id)) return d;
  return { ...onStage(d, id), moving: false, armed: null, typing: null, list: false };
}

// What a step said lasts until the next action, and any action but a move
// ends a waiting move; any but its own letter ends an armed restart or
// update, and any but its own chord an armed close. The restart, the
// update, a new terminal and a close are the window's to run. The typing stays
// in the topics' list through what only changes how the desk looks.
const IN_LIST = new Set(['list', 'split', 'height', 'strip', 'mark']);
export function apply(d, a) {
  const was = { ...d, said: null, pinNote: null, list: !!d.list && IN_LIST.has(a.type) };
  const next = (() => {
    switch (a.type) {
      case 'arm':
        return { ...was, armed: a.what, armedAgain: false };
      case 'restart':
      case 'update':
      case 'holder':
      case 'new':
      case 'close':
        return was;
      case 'focus':
        // An empty place has no card: the press only says so.
        return idAt(was, a.place) == null ? { ...was, said: `nothing in place ${a.place}` } : { ...focus(was, a.place), typing: null };
      case 'swap':
        return swap(was);
      case 'second':
        return toggleSecond(was, a);
      case 'cycle':
        return step(was, a.dir, a.skip);
      case 'type':
        return type(was, a.place);
      case 'untype':
        return { ...was, typing: null };
      case 'list':
        return { ...was, list: listable(was) };
      case 'move':
        return move(was, a.place, a.id);
      case 'open':
        return goTo(was, a.place);
      case 'fold':
        return toggleOpen(was, a.place);
      case 'mark':
        return toggleMark(was);
      case 'pin':
        return keepOpen(was);
      case 'view': {
        const view = was.view === 'topics' ? 'cards' : 'topics';
        const { fromCard, ...rest } = was;
        const back = fromCard && was.typing == null && was.stage === fromCard.card && was.slots.includes(fromCard.stage) && secondOf(was) !== fromCard.stage;
        if (view === 'cards') return back ? { ...rest, view, stage: fromCard.stage, typing: fromCard.card } : { ...rest, view };
        // The terminal typed into keeps the typing: in its card, where the
        // topics view shows that, else on the stage.
        if (was.typing == null || was.typing === secondOf(was) || was.reviewing?.includes(was.typing)) return { ...rest, view };
        return { ...rest, view, stage: was.typing, typing: null, fromCard: { stage: was.stage, card: was.typing } };
      }
      case 'split':
        return a.to == null ? { ...was, said: a.dir > 0 ? 'the stage is as wide as it goes' : beside(was) } : { ...was, split: a.to };
      case 'height':
        return height(was, a.dir);
      case 'cancel':
        return cancel(was);
      case 'strip':
        return { ...was, strip: !d.strip };
      default:
        return null;
    }
  })();
  if (!next) return d;
  if (next.fromCard && next.stage !== next.fromCard.card) next.fromCard = null;
  return { ...tidy(next), moving: a.type === 'move' ? next.moving : false, armed: a.type === 'arm' ? next.armed : null };
}
