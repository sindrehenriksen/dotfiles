// How the window's width and height are shared out: the stage, the column
// beside it (the topics or the cards), and the tile area under the stage.
// Pure, for the tests; the page loads it as a module (app/renderer.js).
//
//   width, height   the page's size
//   cell            the width of a terminal's character, px
//   split           steps the line between the two has been moved
//
// Both views have the one width, so going between them (Cmd + o) resizes no
// terminal. The column takes 600 px where the window has 1430 for both, and
// narrows with it, to none under 520. The stage stops at 150 columns, since
// longer lines are hard to read, and the column takes the rest; with 900 px
// of it in a window at least that high (`wide`), the topics are drawn in full.
//
// `split` moves the line from there, by that many steps of a twentieth of the
// width they share (Caps + Shift + h/s, app/main.mjs, capsKey): positive
// widens the stage, negative the column. The column keeps 30% of the window
// (320 to 600 px, 200 in one under 760), and the stage 30% of the width they
// share, or where it starts when that is less.
//
// The tile area takes 24% of the height under the stage (150 to 290 px) in the
// cards view, near which the page brings the stage to the height it has in the
// topics view (app/renderer.js, layout), where the tiles are as high as they
// need (app/topics.css). A window under 600 px high has none, where every row
// goes to the stage. `alerts` is how many alerts the cards view's lists:
// three, or one where it is under 240 px, so the charts keep theirs.

const PAD = 10; // main's padding left and right, and the gap between
const COLUMN = 600;
const STAGE_COLS = 150;
const STAGE_EDGES = 18; // the stage's border and the terminal's padding
const WIDE = 900;

const between = (low, n, high) => Math.min(high, Math.max(low, n));

export function layout({ width, height, cell = 7.8, split = 0 }) {
  const tiles = height < 600 ? 0 : between(150, Math.round(height * 0.24), 290);
  const alerts = tiles < 240 ? 1 : 3;
  if (width < 520) return { stage: width - 2 * PAD, cards: 0, tiles, alerts, wide: false };
  const room = width - 3 * PAD;
  const share = (part) => between(320, Math.round(width * part), COLUMN);
  const [column, least] = width < 760 ? [240, 200] : [share(0.42), share(0.3)];
  const most = Math.min(room - least, Math.round(STAGE_COLS * cell) + STAGE_EDGES);
  const base = Math.min(room - column, most);
  const stage = Math.round(between(Math.min(base, room * 0.3), base + (Number.isInteger(split) ? split : 0) * (room / 20), most));
  return { stage, cards: room - stage, tiles, alerts, wide: room - stage >= WIDE && height >= WIDE };
}

// The split one step `dir` (1 wider stage, -1 wider column) from `split` in a
// window of `dims`, or null when the line goes no further that way. Steps
// past a bound (a split kept from a wider window) are dropped first, so the
// first press back moves the line.
export function splitStep(dims, split, dir) {
  const at = (n) => layout({ ...dims, split: n }).stage;
  let n = Number.isInteger(split) ? split : 0;
  while (n !== 0 && at(n - Math.sign(n)) === at(n)) n -= Math.sign(n);
  return at(n + dir) === at(n) ? null : n + dir;
}
