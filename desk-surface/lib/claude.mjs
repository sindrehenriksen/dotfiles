// Everything that knows what Claude Code's screen looks like, and which keys
// answer it, lives in this file: reading the prompt box, the vim mode and the
// dialogs, and the keystroke plans for answering them. When Claude Code
// changes its screen, this is the file that changes. So do its hooks, below.
//
// A screen is { lines, bright, cursor: {x, y}, title? } as the server reads
// it: `lines` the text of each row, `bright` the same with dim cells blanked.
// Read with CLAUDE_CODE_NO_FLICKER=1 (the alternate screen), at the width the
// session was started with.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as drafts from './draft.mjs';
import { SHIFT_ENTER } from './input.mjs';

const BORDER = /^─{10,}(?: .+ ─)?$/;
const PURE_BORDER = /^─{10,}$/;
// The border of a box holding more rows than it shows (about fifteen). The
// session's title, if it has one, follows on the same row.
const CUT_BORDER = /^─+ [↑↓] \d+ more (?:─+| .+ ─|─+ .+ ─)$/;
// The session's title is written into the border over the prompt box and
// under a dialog. A long one leaves under ten ─ before it, or one space
// alone (titled).
const TITLED = /^(?:─{1,9} | )[^ ❯─].* ─$/;
// Characters two cells wide, as far as a title holds them.
const WIDE = /[\p{Extended_Pictographic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF00-\uFF60]/gu;
const OPTION = /^ {0,2}(❯)? *(\d+)\. (.+)$/;
// The owner's status line puts the vim mode letter first, in brackets.
const VIM = /^ {0,4}\[([INV])\](?: |$)/;
const VIM_NAMES = { I: 'INSERT', N: 'NORMAL', V: 'VISUAL' };
// Title glyphs: a spinner while a turn runs, ✳ when idle or waiting.
const TITLE_SPINNER = /^[◐◓◑◒⠁-⣿]/;
const TITLE_IDLE = /^✳/;
// The spinner row above the box while a turn runs, e.g. "✢ Propagating…" or
// "· Propagating… (0s · thinking)". Not shown while text streams, so the
// title glyph is the main signal.
const SPINNER_ROW = /^[·✢✳✶✻✽*] \S+…(?: \(.*\))?$/;
// The effort level, right-aligned on the row above the box: "◐ medium · /effort".
const EFFORT_ROW = /^[○◐◓◑◒●] \S+ · \/effort$/;

function lastNonEmpty(lines) {
  for (let y = lines.length - 1; y >= 0; y--) if (lines[y].trim()) return y;
  return -1;
}

// A border that is mostly title. Such a row looks like text, so it counts
// only when it takes the box's whole width.
function titled(row, width) {
  return TITLED.test(row) && !CUT_BORDER.test(row) && [...row].length + (row.match(WIDE)?.length ?? 0) >= width - 2;
}

// The box pads the "❯" with a no-break space once it holds text.
const PROMPT = /^❯(?:[ \u00a0]|$)/;

// The prompt box: a border, one or more rows starting with "❯ " then "  ",
// and a plain border; below it only the status rows. The cursor must be
// inside it. Returns null when the screen does not have exactly that shape.
function readBox(screen) {
  const { lines, bright, cursor } = screen;
  let bottom = -1;
  for (let y = lines.length - 1; y >= 0; y--) {
    if (BORDER.test(lines[y])) {
      bottom = y;
      break;
    }
  }
  if (bottom < 2 || !PURE_BORDER.test(lines[bottom])) return null;
  let top = -1;
  for (let y = bottom - 1; y >= 0; y--) {
    if (BORDER.test(lines[y]) || titled(lines[y], lines[bottom].length)) {
      top = y;
      break;
    }
  }
  if (top < 0 || bottom - top < 2) return null;
  if (!PROMPT.test(lines[top + 1])) return null;
  for (let y = top + 2; y < bottom; y++) if (!/^[  ]{2}|^$/.test(lines[y])) return null;
  const inside = cursor.y > top && cursor.y < bottom;
  const rows = [];
  for (let y = top + 1; y < bottom; y++) rows.push((bright?.[y] ?? lines[y]).slice(2).trimEnd());
  const text = joinRows(rows, (screen.cols ?? lines[bottom].length) - 2).replace(/\s+$/, '');
  return { top, bottom, text, inside, status: lines.slice(bottom + 1) };
}

// The box wraps long lines at a space, dropping it, or mid-word when a word
// fills the row. A row break counts as the box's own when the next row's
// first word would not have fitted after it, and as a typed newline
// otherwise. A newline typed exactly where the box would wrap reads as a
// space; nothing on screen tells the two apart.
function joinRows(rows, width) {
  let text = rows[0] ?? '';
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const word = rows[i].split(' ')[0];
    const sep = !rows[i] || !prev ? '\n' : prev.length >= width ? '' : prev.length + 1 + word.length > width ? ' ' : '\n';
    text += sep + rows[i];
  }
  return text;
}

function readVim(statusRows) {
  for (const row of statusRows) {
    const m = VIM.exec(row);
    if (m) return VIM_NAMES[m[1]];
  }
  return null;
}

