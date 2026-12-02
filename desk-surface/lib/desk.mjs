// The desk's arrangement: which session holds which numbered place, which one
// is on the stage, a swap half done, and which cards are open. Pure; the
// window process holds one and saves it.
//
// A place is the session's own: putting a session on the stage moves nobody,
// and its place shows "on the stage". Places change only by a swap, or when a
// session arrives (first free place) or is gone (its place stays empty).
//
//   { slots: [id | null, ...]   slot N is slots[N - 1]
//     stage: id | null
//     armed: slot | null        the first key of a swap
//     open:  [id, ...] }        cards showing their last lines

export function empty() {
  return { slots: [], stage: null, armed: null, open: [] };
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

// Brings the places in line with the sessions that exist.
export function place(d, ids) {
  const live = new Set(ids);
  const slots = d.slots.map((id) => (id != null && live.has(id) ? id : null));
  for (const id of ids) {
    if (slots.includes(id)) continue;
    const free = slots.indexOf(null);
    if (free >= 0) slots[free] = id;
    else slots.push(id);
  }
  const next = { ...d, slots: trim(slots), open: d.open.filter((id) => live.has(id)) };
  if (next.stage == null || !live.has(next.stage)) next.stage = held(next)[0] ?? null;
  return next;
}

export function focus(d, slot) {
  const id = d.slots[slot - 1];
  if (id == null) return d;
  return { ...d, stage: id, armed: null };
}

export function cycle(d, dir) {
  const order = held(d);
  if (!order.length) return { ...d, armed: null };
  const at = order.indexOf(d.stage);
  const next = at < 0 ? 0 : (at + dir + order.length) % order.length;
  return { ...d, stage: order[next], armed: null };
}

export function swap(d, slot) {
  if (d.armed == null) return { ...d, armed: slot };
  if (d.armed === slot) return { ...d, armed: null };
  const slots = [...d.slots];
  while (slots.length < Math.max(d.armed, slot)) slots.push(null);
  [slots[d.armed - 1], slots[slot - 1]] = [slots[slot - 1], slots[d.armed - 1]];
  return { ...d, slots: trim(slots), armed: null };
}

export function toggleOpen(d, slot) {
  const id = d.slots[slot - 1];
  if (id == null) return d;
  const open = d.open.includes(id) ? d.open.filter((x) => x !== id) : [...d.open, id];
  return { ...d, open, armed: null };
}

export function apply(d, a) {
  switch (a.type) {
    case 'focus':
      return focus(d, a.slot);
    case 'cycle':
      return cycle(d, a.dir);
    case 'swap':
      return swap(d, a.slot);
    case 'open':
      return toggleOpen(d, a.slot);
    default:
      return d;
  }
}
