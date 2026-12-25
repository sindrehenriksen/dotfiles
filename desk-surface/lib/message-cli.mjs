// cli.mjs message: a Slack or Gmail message you wrote, in the desk for the
// owner to read, change and place as a draft. Put it here instead of in your
// reply, or making a draft yourself. The desk lists it as "ready to send",
// so write no row for it anywhere else. Run from any folder, as
// `node ~/dotfiles/desk-surface/cli.mjs message …`; no server need run.
//
//   message put      --file F.json      prints its id
//   message topics                      the topics in the owner's list, one a
//                                       line, to use one it has
//   message read     --id X [--version N] [--out F]
//                                       its version, how it stands and its
//                                       text now, the owner's edits included;
//                                       with --version, that earlier text;
//                                       --out writes the text alone to F
//   message write    --id X --version N --by NAME --file F
//                                       a new text, from version N; NAME is
//                                       your session's
//   message sent     --id X --version N --by NAME [--link URL]
//                                       you sent that version, on the owner's
//                                       word: it leaves the list, and its
//                                       text is deleted
//   message placed   --id X --version N [--link URL]
//                                       you made that version a draft
//   message withdraw --id X             take it back
//   message list                        the waiting ones
//
// To change one: read it, edit what --out wrote, write it back with the
// version you read. To send one: read it, send that text, and give `sent` the
// version you read. Exit 3 is a refusal, saying why: it has changed since
// (read it again), the owner is editing it, or it is being placed, placed or
// gone. The number can go down too: the owner can go back to an earlier
// version, which then stands. Placing is the owner's own key in the window; no
// command does it.
//
// F.json for Slack:
//   { "via": "slack", "title": "Tell the crew about Monday", "topic": "Cranes",
//     "by": "harbour", "me": "Kari Vik",
//     "channel": { "id": "C0123", "name": "pontoon" },
//     "thread": "1714560000.000100",
//     "people": { "U0123": "Nora Lind" },
//     "above": [{ "name": "Nora Lind", "time": "2026-05-01T14:12", "text": "…" }],
//     "link": "https://…", "left_out": "It leaves out the price.",
//     "text": "Hi <@U0123>, …" }
// title and topic name its row (use one `message topics` prints), by is your
// session's name, me the owner's, as the preview shows it. A direct message
// has "person": { "id", "name" } instead of channel, the user id (U…) and
// name of the one who gets it, not the owner's. thread, only for a reply, is
// the time stamp of the message that began it. people names those mentioned,
// above holds the messages it answers, link opens the channel or thread, and
// left_out is one sentence on what the text leaves out, if that matters. The
// text is standard markdown, as Slack's draft tool takes it, not Slack's own
// marks: **x** is bold, *x* and _x_ are italic, ~x~ is struck out, and a link
// is [text](https://…). At most 5,000 characters.
//
// For Gmail, "via": "mail", and instead of channel, person and thread:
//     "to": [{ "name": "Nora Lind", "address": "nora@example.com" }],
//     "cc": [], "subject": "Re: Slings", "reply_to": "<message id>",
// with addresses from a whole mail (a search drops dots from them), above
// holding the mail it answers, and plain text. Leave out reply_to for a new
// mail. Write no signature: the desk adds the owner's. `read` gives a mail
// with its To, Cc and Subject as lines on top, then an empty line, and
// `write` takes it so. Written without any of those lines, it is all text,
// and keeps its recipients and subject.
//
// No name, address, subject or title may have a hidden control or direction
// character in it, nor a line break.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { store } from './messages-file.mjs';
import { reader } from './overview-file.mjs';
import { current, source, placingState } from './messages.mjs';
import { logger, logFile } from './log.mjs';

