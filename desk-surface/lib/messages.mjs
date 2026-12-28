// The Slack and Gmail messages sessions wrote for the owner to read, change
// and place: what one may hold, its versions, how it is drawn, what a session
// changed in it, and its words. Pure, for the tests; the page loads it as a
// module (app/messages.js). The files are lib/messages-file.mjs's, and how a
// session puts one is in lib/message-cli.mjs.
//
// A message keeps every version of its text whole in one list, with who wrote
// it and when it was first shown (`shownAt`). `cur` is the number of the one
// that stands: undo and redo move it along the list (`step`), and a new text
// always goes at the end, so no version is ever out of reach. What a session
// changed, and what it took out, is read from the same list (`baseOf`).

// The pty id of a message's editor, which holds no place (server.mjs), and how
// long it has to take typing before the owner is told that it doesn't.
export const EDITOR = 'message-';
export const EDITOR_READY_MS = 5000;
const SLACK_MAX = 5000;
// A placing no server has ended by now lost its server: how it went is
// unknown.
export const PLACING_MS = 3 * 60000;

const str = (v) => typeof v === 'string' && !!v.trim();
// Characters that show as nothing or turn the ones around them: in a name, an
// address or a subject they make one read as another.
const ODD = /[\p{Cc}\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u;
const ODD_TEXT = /(?![\n\t])\p{Cc}/u;
const oddIn = (what) => `${what} has a hidden control or direction character in it`;
const FIELDS = {
  both: ['via', 'title', 'topic', 'by', 'me', 'text', 'people', 'above', 'link', 'left_out'],
  slack: ['channel', 'person', 'thread'],
  mail: ['to', 'cc', 'subject', 'reply_to'],
};
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+$/;

export function webLink(uri) {
  try {
    return ['http:', 'https:'].includes(new URL(uri).protocol) ? uri : null;
  } catch {
    return null;
  }
}

function checkPlace(r) {
  if (r.via === 'slack') {
    if (!r.channel === !r.person) return 'a Slack message needs "channel" or "person", one of them';
    const at = r.channel ?? r.person;
    if (!str(at.id) || !str(at.name)) return `"${r.channel ? 'channel' : 'person'}" needs an "id" and a "name"`;
    if (ODD.test(at.id) || ODD.test(at.name)) return oddIn(`"${r.channel ? 'channel' : 'person'}"`);
    if (r.thread != null && !str(r.thread)) return '"thread" is not the time stamp of the message it answers';
    return r.text.trim().length > SLACK_MAX ? 'Slack takes at most 5,000 characters' : null;
  }
  for (const k of ['to', 'cc']) {
    if (r[k] == null && k === 'cc') continue;
    if (!Array.isArray(r[k]) || (k === 'to' && !r[k].length)) return `"${k}" is not a list of { "name", "address" }`;
    if (r[k].some((x) => typeof x?.address !== 'string' || !ADDRESS.test(x.address))) return `"${k}" has one without a whole address: take it from a full mail, not from a search`;
    if (r[k].some((x) => x.name != null && typeof x.name !== 'string')) return `"${k}" has a "name" that is not text`;
    const odd = r[k].find((x) => ODD.test(x.address) || ODD.test(x.name ?? ''));
    if (odd) return oddIn(`a name or an address in "${k}"`);
  }
  if (!str(r.subject)) return 'a mail needs a "subject"';
  if (ODD.test(r.subject)) return oddIn('"subject"');
  return r.reply_to != null && !str(r.reply_to) ? '"reply_to" is not the id of the mail it answers' : null;
}

// What a session puts, as a message, or { error } saying what to change.
export function fromInput(raw, { id, now, session = null }) {
  const no = (error) => ({ error });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return no('the file is not an object ({ "via": …, "text": … })');
  if (raw.via !== 'slack' && raw.via !== 'mail') return no('"via" is not "slack" or "mail"');
  const known = [...FIELDS.both, ...FIELDS[raw.via]];
  const strange = Object.keys(raw).find((k) => !known.includes(k));
  if (strange) return no(`there is no field "${strange}" for ${raw.via}; it takes ${known.join(', ')}`);
  for (const k of ['title', 'by', 'text']) if (!str(raw[k])) return no(`"${k}" is missing or empty`);
  for (const k of ['topic', 'me', 'left_out']) if (raw[k] != null && !str(raw[k])) return no(`"${k}" is not text`);
  if (raw.link != null && !webLink(raw.link)) return no('"link" is not a web address');
  if (raw.people != null && (typeof raw.people !== 'object' || Object.values(raw.people).some((v) => !str(v)))) return no('"people" is not { "<id>": "<name>" }');
  if (raw.above != null && (!Array.isArray(raw.above) || raw.above.some((x) => !str(x?.name) || typeof x.text !== 'string' || (x.time != null && Number.isNaN(Date.parse(x.time)))))) return no('"above" is not a list of { "name", "time", "text" }, with "time" as 2026-05-01T14:12');
  const odd = ['title', 'topic', 'by', 'me', 'left_out'].find((k) => ODD.test(raw[k] ?? ''));
  if (odd) return no(oddIn(`"${odd}"`));
  if ([...Object.values(raw.people ?? {}), ...(raw.above ?? []).map((x) => x.name)].some((x) => ODD.test(x))) return no(oddIn('a name in "people" or "above"'));
  const wrong = checkPlace(raw);
  if (wrong) return no(wrong);
  const { text, to, cc, subject, via, by, ...rest } = raw;
  const v = { n: 1, at: now, by, text: text.replace(/\r\n?/g, '\n').trim() };
  if (ODD_TEXT.test(v.text)) return no(oddIn('"text"'));
  if (via === 'mail') Object.assign(v, { to: to.map(person), cc: (cc ?? []).map(person), subject: subject.trim() });
  return { message: { v: 1, id, at: now, via, by, session, ...rest, versions: [v] } };
}
const person = (x) => ({ name: (x.name ?? '').trim(), address: x.address });

// Whether what a file holds is the message `id`, whole enough to draw and
// place: any session can write there.
export function valid(m, id) {
  const num = Number.isFinite;
  const one = (x) => x == null || str(x);
  const names = (x) => Array.isArray(x) && x.every((p) => typeof p?.name === 'string' && typeof p.address === 'string');
  const place = (p) => str(p?.id) && str(p.name);
  const version = (v) => num(v?.n) && num(v.at) && typeof v.text === 'string' && one(v.by) && (m.via !== 'mail' || (names(v.to) && names(v.cc) && typeof v.subject === 'string'));
  if (!m || typeof m !== 'object' || m.v !== 1 || m.id !== id || !num(m.at) || !str(m.by)) return false;
  if (m.via === 'slack' ? !(m.channel ? place(m.channel) : place(m.person)) : m.via !== 'mail') return false;
  if (!Array.isArray(m.versions) || !m.versions.every(version)) return false;
  if (!['topic', 'me', 'session', 'seat', 'thread', 'link', 'left_out', 'reply_to', 'called'].every((k) => one(m[k]))) return false;
  if (m.people != null && (typeof m.people !== 'object' || !Object.values(m.people).every(str))) return false;
  if (m.above != null && !(Array.isArray(m.above) && m.above.every((x) => str(x?.name) && typeof x.text === 'string'))) return false;
  if (m.placing != null && !(str(m.placing.state) && num(m.placing.at) && one(m.placing.run))) return false;
  return m.end == null ? m.versions.length > 0 && str(m.title) : str(m.end.state) && num(m.end.at) && one(m.end.link) && (m.versions.length > 0 ? str(m.title) : str(m.called));
}

const index = (m) => {
  const i = m.versions.findIndex((v) => v.n === m.cur);
  return i < 0 ? m.versions.length - 1 : i;
};
// The version that stands.
export const current = (m) => m.versions[index(m)];
// Where it is in the list, { at, of }, for undo and redo.
export const place = (m) => ({ at: index(m) + 1, of: m.versions.length });

// The text of a failed placing is another now; one that may be placed stays
// so until the owner has looked.
function moved(m, next) {
  const { placing, ...rest } = { ...m, ...next };
  return placing && placing.state !== 'failed' ? { ...rest, placing } : rest;
}
// One version back (-1) or forward (1), or null at the end of the list.
export function step(m, by) {
  const to = m.versions[index(m) + by];
  return to ? moved(m, { cur: to.n }) : null;
}
// A new text goes last. Written from an earlier one, that one is put before
// it again, so undo goes to what it was written from and then on to the rest.
// `standing`: false leaves the one that stands, with the new one ahead of it.
function append(m, v, standing = true) {
  const was = current(m);
  const versions = [...m.versions];
  const add = (x) => (versions.push({ ...x, n: versions.at(-1).n + 1 }), versions.at(-1).n);
  if (was !== versions.at(-1)) add(was);
  const n = add(v);
  return standing ? moved(m, { versions, cur: n }) : { ...m, versions, cur: was.n };
}

// The text as it is edited and as a session rewrites it: a mail has its
// recipients and subject as lines on top, as the text of a commit has.
const address = (x) => (!x.address ? x.name : !x.name ? x.address : `${/[",;<>]/.test(x.name) ? `"${x.name.replace(/"/g, "'")}"` : x.name} <${x.address}>`);
const addresses = (list) => (list ?? []).map(address).join(', ');
export function source(m, v = current(m)) {
  if (m.via !== 'mail') return `${v.text}\n`;
  return `To: ${addresses(v.to)}\n${v.cc?.length ? `Cc: ${addresses(v.cc)}\n` : ''}Subject: ${v.subject}\n\n${v.text}\n`;
}