// A dialog sits at the bottom: its last row is a border, the row above it a
// key hint, and above that a numbered list with exactly one row marked ❯,
// which is where the cursor is. Reading upwards from the hint keeps text
// printed higher up (by a tool, or quoted in the dialog's own preview) out of
// the reading: only the list directly above the hint counts.
function readDialog(screen, submit = false) {
  const { lines, cursor } = screen;
  const last = lastNonEmpty(lines);
  if (last < 3 || !(BORDER.test(lines[last]) || titled(lines[last], screen.cols ?? Infinity))) return null;
  let y = last - 1;
  while (y >= 0 && !lines[y].trim()) y--;
  const hint = lines[y]?.trim() ?? '';
  if (!/\besc to cancel\b/i.test(hint)) return null;
  const { options, selectedRow, ...asks } = readAsked(lines, y, submit) ?? {};
  if (!options) return null;
  const selected = options.filter((o) => o.selected);
  return {
    top: asks.top,
    hint,
    hintRow: y,
    question: asks.question,
    questionRow: asks.questionRow,
    header: asks.header,
    options: options.map(({ n, label }) => ({ n, label })),
    selected: selected.length === 1 ? selected[0].n : null,
    cursorOnSelected: selected.length === 1 && cursor.y === selectedRow,
    numbersInOrder: options.every((o, i) => o.n === i + 1),
  };
}

// The numbered list above row `y`, the question over it and what the dialog
// says before that. `submit`: the list may end in a row that sends several
// answers, which no card answers.
function readAsked(lines, y, submit = false) {
  y--;
  while (y >= 0 && !lines[y].trim()) y--;
  if (submit && /^ +Submit$/.test(lines[y] ?? '')) y--;
  const options = [];
  let selectedRow = -1;
  for (; y >= 0; y--) {
    const line = lines[y];
    const m = OPTION.exec(line);
    if (m) {
      options.unshift({ n: Number(m[2]), label: m[3].trim(), row: y, selected: !!m[1] });
      if (m[1]) selectedRow = y;
      continue;
    }
    // Inside a list: an option's description (indented further) or the
    // border a choice dialog draws above its last option.
    if (options.length && (/^ {4,}\S/.test(line) || PURE_BORDER.test(line))) continue;
    if (!options.length && PURE_BORDER.test(line)) continue;
    break;
  }
  if (!options.length) return null;
  while (y >= 0 && !lines[y].trim()) y--;
  const question = (lines[y] ?? '').trim();
  // The region the dialog owns: up to the full-width border above it.
  let regionTop = y;
  while (regionTop > 0 && !PURE_BORDER.test(lines[regionTop])) regionTop--;
  const header = lines.slice(regionTop + 1, y).map((l) => l.trim()).filter(Boolean);
  return { top: regionTop, question, questionRow: y, header, options, selectedRow };
}

// With text in the prompt box, what a session asks waits above the box until
// that is sent or cleared: the box is what takes keys, so this is no dialog
// to answer, and only told apart for the card.
const BEHIND = /^Send or clear your message to answer\b/;
function readBehind(lines, boxTop) {
  let y = boxTop - 1;
  while (y >= 0 && !lines[y].trim()) y--;
  return y >= 0 && BEHIND.test(lines[y].trim()) ? readAsked(lines, y) : null;
}

// What a screen asks, whole, as a card says it: { now, detail }, or null.
// The question and a command wrap at the screen's width, and since 2.1.355
// wrapped text has a bar down its left side.
export function asks(screen) {
  const { lines } = screen;
  const box = readBox(screen);
  const d = readDialog(screen, true) ?? (box && readBehind(lines, box.top));
  if (!d) return null;
  const width = screen.cols ?? Math.max(...lines.map((l) => l.length));
  const rows = lines.slice(d.top + 1, d.questionRow + 1).map((l) => ({ text: l.replace(/^ {1,2}(?:│ ?)?/, '').trimEnd(), full: l.trimEnd().length >= width - 1 }));
  const title = d.header[0] ?? '';
  const from = rows.findIndex((r) => r.text.trim() === title) + 1;
  if (/^(?:Ask |[☐☒✔])/.test(title)) return { now: `asks: ${prose(rows.slice(from))}`, detail: [] };
  const last = rows.findLastIndex((r, i) => i < rows.length - 1 && (!r.text.trim() || DASHES.test(r.text)));
  const parts = [[]];
  for (const r of rows.slice(from, Math.max(from, last))) DASHES.test(r.text) ? parts.push([]) : r.text.trim() && !/^Tip:/.test(r.text) && parts.at(-1).push(r);
  const [about, ...body] = parts;
  const detail = [prose(about), ...body.flatMap((p) => (/^Bash\b/.test(title) ? command(p) : p.map((r) => r.text.trim())))].filter(Boolean);
  return { now: `${title}: ${prose(rows.slice(Math.max(from, last + 1)))}`, detail };
}
const DASHES = /^╌+$/;

// Wrapped rows as one line. Text wraps at a space, dropped, and only a word
// longer than a row is broken; a command keeps the space, at the start of the
// next row, and breaks a word where the row is full.
function prose(rows) {
  let out = '';
  rows.forEach((r, i) => {
    const text = r.text.trim();
    const prev = rows[i - 1];
    if (text) out += (!out || (prev.full && !/\s/.test(prev.text.trim())) ? '' : ' ') + text;
  });
  return out;
}
function command(rows) {
  const out = [];
  rows.forEach((r, i) => {
    if (i && (rows[i - 1].full || r.text.startsWith(' '))) out[out.length - 1] += r.text;
    else out.push(r.text);
  });
  return out;
}