const help = () => {
  const lines = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n');
  return lines.slice(0, lines.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');
};

const standing = (m, editing, now) => (m.end ? m.end.state : editing ? 'the owner is editing it' : ({ placing: 'being placed', failed: 'could not be placed', unknown: 'may be placed, no answer' }[placingState(m, now)] ?? 'waiting'));

// Runs one; returns { code, out, err }, `err` with the code 0 for what is
// left out.
export function run(what, opt, { dir, env = process.env, now = Date.now } = {}) {
  const ok = (out) => ({ code: 0, out });
  const no = (code, err) => ({ code, err });
  if (!what || what === 'help' || opt.help) return ok(help());
  const s = store(dir, { log: logger(logFile(dir), 'session'), now });
  const text = (k) => (typeof opt[k] === 'string' && opt[k].trim() ? opt[k] : null);
  const need = (...keys) => {
    const missing = keys.find((k) => !text(k));
    if (missing) throw new Error(`message ${what} needs --${missing} (cli.mjs message --help)`);
  };
  const version = () => {
    const n = Number(opt.version);
    if (!Number.isInteger(n) || n < 1) throw new Error('--version is the number `message read` printed');
    return n;
  };
  const done = (r, out) => (r.refused || r.error ? no(r.error ? 1 : 3, r.refused ?? r.error) : ok(out ?? ''));
  const link = text('link');
  if (link && !/^https?:\/\//.test(link)) throw new Error('--link is not a web address');
  switch (what) {
    case 'put': {
      need('file');
      let raw;
      try {
        raw = JSON.parse(fs.readFileSync(opt.file, 'utf8'));
      } catch (e) {
        return no(1, e.code ? `the file can't be read: ${e.code}` : `the file is not JSON: ${e.message}`);
      }
      // A session with no config dir set runs on the default one.
      const r = s.put(raw, { session: env.CLAUDE_CODE_SESSION_ID || null, seat: env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.claude') });
      return done(r, r.message?.id);
    }
    case 'read': {
      need('id');
      const m = s.get(opt.id);
      if (!m) return no(1, 'there is no such message');
      const stands = current(m);
      const v = opt.version == null ? stands : m.versions.find((x) => x.n === version());
      if (!v && opt.version != null) return no(1, stands ? `there is no version ${opt.version}: it has 1 to ${m.versions.at(-1).n}` : 'its text is deleted');
      const by = v ? (v.own ? 'the owner' : v.by) : m.by;
      const head = v === stands ? `version ${v?.n ?? '-'}, by ${by}, ${standing(m, s.editing(m), now())}` : `version ${v.n}, by ${by}; version ${stands.n} is the one that stands`;
      if (!v) return ok(head);
      if (!text('out')) return ok(`${head}\n\n${source(m, v)}`.trimEnd());
      fs.writeFileSync(opt.out, source(m, v), { mode: 0o600 });
      return ok(head);
    }
    case 'topics': {
      const { data, error } = reader(dir)();
      const names = [...(data?.rows ?? []), ...s.all().filter((m) => !m.end)].map((r) => r.topic).filter(Boolean);
      return { code: 0, out: [...new Set(names)].join('\n'), err: error && `the topics file can't be read: ${error}` };
    }
    case 'write':
      need('id', 'file', 'by');
      return done(s.rewrite(opt.id, { by: opt.by, base: version(), source: fs.readFileSync(opt.file, 'utf8') }));
    case 'sent':
      need('id', 'by');
      return done(s.end(opt.id, 'sent', { by: opt.by, base: version(), link, session: true }));
    case 'placed':
      need('id');
      return done(s.end(opt.id, 'placed', { base: version(), link, session: true }));
    case 'withdraw':
      need('id');
      return done(s.end(opt.id, 'withdrawn', { session: true }));
    case 'list': {
      const lines = s
        .all()
        .filter((m) => !m.end)
        .map((m) => [m.id, m.via, `version ${current(m).n}`, standing(m, s.editing(m), now()), m.by, m.title].join('\t'));
      const n = s.damaged();
      return { code: 0, out: lines.join('\n'), err: n ? `${n} file${n === 1 ? '' : 's'} in ${s.root} can't be read as a message, and ${n === 1 ? 'is' : 'are'} left out` : null };
    }
    default:
      return no(2, `there is no "message ${what}" (cli.mjs message --help)`);
  }
}
