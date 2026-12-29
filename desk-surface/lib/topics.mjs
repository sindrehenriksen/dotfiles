// What the topics view says about the desk: each session's mark on the line at
// the top, what those off the screen ask, and the order of the topics. Pure,
// for the tests; the page loads it as a module (app/topics.js). The topics
// themselves are lib/overview.mjs's.
import { STATES, daysTo, without, joined, blocksRank } from './overview.mjs';
import { placeAt } from './desk.mjs';
import { LIST_KEYS } from './keys.mjs';

// A turn often ends for a moment before the next starts (a queued message, a
// subagent reporting back): a session at its prompt for less than this still
// shows as working.
export const PAUSE_MS = 20000;

// A session's mark: 'asks', 'works', at its 'prompt' or 'stopped', and for a
// cloud session also 'unknown'; null for a shell or an editor that asks
// nothing.
export function sessionState(c, now) {
  if (!c) return null;
  if (c.needsYou) return 'asks';
  if (c.kind === 'cloud') return { working: 'works', idle: 'prompt' }[c.state] ?? 'unknown';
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

// The topics as the panel lists them, from the top. First the parts for the
// owner that stand by themselves: `dueNow`, those due today or overdue, the
// soonest first, then `questions`, the other numbered ones and those that
// block a whole session. Among those due at the same time, and among the
// questions, what blocks the most comes first, then the lowest number, a
// numbered one before the rest. Then the topics without those: `mine`, those
// with something for the owner, and `quiet`, those that move and those that
// wait. A topic with nothing left but what is live has no line. Among those
// that need nothing, a row with no topic is no name of its own: they are all
// parts of one entry, `OTHER`, the last, and of a topic of that name.
const OTHER = 'Other';
const needsNothing = (t) => t.state === 'moving' || t.state === 'waiting';
export function panel(all, now) {
  const today = (r) => !!r.due && daysTo(r.due.at, now) <= 0;
  const number = (r) => Number(r.question?.number ?? Number.MAX_SAFE_INTEGER);
  const yours = all.flatMap((t) => t.yours).filter((r) => !r.message);
  const first = (a, b) => blocksRank(a) - blocksRank(b) || number(a) - number(b) || a.n - b.n;
  const dueNow = yours.filter(today).sort((a, b) => a.due.at - b.due.at || first(a, b));
  const questions = yours.filter((r) => (r.question || r.blocks === 'session') && !today(r)).sort(first);
  const listed = new Set([...dueNow, ...questions]);
  const due = (t) => t.due?.at ?? Infinity;
  const order = (a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || (due(a) === due(b) ? a.n - b.n : due(a) - due(b));
  const left = all.map((t) => without(t, listed)).filter(Boolean);
  const isOther = (t) => (t.loose ? needsNothing(t) : t.name.trim().toLowerCase() === OTHER.toLowerCase());
  const others = left.filter(isOther);
  // Its key is no topic's of the file, which are lists (lib/overview.mjs).
  const other = others.length ? joined(others.find((t) => !t.loose)?.name ?? OTHER, OTHER, others) : null;
  const named = left.filter((t) => !isOther(t)).sort(order);
  const mine = (other?.state === 'you' ? [...named, other].sort(order) : named).filter((t) => t.state === 'you');
  const quiet = [...named, ...(other ? [other] : [])].filter(needsNothing);
  return { dueNow, questions, mine, quiet };
}

// The keys of the topics' list, as LIST_KEYS (lib/keys.mjs) has them, for the
// line that names them under the marked row's list: each { key, words, need },
// the most needed 0. `enter`: what Return does there, or null for nothing;
// `session`: g has one to go to that Return does not; `comment`: the session on
// the stage where it can take one, named in `more`, which may go before the
// key does. `empty`: the list has no rows. `open`: something is open, which
// Esc closes, so the way to the stage is named beside it.
export function keyHints({ enter, session, comment, empty, open }) {
  return [
    empty && { words: 'the list is empty', need: 0 },
    enter && { key: LIST_KEYS.open, words: enter, need: 0 },
    session && { key: LIST_KEYS.go, words: 'session', need: 4 },
    comment && { key: LIST_KEYS.comment, words: 'comment', need: 2, more: { words: `to ${comment}`, need: 3 } },
    { key: LIST_KEYS.leave, words: open ? 'close' : 'back', need: 1 },
    open && { key: LIST_KEYS.stage, words: 'stage', need: 3 },
  ].filter(Boolean);
}

// Of a topic's sessions, by id, the one to go to: the first that asks, else
// the first.
export const sessionToGo = (ids, cards) => ids.find((id) => cards.get(id)?.needsYou) ?? ids[0] ?? null;

// Why the terminal on the stage can take no comment, or null when it can: only
// a Claude Code session at its prompt box has a place for one.
export function noComment(c, name = c?.name || c?.id) {
  if (!c) return 'nothing is on the stage';
  if (c.kind === 'cloud') return `${name} is a cloud session: write to it on claude.ai`;
  if (c.kind !== 'claude') return `${name} is not a Claude Code session`;
  if (c.state === 'gone' || c.state === 'exited') return `${name} is stopped`;
  return c.needsYou ? `${name} asks you something first` : null;
}

// What the comment key puts in a prompt box, with what follows still to be
// typed: what the comment is about, told to a session that knows nothing of the
// topics. A part is { title, topic, state, waitsFor, session, from, link }, with
// no `topic` where it is one by itself; a topic { title, states }, a state per
// part; a session's question { title, asks }.
//
// A title is the file's, so nothing in it that a terminal acts on is kept, nor
// what turns the reading direction. Under 700 characters, since Claude Code
// folds a long paste away (lib/draft.mjs): a link that does not fit is left out.
const TITLE_MAX = 160;
const REFERENCE_MAX = 700;
const UNSEEN = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
const TURNS = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
// Its spacing kept, for text shown as laid out.
export const seen = (s) => (s ?? '').replace(TURNS, '').replace(UNSEEN, ' ');
export const bare = (s) => seen(s).replace(/ {2,}/g, ' ').trim();
function cut(s, max = TITLE_MAX) {
  const all = [...bare(s)];
  return all.length > max ? `${all.slice(0, max - 1).join('').trimEnd()}…` : all.join('');
}
const NAME_MAX = 60;
const STATE_WORDS = { you: 'waits for me', moving: 'under way', waiting: 'waits for others', stopped: 'stopped', live: 'already live' };
export function reference({ title, topic, state, states, waitsFor, session, from, link, asks }) {
  if (asks != null) return `About what the session "${cut(title, NAME_MAX)}" asks me, "${cut(asks)}": `;
  const count = (s) => states.filter((x) => x === s).length;
  const facts = states
    ? Object.keys(STATE_WORDS).filter(count).map((s) => `${count(s)} ${count(s) === 1 ? 'part' : 'parts'} ${STATE_WORDS[s].replace(/^waits/, count(s) === 1 ? 'waits' : 'wait')}`)
    : [
        state === 'waiting' && waitsFor ? `waits for ${cut(waitsFor, NAME_MAX)}` : STATE_WORDS[state],
        session && `session ${cut(session, NAME_MAX)}`,
        !session && from && `from ${cut(from, NAME_MAX)}`,
        bare(link),
      ];
  const where = states ? 'a topic in my desk\'s topics list' : topic ? `part of "${cut(topic, NAME_MAX * 2)}" in my desk's topics list` : 'in my desk\'s topics list';
  const said = (all) => `About "${cut(title)}" (${[where, ...all.filter(Boolean)].join('; ')}): `;
  const whole = said(facts);
  return whole.length < REFERENCE_MAX ? whole : said(facts.slice(0, -1));
}

// Where the panel is narrow, a closed row for the owner has advice that answers
// with a yes or a no, with its condition, in this form, and any other as it is
// once open (app/topics.js). Either is cut to its line.
export function shortAdvice(r) {
  if (!/^(yes|no)\b(?!['’])/i.test(r.advice ?? '')) return null;
  const s = r.advice.replace(/\.$/, '');
  return `Advice: ${s[0].toLowerCase()}${s.slice(1)}`;
}