function readAddresses(s) {
  return (s.match(/(?:"[^"]*"|[^,;"])+/g) ?? [])
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const m = /^(.*?)<\s*([^<>]*?)\s*>$/.exec(x);
      const name = (m ? m[1] : ADDRESS.test(x) ? '' : x).trim().replace(/^"(.*)"$/, '$1');
      const at = m ? m[2] : x;
      return { name, address: ADDRESS.test(at) ? at : '' };
    });
}

// What was edited, read back: { text } and, for a mail, { to, cc, subject }.
// Without any of the lines on top it is all text, and `was`'s stand: lines
// taken away by a slip lose nobody.
export function parseSource(via, s, was = null) {
  const whole = s.replace(/\r\n?/g, '\n');
  if (via !== 'mail') return { text: whole.trim() };
  const lines = whole.split('\n');
  const head = {};
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  for (let m; (m = /^(to|cc|subject):(.*)$/i.exec(lines[i] ?? '')); i++) head[m[1].toLowerCase()] = m[2].trim();
  if (!Object.keys(head).length) return { text: whole.trim(), to: was?.to ?? [], cc: was?.cc ?? [], subject: was?.subject ?? '' };
  return { text: lines.slice(i).join('\n').trim(), to: readAddresses(head.to ?? ''), cc: readAddresses(head.cc ?? ''), subject: head.subject ?? was?.subject ?? '' };
}