// The hints are matched in both cases: "Esc to cancel · Tab to amend", and
// lower case since 2.1.355. A question is headed "☐ Colour", or since then
// "Ask · Colour" with its own hint. Several questions in one ("Ask  Colour
// Size  Submit", ←/→ to switch) and one with several answers (space to
// toggle) are neither: a digit does not settle those, so no card answers them.
const ASK_HINT = /^↑\/↓ to navigate · enter to select · esc to cancel$/i;
function dialogKind(d) {
  if (!d.numbersInOrder || d.selected == null || !d.cursorOnSelected) return null;
  const permission = /^Do you want to /.test(d.question) && /\btab to amend\b/i.test(d.hint);
  const choice =
    (/^Enter to select/.test(d.hint) && d.header.some((h) => /^[☐☒✔]/.test(h))) || (ASK_HINT.test(d.hint) && /^Ask · \S/.test(d.header[0] ?? ''));
  if (permission === choice) return null;
  return permission ? 'permission' : 'choice';
}

// The reading of a screen. `state` is one of idle, working, permission,
// choice, other; anything not confidently one of the first four is other,
// with the reason.
export function classify(screen) {
  const title = screen.title ?? null;
  const dialog = readDialog(screen);
  if (dialog) {
    const kind = dialogKind(dialog);
    if (kind) return { state: kind, dialog, title };
    return { state: 'other', reason: 'dialog not recognised', dialog, title };
  }
  const box = readBox(screen);
  if (box) {
    const vim = readVim(box.status);
    if (!box.inside) return { state: 'other', reason: 'cursor outside the prompt box', box, vim, title };
    const above = screen.lines.slice(Math.max(0, box.top - 3), box.top).map((l) => l.trim());
    const spinning = (title && TITLE_SPINNER.test(title)) || above.some((l) => SPINNER_ROW.test(l));
    const state = spinning ? 'working' : 'idle';
    return { state, box: { top: box.top, text: box.text, empty: box.text === '' }, ...(readBehind(screen.lines, box.top) ? { asksBehind: true } : {}), vim, title, titleIdle: !!title && TITLE_IDLE.test(title) };
  }
  // Part of the draft is out of sight, so its text is not read at all.
  // `turn` is what the session is doing all the same.
  const cut = screen.lines.findLastIndex((l) => CUT_BORDER.test(l));
  if (cut >= 0) {
    const spinning = (title && TITLE_SPINNER.test(title)) || screen.lines.slice(Math.max(0, cut - 3), cut).some((l) => SPINNER_ROW.test(l.trim()));
    return { state: 'other', reason: 'a draft taller than its box', cut: true, turn: spinning ? 'working' : 'idle', title };
  }
  const trust = readTrust(screen);
  if (trust) return { state: 'other', reason: 'folder trust dialog', trust, title };
  // The reading assumes the alternate screen, which Claude Code draws only
  // with CLAUDE_CODE_NO_FLICKER=1 (the owner's `claude` wrapper sets it). A
  // screen rebuilt from a trimmed ring is off it too, until it is redrawn.
  if (screen.buffer === 'normal') return { state: 'other', reason: 'no prompt box and no dialog, and not on the alternate screen: CLAUDE_CODE_NO_FLICKER=1 is off, or the screen is not redrawn yet', title };
  return { state: 'other', reason: 'no prompt box and no dialog', title };
}

// The vim mode is read off the owner's status line, which puts [I] or [N]
// first; without it nothing is typed.
const vimRefusal = (vim) => (vim == null ? 'no vim mode on the status line: answers need the [I]/[N] mode letter the owner\'s status line shows' : `vim mode not readable as INSERT or NORMAL (${vim})`);

// A card's reading of a screen, for a session not on the stage:
//   name     the session name on the prompt box or dialog border
//   now      what it is doing: "nothing running", the spinner row, or what
//            a dialog asks
//   last     the first paragraph of the last message on screen (tool calls
//            are not messages); the server prefers the transcript's
//   tail     the last rows of the conversation above the box or dialog
//   detail   a permission prompt's lines between its title and question
//   unsent   text sitting in the prompt box
// The start-up warnings are left out of all of them.
export function card(screen, tailRows = 8) {
  const c = classify(screen);
  const { lines } = screen;
  const top = c.box?.top ?? c.dialog?.top ?? lines.length;
  const above = withoutStartupWarnings(lines.slice(0, top));

  let now;
  let detail = [];
  if (c.state === 'idle') now = 'nothing running';
  else if (c.state === 'working') {
    const spin = above.slice(-3).map((l) => l.trim()).findLast((l) => SPINNER_ROW.test(l));
    now = spin ? spin.slice(2) : 'working';
  } else if (c.state === 'permission' || c.state === 'choice') ({ now, detail } = asks(screen));
  else now = c.reason;

  return {
    name: sessionName(lines, screen.cols),
    state: c.state,
    needsYou: c.state === 'permission' || c.state === 'choice',
    now,
    last: lastMessage(above),
    tail: above.map((l) => l.trim()).filter((l) => l && !PURE_BORDER.test(l) && !EFFORT_ROW.test(l)).slice(-tailRows),
    detail,
    unsent: c.box?.text ?? '',
  };
}

// At start Claude Code lists every permission rule it finds too broad, one
// "⚠ Allow rule … use an exact value" row each, wrapped at the screen width.
// A seat with many such rules fills the screen with them. A wrapped row
// continues until a blank row or the next marked one.
const STARTUP_WARNING = /^⚠ (?:Allow|Deny|Ask) rule /;
const MARK = /^[⚠❯⏺✻✳·✢✶✽*] /;

export function withoutStartupWarnings(rows) {
  const kept = [];
  let inWarning = false;
  for (const row of rows) {
    if (STARTUP_WARNING.test(row)) inWarning = true;
    else if (!row.trim() || MARK.test(row)) inWarning = false;
    if (!inWarning) kept.push(row);
  }
  return kept;
}

