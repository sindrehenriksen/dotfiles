// How the window's width and height are shared out: the stage, the card
// column beside it, and the tile area under the stage. Pure, for the tests;
// the page loads it as a module (app/renderer.js).
//
//   width, height   the page's size
//   screen          the width of the screen the window is on
//
// The stage is at most half the screen, not the window: a window over the
// whole screen gives the cards the rest rather than a stage of 200 columns,
// while a window of half the screen or less keeps the stage it had, with
// the cards at 30% of the window. Under 760 px the cards take a narrow
// column, and under 520 px none, the stage the whole width. The tile area
// takes 18% of the height under the stage (140 to 220 px), and none in a
// window under 600 px high, where every row goes to the stage.

const PAD = 10; // main's padding left and right, and the gap between

const tilesFor = (height) => (height < 600 ? 0 : Math.min(220, Math.max(140, Math.round(height * 0.18))));

export function layout({ width, height, screen }) {
  if (width < 520) return { stage: width - 2 * PAD, cards: 0, tiles: tilesFor(height) };
  const room = width - 3 * PAD;
  const cardsMin = width < 760 ? 200 : Math.min(620, Math.max(320, Math.round(width * 0.3)));
  const stage = Math.max(0, Math.min(Math.round((screen || width) / 2), room - cardsMin));
  return { stage, cards: room - stage, tiles: tilesFor(height) };
}
