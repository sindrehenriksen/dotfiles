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
//     open:  [id, ...]          session cards at rest opened to show their
//                               last lines (Opt + N)
//     collapsed: [id, ...]      cards collapsed to their head line (Opt + N
//                               on one that shows its screen); saved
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
//     secondary: id | null      the card pinned as secondary: it leads the
//                               column, expanded with its terminal's screen
//                               whether typed into or not; saved
//     split: n                  steps the line between the stage and the
//                               cards has moved, positive for a wider stage
//                               (lib/layout.mjs); saved
//     heights: { id: n }        steps a card's height has been given, more
//                               or less than its share (Caps + Shift + t/n);
//                               saved, and dropped when it collapses or its
//                               terminal goes
//
// A terminal gone with the holder keeps its place until it is restored,
// since the server still lists it.

export function empty() {
  return { slots: [], stage: null, moving: false, armed: null, open: [], collapsed: [], typing: null, strip: true, said: null, rung: [] };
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
  const next = { ...d, slots: trim(slots), open: d.open.filter((id) => live.has(id)), collapsed: (d.collapsed ?? []).filter((id) => live.has(id)), secondary: d.secondary != null && live.has(d.secondary) ? d.secondary : null, heights: unsize(d.heights, (id) => !live.has(id)) };
  if (next.stage == null || !live.has(next.stage)) next.stage = held(next)[0] ?? null;
  return untype(next);
}

export function focus(d, place) {
  const id = idAt(d, place);
  if (id == null) return d;
  return { ...d, stage: id, moving: false };
}

// The terminal next to `id` in place order (`dir` 1 or -1), wrapping, holes
// skipped: what takes the stage when the staged one closes.
export function neighbour(d, id, dir = 1) {
  const order = held(d);
  if (!order.length) return null;
  const at = order.indexOf(id);
  return order[at < 0 ? 0 : (at + dir + order.length) % order.length];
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

// Opt + N, or a card's chevron: the card at `place` away from how it
// shows, or back. `screen`: whether it shows its terminal's screen now (a
// shell, an editor, a running session, the card typed into or pinned),
// which collapses it to its head line; one that does not (a session at
// rest) opens to its last lines, or closes them. Either stays so until
// toggled again.
// Collapsing the card typed into gives the typing back to the stage: a
// head line cannot show what is typed. A collapsed card clicked shows its
// screen while typed into (lib/heat.mjs, room) and is one line again after.
export function toggleOpen(d, place, screen = false) {
  const id = idAt(d, place);
  if (id == null) return d;
  const collapsed = d.collapsed ?? [];
  const without = (l) => l.filter((x) => x !== id);
  if (collapsed.includes(id)) return { ...d, collapsed: without(collapsed), moving: false };
  if (screen) return { ...d, open: without(d.open), collapsed: [...collapsed, id], typing: d.typing === id ? null : d.typing, heights: unsize(d.heights, (x) => x === id), moving: false };
  if (d.open.includes(id)) return { ...d, open: without(d.open), moving: false };
  return { ...d, open: [...d.open, id], moving: false };
}

// Caps + Return, or a card's pin: the terminal at `place` becomes the
// secondary card, or, without a place, the card typed into, else the
// terminal staged before this one (as the stage key would bring back). One
// at a time: pinning another replaces it, and pinning the secondary again
// unpins it, which returns it to its group.
export function pin(d, place = null) {
  const id = place != null ? idAt(d, place) : (d.typing ?? (d.back != null && d.back !== d.stage && d.slots.includes(d.back) ? d.back : null));
  if (id == null) return { ...d, said: place != null ? `nothing in place ${place}` : 'Caps + Return pins the card typed into, or the terminal staged before this one; there is neither' };
  return id === d.secondary ? { ...d, secondary: null } : { ...d, secondary: id };
}

// Caps + Shift + t, n: the card typed into a step less or more height
// than its share, which it keeps (`heights`) until it collapses or its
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
        return toggleOpen(was, a.place, !!a.screen);
      case 'pin':
        return pin(was, a.place ?? null);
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
