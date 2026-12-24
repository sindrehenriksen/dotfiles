// What the tile area works out before it draws: a chart's scale, a change in
// words, and whether the health is in trouble. Pure, for the tests; the page
// loads it as a module (app/renderer.js).

// The top of a chart's scale: the first tidy number from `max` up whose half
// is a whole number, since the line halfway is labelled as well.
const TIDY = [10, 12, 16, 20, 24, 30, 40, 50, 60, 80, 100];
export function scaleTop(max) {
  if (max <= 10) return Math.max(2, Math.ceil(max / 2) * 2);
  let unit = 1;
  while (max > 100 * unit) unit *= 10;
  return TIDY.find((x) => x * unit >= max) * unit;
}

// A change (a ratio) in whole percent, signed: "+12%", "-62%", "0%".
export function percent(change) {
  const p = Math.round(change * 100) || 0; // never -0
  return `${p > 0 ? '+' : ''}${p.toLocaleString('en-GB')}%`;
}

// The worst of what a health says now, "degraded" or "down", or null. A
// status read too long ago says nothing about now.
export function trouble(health) {
  const now = [health.old ? null : health.status, ...health.parts.filter((p) => !p.old).map((p) => p.status)];
  return ['down', 'degraded'].find((s) => now.includes(s)) ?? null;
}

// The mark beside a service: its own colour, or 'none' where the reading is
// missing or too old to say, so that calm is never drawn from it.
export const healthMark = (status, old = false) => (status && !old ? status : 'none');

// The alerts' mark: amber above none, never red (an unmarked post is
// housekeeping), and green only from a reading that is known.
export const alertsMark = ({ open, known }) => (open > 0 ? 'degraded' : known ? 'ok' : 'none');