const NAMED_BORDER = /^─{10,} (.+) ─$/;
const MESSAGE = /^⏺ (.+)$/;
const TOOL_CALL = /^[\w:.-]+\(/;

function sessionName(lines, cols = Infinity) {
  const last = lastNonEmpty(lines);
  for (let y = lines.length - 1; y >= 0; y--) {
    const m = NAMED_BORDER.exec(lines[y]);
    if (m) return m[1];
    // A long title's row, over the prompt box or under a dialog.
    if (titled(lines[y], cols) && (y === last || PROMPT.test(lines[y + 1] ?? ''))) return lines[y].replace(/^─* ?/, '').replace(/ ─$/, '');
  }
  return null;
}

function lastMessage(rows) {
  for (let y = rows.length - 1; y >= 0; y--) {
    const m = MESSAGE.exec(rows[y]);
    // A tool call shows as Name(args), or as a description with its result
    // row (⎿) right under it.
    if (!m || TOOL_CALL.test(m[1]) || /^ {2}⎿/.test(rows[y + 1] ?? '')) continue;
    const parts = [m[1].trim()];
    for (let i = y + 1; i < rows.length && /^ {2}\S/.test(rows[i]); i++) parts.push(rows[i].trim());
    return parts.join(' ');
  }
  return null;
}

// The folder trust dialog a fresh directory opens with. Only the scratch
// launcher answers it, for the directory it just made. Its first row is
// "Trust this folder?", or "Accessing workspace:" in older versions.
const TRUST_TITLE = /^(?:Trust this folder\?|Accessing workspace:)$/;
function readTrust(screen) {
  const { lines, cursor } = screen;
  const at = lines.findIndex((l) => TRUST_TITLE.test(l.trim()));
  if (at < 0) return null;
  const path = lines.slice(at + 1).find((l) => l.trim())?.trim();
  const no = lines.findIndex((l) => /^ ?(❯)? +No, exit$/.test(l));
  const yes = lines.findIndex((l) => /^ ?(❯)? +Yes, I trust this folder$/.test(l));
  if (no < 0 || yes !== no + 1) return null;
  const selected = lines[yes].includes('❯') ? 'yes' : lines[no].includes('❯') ? 'no' : null;
  const row = selected === 'yes' ? yes : no;
  return { path, selected, cursorOnSelected: cursor.y === row };
}

const ESC = '\x1b';
const pasted = (text) => `${ESC}[200~${text}${ESC}[201~`;

// Keystroke plans. Each step names what the screen must read right before
// its keys go out (`expect` returns true or a reason to refuse); the server
// re-reads the screen for every step and refuses on the first mismatch, so
// nothing is typed into a screen that has changed since it was read.
//
//   reply  { text }       one line into the prompt box, submitted
//   answer { choice }     allow (once) or deny a permission prompt
//   pick   { option }     a numbered option in a choice dialog
//   expected              for answer and pick: { question } the dialog
//                         must still show, so the answer goes to the
//                         prompt that was read and not a later one
export function plan(kind, params, screen) {
  const now = classify(screen);
  if (kind === 'reply') return planReply(params, now);
  if (kind === 'answer') return planAnswer(params, now);
  if (kind === 'pick') return planPick(params, now);
  if (kind === 'trust') return planTrust(params, now);
  if (kind === 'restore') return planRestore(params, now, screen.rows);
  if (kind === 'attach') return planAttach(params, now);
  return { ok: false, reason: `unknown kind: ${kind}` };
}

// Trusts the folder the trust dialog names, which must be `path` exactly.
function planTrust({ path }, now) {
  const t = now.trust;
  if (!t || !path || (t.path !== path && t.path !== `/private${path}`)) return { ok: false, reason: 'not the trust dialog for that folder' };
  const on = (want) => (c) => (c.trust?.path === t.path && c.trust.selected === want && c.trust.cursorOnSelected ? true : `trust dialog not on ${want}`);
  const steps = [];
  if (t.selected !== 'yes') steps.push({ name: 'down', expect: on('no'), keys: '\x1b[B' });
  steps.push({ name: 'confirm', expect: on('yes'), keys: '\r' });
  return { ok: true, steps };
}

function planReply({ text }, now) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'empty reply' };
  if (/[\r\n\x00-\x08\x0b-\x1f\x7f]/.test(text)) return { ok: false, reason: 'reply must be one line of plain text' };
  if (now.state !== 'idle' && now.state !== 'working') return { ok: false, reason: `not at the prompt box (${now.state}${now.reason ? ': ' + now.reason : ''})` };
  // A paste lands as text in INSERT and NORMAL alike, and Enter submits from
  // both, so no mode switch is sent. VISUAL would replace a selection, and an
  // unknown mode means the screen is not the one this was built against.
  if (now.vim !== 'INSERT' && now.vim !== 'NORMAL') return { ok: false, reason: vimRefusal(now.vim) };
  const steps = [];
  const atBox = (c) => (c.state === 'idle' || c.state === 'working' ? true : `left the prompt box (${c.state})`);
  if (!now.box.empty) {
    const unsent = now.box.text;
    steps.push({
      name: 'stash',
      expect: (c) => (atBox(c) === true && c.box.text === unsent ? true : 'prompt box changed before stash'),
      keys: '\x13',
    });
  }
  steps.push({
    name: 'paste',
    expect: (c) => (atBox(c) !== true ? atBox(c) : c.box.empty ? true : `prompt box not empty (${c.box.text.length} characters)`),
    keys: pasted(text),
  });
  // The box wraps long text over several rows, at a space or mid-word, so
  // the comparison ignores whitespace; a reply is one line by the check
  // above, and any extra or missing visible character still refuses.
  const flat = (t) => t.replace(/\s+/g, '');
  steps.push({
    name: 'submit',
    expect: (c) => (atBox(c) !== true ? atBox(c) : flat(c.box.text) === flat(text) ? true : `prompt box holds ${c.box.text.length} characters that are not the reply`),
    keys: '\r',
  });
  return { ok: true, steps };
}

