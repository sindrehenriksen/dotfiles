// How the window's width and height are shared out: the stage, the card
// column beside it, and the tile area under the stage. Pure, for the tests;
// the page loads it as a module (app/renderer.js).
//
//   width, height   the page's size
//   screen          the width of the screen the window is on
//
// The stage takes at most a third of the screen and the cards the rest;
// once the cards have as much as the stage, any width further is shared
// evenly. The window is meant to sit on two thirds of the screen, which so
// gives the stage and the cards a third each, and a window over the whole
// screen is split down the middle. The third is half of what a window on
// two thirds of the screen leaves the two columns, after the window
// manager's margins around it (EDGE, as hammerspoon/init.lua's GAP places
// it) and the page's own padding, so that there the two come out equal.
// A third, since a wider stage there only draws longer lines, while the
// cards, where most of the desk is read, are squeezed.
//
// A narrower window keeps the stage at its third and gives the cards what
// is left, down to a card column of 30% of the window (320 to 620 px);
// under 760 px wide the cards take a narrow column, and under 520 px none,
// the stage the whole width. The tile area takes 24% of the height under
// the stage (150 to 290 px), and none in a window under 600 px high, where
// every row goes to the stage. `alerts` is how many alerts the tile area
// lists: three, or one where it is under 250 px, so the charts keep theirs.
//
// `split` moves the line between the stage and the cards from there, by
// that many steps of a twentieth of the width they share (Caps + Shift +
// h/s, app/main.mjs, capsKey): positive widens the stage, negative the
// cards. The cards keep their minimum, and the stage keeps 30% of that
// width, or its third when that is less.

const PAD = 10; // main's padding left and right, and the gap between
const EDGE = 15; // the margins left and right of a window placed on two thirds of a screen

const tilesFor = (height) => (height < 600 ? 0 : Math.min(290, Math.max(150, Math.round(height * 0.24))));

export function layout({ width, height, screen, split = 0 }) {
  const tiles = tilesFor(height);
  const alerts = tiles < 250 ? 1 : 3;
  if (width < 520) return { stage: width - 2 * PAD, cards: 0, tiles, alerts };
  const room = width - 3 * PAD;
  const third = (((screen || width) * 2) / 3 - EDGE - 3 * PAD) / 2;
  const cardsMin = width < 760 ? 200 : Math.min(620, Math.max(320, Math.round(width * 0.3)));
  const base = Math.max(0, Math.min(Math.max(third, room / 2), room - cardsMin));
  const moved = base + (Number.isInteger(split) ? split : 0) * (room / 20);
  const stage = Math.round(Math.max(Math.min(base, room * 0.3), Math.min(moved, room - cardsMin)));
  return { stage, cards: room - stage, tiles, alerts };
}

// The topics view: the stage, with the tiles under it as high as they need
// (app/topics.css), and the topics in their own column at the right. The
// topics take 600 px where the window has 1430 for both, and narrow with it,
// to none under 520.
// The stage stops at 150 columns of `cell` px, since longer lines are hard to
// read, and the topics take the rest; with 900 px of it in a window at least
// that high (`wide`), they are drawn in full.
const TOPICS = 600;
const STAGE_COLS = 150;
const STAGE_EDGES = 18; // the stage's border and the terminal's padding
const WIDE = 900;

export function topicsLayout({ width, height, cell = 7.8 }) {
  const tiles = tilesFor(height) > 0;
  if (width < 520) return { stage: width - 2 * PAD, cards: 0, tiles, alerts: 1, wide: false };
  const room = width - 3 * PAD;
  const panel = width < 760 ? 240 : Math.min(TOPICS, Math.max(320, Math.round(width * 0.42)));
  const stage = Math.min(room - panel, Math.round(STAGE_COLS * cell) + STAGE_EDGES);
  const wide = room - stage >= WIDE && height >= WIDE;
  return { stage, cards: room - stage, tiles, alerts: 1, wide };
}

// The split one step `dir` (1 wider stage, -1 wider cards) from `split` in a
// window of `dims`, or null when the line goes no further that way. Steps
// past a bound (a split kept from a wider window) are dropped first, so the
// first press back moves the line.
export function splitStep(dims, split, dir) {
  const at = (n) => layout({ ...dims, split: n }).stage;
  let n = Number.isInteger(split) ? split : 0;
  while (n !== 0 && at(n - Math.sign(n)) === at(n)) n -= Math.sign(n);
  return at(n + dir) === at(n) ? null : n + dir;
}
