// A session's name as the window draws it, with the prefix `hideNamePrefix` in
// <dir>/settings.json left off. Only what is drawn: a session's name itself is
// whole wherever it is kept, sent or looked up by.

// The names as drawn while `cards` are the desk's terminals:
//
//   of(name)      a session's name, open or not
//   card(c, id)   a terminal's: only a session's is shortened
//
// A `prefix` that is not a string is as none.
// No two open sessions come to read alike: two open ones that would both show in
// full, and one that is not open does where it would read as an open one.
const isSession = (c) => c?.kind === 'claude' || c?.kind === 'cloud';
export function shownNames(cards, prefix) {
  const open = cards.filter(isSession).map((c) => c.name || c.id);
  const short = (name) => (typeof prefix === 'string' && name.startsWith(prefix) && name.slice(prefix.length).trim() ? name.slice(prefix.length) : name);
  const shown = open.map(short);
  // A name put back in full can be what another is shortened to.
  for (let again = true; again; ) {
    again = false;
    const alike = new Set(shown.filter((s, i) => shown.indexOf(s) !== i));
    shown.forEach((s, i) => {
      if (s !== open[i] && alike.has(s)) (shown[i] = open[i]), (again = true);
    });
  }
  const byName = new Map(open.map((name, i) => [name, shown[i]]));
  const taken = new Set(shown);
  // A message's version can have no writer to name.
  const of = (name) => (typeof name !== 'string' ? name : (byName.get(name) ?? (taken.has(short(name)) ? name : short(name))));
  return {
    of,
    card: (c, id = c?.id) => (isSession(c) ? of(c.name || id) : c?.name || id),
  };
}
