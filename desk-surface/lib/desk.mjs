// The desk's arrangement: which session holds which numbered place, which one
// is on the stage, a move half done, and which cards are open. Pure; the
// window process holds one and saves it.
//
// A place is the session's own: putting a session on the stage moves nobody,
// and its place shows "on the stage". Places change only by a move, or when a
// session arrives (first free place) or is gone (its place stays empty).
//
//   { slots: [id | null, ...]   slot N is slots[N - 1]
//     stage: id | null
//     moving: bool              a move waits for the place to go to
//     open:  [id, ...]          cards showing their last lines
//     typing: id | null         the card typed into: its session takes the
//                               typing while the stage keeps showing what
//                               it showed; staging anything ends it
//     notes: id | null          the notes: place 0, pinned below the others,
//                               in no slot
//     back:  id | null          what was staged before the notes
//     strip: bool               the key strip shown
//     armed: 'restart' | 'update' | 'holder' | 'close' | null
//                               a restart, an update or the holder's
//                               confirmation waits for its letter, a close
//                               for its chord again
//     armedAgain: bool          the holder's confirmation was refused for a
//                               session mid-turn and asks once more
//     said:  text | null        what the last step did, for a moment
//     rung:  [id, ...]          cards whose slot rang the bell off the
//                               stage, marked until staged
//     drops: { id: { files, texts } } }
//                               what was dropped into a card's session
//                               while it was not typed into, said on its
//                               card until it is typed into or staged
//
// A session gone with the holder keeps its place until it is restored,
// since the server still lists it.

export function empty() {
  return { slots: [], stage: null, moving: false, armed: null, open: [], typing: null, notes: null, back: null, strip: true, said: null, rung: [] };
}

// Which sessions rang since the last poll, from the server's bell count on
// each card (`counts` as the last call returned it). The first poll only
// takes the counts in; a count lower than before is a server that started
// again, and a session not seen before counts from nothing.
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

// Marks the cards of the sessions that rang, except the staged one.
export function rang(d, ids) {
  const rung = d.rung ?? [];
  return { ...d, rung: [...rung, ...ids.filter((id) => id !== d.stage && !rung.includes(id))] };
}

// A mark lasts until its session is staged or leaves its place; a drop's
// also until its card is typed into.
export function unmark(d) {
  const rung = (d.rung ?? []).filter((id) => id !== d.stage && d.slots.includes(id));
  const drops = Object.keys(d.drops ?? {}).filter((id) => id !== d.stage && id !== d.typing && (d.slots.includes(id) || id === d.notes));
  if (rung.length === (d.rung ?? []).length && drops.length === Object.keys(d.drops ?? {}).length) return d;
  return { ...d, rung, drops: Object.fromEntries(drops.map((id) => [id, d.drops[id]])) };
}

// Something dropped into the session `id` while neither staged nor typed
// into: its card says what (app/renderer.js).
export function dropped(d, id, { files = 0, text = false }) {
  const was = d.drops?.[id] ?? { files: 0, texts: 0 };
  return { ...d, drops: { ...d.drops, [id]: { files: was.files + files, texts: was.texts + (text ? 1 : 0) } } };
}

// The card typed into, by its id: what a window started again by an update
// had, unless that session is now staged or gone.
export function typeId(d, id) {
  return untype({ ...d, typing: id });
}

function trim(slots) {
  const s = [...slots];
  while (s.length && s[s.length - 1] == null) s.pop();
  return s;
}

const held = (d) => d.slots.filter((id) => id != null);

export function slotOfId(d, id) {
  const i = d.slots.indexOf(id);
  return i < 0 ? null : i + 1;
}

// Brings the places in line with the sessions that exist, and the notes
// (`notes`, an id or null), which take no place but can be staged.
export function place(d, ids, notes = null) {
  d = { ...d, notes };
  const live = new Set(notes ? [...ids, notes] : ids);
  const slots = d.slots.map((id) => (id != null && live.has(id) ? id : null));
  for (const id of ids) {
    if (id === notes || slots.includes(id)) continue;
    const free = slots.indexOf(null);
    if (free >= 0) slots[free] = id;
    else slots.push(id);
  }
  const next = { ...d, slots: trim(slots), open: d.open.filter((id) => live.has(id)) };
  if (next.stage == null || !live.has(next.stage)) next.stage = held(next)[0] ?? null;
  return untype(next);
}

