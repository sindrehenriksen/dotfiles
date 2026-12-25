// The signature a mail gets when it is placed as a draft: the owner's own
// HTML file, `signature` in <dir>/settings.json. Cleaned to a small set of
// tags here, for the window that shows it and for the mail alike; `mailBody`
// is the one place that says who adds it.
import fs from 'node:fs';
import path from 'node:path';
import { esc, webLink } from './messages.mjs';
import { fileSetting } from './overview-file.mjs';

const MAX_BYTES = 2_000_000;
// Of all pictures together, as they go in the call: the draft tool takes 25 MB,
// and the whole call passes the run's hook and its page (lib/placing.mjs).
const MAX_PICTURES = 6_000_000;
const TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'br', 'p', 'div', 'span', 'a', 'hr', 'img', 'table', 'tbody', 'tr', 'td']);
const VOID = new Set(['br', 'hr', 'img']);
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/;
const SIZE = /^(auto|\d{1,3}(\.\d+)?(px|pt|%))$/;
const STYLES = {
  color: /^(#[0-9a-f]{3,8}|[a-z]+|rgb\([\d\s,]+\))$/i,
  'font-size': SIZE,
  'line-height': /^\d{1,3}(\.\d+)?(px|pt|%)?$/,
  width: SIZE,
  'max-width': SIZE,
  height: SIZE,
  display: /^(block|inline|inline-block)$/,
  'text-decoration': /^(underline|none)$/,
  'font-weight': /^(bold|normal|\d00)$/,
  'font-family': /^[\w\s,'-]+$/,
};
// Not in the window, which is dark and has its own font.
const MAIL_ONLY = new Set(['color', 'font-family']);
const LAYOUT = ['width', 'height', 'border', 'cellpadding', 'cellspacing'];
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<(script|style|title|template|noscript|svg|iframe|object)\b[\s\S]*?(?:<\/\1\s*>|$)|<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+|<)/gi;

const unescaped = (s) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0' })[n]);
const attrs = (s) => Object.fromEntries([...s.matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)].map((m) => [m[1].toLowerCase(), unescaped(m[2] ?? m[3] ?? m[4])]));

