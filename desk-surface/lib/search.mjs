// The search across every terminal (Cmd + Shift + s, app/renderer.js): each
// terminal's buffer as the page's xterm.js holds it, read as its lines of
// text. Pure, so the page and the tests share it.

// A buffer's rows, [{ text, wrapped }] with `wrapped` set on a row that
// continues the one above, as the lines they make: [{ row, text }], `row`
// the first row of each.
export function logicalLines(rows) {
  const out = [];
  rows.forEach((r, i) => {
    if (r.wrapped && out.length) out[out.length - 1].text += r.text;
    else out.push({ row: i, text: r.text });
  });
  return out;
}

// Where `q` is found in `lines` (logicalLines), top to bottom, ignoring case:
// [{ row, at, text }], `at` its index in the line's text. At most `max`.
export function matches(lines, q, max = Infinity) {
  const needle = q.toLowerCase();
  const out = [];
  if (!needle) return out;
  for (const l of lines) {
    const hay = l.text.toLowerCase();
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      out.push({ row: l.row, at, text: l.text });
      if (out.length >= max) return out;
    }
  }
  return out;
}

// A match's line cut to about `width` characters around it, blanks
// collapsed: { before, hit, after }, with … where it was cut.
export function snippet(text, at, len, width = 120) {
  const squeeze = (s) => s.replace(/\s+/g, ' ');
  let before = squeeze(text.slice(0, at)).trimStart();
  const hit = text.slice(at, at + len);
  let after = squeeze(text.slice(at + len)).trimEnd();
  const room = Math.max(0, width - hit.length);
  const lead = Math.min(before.length, Math.max(Math.floor(room / 3), room - after.length));
  if (before.length > lead) before = `…${before.slice(before.length - lead + 1)}`;
  const tail = room - before.length;
  if (after.length > tail) after = `${after.slice(0, Math.max(0, tail - 1))}…`;
  return { before, hit, after };
}