function sameDialog(question, kind) {
  return (c) => {
    if (c.state !== kind) return `not a ${kind} dialog (${c.state}${c.reason ? ': ' + c.reason : ''})`;
    if (question != null && c.dialog.question !== question) return `dialog asks ${JSON.stringify(c.dialog.question)}, not the one read`;
    return true;
  };
}

export function permissionKey(dialog, choice) {
  const allow = dialog.options.find((o) => o.label === 'Yes');
  const deny = dialog.options.find((o) => /^No(?:,|$)/.test(o.label));
  const o = choice === 'allow' ? allow : choice === 'deny' ? deny : null;
  return o ? String(o.n) : null;
}

function planAnswer({ choice, question }, now) {
  if (now.state !== 'permission') return { ok: false, reason: `not a permission prompt (${now.state}${now.reason ? ': ' + now.reason : ''})` };
  if (question != null && now.dialog.question !== question) return { ok: false, reason: 'a different prompt than the one read' };
  const key = permissionKey(now.dialog, choice);
  if (!key) return { ok: false, reason: `no option for ${choice}` };
  const q = now.dialog.question;
  return {
    ok: true,
    steps: [
      {
        name: choice,
        expect: (c) => {
          const same = sameDialog(q, 'permission')(c);
          if (same !== true) return same;
          return permissionKey(c.dialog, choice) === key ? true : 'options changed';
        },
        keys: key,
      },
    ],
  };
}

// Puts a saved draft back into the empty prompt box of a resumed session,
// unsubmitted: its text, and each image by pasting the path of its file
// (`images`, { N: file }), piece by piece in order (lib/draft.mjs). Before
// each piece the box must hold what went in so far, and nothing else;
// attaching an image takes a moment, so that is waited for. One that does
// not attach leaves its path as text, which the next look refuses.
const ATTACH_MS = 8000;
function planRestore({ text, images = {} }, now, rows) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'no text to put back' };
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text.replace(/\r?\n/g, ''))) return { ok: false, reason: 'text holds control characters' };
  if (now.state !== 'idle') return { ok: false, reason: `not idle at the prompt box (${now.state}${now.reason ? ': ' + now.reason : ''})` };
  if (now.vim !== 'INSERT' && now.vim !== 'NORMAL') return { ok: false, reason: vimRefusal(now.vim) };
  const steps = [];
  // A paste lands in either mode, but in NORMAL the next one would land
  // before the last character.
  const pieces = drafts.pieces(text, images, rows);
  if (now.vim === 'NORMAL' && pieces.length > 1) steps.push({ name: 'insert', expect: (c) => (c.state === 'idle' && c.box.empty ? true : 'prompt box not empty'), keys: 'i' });
  let sofar = '';
  let image = false;
  const holds = (want) => (c) => {
    if (c.state !== 'idle') return `left the prompt box (${c.state}${c.reason ? ': ' + c.reason : ''})`;
    if (drafts.shape(c.box.text) === want) return true;
    return want ? `prompt box holds ${c.box.text.length} characters that are not the saved text` : `prompt box not empty (${c.box.text.length} characters)`;
  };
  for (const p of pieces) {
    steps.push({ name: p.image ? 'image' : 'paste', expect: holds(drafts.shape(sofar)), withinMs: image ? ATTACH_MS : 0, keys: p.newline ? SHIFT_ENTER : pasted((p.file ?? p.text).replace(/\n/g, '\r')) });
    sofar += p.image ? `[Image #${p.image}]` : (p.text ?? '\n');
    image = !!p.image;
  }
  steps.push({ name: 'check', expect: holds(drafts.shape(sofar)), withinMs: image ? ATTACH_MS : 0 });
  return { ok: true, steps };
}

// The first half of putting a whole draft back (server.mjs, refill): its
// folded pastes and its images into the empty box, in order (`items`,
// lib/draft.mjs, attachments), each checked to have become a placeholder.
// The text then goes round them through the editor.
function planAttach({ items }, now) {
  if (now.state !== 'idle') return { ok: false, reason: `not idle at the prompt box (${now.state}${now.reason ? ': ' + now.reason : ''})` };
  if (now.vim !== 'INSERT' && now.vim !== 'NORMAL') return { ok: false, reason: vimRefusal(now.vim) };
  const holds = (n) => (c) => {
    if (c.state !== 'idle') return `left the prompt box (${c.state}${c.reason ? ': ' + c.reason : ''})`;
    const got = drafts.placeholders(c.box.text)?.map((p) => p.kind).join() ?? null;
    return got === items.slice(0, n).map((p) => (p.file ? 'image' : 'fold')).join() ? true : `prompt box does not hold the ${n} attachments so far`;
  };
  const steps = [];
  if (now.vim === 'NORMAL') steps.push({ name: 'insert', expect: holds(0), keys: 'i' });
  items.forEach((p, i) => steps.push({ name: p.file ? 'image' : 'fold', expect: holds(i), withinMs: ATTACH_MS, keys: pasted((p.file ?? p.fold).replace(/\n/g, '\r')) }));
  steps.push({ name: 'check', expect: holds(items.length), withinMs: ATTACH_MS });
  return { ok: true, steps };
}