// How placing it stands: null, 'placing', 'failed' (it is not placed) or
// 'unknown' (it may be, so nothing places it again but the owner, who looks
// first).
export function placingState(m, now) {
  const p = m.placing;
  if (!p) return null;
  return p.state === 'placing' && now - p.at >= PLACING_MS ? 'unknown' : p.state;
}

const ENDED = { sent: 'it has been sent', placed: 'it has been placed as a draft, and is changed there', discarded: 'the owner discarded it: do not write it again unless asked', withdrawn: 'it was taken back' };
// Why nobody may change its text now, or null.
export function refusal(m, { editing = false, own = false, now }) {
  if (m.end) return ENDED[m.end.state];
  if (editing) return 'the owner is editing it now: wait until they are done, then read it again';
  const p = placingState(m, now);
  if (p === 'placing') return 'it is being placed as a draft';
  return p === 'unknown' && !own ? 'it may already be a draft: placing it had no answer, and the owner looks first' : null;
}

// A new version from an edited text, or { refused }. A text that says the
// same as before makes none. `dropped`: the owner left the edit without
// keeping it, so it is there for redo and the text before it stands.
export function rewrite(m, { by = null, own = false, dropped = false, base, source: s, now }) {
  const was = current(m);
  if (base !== was.n) return { refused: `it has changed: it is at version ${was.n} now, and yours starts from ${base ?? 'none'}. Read it again and start from that` };
  const next = parseSource(m.via, s, was);
  if (!next.text && !own) return { refused: 'the text is empty' };
  if (!own) {
    if (m.via === 'slack' && next.text.length > SLACK_MAX) return { refused: 'Slack takes at most 5,000 characters' };
    if (ODD.test(by ?? '')) return { refused: oddIn('the name of the writer') };
    const odd = oddWords(m, next);
    if (odd) return { refused: odd };
  }
  if (source(m, next) === source(m, was)) return { message: m };
  return { message: append(m, { at: now, ...(own ? { own: true } : { by }), ...next }, !dropped) };
}
function oddWords(m, v) {
  if (ODD_TEXT.test(v.text)) return oddIn('the text');
  if (m.via !== 'mail') return null;
  if ([...v.to, ...v.cc].some((x) => ODD.test(x.name) || ODD.test(x.address))) return oddIn('a name or an address');
  return ODD.test(v.subject) ? oddIn('the subject') : null;
}

// What a session's text is held against: the owner's own latest before it,
// else the first they were shown. Null while the text is theirs, or was
// never seen.
export function baseOf(m) {
  if (current(m).own) return null;
  const before = m.versions.slice(0, index(m));
  return before.findLast((x) => x.own) ?? before.find((x) => x.shownAt) ?? null;
}
// Whether a session has changed it since the owner last read it.
export const isUnread = (m) => !current(m).own && !current(m).shownAt && m.versions.some((v) => v.shownAt);

const words = (s) => [...s.matchAll(/\S+/g)].map((m) => ({ s: m[0], a: m.index, b: m.index + m[0].length }));
// Past this many comparisons the middle of two long texts is held as one
// change.
const DIFF_MAX = 4e6;
// Same words fewer than this between two changes do not break them up.
const ISLAND = 3;