// { page, mail, text, pictures } from the file's HTML, or null when nothing
// of it is left. `page`: links as `data-link`, without colours. `mail`: links
// as links. The draft tool takes out every picture but an attached one, so
// one in the file is attached, and for one on the web `local(<its file
// name>)`, { type, content } or { why } there is none. A picture that can't
// go along is left out, and the page says so in its place.
export function clean(raw, local = () => null) {
  const out = { page: '', mail: '', text: '' };
  const pictures = [];
  const open = [];
  let missing = false;
  const both = (s) => ((out.page += s), (out.mail += s));
  const close = (tag) => {
    both(`</${tag}>`);
    if (['p', 'div', 'tr'].includes(tag)) out.text += '\n';
    if (tag === 'td') out.text += ' ';
  };
  for (const [, dropped, end, name, rest, text] of raw.matchAll(TOKEN)) {
    if (text != null) {
      const s = unescaped(text);
      both(esc(s));
      out.text += s.replace(/\s+/g, ' ');
      continue;
    }
    const tag = name?.toLowerCase();
    if (dropped || !TAGS.has(tag)) continue;
    if (end) {
      if (!open.includes(tag)) continue;
      for (let t; (t = open.pop()); ) {
        close(t);
        if (t === tag) break;
      }
      continue;
    }
    const a = attrs(rest);
    const style = Object.entries(STYLES)
      .map(([k, ok]) => [k, new RegExp(`(?:^|;)\\s*${k}\\s*:\\s*([^;]+)`, 'i').exec(a.style ?? '')?.[1].trim(), ok])
      .filter(([, v, ok]) => v && ok.test(v));
    const styledAs = (list) => (list.length ? ` style="${esc(list.map(([k, v]) => `${k}:${v}`).join(';'))}"` : '');
    const layout = LAYOUT.map((k) => (/^\d{1,4}$/.test(a[k] ?? '') ? ` ${k}="${a[k]}"` : '')).join('');
    const styled = `${layout}${styledAs(style)}`;
    const shown = `${layout}${styledAs(style.filter(([k]) => !MAIL_ONLY.has(k)))}`;
    if (tag === 'img') {
      const src = a.src ?? '';
      const inFile = PICTURE.exec(src);
      const name = webLink(src) ? path.posix.basename(new URL(src).pathname) : /^[\w.-]+$/.test(src) ? src : null;
      const p = inFile ? { type: inFile[1], content: inFile[2].replace(/\s/g, '') } : name ? local(name) : null;
      if (p?.content) {
        out.page += `<img alt="${esc(a.alt)}" src="data:image/${p.type};base64,${p.content}"${shown}>`;
        out.mail += `<img alt="${esc(a.alt)}" src="cid:att${pictures.length}"${styled}>`;
        pictures.push({ content: p.content, filename: `signature-${pictures.length + 1}.${p.type}`, mimeType: `image/${p.type}`, inline: true });
      } else {
        out.page += `<span class="no-picture">${esc(a.alt || 'A picture')}, not in the mail: ${esc(p?.why ?? 'there is no copy of it beside the signature')}</span>`;
        missing = true;
      }
      continue;
    }
    if (tag === 'a') {
      const to = webLink(a.href) ?? (/^(mailto|tel):[^\s"<>]+$/i.test(a.href ?? '') ? a.href : null);
      out.page += to && webLink(to) ? `<a data-link="${esc(to)}"${shown}>` : `<a${shown}>`;
      out.mail += to ? `<a href="${esc(to)}"${styled}>` : `<a${styled}>`;
    } else {
      out.page += `<${tag}${shown}>`;
      out.mail += `<${tag}${styled}>`;
    }
    if (tag === 'br') out.text += '\n';
    if (!VOID.has(tag)) open.push(tag);
  }
  while (open.length) close(open.pop());
  out.text = out.text.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return out.text || pictures.length || missing ? { ...out, pictures } : null;
}

const TYPES = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif', '.webp': 'webp' };
function read(file) {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st) throw new Error('there is no file there');
  if (!st.isFile() || st.size > MAX_BYTES) throw new Error('it is not a file of at most 2 MB');
  return fs.readFileSync(file);
}

// The signature, or null with no setting. Throws when one is set and can't be
// read: a mail must not go without it unsaid.
export function signature(dir) {
  const { file, unset, error } = fileSetting(dir, 'signature');
  if (unset) return null;
  if (error) throw new Error(error);
  const sig = clean(read(file).toString('utf8'), (name) => {
    const type = TYPES[path.extname(name).toLowerCase()];
    const at = path.join(path.dirname(file), name);
    if (!type || !fs.existsSync(at)) return null;
    try {
      return { type, content: read(at).toString('base64') };
    } catch (e) {
      return { why: `its copy can't be used, ${e.message}` };
    }
  });
  if (sig?.pictures.reduce((n, p) => n + p.content.length, 0) > MAX_PICTURES) throw new Error('its pictures are too large together: at most 4.5 MB');
  return sig;
}

// Spaces that HTML would run together are kept, as the plain text and the
// window have them.
const asHtml = (text) => esc(text).replace(/\t/g, '    ').replace(/^ | (?= )/gm, '&nbsp;').replace(/\n/g, '<br>');

// The fields of a mail's body: its text, and with a signature the same as
// HTML with the signature under it, so over anything Gmail quotes. The desk
// adds it, and leaves the connector's own `includeSignature` out: with it on,
// neither a new draft nor a reply gets one, and were that to change, a mail
// would have two. The text itself is never changed, a sign-off with the
// owner's name included.
export function mailBody(text, sig) {
  if (!sig) return { body: text };
  return {
    body: `${text}\n\n${sig.text}`,
    htmlBody: `<div>${asHtml(text)}</div><br>${sig.mail}`,
    ...(sig.pictures.length ? { attachments: sig.pictures } : {}),
  };
}
