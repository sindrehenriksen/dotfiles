// Caps + h/t/n/s inside the desk (hammerspoon/init.lua, DeskKeys): the
// typing goes the way the key points, the stage on the left and the card
// column on the right, its cards top to bottom as drawn. Pure; the window
// process asks it (app/main.mjs, capsKey).
//
//   from the stage   east: the card typed into last, while it is still a
//                    card, else the card level with the stage's middle (the
//                    page measures it), else the column's first
//   from a card      west: the stage; north, south: the card above, below
//
// Anything else is an edge: the stage's west, north and south, the column's
// east, its top card's north and its bottom card's south, and the column's
// east from the stage when it has no card to type into or is not shown.
// At an edge nothing changes and Hammerspoon moves the window focus that way
// instead, so the desk is one more window in the row.
//
// The cards are those Ctrl + Tab steps through (lib/desk.mjs, step): the
// column's order, less the staged terminal's entry and those that cannot
// take typing (`skip`).

export const DIRS = ['west', 'north', 'south', 'east'];

// The id to type into, `d.stage` for the stage, or null at an edge.
export function goTarget(d, dir, { column = null, skip = [], level = null, last = null, shown = true } = {}) {
  const held = new Set(d.slots.filter((id) => id != null));
  const cards = shown ? (column ?? d.slots).filter((id) => id != null && id !== d.stage && held.has(id) && !skip.includes(id)) : [];
  const at = d.typing != null ? cards.indexOf(d.typing) : -1;
  if (d.typing == null || at < 0) {
    if (dir !== 'east' || !cards.length) return null;
    if (cards.includes(last)) return last;
    return cards.includes(level) ? level : cards[0];
  }
  if (dir === 'west') return held.has(d.stage) ? d.stage : null;
  if (dir === 'north') return cards[at - 1] ?? null;
  if (dir === 'south') return cards[at + 1] ?? null;
  return null;
}
