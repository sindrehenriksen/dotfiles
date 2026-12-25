// What the topics view says about the desk: each session's mark on the line at
// the top, what those off the screen ask, and the order of the topics. Pure,
// for the tests; the page loads it as a module (app/topics.js). The topics
// themselves are lib/overview.mjs's.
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
  return command.length ? { title, words: what, code: command.join('\n') } : { title, words: now.slice(at + 2), code: null };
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

// Where the panel is narrow, only advice that answers with a yes or a no, with
// its condition (the page cuts a long one): the rest is read when the topic is
// opened.
export function shortAdvice(r) {
  if (!/^(yes|no)\b(?!['’])/i.test(r.advice ?? '')) return null;
  const s = r.advice.replace(/\.$/, '');
  return `Advice: ${s[0].toLowerCase()}${s.slice(1)}`;
}