// The runs of words changed from `from` to `to`, each as [a, b, c, d]: words
// a to b of `from` became words c to d of `to`.
function runs(x, y) {
  let s = 0;
  while (s < x.length && s < y.length && x[s].s === y[s].s) s++;
  let e = 0;
  while (e < x.length - s && e < y.length - s && x[x.length - 1 - e].s === y[y.length - 1 - e].s) e++;
  const [n, m] = [x.length - e - s, y.length - e - s];
  if (!n && !m) return [];
  if (!n || !m || n * m > DIFF_MAX) return [[s, s + n, s, s + m]];
  const w = m + 1;
  const t = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = x[s + i].s === y[s + j].s ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const out = [];
  let [i, j, open] = [0, 0, null];
  while (i < n || j < m) {
    if (i < n && j < m && x[s + i].s === y[s + j].s) {
      if (open) out.push([...open, s + i, s + j]);
      open = null;
      i++, j++;
      continue;
    }
    open ??= [s + i, s + j];
    if (j >= m || (i < n && t[(i + 1) * w + j] >= t[i * w + j + 1])) i++;
    else j++;
  }
  if (open) out.push([...open, s + n, s + m]);
  const joined = [];
  for (const [a, c, b, d] of out) {
    const p = joined.at(-1);
    if (p && a - p[1] < ISLAND && p[1] > p[0] && p[3] > p[2] && b > a && d > c) (p[1] = b), (p[3] = d);
    else joined.push([a, b, c, d]);
  }
  return joined;
}

// { added, gone }: the new text's changed stretches as [from, to], and what
// went out as { at, text, before, line }: `at` where in the new text it was,
// after the word that ends there or, with `before`, ahead of the one that
// begins there. `line`: it was a whole line or more.
export function changes(from, to) {
  const [x, y] = [words(from), words(to)];
  const added = [];
  const gone = [];
  const broken = (i) => i === 0 || i === x.length || from.slice(x[i - 1].b, x[i].a).includes('\n');
  for (const [a, b, c, d] of runs(x, y)) {
    if (d > c) added.push([y[c].a, y[d - 1].b]);
    if (b === a) continue;
    const text = from.slice(x[a].a, x[b - 1].b);
    if (y[c] && broken(a)) gone.push({ at: y[c].a, text, before: true, line: d === c && broken(b) });
    else gone.push({ at: c > 0 ? y[c - 1].b : 0, text });
  }
  return { added, gone };
}

