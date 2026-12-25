// Caps + h/t/n/s inside the desk (hammerspoon/init.lua, DeskKeys): the
// typing goes the way the key points, the stage on the left and the card
// column on the right, its cards top to bottom as drawn. Pure; the window
// process asks it (app/main.mjs, capsKey).
//
//   from the stage   east: the second stage when there is one, else the
//                    card typed into last, while it is still a card, else
//                    the card level with the stage's middle (the page
//                    measures it), else the column's first
//   from a card      west: the stage; north, south: the card above, below
//   from the stage with no such card, in the topics view   east: the
//                    topics' list (LIST), while it has a row to mark
//   from the list    west: the stage; north, south: the list's own, the row
//                    above, below, which end at its ends
//
// Anything else is an edge: the stage's west, north and south, the column's or
// the list's east, its top card's north and its bottom card's south, and the column's
// east from the stage when it has no card to type into or is not shown.
// At an edge nothing changes and Hammerspoon moves the window focus that way
// instead, so the desk is one more window in the row.
//
// The cards are in place order, less the staged terminal's entry and those
// that cannot take typing (`skip`), as Ctrl + Tab steps through them
// (lib/desk.mjs, cardsInOrder). The topics view has only those it shows
// (panelCards).
import { cardsInOrder, listable, panelCards, secondOf } from './desk.mjs';

export const DIRS = ['west', 'north', 'south', 'east'];

export const LIST = Symbol('list');

// The id to type into, `d.stage` for the stage, LIST, or null at an edge.
// `list`: whether the topics' list has a row.
export function goTarget(d, dir, { skip = [], level = null, last = null, shown = true, list = false } = {}) {
  if (d.list) return dir === 'east' ? null : dir === 'west' ? d.stage : LIST;
  const panel = panelCards(d);
  const cards = shown ? cardsInOrder(d, skip).filter((id) => !panel || panel.includes(id)) : [];
  const at = d.typing != null ? cards.indexOf(d.typing) : -1;
  if (d.typing == null || at < 0) {
    if (dir !== 'east') return null;
    if (!cards.length) return list && listable(d) ? LIST : null;
    const two = secondOf(d);
    if (cards.includes(two)) return two;
    if (cards.includes(last)) return last;
    return cards.includes(level) ? level : cards[0];
  }
  if (dir === 'west') return d.stage != null && d.slots.includes(d.stage) ? d.stage : null;
  if (dir === 'north') return cards[at - 1] ?? null;
  if (dir === 'south') return cards[at + 1] ?? null;
  return null;
}