export function focus(d, slot) {
  const id = d.slots[slot - 1];
  if (id == null) return d;
  return { ...d, stage: id, moving: false };
}

export function cycle(d, dir) {
  const order = held(d);
  if (!order.length) return { ...d, moving: false };
  const at = order.indexOf(d.stage);
  const next = at < 0 ? 0 : (at + dir + order.length) % order.length;
  return { ...d, stage: order[next], moving: false };
}

// A move takes the staged session to place `slot`, trading places with
// whoever holds it. Without a slot it is the first step, which waits. Place
// 0 is the notes', which never move.
export function move(d, slot) {
  const from = slotOfId(d, d.stage);
  const fixed = "the notes can't be moved";
  if (from == null) return { ...d, moving: false, said: d.stage == null ? null : fixed };
  if (slot == null) return { ...d, moving: true, said: null };
  if (slot === 0) return { ...d, moving: false, said: fixed };
  if (slot === from) return { ...d, moving: false, said: `already in place ${slot}` };
  const slots = [...d.slots];
  while (slots.length < slot) slots.push(null);
  const other = slots[slot - 1];
  [slots[from - 1], slots[slot - 1]] = [other, d.stage];
  return { ...d, slots: trim(slots), moving: false, said: other == null ? `moved to place ${slot}` : `swapped places ${from} and ${slot}` };
}

export function cancel(d) {
  if (d.armed) return { ...d, armed: null, said: `${d.armed} cancelled` };
  return d.moving ? { ...d, moving: false, said: 'move cancelled' } : d;
}

export function stageNotes(d) {
  if (d.notes == null) return d;
  return { ...d, stage: d.notes, back: d.stage === d.notes ? d.back : d.stage, moving: false };
}

// The editor quit (it is started again in the background): the stage goes
// back to what it held before the notes.
export function notesExited(d) {
  if (d.stage == null || d.stage !== d.notes) return d;
  return { ...d, stage: d.slots.includes(d.back) ? d.back : (held(d)[0] ?? null), back: null };
}

// Typing into a card: its session takes what is typed, the stage shows what
// it showed. Clicking the card again ends it, and so does anything that
// stages a session; the staged session's own card is the stage's.
export function type(d, slot) {
  const id = slot === 0 ? d.notes : d.slots[slot - 1];
  if (id == null || id === d.stage || id === d.typing) return { ...d, typing: null };
  return { ...d, typing: id };
}

// The card typed into is no longer one: it went, or it is on the stage.
function untype(d) {
  const ok = d.typing == null || (d.typing !== d.stage && (d.slots.includes(d.typing) || d.typing === d.notes));
  return ok ? d : { ...d, typing: null };
}

export function toggleOpen(d, slot) {
  const id = slot === 0 ? d.notes : d.slots[slot - 1];
  if (id == null) return d;
  const open = d.open.includes(id) ? d.open.filter((x) => x !== id) : [...d.open, id];
  return { ...d, open, moving: false };
}

// A session staged by its id, as a jump from the notes asks: only one that
// holds a place.
export function stageId(d, id) {
  if (!d.slots.includes(id)) return d;
  return { ...d, stage: id, moving: false, armed: null, typing: null };
}

// What a step said lasts until the next action, and any action but a move
// ends a waiting move; any but its own letter ends an armed restart or
// update, and any but its own chord an armed close. The restart, the
// update, a new slot and a close are the window's to run.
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
        return { ...focus(was, a.slot), typing: null };
      case 'cycle':
        return { ...cycle(was, a.dir), typing: null };
      case 'type':
        return type(was, a.slot);
      case 'untype':
        return { ...was, typing: null };
      case 'move':
        return move(was, a.slot);
      case 'open':
        return toggleOpen(was, a.slot);
      case 'cancel':
        return cancel(was);
      case 'notes':
        return { ...stageNotes(was), typing: null };
      case 'strip':
        return { ...was, strip: !d.strip };
      default:
        return null;
    }
  })();
  if (!next) return d;
  return { ...untype(next), moving: a.type === 'move' ? next.moving : false, armed: a.type === 'arm' ? next.armed : null };
}