// Text put after what the prompt box holds, unsent, with the cursor behind it
// (server.mjs, comment): { keys } or { reason }. `o` and Delete leave the
// draft as it was and the box in INSERT, from INSERT and NORMAL alike, so the
// mode letter, which lags, has no say; each End then goes to a row's end and on
// to the next, as no one key goes to the draft's.
const END = '\x1b[F';
const ENDS_CUT = 500;
export function commentKeys(text, screen) {
  const now = classify(screen);
  if (now.dialog || now.asksBehind) return { reason: 'it asks something first' };
  if (now.state === 'other' && !now.cut) return { reason: `it is not at its prompt (${now.reason})` };
  if (readVim(screen.lines.slice(-8)) === 'VISUAL') return { reason: 'its prompt has text selected' };
  const draft = now.cut || !now.box.empty;
  const between = !draft ? '' : drafts.pasteNewlines(screen.rows) ? '\r' : ' ';
  return { keys: `o\x7f${END.repeat(now.cut ? ENDS_CUT : screen.rows)}${pasted(between + text)}` };
}
// Whether the box, or what shows of a tall one, ends with that text.
export function hasComment(text, screen) {
  const flat = (t) => t.replace(/\s+/g, '');
  const now = classify(screen);
  return now.box ? flat(now.box.text).endsWith(flat(text)) : !!now.cut && flat(screen.lines.join('')).includes(flat(text));
}
// What came of one once written: { ok }, `unseen` where the box does not show
// it, or { refused } where something else has the box's place, and may have
// taken it.
export function commentCame(text, screen) {
  if (hasComment(text, screen)) return { ok: true };
  const { reason } = commentKeys(text, screen);
  return reason ? { refused: reason } : { ok: true, unseen: true };
}

// Session identity. Sessions are started with `--session-id <uuid>`, so
// the transcript's place is known before the first message, and resumed
// with `--resume <uuid>`. A session that never sent a message has no
// transcript, and `--resume` then exits with "No conversation found", so it
// starts again under the same id instead.
export function sessionIdOf(args) {
  for (const flag of ['--session-id', '--resume']) {
    const i = args.indexOf(flag);
    if (i >= 0 && args[i + 1]) return args[i + 1];
  }
  return null;
}

// A resume leaves out the -n/--name the session was opened with: the
// `claude` shell function passes the name its transcript holds now
// (claude/claude-resume-name), so one /rename has changed since comes back
// as it is, here and on Remote Control.
export function resumeArgs(args, hasTranscript) {
  const id = sessionIdOf(args);
  const valued = ['--session-id', '--resume', ...(hasTranscript ? ['-n', '--name'] : [])];
  const rest = args.filter((a, i) => !valued.includes(a) && !valued.includes(args[i - 1]) && !(hasTranscript && a.startsWith('--name=')));
  return [...rest, hasTranscript ? '--resume' : '--session-id', id];
}

// `args` on session `id` instead of the one they name.
export function withSessionId(args, id) {
  return args.map((a, i) => (['--session-id', '--resume'].includes(args[i - 1]) ? id : a));
}

// Which processes are on a session's transcript now. Claude Code keeps
// <config dir>/sessions/<pid>.json for each running process, with the
// session id it is on (a /resume or /clear inside it moves it) and its
// start time (processStart). A process started as plain
// `claude`, with -c or from the picker carries no id on its command line,
// so this file is what answers. A file left by a process that is gone, or
// whose pid now belongs to another process (after a restart), is stale.
// Returns the live pids on `sessionId`.
export function runningOn(seat, sessionId, startOf = processStart) {
  let files = [];
  try {
    files = fs.readdirSync(`${seat}/sessions`).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return [];
  }
  const pids = [];
  for (const f of files) {
    let rec;
    try {
      rec = JSON.parse(fs.readFileSync(`${seat}/sessions/${f}`, 'utf8'));
    } catch {
      continue;
    }
    if (rec.sessionId !== sessionId || !Number.isInteger(rec.pid)) continue;
    const started = startOf(rec.pid);
    if (!started) continue;
    if (rec.procStart && !started.includes(rec.procStart.replace(/\s+/g, ' ').trim())) continue;
    pids.push(rec.pid);
  }
  return pids;
}

// The process table as [{ pid, ppid, comm }].
export function processTable() {
  return execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter(Boolean)
    .map(([, pid, ppid, comm]) => ({ pid: Number(pid), ppid: Number(ppid), comm: comm.trim() }));
}

// The `claude` process at or under a pty's process (the login shell the
// desk starts it with, and any wrapper function's subshell between),
// nearest first; null when there is none.
export function claudeUnder(rootPid, table) {
  const kids = new Map();
  for (const p of table) (kids.get(p.ppid) ?? kids.set(p.ppid, []).get(p.ppid)).push(p);
  const queue = [...table.filter((p) => p.pid === rootPid), ...(kids.get(rootPid) ?? [])];
  while (queue.length) {
    const p = queue.shift();
    if (/(^|\/)claude$/.test(p.comm)) return p.pid;
    queue.push(...(kids.get(p.pid) ?? []));
  }
  return null;
}

// The session a claude process is on now, from its pid file: /clear and
// /resume move it off the one it was started with.
export function sessionOfPid(seat, pid) {
  try {
    return JSON.parse(fs.readFileSync(`${seat}/sessions/${pid}.json`, 'utf8')).sessionId ?? null;
  } catch {
    return null;
  }
}

// Field 22 of /proc/<pid>/stat, the process's start in clock ticks since
// boot. The command name in field 2 may hold spaces and parentheses, so the
// fields are counted from after its last ")".
function startTicks(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return [stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]];
  } catch {
    return [];
  }
}

