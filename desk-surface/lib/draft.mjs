// An unsent draft carried over a restart. The prompt box shows an attached
// image as `[Image #N]` and a long paste as `[Pasted text #N +M lines]`,
// and what is behind them lives in the claude process, but for the images:
// Claude Code writes each to
//   /tmp/claude-<uid>/<project>/<session id>/images/<N>.<ext>
// as it is attached, and attaches a file whose path is pasted. So an image
// goes back by pasting its file's path where its placeholder stood. The
// files outlive the process, but a resumed one may number from 1 again and
// write over them, so they are copied first (keep) and pasted from the
// copies. A long paste is in no file until it is sent, so its text cannot
// come back; nor can an image whose file is gone (a machine restart
// empties /tmp).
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
// at hand ({ N: file }).
export const lost = (text, images = {}) => parts(text).filter((p) => p.paste || (p.image && !images[p.image])).map((p) => p.shown);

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
// this at `rows` rows, into a placeholder.
const PASTE_CHARS = 700;
export const pasteNewlines = (rows) => Math.max(0, Math.min((rows ?? 40) - 10, 2));

// The draft as what is put into the box one after another, each no longer
// than Claude Code shows as text: { text }, { newline: true } where a paste
// may hold none, or { image: N, file }.
export function pieces(text, images = {}, rows = 40) {
  const max = pasteNewlines(rows);
  const out = [];
  for (const p of parts(text)) {
    if (p.image && images[p.image]) {
      out.push({ image: p.image, file: images[p.image] });
      continue;
    }
    let chunk = '';
    let lines = 0;
    const flush = () => {
      if (chunk) out.push({ text: chunk });
      chunk = '';
      lines = 0;
    };
    for (const c of (p.text ?? `${p.shown.slice(0, -1)} lost]`).replace(/\r\n?/g, '\n')) {
      if (c === '\n' && !max) {
        flush();
        out.push({ newline: true });
        continue;
      }
      if (chunk.length >= PASTE_CHARS || (c === '\n' && lines === max)) flush();
      chunk += c;
      if (c === '\n') lines++;
    }
    flush();
  }
  return out;
}
