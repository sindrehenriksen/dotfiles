// What the topics view says about the desk: each session's mark on the line at
// the top, the bars over the stage for those that ask, the order of the
// topics, and the bottom line. Pure, for the tests; the page loads it as a
// module (app/topics.js). The topics themselves are lib/overview.mjs's.
import { STATES } from './overview.mjs';
import { placeAt } from './desk.mjs';

// A turn often ends for a moment before the next starts (a queued message, a
// subagent reporting back): a session at its prompt for less than this still
// shows as working.
export const PAUSE_MS = 20000;

// A session's mark: 'asks', 'works', at its 'prompt' or 'stopped'; null for a
// shell or an editor that asks nothing.
export function sessionState(c, now) {
  if (!c) return null;
  if (c.needsYou) return 'asks';
  if (c.kind !== 'claude') return null;
  if (c.state === 'exited' || c.state === 'gone') return 'stopped';
  if (c.state === 'working' || c.heat === 'running') return 'works';
  return c.state === 'idle' && c.since != null && now - c.since < PAUSE_MS ? 'works' : 'prompt';
}

// What a card says its terminal asks, { title, words, code }: a command with
// what it is for, as Claude Code's permission prompt has them, else the
// question.
export function asked(c) {
  const now = c.now ?? '';
  const at = c.state === 'permission' ? now.indexOf(': ') : -1;
  if (at < 0) return { title: null, words: now.replace(/^asks: /, ''), code: null };
  const title = now.slice(0, at);
  const [what, ...command] = /^Bash\b/.test(title) ? (c.detail ?? []) : [];
  return command.length ? { title, words: what, code: command.join(' ') } : { title, words: now.slice(at + 2), code: null };
}

const BARS = 2;

// The terminals that ask and are not among those `shown`: `bars`, each
// { id, place, card } with the longest waiting first, and past `limit` `more`,
// by place.
export function askBars({ slots, cards, shown, limit = BARS }) {
  const all = slots.flatMap((id, i) => (id != null && !shown.includes(id) && cards.get(id)?.needsYou ? [{ id, place: placeAt(i), card: cards.get(id) }] : []));
  const waiting = [...all].sort((a, b) => (a.card.since ?? 0) - (b.card.since ?? 0));
  const bars = waiting.slice(0, limit);
  return { bars, more: all.filter((x) => !bars.includes(x)) };
}

// The topics as the panel lists them: `mine`, those with something for the
// owner, then `quiet`, those that move and those that wait. A topic with
// nothing left but what is live has no line.
export function panel(all) {
  const due = (t) => t.due?.at ?? Infinity;
  const sorted = [...all].sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || (due(a) === due(b) ? a.n - b.n : due(a) - due(b)));
  return { mine: sorted.filter((t) => t.state === 'you'), quiet: sorted.filter((t) => t.state === 'moving' || t.state === 'waiting') };
}

const SHORT_ADVICE = 24;

// Where the panel is narrow, only advice that answers with a yes or a no: the
// rest is read when the topic is opened.
export function shortAdvice(r) {
  const m = /^(yes|no)\b(?!['’])/i.exec(r.advice ?? '');
  if (!m) return null;
  const whole = r.advice.replace(/\.$/, '');
  const s = whole.length <= SHORT_ADVICE ? whole : m[0];
  return `Advice: ${s[0].toLowerCase()}${s.slice(1)}`;
}

// The bottom line, from the tile area's message (server.mjs, readTiles):
// `warnings` whole, the health in words with its `status`, the open alerts,
// what was used in the hours shown, and the seats.
export function facts(tiles, clock) {
  const { data, error, source, keys, seats } = tiles ?? {};
  const warnings = [keys, error && `dashboard: ${error}${source ? ` · ${source}` : ''}`, data?.note].filter(Boolean);
  const h = data?.health;
  // Too old, or not read anew: said by when it was read, with no colour.
  const past = h && (h.old || error);
  const bad = h?.status && h.status !== 'ok';
  const health = !h
    ? null
    : past
      ? h.at ? { status: null, words: `health last read ${clock(h.at)}` } : null
      : { status: h.status ?? null, words: h.summary ? `${bad ? `${h.status}: ` : ''}${h.summary}` : [h.title, h.status].filter(Boolean).join(' ') };
  // Beside the health and not in it (lib/tiles.mjs, parse and merge). Those
  // open at the last reading are said, also when it no longer stands.
  const a = data?.alerts;
  const open = a?.open ? `${a.open} alert${a.open === 1 ? '' : 's'} ${a.openLabel}` : null;
  const alerts = !a || a.known ? open : open ? `${open} · reading unknown` : 'alerts: reading unknown';
  const used = (data?.usage?.series ?? []).filter((s) => s.total);
  const usage = used.length ? `${used.map((s) => `${s.total.toLocaleString('en-GB')} ${s.name}`).join(', ')} in ${used[0].hours.length} h` : null;
  return { warnings, health, alerts, usage, seats: seats ?? [] };
}