// A live process's start time in each form a pid file may give it: as `ps -o
// lstart` prints it in UTC and in local time, spaces collapsed, and on Linux,
// where Claude Code writes that instead, in ticks since boot
// (claude/desk-lib/liveness.sh). Null when it is gone.
export function processStart(pid) {
  const at = (env) => {
    try {
      return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env }).replace(/\s+/g, ' ').trim();
    } catch {
      return '';
    }
  };
  const utc = at({ ...process.env, TZ: 'UTC' });
  return utc ? [utc, at(process.env), ...startTicks(pid)] : null;
}

// `realCwd` with symlinks resolved, as the session sees its own directory.
export function transcriptFile(configDir, realCwd, sessionId) {
  return `${configDir}/projects/${realCwd.replace(/[^a-zA-Z0-9]/g, '-')}/${sessionId}.jsonl`;
}

// The last message the assistant wrote, from the tail of a transcript
// (JSONL; the first line may be cut). One message can be several records
// sharing its message id, one per content block; tool calls and thinking
// are not text, and a subagent's records (sidechain) are not the session's.
export function lastFromTranscript(text) {
  const records = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {}
  }
  const texts = (r) => (Array.isArray(r.message?.content) ? r.message.content.filter((c) => c.type === 'text' && c.text?.trim()).map((c) => c.text.trim()) : []);
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (r.type !== 'assistant' || r.isSidechain || !texts(r).length) continue;
    const mid = r.message.id;
    const parts = [];
    for (let j = i; j >= 0 && records[j].type === 'assistant' && (mid == null ? j === i : records[j].message?.id === mid); j--) parts.unshift(...texts(records[j]));
    return parts.join('\n\n');
  }
  return null;
}

// The session's name, from a transcript (JSONL; the first line may be
// cut): the last `custom-title` record, which `-n` and /rename write. Null
// when it has none.
export function titleFromTranscript(text) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"custom-title"')) continue;
    try {
      const r = JSON.parse(lines[i]);
      if (r.type === 'custom-title' && typeof r.customTitle === 'string' && r.customTitle.trim()) return r.customTitle.trim();
    } catch {}
  }
  return null;
}

// The name a screen shows, against the one recorded: a name cut short to
// fit a narrow screen ("desk-surf…") is not a new name.
export function nameFromScreen(screenName, recorded) {
  if (!screenName) return null;
  const cut = /…$/.exec(screenName);
  if (cut && recorded && recorded.startsWith(screenName.slice(0, -1))) return null;
  return screenName;
}

// Hooks. Each hosted session reports its own state: it runs with
// `--plugin-dir` on a plugin whose hooks run hook.mjs, which appends one
// line per event to <state dir>/hooks/<desk id>.ndjson. The server passes
// the flag to what it starts; for `claude` typed in a terminal, the owner's
// `claude` wrapper adds it on seeing $DESK_SURFACE_PLUGIN, which the server
// sets for every terminal's shell. A plugin, not `--settings`: a second
// `--settings` replaces the first whole, and the owner's wrapper already
// passes one. Plugin hooks run beside the seat's.
export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'SessionEnd'];

// permission_prompt says nothing new: it comes about six seconds after
// PermissionRequest, for a question's dialog too, which it would mislabel.
const NOTIFICATION_STATE = { elicitation_dialog: 'choice', elicitation_url_dialog: 'choice', idle_prompt: 'idle' };

// What one hook line says the session is doing, or null for nothing. A
// subagent's tools mean the main turn is working; a subagent's end is not
// the main turn's.
export function hookState({ ev, type, tool, agent }) {
  switch (ev) {
    case 'SessionStart':
      return 'idle';
    case 'UserPromptSubmit':
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return 'working';
    case 'PreToolUse':
      return tool === 'AskUserQuestion' && !agent ? 'choice' : 'working';
    case 'PermissionRequest':
      // AskUserQuestion asks for permission too: its dialog is the question.
      return tool === 'AskUserQuestion' && !agent ? 'choice' : 'permission';
    case 'Notification':
      return NOTIFICATION_STATE[type] ?? null;
    case 'Stop':
    case 'StopFailure':
      return agent ? null : 'idle';
    case 'SessionEnd':
      return 'exited';
    default:
      return null;
  }
}

// The hook line's version (hook.mjs writes it as `v`). The line only ever
// gains fields, and readers ignore fields and events they do not know, so
// a hook, which runs fresh from disk, and a server one version older or
// newer read each other. A change that alters what an existing field means
// is a new field instead.
export const HOOK_VERSION = 1;

// The last line of a hook file that says something, as { state, t, ev, tool }.
export function lastHook(text) {
  const rows = text.split('\n');
  for (let i = rows.length - 1; i >= 0; i--) {
    let rec;
    try {
      rec = JSON.parse(rows[i]);
    } catch {
      continue;
    }
    const state = hookState(rec);
    if (state) return { state, t: rec.t, ev: rec.ev, ...(rec.tool ? { tool: rec.tool } : {}) };
  }
  return null;
}

// The session the last hook lines are about, as { sid, ended, seat, cwd,
// transcript, shell, restartDir, handsDraft }: the last line naming a session,
// with what its SessionStart gave (null when not among these lines). What
// tells the server which session runs in a terminal, whoever typed `claude`
// there, which shell resumes it after a restart (lib/restart.mjs), and
// whether its editor is draft-editor.sh.
export function sessionOfHooks(text) {
  const rows = text.split('\n');
  let last = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    let rec;
    try {
      rec = JSON.parse(rows[i]);
    } catch {
      continue;
    }
    if (!rec.sid) continue;
    last ??= { sid: rec.sid, ended: rec.ev === 'SessionEnd', seat: null, cwd: null, transcript: null, shell: null, restartDir: null, handsDraft: null };
    if (rec.sid === last.sid && rec.ev === 'SessionStart') return { ...last, seat: rec.seat ?? null, cwd: rec.cwd ?? null, transcript: rec.transcript ?? null, shell: rec.shell ?? null, restartDir: rec.restartDir ?? null, handsDraft: !!rec.handsDraft };
  }
  return last;
}

