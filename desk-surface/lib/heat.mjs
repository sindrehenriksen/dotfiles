// How warm a Claude Code session is, and the card column's order by it.
// Pure; the server reads what it needs (lib/heat.sh) and the page orders
// the cards.
//
//   running  a turn in progress (working, or asking you mid-turn), or work
//            of its own in the background: a shell it started (a background
//            Bash or Monitor), a subagent, a wakeup or session cron in its
//            process, by the checks a restart goes by
//            (claude/desk-lib/restartable.sh)
//   warm     nothing running, and a turn now would find its prompt cache
//            warm, by the follow pass's rule (claude/desk-lib/cache-clock.sh:
//            the last model call within the cache's lifetime, an hour for
//            these sessions, less a minute)
//   cold     past that, or no transcript to tell by
//
// Shells and editors have none; their cards go after the sessions'.

export const GROUPS = ['running', 'warm', 'cold', 'plain'];
export const BUSY = new Set(['working', 'permission', 'choice']);
// The same minute desk_cache_cold takes off for a send to start a turn.
export const MARGIN_S = 60;

// heat.sh's lines, by desk id: { kind, why, at, ttl }, kind null when
// nothing runs in the background, at and ttl null when the clock is unknown.
export function parseHeat(stdout) {
  const out = new Map();
  for (const line of String(stdout).split('\n')) {
    const [id, kind, why, at, ttl] = line.split('\t');
    if (!id || ttl === undefined) continue;
    const n = (v) => (/^\d+$/.test(v) ? Number(v) : null);
    out.set(id, { kind: kind === '-' ? null : kind, why: why === '-' ? null : why, at: n(at), ttl: n(ttl) });
  }
  return out;
}

// What the card says about work in the background, short: the full reason
// goes in its title.
export function shortWhy(kind, why) {
  if (kind === 'shell') return 'a shell running';
  if (kind === 'subagents') {
    const n = /^(\d+) subagent/.exec(why ?? '')?.[1];
    return n && n !== '1' ? `${n} subagents` : 'a subagent';
  }
  if (kind === 'schedule') {
    const at = /a wakeup due at (\d\d:\d\d)/.exec(why ?? '')?.[1];
    return at ? `wakeup at ${at}` : 'a session cron';
  }
  return null;
}

// A session's warmth: { heat, why, until } where `until` is when a warm
// cache goes cold (ms), `why` what runs in the background. `state` is the
// card's state; `bg` heat.sh's reading of it, if any; a session with no
// process (exited, gone) runs nothing.
export function warmth({ state, bg }, now = Date.now()) {
  if (BUSY.has(state)) return { heat: 'running', why: null, until: null };
  const alive = state !== 'exited' && state !== 'gone';
  if (alive && bg?.kind) return { heat: 'running', why: shortWhy(bg.kind, bg.why), whyLong: bg.why, until: null };
  if (bg?.at == null || bg?.ttl == null) return { heat: 'cold', why: null, until: null };
  const until = (bg.at + bg.ttl - MARGIN_S) * 1000;
  return now < until ? { heat: 'warm', why: null, until } : { heat: 'cold', why: null, until };
}

// The group a card goes in: its session's warmth, or `plain` for a shell or
// an editor (and a card that says nothing).
// A session not read yet, or a card the page has not been sent yet, has
// none (null), and keeps its place meanwhile.
export const groupOf = (card) => (!card?.kind ? null : card.kind !== 'claude' ? 'plain' : GROUPS.includes(card.heat) ? card.heat : null);

// How long a new group must hold before the card moves to it, so a state
// that flickers between tool calls or turns moves nothing.
export const HOLD_MS = 10000;

// The groups the cards are shown in: `shown` as the last call returned it
// ({ id: { group, next, since } }), each card's group now, and whether the
// column may move (`frozen`: a card typed into, a move waiting, the pointer
// moving over the column). A card new to the column takes its group at
// once; one whose group changed takes the new one when that has held for
// `holdMs` and the column is not frozen. Returns the next `shown`.
export function settle(shown, cards, now = Date.now(), { holdMs = HOLD_MS, frozen = false } = {}) {
  const next = {};
  for (const c of cards) {
    const g = groupOf(c);
    const was = shown?.[c.id];
    if (g == null) {
      if (was) next[c.id] = { ...was, next: null, since: null };
      continue;
    }
    if (!was) {
      next[c.id] = { group: g, next: null, since: null };
      continue;
    }
    if (g === was.group) {
      next[c.id] = { group: g, next: null, since: null };
      continue;
    }
    const since = was.next === g ? was.since : now;
    next[c.id] = !frozen && now - since >= holdMs ? { group: g, next: null, since: null } : { group: was.group, next: g, since };
  }
  return next;
}

// The ids of the places' terminals in the column's order: place 1's first
// (the central session, whatever its state), then the secondary card, both
// outside the groups, then by shown group, then by place, as the slots
// have them.
export function order(slots, shown, secondary = null) {
  // One not read yet goes with the cold until it has been.
  const rank = (id, i) => (i === 0 ? -2 : id === secondary ? -1 : GROUPS.indexOf(shown?.[id]?.group ?? 'cold'));
  return slots
    .map((id, i) => ({ id, i }))
    .filter((x) => x.id != null)
    .sort((a, b) => rank(a.id, a.i) - rank(b.id, b.i) || a.i - b.i)
    .map((x) => x.id);
}

// When the column next needs a look on its own: the soonest a pending group
// has held long enough, or null.
export function nextDue(shown, holdMs = HOLD_MS) {
  const due = Object.values(shown ?? {})
    .filter((x) => x.next)
    .map((x) => x.since + holdMs);
  return due.length ? Math.min(...due) : null;
}

// How much of the column's height a card takes, as the page sizes it
// (style.css): `staged` one row, the stage's entry; `more` a card the owner
// is reading or typing in (typed into, opened with Opt + N, or pinned as the
// secondary card); `some` one
// with something to show as it changes (a running session's screen, a
// shell's or an editor's); `compact` a session at rest, its head and
// last message and nothing below, so the room goes to the cards that use it;
// `collapsed` one the owner collapsed to its head line (Opt + N), until it
// is typed into.
export function room(card, { staged = false, typing = false, open = false, secondary = false, collapsed = false } = {}) {
  if (staged) return 'staged';
  if (typing) return 'more';
  if (collapsed) return 'collapsed';
  if (open || secondary) return 'more';
  if (card?.kind && card.kind !== 'claude') return 'some';
  const running = card?.heat === 'running' || BUSY.has(card?.state) || !!card?.needsYou;
  return running ? 'some' : 'compact';
}
