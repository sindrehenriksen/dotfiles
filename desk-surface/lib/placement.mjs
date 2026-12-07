// Where the window opens: where it was, on the screen it was on, kept
// inside that screen; on the primary screen when that screen is gone. Pure;
// the window saves { bounds, display } in desk.json as it moves.
//
//   saved     { bounds: {x, y, width, height}, display: id } or null
//   displays  [{ id, workArea: {x, y, width, height} }]
//   primary   the primary display's id

function fit(b, area) {
  const width = Math.min(b.width, area.width);
  const height = Math.min(b.height, area.height);
  const x = Math.min(Math.max(b.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(b.y, area.y), area.y + area.height - height);
  return { x, y, width, height };
}

const holds = (area, b) => {
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  return cx >= area.x && cx < area.x + area.width && cy >= area.y && cy < area.y + area.height;
};

export function windowBounds(saved, displays, primary, size = { width: 1512, height: 982 }) {
  const main = displays.find((d) => d.id === primary) ?? displays[0];
  if (!saved?.bounds) {
    const a = main.workArea;
    const b = fit({ width: size.width, height: size.height, x: 0, y: 0 }, a);
    return { bounds: { ...b, x: a.x + Math.round((a.width - b.width) / 2), y: a.y + Math.round((a.height - b.height) / 2) }, display: main.id, how: 'default' };
  }
  const own = displays.find((d) => d.id === saved.display) ?? displays.find((d) => holds(d.workArea, saved.bounds));
  if (own) {
    const b = fit(saved.bounds, own.workArea);
    const same = Object.keys(b).every((k) => b[k] === saved.bounds[k]);
    return { bounds: b, display: own.id, how: same ? 'saved' : 'saved, fitted to its screen' };
  }
  return { bounds: fit(saved.bounds, main.workArea), display: main.id, how: 'its screen is gone; on the primary screen' };
}
