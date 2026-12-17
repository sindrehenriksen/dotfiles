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
//     open:  [id, ...]          cards the owner opened (Opt + N, the
//                               chevron, a message sent from the card):
//                               kept open until closed; saved
//     closed: [id, ...]         running sessions the owner closed, which
//                               would be open while they run: kept closed
//                               until their run ends; saved
//     typing: id | null         the card typed into: its terminal takes the
//                               typing while the stage keeps showing what
//                               it showed; staging anything ends it
//     back: id | null           the terminal staged before this one, which
//                               the stage key on the stage brings back
//     strip: bool               the key strip shown
//     armed: 'restart' | 'update' | 'holder' | 'close' | null
//                               a restart, an update or the holder's
//                               confirmation waits for its letter, a close
//                               for its chord again
//     armedAgain: bool          the holder's confirmation was refused for a
//                               session mid-turn and asks once more
//     said:  text | null        what the last step did, for a moment
//     rung:  [id, ...]          cards whose terminal rang the bell off the
//                               stage, marked until staged
//     drops: { id: { files, texts } }
//                               what was dropped into a card's terminal
//                               while it was not typed into, said on its
//                               card until it is typed into or staged
//     split: n                  steps the line between the stage and the
//                               cards has moved, positive for a wider stage
//                               (lib/layout.mjs); saved
//     heights: { id: n }        steps a card's height has been given, more
//                               or less than its share (Caps + Shift + t/n);
//                               saved, and dropped when it closes or its
//                               terminal goes
//   }
//
// A card is open (its terminal's screen, in its place in the column) or
// closed (its head, and a session's last message): open while typed into,
// while the owner keeps it open, and a session while it runs unless the
// owner closed it (isOpen). Opening a card moves no card.
//
// A terminal gone with the holder keeps its place until it is restored,
// since the server still lists it.

