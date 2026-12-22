// An unsent draft carried over a restart. The prompt box shows an attached
// image as `[Image #N]` and a long paste as `[Pasted text #N +M lines]`,
// and what is behind them lives in the claude process, but for the images:
// Claude Code writes each to
//   /tmp/claude-<uid>/<project>/<session id>/images/<N>.<ext>
// as it is attached, and attaches a file whose path is pasted. So an image
// goes back by pasting its file's path where its placeholder stood. The
// files outlive the process, but a resumed one may number from 1 again and
// write over them, so they are copied first (keep) and pasted from the
// copies. An image whose file is gone cannot come back (a machine restart
// empties /tmp). A long paste is in no file until it is sent, but Claude Code
// hands its text to an editor with the rest of the draft (`whole`, below, and
// draft-editor.sh); a session without that script has only what the screen
// shows, which is neither a long paste nor the rows above the box.
import fs from 'node:fs';
import path from 'node:path';

// The box may wrap a placeholder at its space.
const PLACEHOLDER = /\[(?:Image\s+#(\d+)|Pasted\s+text\s+#\d+(?:\s+\+\d+\s+lines?)?|\.\.\.Truncated\s+text\s+#\d+(?:\s+\+\d+\s+lines?)?\.\.\.)\]/g;

const oneLine = (t) => t.replace(/\s+/g, ' ');

// A draft as [{ text } | { image: N, shown } | { paste: true, shown }], in order.
export function parts(text) {
  const out = [];
  let at = 0;
  for (const m of (text ?? '').matchAll(PLACEHOLDER)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push(m[1] ? { image: Number(m[1]), shown: oneLine(m[0]) } : { paste: true, shown: oneLine(m[0]) });
    at = m.index + m[0].length;
  }
  if (at < (text ?? '').length) out.push({ text: text.slice(at) });
  return out;
}

// What of a draft cannot come back, as its placeholders, given the images
// at hand ({ N: file }); `pastes` false where the draft is handed over
// whole, long pastes included.
export const lost = (text, images = {}, { pastes = true } = {}) => parts(text).filter((p) => (p.paste && pastes) || (p.image && !images[p.image])).map((p) => p.shown);

// The draft as it goes back: what is lost stays marked in its place, worded
// so that Claude Code does not read it as an attachment of the new process.
export const marked = (text, images = {}) => parts(text).map((p) => p.text ?? (p.image && images[p.image] ? p.shown : `${p.shown.slice(0, -1)} lost]`)).join('');

// Compares a draft with what the box holds: the box wraps text and adds a
// space before an image, and a resumed process numbers images its own way.
export const shape = (text) => (text ?? '').replace(PLACEHOLDER, (m, image) => (image ? '[Image]' : m)).replace(/\s+/g, '');

// Where Claude Code keeps the images of a session: `transcript` names the
// project directory both use.
export function imageDir({ transcript, sessionId }, uid = process.getuid(), tmp = '/tmp') {
  return transcript && sessionId ? path.join(tmp, `claude-${uid}`, path.basename(path.dirname(transcript)), sessionId, 'images') : null;
}

// The files in `dir` for the images a draft holds, as { N: file }: plain
// files of this user only.
export function find(text, dir) {
  const want = new Set(parts(text).map((p) => p.image).filter(Boolean));
  const out = {};
  if (!want.size || !dir) return out;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const n = Number(/^(\d+)\.\w+$/.exec(name)?.[1]);
    if (!want.has(n)) continue;
    const file = path.join(dir, name);
    try {
      const st = fs.lstatSync(file);
      if (st.isFile() && st.size > 0 && st.uid === process.getuid()) out[n] = file;
    } catch {}
  }
  return out;
}

// Copies images ({ N: file }) into `dir`, which only this user can enter,
// replacing what it held; returns the copies the same way. One that cannot
// be copied is left out, and so counts as lost.
export function keep(images, dir) {
  drop(dir);
  const out = {};
  if (!Object.keys(images).length) return out;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  for (const [n, file] of Object.entries(images)) {
    const to = path.join(dir, path.basename(file));
    try {
      fs.copyFileSync(file, to, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(to, 0o600);
      out[n] = to;
    } catch {}
  }
  return out;
}

export const drop = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// Claude Code turns a paste of over 800 characters, or of more newlines than
// this at `rows` rows, into a placeholder. No setting changes that.
const FOLD_CHARS = 800;
const PASTE_CHARS = 700;
export const pasteNewlines = (rows) => Math.max(0, Math.min((rows ?? 40) - 10, 2));

// Text as what is pasted one after another, each no longer than Claude Code
// shows as text: { text }, or { newline: true } where a paste may hold none.
// Never cut inside a character made of several code points. A piece that is
// an image's path alone would be attached, so one ending in a file name is
// cut again inside its extension.
const FILE_END = /^([^]*\.)(\w{2,5}["']?\s*)$/;
const CHARACTERS = new Intl.Segmenter('und', { granularity: 'grapheme' });
export function split(text, rows = 40) {
  const max = pasteNewlines(rows);
  const out = [];
  let chunk = '';
  let lines = 0;
  const flush = () => {
    const [, name, end] = FILE_END.exec(chunk) ?? [];
    if (chunk) out.push(...(end ? [{ text: name }, { text: end }] : [{ text: chunk }]));
    chunk = '';
    lines = 0;
  };
  for (const { segment: c } of CHARACTERS.segment(text.replace(/\r\n?/g, '\n'))) {
    if (c === '\n' && !max) {
      flush();
      out.push({ newline: true });
      continue;
    }
    if (chunk && (chunk.length + c.length > PASTE_CHARS || (c === '\n' && lines === max))) flush();
    chunk += c;
    if (c === '\n') lines++;
  }
  flush();
  return out;
}

// The draft as what is put into the box one after another: split's pieces,
// and { image: N, file }.
export function pieces(text, images = {}, rows = 40) {
  return parts(text).flatMap((p) => (p.image && images[p.image] ? [{ image: p.image, file: images[p.image] }] : split(p.text ?? `${p.shown.slice(0, -1)} lost]`, rows)));
}

// A paste of the owner's own into a prompt box, as the keys to send: up to
// this many lines and characters it goes in as pieces that show as text, in
// one write, so nothing typed gets between them and Claude Code undoes them
// as one. The characters take in all but the rare paste of ten lines (1 in
// 100 of the owner's 309, Sep to Dec 2026; 1000 left out 12), at up to
// fifteen rows of a laptop's stage, what a box shows. Anything else is
// returned as it came: a longer paste, one that shows as text anyway, and a
// line of file paths, which may attach.
export const UNFOLD = { lines: 10, chars: 1500 };
const PASTE = /^\x1b\[200~([^\x1b]*)\x1b\[201~$/;
const PATHS = /^\s*["']?(?:~?\/|file:\/\/)[^\r\n]*\s*$/;
export function unfolded(data, rows = 40) {
  const text = PASTE.exec(data)?.[1].replace(/\r\n?/g, '\n');
  if (!text || PATHS.test(text)) return data;
  const max = pasteNewlines(rows);
  const newlines = text.split('\n').length - 1;
  if (text.length <= FOLD_CHARS && newlines <= max) return data;
  if (!max || text.length > UNFOLD.chars || text.replace(/\n$/, '').split('\n').length > UNFOLD.lines) return data;
  return split(text, rows)
    .map((p) => `\x1b[200~${p.text.replace(/\n/g, '\r')}\x1b[201~`)
    .join('');
}

// Whether Claude Code folds `text` pasted at `rows` rows.
export const folds = (text, rows = 40) => text.length > FOLD_CHARS || text.split('\n').length - 1 > pasteNewlines(rows);

// The whole draft. `full` is it as Claude Code hands it to an editor
// (draft-editor.sh): every row, each folded paste as its text, and nothing
// saying where one begins; `shown` is it as the box shows it, all of it, its
// placeholders in place. Together they give the draft as [{ text } |
// { image: N, shown } | { fold: text, shown }], which is `full` again when
// joined. The box wraps rows and drops spaces doing it, so the text between
// two placeholders is matched but for its whitespace. What the box says of a
// paste, how many newlines it holds, settles where it ends. A placeholder
// that fits nowhere is text the owner wrote. Null when the two do not match.
export function whole(full, shown) {
  // Trailing blanks in the box are not read (lib/claude.mjs, readBox).
  const items = parts(shown);
  const skip = (at) => {
    while (at < full.length && /\s/.test(full[at])) at++;
    return at;
  };
  // Where `text` ends in `full` from `at`, or -1. A space on both sides is
  // one the box shows; blanks at the end go to what follows but for as much
  // of them as the box shows.
  const match = (text, at) => {
    let i = 0;
    while (i < text.length) {
      if (/\s/.test(text[i])) {
        let j = i;
        while (j < text.length && /\s/.test(text[j])) j++;
        if (j === text.length) {
          for (const want of text.slice(i)) {
            if (want === '\n') while (full[at] === ' ' || full[at] === '\t') at++;
            if (/\s/.test(full[at] ?? '') && (full[at] === want || want === ' ')) at++;
          }
          return at;
        }
        at = skip(at);
        i = j;
        continue;
      }
      if (full[at] !== text[i]) at = skip(at);
      if (full[at] !== text[i]) return -1;
      at++;
      i++;
    }
    return at;
  };
  // One try per place a paste could end; a draft is never deep in them.
  let tries = 100000;
  const from = (k, at) => {
    if (--tries < 0) return null;
    const p = items[k];
    if (!p) return skip(at) === full.length ? (at < full.length ? [{ text: full.slice(at) }] : []) : null;
    const literal = (text, made) => {
      const end = match(text, at);
      const rest = end < 0 ? null : from(k + 1, end);
      return rest && [made ?? { text: full.slice(at, end) }, ...rest];
    };
    if (p.image) return literal(p.shown, { image: p.image, shown: p.shown });
    if (!p.paste) return literal(p.text);
    const lines = Number(/\+(\d+) lines?/.exec(p.shown)?.[1] ?? 0);
    let end = at;
    for (let n = 0; n < lines; n++) {
      end = full.indexOf('\n', end) + 1;
      if (!end) return literal(p.shown);
    }
    const stop = full.indexOf('\n', end);
    // What follows starts here, or after a space the box added.
    const next = items[k + 1];
    const first = next?.paste ? null : (next?.text ?? next?.shown)?.trimStart()[0];
    const starts = (c) => !first || c === first || (/^\s/.test(next.text ?? '') && /\s/.test(c ?? 'x'));
    for (let e = end; e <= (stop < 0 ? full.length : stop); e++) {
      if (e === at || !starts(full[e])) continue;
      const rest = from(k + 1, e);
      if (rest) return [{ fold: full.slice(at, e), shown: p.shown }, ...rest];
    }
    return literal(p.shown);
  };
  const got = from(0, 0);
  if (!got) return null;
  // Adjacent texts as one, and adjacent pastes: nothing says where the first
  // of two ends.
  return got.reduce((out, p) => {
    const last = out.at(-1);
    if (p.text != null && last?.text != null) last.text += p.text;
    else if (p.fold != null && last?.fold != null) last.fold += p.fold;
    else out.push({ ...p });
    return out;
  }, []);
}

// The whole draft with nothing saying which of it was folded: as text and images.
export const plain = (full) => parts(full).map((p) => (p.paste ? { text: p.shown } : p));

// What goes into the box again, in order, before its text does: the pastes
// Claude Code will fold at `rows` rows as pastes, so that it goes on sending them
// marked as pasted, and the images at hand ({ N: file }).
export const attachments = (draft, images = {}, rows = 40) =>
  draft.flatMap((p) => (p.fold != null && folds(p.fold, rows) ? [{ fold: p.fold }] : p.image && images[p.image] ? [{ image: p.image, file: images[p.image] }] : []));

// The placeholders of a box holding attachments and nothing else, or null.
export function placeholders(shown) {
  const got = parts(shown).filter((p) => p.text == null || p.text.trim());
  return got.some((p) => p.text != null) ? null : got.map((p) => ({ kind: p.image ? 'image' : 'fold', shown: p.shown }));
}

// The draft as text, for the box and as Claude Code gives it to an editor
// after: `given` the placeholders its attachments got, in order. An image not
// at hand is marked as in `marked`.
export function written(draft, images = {}, given = null, rows = 40) {
  let i = 0;
  let box = '';
  let full = '';
  for (const p of draft) {
    if (p.fold != null) {
      box += given && folds(p.fold, rows) ? given[i++].shown : p.fold;
      full += p.fold;
      continue;
    }
    const t = p.text ?? (images[p.image] ? (given ? given[i++].shown : p.shown) : `${p.shown.slice(0, -1)} lost]`);
    box += t;
    full += t;
  }
  return { box, full };
}

// The whole draft beside its images' copies while a restart is under way,
// for this user only.
const SAVED = 'draft.json';
export function save(dir, draft) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(path.join(dir, SAVED), JSON.stringify(draft), { mode: 0o600 });
}
export function load(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, SAVED), 'utf8'));
  } catch {
    return null;
  }
}