const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
export function changeWords(m) {
  const base = baseOf(m);
  if (!base) return null;
  const now = current(m);
  const c = changes(base.text, now.text);
  const sentences = c.gone.reduce((n, g) => n + (g.text.match(/[.!?…]["')\]*_]*(?=\s|$)/g)?.length ?? 0), 0);
  const gone = c.gone.reduce((n, g) => n + words(g.text).length, 0);
  const ratio = Math.abs(now.text.length - base.text.length) < 20 ? 1 : now.text.length / Math.max(1, base.text.length);
  return {
    by: now.by,
    did: ratio < 0.9 ? 'made it shorter' : ratio > 1.1 ? 'made it longer' : 'changed it',
    from: base.own ? 'your text' : 'the first text',
    added: c.added.length > 0,
    gone: gone ? (sentences ? count(sentences, 'sentence') : count(gone, 'word')) : null,
    head: m.via === 'mail' && source(m, { ...now, text: '' }) !== source(m, { ...base, text: '' }),
  };
}

export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Draws a text as HTML, everything in it escaped: `markdown` as Slack draws
// it, else as the plain text it is. `marks` (changes) puts the new words in
// .changed and, with `gone`, what went out in .gone. A link is an <a> with
// `data-link`, for http and https only, which the page opens on a click.
export function html(text, { markdown = false, people = {}, marks = null, gone = false } = {}) {
  // A mail goes with four spaces for a tab (lib/signature.mjs).
  const out = pen(marks ?? { added: [], gone: [] }, gone, markdown ? '\t' : '    ');
  if (markdown) blocks(text, { out, people });
  else plain(text, 0, out);
  return out.end();
}

// Writes stretches of the source, split where a mark begins or ends.
function pen(marks, showGone = false, tab = '\t') {
  let html = '';
  const left = showGone ? [...marks.gone] : [];
  const flush = (to, ahead = false) => {
    while (left.length && (left[0].at < to || (left[0].at === to && (ahead || !left[0].before)))) {
      const g = left.shift();
      const it = `<span class="gone">${esc(g.text)}</span>`;
      html += g.before ? `${it}${g.line ? '<br>' : ' '}` : ` ${it}`;
    }
  };
  return {
    tag: (s) => void (html += s),
    // `shown` stands for source `from` to `to` as one piece.
    piece(shown, from, to) {
      flush(from, true);
      const on = marks.added.some(([a, b]) => a < to && b > from);
      html += on ? `<span class="changed">${shown}</span>` : shown;
      flush(to);
    },
    text(s, from) {
      const to = from + s.length;
      const cuts = new Set([from, to]);
      for (const [a, b] of marks.added) for (const x of [a, b]) if (x > from && x < to) cuts.add(x);
      for (const { at } of left) if (at > from && at < to) cuts.add(at);
      const at = [...cuts].sort((a, b) => a - b);
      for (let i = 0; i + 1 < at.length; i++) this.piece(esc(s.slice(at[i] - from, at[i + 1] - from)).replaceAll('\t', tab), at[i], at[i + 1]);
    },
    // Marks reached by what is not drawn (a link's address, a closing mark).
    flush,
    end: () => (flush(Infinity), html),
  };
}

const URL_AT = /https?:\/\/[^\s<>"]*[^\s<>"().,;:!?'*_~\]]/y;
const link = (url, inside) => `<a data-link="${esc(url)}">${inside}</a>`;

function plain(s, from, out) {
  let start = 0;
  for (const m of s.matchAll(new RegExp(URL_AT.source, 'g'))) {
    if (m.index > start) out.text(s.slice(start, m.index), from + start);
    out.piece(link(m[0], esc(m[0])), from + m.index, from + m.index + m[0].length);
    start = m.index + m[0].length;
  }
  if (start < s.length) out.text(s.slice(start), from + start);
}

// The emoji people write by name. A name not here is drawn as it is written.
const EMOJI = Object.fromEntries(
  '+1 👍 thumbsup 👍 -1 👎 thumbsdown 👎 wave 👋 pray 🙏 clap 👏 raised_hands 🙌 ok_hand 👌 muscle 💪 point_up ☝️ point_right 👉 point_down 👇 point_left 👈 handshake 🤝 eyes 👀 smile 😄 smiley 😃 grinning 😀 grin 😁 slightly_smiling_face 🙂 blush 😊 wink 😉 joy 😂 rolling_on_the_floor_laughing 🤣 sweat_smile 😅 laughing 😆 heart_eyes 😍 thinking_face 🤔 thinking 🤔 face_with_rolling_eyes 🙄 neutral_face 😐 slightly_frowning_face 🙁 disappointed 😞 cry 😢 sob 😭 scream 😱 sunglasses 😎 hugging_face 🤗 partying_face 🥳 facepalm 🤦 shrug 🤷 heart ❤️ blue_heart 💙 green_heart 💚 yellow_heart 💛 tada 🎉 rocket 🚀 fire 🔥 star ⭐ star2 🌟 sparkles ✨ bulb 💡 zap ⚡ warning ⚠️ rotating_light 🚨 white_check_mark ✅ heavy_check_mark ✔️ x ❌ no_entry ⛔ question ❓ exclamation ❗ bug 🐛 wrench 🔧 hammer 🔨 gear ⚙️ mag 🔍 memo 📝 pencil ✏️ pushpin 📌 paperclip 📎 link 🔗 calendar 📆 date 📅 clock1 🕐 hourglass ⌛ hourglass_flowing_sand ⏳ chart_with_upwards_trend 📈 bar_chart 📊 email 📧 phone ☎️ computer 💻 lock 🔒 unlock 🔓 key 🔑 package 📦 books 📚 book 📖 speech_balloon 💬 bell 🔔 coffee ☕ beer 🍺 beers 🍻 cake 🍰 pizza 🍕 gift 🎁 christmas_tree 🎄 santa 🎅 snowflake ❄️ sunny ☀️ palm_tree 🌴 beach_with_umbrella 🏖️ flag-no 🇳🇴 robot_face 🤖 see_no_evil 🙈 arrow_right ➡️ arrow_down ⬇️ large_green_circle 🟢 large_yellow_circle 🟡 red_circle 🔴'
    .split(' ')
    .reduce((out, s, i, all) => (i % 2 ? out : [...out, [s, all[i + 1]]]), []),
);
const EMOJI_AT = new RegExp(`:(${Object.keys(EMOJI).map((k) => k.replace('+', '\\+')).join('|')}):`, 'y');

// A text that names an address, as a reader takes it: the dots that only
// look like one count too.
const ADDRESS_LIKE = /https?:\/\/|www[.\u2024\u3002\uff0e]|[\p{L}\p{N}-][.\u2024\u3002\uff0e]\p{L}{2,}/iu;
const plainAddress = (s) => s.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '');
const readsAs = (url) => (webLink(url) ? new URL(url).href : url);
const plainText = (h) => h.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[e]);
// A link with a text of its own. Where that text reads as another address, the
// real one follows it; the page shows the target of any other at the pointer
// (app/messages.js).
function linked(c, url, text, from, to) {
  c.out.tag(`<a data-link="${esc(url)}">`);
  inline(text, from, { ...c, linked: true });
  c.out.tag('</a>');
  const seen = pen({ added: [], gone: [] });
  inline(text, 0, { ...c, out: seen, linked: true });
  const reads = plainText(seen.end());
  if (ADDRESS_LIKE.test(reads) && plainAddress(reads) !== plainAddress(url)) c.out.tag(`<span class="goes-to"> (goes to ${esc(readsAs(url))})</span>`);
  c.out.flush(to);
}

const at = (name) => `<span class="at-name">${esc(name)}</span>`;
// { re, draw }; `apart`: not right after a letter; `link`: not inside a link.
const INLINE = [
  [/\\([\\`*_{}[\]()#+\-.!~<>|])/y, (m, p, c) => c.out.text(m[1], p + 1)],
  [/(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/y, (m, p, c) => c.out.piece(`<code>${esc(m[2].replace(/^ (.*\S.*) $/, '$1'))}</code>`, p, p + m[0].length)],
  [EMOJI_AT, (m, p, c) => c.out.piece(EMOJI[m[1]], p, p + m[0].length)],
  [/<@([A-Z0-9]+)(?:\|([^>\n]+))?>/y, (m, p, c) => c.out.piece(at(`@${c.people[m[1]] ?? m[2] ?? m[1]}`), p, p + m[0].length)],
  [/<#([A-Z0-9]+)(?:\|([^>\n]*))?>/y, (m, p, c) => c.out.piece(at(`#${m[2] || c.people[m[1]] || m[1]}`), p, p + m[0].length)],
  [/<!(here|channel|everyone)>/y, (m, p, c) => c.out.piece(at(`@${m[1]}`), p, p + m[0].length)],
  [/<!subteam\^([A-Z0-9]+)(?:\|@?([^>\n]+))?>/y, (m, p, c) => c.out.piece(at(`@${c.people[m[1]] ?? m[2] ?? m[1]}`), p, p + m[0].length)],
  [/<(https?:\/\/[^\s<>|]+)(?:\|([^>\n]+))?>/y, (m, p, c) => linked(c, m[1], m[2] ?? m[1], p + 1 + (m[2] ? m[1].length + 1 : 0), p + m[0].length), { link: true }],
  [/\[([^\]\n]+)\]\((https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)/y, (m, p, c) => linked(c, m[2], m[1], p + 1, p + m[0].length), { link: true }],
  [/\*{3}(?=[^\s*])([^\n]*?[^\s*])\*{3}(?!\*)/y, (m, p, c) => wrap(c, '<b><i>', '</i></b>', m[1], p + 3, p + m[0].length)],
  [/(\*\*|__)(?=\S)([\s\S]*?\S)\1/y, (m, p, c) => wrap(c, '<b>', '</b>', m[2], p + 2, p + m[0].length)],
  [/~~(?=\S)([\s\S]*?\S)~~/y, (m, p, c) => wrap(c, '<s>', '</s>', m[1], p + 2, p + m[0].length)],
  [/~(?=[^\s~])([^\n~]*[^\s~])~(?![\p{L}\p{N}~])/uy, (m, p, c) => wrap(c, '<s>', '</s>', m[1], p + 1, p + m[0].length), { apart: true }],
  [/([*_])(?=[^\s*_])([^\n]*?[^\s*_])\1(?![\p{L}\p{N}])/uy, (m, p, c) => wrap(c, '<i>', '</i>', m[2], p + 1, p + m[0].length), { apart: true }],
  [URL_AT, (m, p, c) => c.out.piece(link(m[0], esc(m[0])), p, p + m[0].length), { apart: true, link: true }],
];
function wrap(c, open, close, inside, from, to) {
  c.out.tag(open);
  inline(inside, from, c);
  c.out.tag(close);
  c.out.flush(to);
}

// One line's or paragraph's marks. `from`: where it begins in the source.
function inline(s, from, c) {
  let start = 0;
  let i = 0;
  const text = (to) => to > start && c.out.text(s.slice(start, to), from + start);
  next: while (i < s.length) {
    if (s[i] === '\n') {
      text(i);
      c.out.tag('<br>');
      start = ++i;
      continue;
    }
    // A letter begins a mark only as an address does.
    if (/[\p{L}\p{N}\s]/u.test(s[i]) && s[i] !== 'h') {
      i++;
      continue;
    }
    for (const [re, draw, { apart, link } = {}] of INLINE) {
      // snake_case and 2*3 are no marks.
      if ((link && c.linked) || (apart && i > 0 && /[\p{L}\p{N}]/u.test(s[i - 1]))) continue;
      re.lastIndex = i;
      const m = re.exec(s);
      if (!m) continue;
      text(i);
      draw(m, from + i, c);
      start = i += m[0].length;
      continue next;
    }
    i++;
  }
  text(s.length);
}

const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(?=\S)/;
// A code block opens with marks and no other on that line, and closes with as
// many alone on one; anything else beside them is text.
const FENCE = /^ {0,3}(`{3,}|~{3,})([^`~]*)$/;
function blocks(text, c) {
  const lines = [];
  for (let pos = 0; pos <= text.length; ) {
    const end = text.indexOf('\n', pos) < 0 ? text.length : text.indexOf('\n', pos);
    lines.push({ s: text.slice(pos, end), at: pos });
    pos = end + 1;
  }
  const { out } = c;
  // Consecutive lines `take` accepts, as one run of the source.
  const para = (i, take) => {
    let j = i;
    while (j < lines.length && take(lines[j].s)) j++;
    return j;
  };
  const other = (s) => !s.trim() || ITEM.test(s) || FENCE.test(s) || /^(>|#{1,6}\s)/.test(s);
  for (let i = 0; i < lines.length; ) {
    const { s, at: from } = lines[i];
    const fence = FENCE.exec(s);
    if (!s.trim()) {
      i++;
    } else if (fence) {
      const [, marks, info] = fence;
      const j = para(i + 1, (l) => !new RegExp(`^ {0,3}${marks[0]}{${marks.length},}\\s*$`).test(l));
      const body = lines.slice(i + 1, j);
      out.tag('<pre>');
      if (info.trim()) {
        out.tag('<span class="info">');
        out.text(info.trim(), from + s.indexOf(info.trim()));
        out.tag(`</span>${body.length ? '\n' : ''}`);
      } else if (body[0]?.s === '') out.tag('\n');
      if (body.length) out.text(body.map((l) => l.s).join('\n'), body[0].at);
      out.tag('</pre>');
      i = j + 1;
    } else if (s.startsWith('>')) {
      const j = para(i, (l) => l.startsWith('>'));
      out.tag('<blockquote>');
      for (let k = i; k < j; k++) {
        if (k > i) out.tag('<br>');
        const cut = /^>\s?/.exec(lines[k].s)[0].length;
        inline(lines[k].s.slice(cut), lines[k].at + cut, c);
      }
      out.tag('</blockquote>');
      i = j;
    } else if (/^#{1,6}\s/.test(s)) {
      const cut = /^#+\s+/.exec(s)[0].length;
      out.tag('<p><b>');
      inline(s.slice(cut), from + cut, c);
      out.tag('</b></p>');
      i++;
    } else if (ITEM.test(s)) {
      i = list(lines, i, c);
    } else {
      const j = para(i, (l) => !other(l));
      out.tag('<p>');
      inline(lines.slice(i, j).map((l) => l.s).join('\n'), from, c);
      out.tag('</p>');
      i = j;
    }
  }
}

// A list with the lists inside it, from line `i`; returns the line after it.
function list(lines, i, c) {
  const { out } = c;
  const open = [];
  const shut = () => out.tag(`</li></${open.pop().tag}>`);
  for (; i < lines.length; i++) {
    const { s, at: from } = lines[i];
    const m = ITEM.exec(s);
    if (!m) {
      // A line under an item, set in, goes on with it.
      if (!s.trim() || !/^\s/.test(s)) break;
      const cut = s.length - s.trimStart().length;
      out.tag('<br>');
      inline(s.slice(cut), from + cut, c);
      continue;
    }
    const depth = m[1].length;
    const tag = /\d/.test(m[2]) ? 'ol' : 'ul';
    while (open.length > 1 && depth < open.at(-1).depth) shut();
    const top = open.at(-1);
    if (top && depth <= top.depth + 1 && tag !== top.tag) shut();
    const n = tag === 'ol' ? parseInt(m[2], 10) : 1;
    if (open.length && depth <= open.at(-1).depth + 1) {
      const it = open.at(-1);
      // All ones is how a list is written to be numbered by itself.
      const given = tag === 'ol' && n !== it.n + 1 && n !== 1;
      it.n = given ? n : it.n + 1;
      out.tag(`</li><li${given ? ` value="${n}"` : ''}>`);
    } else {
      out.tag(`<${tag}${n !== 1 ? ` start="${n}"` : ''}><li>`);
      open.push({ depth, tag, n });
    }
    inline(s.slice(m[0].length), from + m[0].length, c);
  }
  while (open.length) shut();
  return i;
}

// What stops the text from being placed as it stands, in words.
export function problems(m) {
  const v = current(m);
  const out = [];
  if (!v.text) out.push('It has no text');
  const odd = oddWords(m, v);
  if (odd) out.push(`${odd[0].toUpperCase()}${odd.slice(1)}`);
  if (m.via === 'slack') {
    if (v.text.length > SLACK_MAX) out.push(`Slack takes at most 5,000 characters, and this has ${v.text.length.toLocaleString('en-GB')}`);
    return out;
  }
  if (!v.to.length) out.push('It is to nobody');
  for (const x of [...v.to, ...v.cc]) if (!x.address) out.push(`${x.name} has no address`);
  if (!v.subject) out.push('It has no subject');
  return out;
}

const toWhom = (m) => {
  const { to, cc } = current(m);
  const [a, ...rest] = [...to, ...cc];
  return `${a?.name || a?.address || 'nobody'}${rest.length ? ` and ${rest.length} more` : ''}`;
};
export function titleWords(m) {
  if (m.called) return m.called;
  if (m.via === 'mail') return `${m.reply_to ? 'Reply' : 'Mail'} to ${toWhom(m)}`;
  const where = m.channel ? `#${m.channel.name.replace(/^#/, '')}` : m.person.name;
  if (m.thread) return `Reply in a thread ${m.channel ? 'in' : 'with'} ${where}`;
  return `Message ${m.channel ? 'in' : 'to'} ${where}`;
}
// A sent one keeps nothing of what was in it.
export function emptied(m) {
  const { text, people, above, left_out, title, topic, versions, cur, ...rest } = m;
  return { ...rest, called: titleWords(m), versions: [] };
}
export function openWords(m) {
  if (m.via === 'mail') return m.reply_to ? 'Open the thread' : null;
  return m.thread ? 'Open the thread' : m.channel ? 'Open the channel' : 'Open the chat';
}

export function bySession(m, up, by = m.by) {
  const own = m.versions.slice(0, index(m) + 1).some((v) => v.own);
  const wrote = own ? `${by} wrote it, and you changed it.` : up ? `${by} wrote it.` : `${by} wrote it and is closed.`;
  const closed = up ? '' : own ? ` ${by} is closed. Any open session can change it.` : ' Any open session can change it.';
  return `${wrote}${closed}${m.left_out ? ` ${m.left_out}` : ''}`;
}

// How it ended, { lead, rest }.
export function endWords(m, clock, drawn = (name) => name) {
  const { state, at: when } = m.end;
  const [by, wrote] = [m.end.by && drawn(m.end.by), drawn(m.by)];
  const box = m.via === 'mail' ? 'It is a draft in Gmail, not sent.' : `It is in the ${m.thread ? "thread's reply box" : m.channel ? "channel's message box" : "chat's message box"} in Slack, not sent.`;
  const found = m.via === 'mail' ? 'You find it in Gmail.' : `You find it in the ${m.thread ? 'thread' : m.channel ? 'channel' : 'chat'} in Slack.`;
  const account = m.end.account ? ` The account ${wrote} runs on could not place it, so ${m.end.account} did: check that it is your ${m.via === 'mail' ? 'Gmail' : 'Slack'}.` : '';
  if (state === 'placed') return { lead: box, rest: `Change and send it there.${account}` };
  if (state === 'sent') return { lead: `${by ?? 'A session'} sent it ${clock(when)}.`, rest: `${found} The desk keeps no copy.` };
  if (state === 'discarded') return { lead: 'Discarded.', rest: m.session ? `${wrote} is told, so it doesn't write it again.` : '' };
  return { lead: `${by ?? wrote} took it back ${clock(when)}.`, rest: 'It is out of your list.' };
}

// Whether a press places it: not one being placed, perhaps placed, or not
// whole.
export const isReady = (m, now) => !m.end && !['placing', 'unknown'].includes(placingState(m, now)) && !problems(m).length;

// The waiting ones as rows for the topics (lib/overview.mjs, topics), after
// the file's own.
function mark(m, now) {
  const p = placingState(m, now);
  if (p === 'placing') return 'being placed';
  if (p === 'unknown') return `look in ${m.via === 'mail' ? 'Gmail' : 'Slack'}`;
  if (isUnread(m)) return 'changed since you read it';
  const [problem] = problems(m);
  if (problem) return /^Slack takes/.test(problem) ? 'too long' : problem.replace(/^It /, '');
  return p === 'failed' ? 'not placed' : 'ready to send';
}
export const rowsFor = (list, now) =>
  list
    .filter((m) => !m.end)
    .map((m, i) => ({ n: 1e6 + i, state: 'you', title: m.title, ...(m.topic ? { topic: m.topic } : {}), from: m.via === 'mail' ? 'Mail' : 'Slack', by: m.by, message: m.id, mark: mark(m, now), ready: isReady(m, now) }));

// The placed and discarded ones the owner has not cleared from the list:
// each a dim row under its topic, which counts for nothing.
export const isKept = (m) => ['placed', 'discarded'].includes(m.end?.state) && !m.end.cleared;
export const endedRows = (list) => list.filter(isKept).map((m) => ({ id: m.id, title: m.title, topic: m.topic ?? m.title, via: m.via, state: m.end.state, link: webLink(m.end.link ?? m.link), words: m.end.state === 'discarded' ? 'discarded' : `a draft in ${m.via === 'mail' ? 'Gmail' : 'Slack'}, not sent` }));

export const nextId = (order, open) => order[(order.indexOf(open) + 1) % order.length] ?? null;