export function empty() {
  return { slots: [], stage: null, moving: false, armed: null, open: [], closed: [], typing: null, strip: true, said: null, rung: [] };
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
  // A v3 desk's pinned secondary card comes back open and its collapsed
  // ones closed. Its `open`, sessions at rest opened to their last lines,
  // does not: a closed card shows its last message already, and open now
  // means its whole screen.
  if (saved.v === 3) {
    const { secondary, collapsed, ...rest } = out;
    out = { ...rest, open: secondary && !(collapsed ?? []).includes(secondary) ? [secondary] : [], closed: collapsed ?? [] };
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

// Marks the cards of the terminals that rang, except the staged one.
export function rang(d, ids) {
  const rung = d.rung ?? [];
  return { ...d, rung: [...rung, ...ids.filter((id) => id !== d.stage && !rung.includes(id))] };
}

// A mark lasts until its terminal is staged or leaves its place; a drop's
// also until its card is typed into.
export function unmark(d) {
  const rung = (d.rung ?? []).filter((id) => id !== d.stage && d.slots.includes(id));
  const drops = Object.keys(d.drops ?? {}).filter((id) => id !== d.stage && id !== d.typing && d.slots.includes(id));
  if (rung.length === (d.rung ?? []).length && drops.length === Object.keys(d.drops ?? {}).length) return d;
  return { ...d, rung, drops: Object.fromEntries(drops.map((id) => [id, d.drops[id]])) };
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
  return untype({ ...d, typing: id });
}

function trim(slots) {
  const s = [...slots];
  while (s.length && s[s.length - 1] == null) s.pop();
  return s;
}

const held = (d) => d.slots.filter((id) => id != null);

// Brings the places in line with the terminals that exist.
export function place(d, ids) {
  const live = new Set(ids);
  const slots = d.slots.map((id) => (id != null && live.has(id) ? id : null));
  for (const id of ids) {
    if (slots.includes(id)) continue;
    const free = slots.indexOf(null);
    if (free >= 0) slots[free] = id;
    else slots.push(id);
  }
  const next = { ...d, slots: trim(slots), open: d.open.filter((id) => live.has(id)), closed: (d.closed ?? []).filter((id) => live.has(id)), heights: unsize(d.heights, (id) => !live.has(id)) };
  if (next.stage == null || !live.has(next.stage)) next.stage = held(next)[0] ?? null;
  return untype(next);
}

export function focus(d, place) {
  const id = idAt(d, place);
  if (id == null) return d;
  return { ...d, stage: id, moving: false };
}

// What takes the stage when the staged terminal `id` closes: place 1's, the
// central session, else the lowest-numbered place left (0 after 9, as on
// the number row), or none.
export function heir(d, id) {
  return held(d).find((x) => x !== id) ?? null;
}

// Ctrl+Tab and Ctrl+Shift+Tab: the typing goes to the next or previous
// terminal as the window shows them, the stage first and then the cards top
// to bottom (`column`, the page's order, lib/heat.mjs; place order, 0 after
// 9, until the page has said), as a click on its card would; nothing is
// staged and nothing moves. One that cannot take typing (`skip`: ended,
// gone with the holder, not yet shown) is passed over.
export function step(d, dir, skip = [], column = null) {
  const held = new Set(d.slots.filter((id) => id != null));
  const cards = (column ?? d.slots).filter((id) => id != null && id !== d.stage && held.has(id) && !skip.includes(id));
  const order = [...(held.has(d.stage) ? [d.stage] : []), ...cards];
  if (!order.length) return { ...d, moving: false };
  const at = order.indexOf(d.typing ?? d.stage);
  const next = order[at < 0 ? 0 : (at + dir + order.length) % order.length];
  return { ...d, typing: next === d.stage ? null : next, moving: false };
}

// The terminal typed in: the card typed into, else the staged one. The
// keys that act on one terminal (a move, a restart, a close, a new
// terminal's folder) act on this one.
export const focusedId = (d) => d.typing ?? d.stage;

// A move takes the terminal typed in to place `to`, trading places with
// whoever holds it. Without a place it is the first step, which waits.
export function move(d, to) {
  const id = focusedId(d);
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

// The stage changed: what was on it is the one the stage key brings back.
export function remember(was, next) {
  return next.stage !== was.stage && was.stage != null ? { ...next, back: was.stage } : next;
}

// Caps + Shift + Return, the stage key: the card typed into goes on the
// stage, and the typing with it; on the stage, the terminal staged before
// comes back (remember), so a second press undoes the first.
export function swap(d) {
  if (d.typing != null) return { ...d, stage: d.typing, typing: null };
  if (d.back != null && d.back !== d.stage && d.slots.includes(d.back)) return { ...d, stage: d.back, typing: null };
  return { ...d, said: 'Caps + Shift + Return stages the card typed into; nothing was on the stage before this one' };
}

export function cancel(d) {
  if (d.armed) return { ...d, armed: null, said: `${d.armed} cancelled` };
  return d.moving ? { ...d, moving: false, said: 'move cancelled' } : d;
}

// Typing into a card: its terminal takes what is typed, the stage shows
// what it showed. A click anywhere on the card typed into keeps the typing
// there, as a click on the stage keeps it on the stage; a click on the
// stage or on the staged terminal's own card (the stage's) ends it, and so
// does anything that stages a terminal.
export function type(d, place) {
  const id = idAt(d, place);
  if (id == null || id === d.stage) return { ...d, typing: null };
  return { ...d, typing: id };
}

// The card typed into is no longer one: it went, or it is on the stage.
function untype(d) {
  const ok = d.typing == null || (d.typing !== d.stage && d.slots.includes(d.typing));
  return ok ? d : { ...d, typing: null };
}

// Whether the card of terminal `id` is open: typed into, kept open by the
// owner, or a session that runs (`running`, lib/heat.mjs) and that the
// owner has not closed.
export function isOpen(d, id, running = false) {
  return id === d.typing || d.open.includes(id) || (running && !(d.closed ?? []).includes(id));
}

// Opt + N, or a card's chevron: the card at `place` opens, or closes.
// `running`: its session runs, so it is open unless closed, and closing it
// holds until its run ends (endRuns). Closing a card drops a height given
// it; closing the card typed into gives the typing back to the stage, as
// its head line cannot show what is typed.
export function toggleOpen(d, place, running = false) {
  const id = idAt(d, place);
  if (id == null) return d;
  const without = (l) => (l ?? []).filter((x) => x !== id);
  if (isOpen(d, id, running)) return { ...d, open: without(d.open), closed: running ? [...without(d.closed), id] : without(d.closed), typing: d.typing === id ? null : d.typing, heights: unsize(d.heights, (x) => x === id), moving: false };
  return { ...d, open: [...without(d.open), id], closed: without(d.closed), moving: false };
}

// Caps + Return: the card typed into, open while typed into, is kept open
// after, or no longer; without one, the terminal staged before this one
// (as the stage key would bring back) opens or closes.
export function keepOpen(d, running = false) {
  const id = d.typing;
  if (id != null) {
    const kept = d.open.includes(id);
    const without = (l) => (l ?? []).filter((x) => x !== id);
    return kept ? { ...d, open: without(d.open), said: 'closes when the typing leaves it' } : { ...d, open: [...d.open, id], closed: without(d.closed), said: 'kept open' };
  }
  const back = d.back != null && d.back !== d.stage && d.slots.includes(d.back) ? d.back : null;
  if (back == null) return { ...d, said: 'Caps + Return keeps the card typed into open, or opens the terminal staged before this one; there is neither' };
  return toggleOpen(d, placeOfId(d, back), running);
}

// A message sent from a card at rest opens it, and it stays open.
export function sent(d, id) {
  if (!d.slots.includes(id) || d.open.includes(id)) return d;
  return { ...d, open: [...d.open, id], closed: (d.closed ?? []).filter((x) => x !== id) };
}

// A closed running session opens again on its next run: once it no longer
// runs (`running`, the ids that do), the close is forgotten.
export function endRuns(d, running) {
  const closed = (d.closed ?? []).filter((id) => running.includes(id));
  return closed.length === (d.closed ?? []).length ? d : { ...d, closed };
}

// A new terminal (Cmd + t) opens as a card typed into, where it is; the
// stage keeps what it shows.
export function arrived(d, id) {
  if (!d.slots.includes(id) || id === d.stage) return d;
  return { ...d, typing: id, open: d.open.includes(id) ? d.open : [...d.open, id] };
}

// Caps + Shift + t, n: the card typed into a step less or more height
// than its share, which it keeps (`heights`) until it closes or its
// terminal goes. Each step is half as much again (app/renderer.js, `--grow`).
export const HEIGHT_STEPS = 3;
export function height(d, dir) {
  const id = d.typing;
  if (id == null) return { ...d, said: 'Caps + Shift + t, n size the card typed into; type into one first' };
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
  return { ...d, stage: id, moving: false, armed: null, typing: null };
}

// What a step said lasts until the next action, and any action but a move
// ends a waiting move; any but its own letter ends an armed restart or
// update, and any but its own chord an armed close. The restart, the
// update, a new terminal and a close are the window's to run.
export function apply(d, a) {
  const was = { ...d, said: null };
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
      case 'cycle':
        return step(was, a.dir, a.skip, a.column);
      case 'type':
        return type(was, a.place);
      case 'untype':
        return { ...was, typing: null };
      case 'move':
        return move(was, a.place);
      case 'open':
        return toggleOpen(was, a.place, !!a.running);
      case 'pin':
        return keepOpen(was, !!a.running);
      case 'split':
        return a.to == null ? { ...was, said: a.dir > 0 ? 'the stage is as wide as it goes' : 'the cards are as wide as they go' } : { ...was, split: a.to };
      case 'height':
        return height(was, a.dir);
      case 'retired':
        return { ...was, said: `${a.was} is ${a.now} now` };
      case 'cancel':
        return cancel(was);
      case 'strip':
        return { ...was, strip: !d.strip };
      default:
        return null;
    }
  })();
  if (!next) return d;
  return { ...untype(next), moving: a.type === 'move' ? next.moving : false, armed: a.type === 'arm' ? next.armed : null };
}