// How long the screen must hold a prompt box, after a hook said otherwise,
// before it wins. No hook fires when a prompt is denied, dismissed or
// answered before its tool finishes, nor when Esc interrupts a turn.
export const SCREEN_HOLD_MS = 1000;

// A card's state: the last hook's, unless the screen has shown the prompt
// box steadily since after that hook (the cases above). With no hook yet,
// the screen's. `screen` is { state, since }: the screen's reading and when
// it began. The holder, not a hook, says when a session has exited.
export function cardState(hook, screen, now) {
  if (!hook || hook.state === 'exited') return { state: screen.state, from: 'screen' };
  const box = screen.state === 'idle' || screen.state === 'working';
  if (box && screen.state !== hook.state && screen.since > hook.t && now - screen.since >= SCREEN_HOLD_MS) return { state: screen.state, from: 'screen' };
  return { state: hook.state, from: 'hook' };
}

// Writes the plugin into <root>/plugin and returns its path. `command` is
// argv for the hook script, quoted here for the shell Claude Code runs it in.
export function hooksPlugin(root, command) {
  const dir = `${root}/plugin`;
  fs.mkdirSync(`${dir}/.claude-plugin`, { recursive: true });
  fs.mkdirSync(`${dir}/hooks`, { recursive: true });
  const quoted = command.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
  const entry = [{ hooks: [{ type: 'command', command: quoted, timeout: 5 }] }];
  fs.writeFileSync(`${dir}/.claude-plugin/plugin.json`, JSON.stringify({ name: 'desk-surface', version: '0.0.0', description: "Reports each hosted session's state to the desk surface" }, null, 1) + '\n');
  fs.writeFileSync(`${dir}/hooks/hooks.json`, JSON.stringify({ hooks: Object.fromEntries(HOOK_EVENTS.map((e) => [e, entry])) }, null, 1) + '\n');
  return dir;
}

export function firstParagraph(text) {
  if (!text) return null;
  return text.split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim();
}

// A message as plain text, for a card: a line per paragraph, list item and
// table row, without blank lines or markdown's marks. What is in code, inline
// or fenced, stays as written. Cut at a word past `max` characters, about what
// a large screen shows of one message with the column to itself. No more than
// four times that is read, so that a huge message costs the server little.
const MESSAGE_MAX = 12000;
const RULE = /^(?:([-*_])(?:\s*\1){2,}|\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?)$/;
export function plainText(text, max = MESSAGE_MAX) {
  const out = [];
  let fence = null;
  const read = (text ?? '').slice(0, max * 4);
  for (const raw of read.split('\n')) {
    const line = raw.trim();
    const mark = /^(?:`{3,}|~{3,})/.exec(line)?.[0];
    if (fence ? line.startsWith(fence) && line === mark : mark) fence = fence ? null : mark;
    else if (fence) out.push(line);
    else if (!RULE.test(line)) out.push(plainLine(line));
  }
  const plain = out.filter(Boolean).join('\n');
  if (plain.length <= max) return plain && read.length < text.length ? `${plain}…` : plain || null;
  return `${plain.slice(0, max + 1).replace(/\s+\S*$/, '').slice(0, max)}…`;
}
function plainLine(line) {
  const code = [];
  const text = line
    .replace(/(`+)(.+?)\1/g, (_m, _t, c) => `\0${code.push(c.trim()) - 1}\0`)
    .replace(/^(?:>\s?)+/, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+]\s+/, '• ')
    .replace(/!?\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\*\*(?=\S)((?:(?!\*\*).)+)(?<=\S)\*\*/g, '$1')
    .replace(/(?<![\w*])\*(?=\S)([^*]+)(?<=\S)\*(?![\w*])/g, '$1')
    .replace(/(?<!\w)_(?=\S)([^_]+)(?<=\S)_(?!\w)/g, '$1');
  const cells = text.startsWith('|') ? text.replace(/^\||\|$/g, '').split('|').map((c) => c.trim() || '–').join(' · ') : text;
  return cells.replace(/\0(\d+)\0/g, (_m, i) => code[i]);
}

// "Type something." ("Type something else" since 2.1.355) and "Chat about
// this" open a text field or leave the dialog; they are not answers a card
// gives.
const NOT_ANSWERS = /^(Type something(?:\.| else)?|Chat about this)$/;

function planPick({ option, question }, now) {
  if (now.state !== 'choice') return { ok: false, reason: `not a choice dialog (${now.state}${now.reason ? ': ' + now.reason : ''})` };
  if (question != null && now.dialog.question !== question) return { ok: false, reason: 'a different question than the one read' };
  const o = now.dialog.options.find((x) => x.n === option);
  if (!o || NOT_ANSWERS.test(o.label) || option > 9) return { ok: false, reason: `no option ${option} to pick` };
  const q = now.dialog.question;
  // A digit picks and submits a single-question dialog at once; an Enter
  // after it would land in the prompt box.
  return {
    ok: true,
    steps: [
      {
        name: `pick ${option}`,
        expect: (c) => {
          const same = sameDialog(q, 'choice')(c);
          if (same !== true) return same;
          const now = c.dialog.options.find((x) => x.n === option);
          return now && now.label === o.label ? true : 'options changed';
        },
        keys: String(option),
      },
    ],
    label: o.label,
  };
}
