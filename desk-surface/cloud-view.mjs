#!/usr/bin/env node
// The terminal of a cloud session: what was asked and what Claude said, oldest
// first, from the file the server keeps of it (lib/cloud-read.mjs), with a
// line at the bottom for what can be told of the session and where to write to
// it. It reads that file and nothing else, and what is typed into it goes
// nowhere.
//
//   node cloud-view.mjs --file <view file> --id <session id>
//
// The text is another session's, so all of it is stripped of what a terminal
// acts on on its way out (lib/topics.mjs, seen).
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { linkOf, stateWords } from './lib/cloud.mjs';
import { bare, seen } from './lib/topics.mjs';

const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
const OFF = '\x1b[0m';
const HIDE = '\x1b[?25l';

// Columns a character takes, near enough to wrap by.
const WIDE = /[\p{Extended_Pictographic}ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠]/u;
const widthOf = (s) => [...s].reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0);

// `line` as lines of at most `width` columns, broken at spaces where it can
// be; its indentation is kept on the first.
function wrap(line, width) {
  const out = [];
  let rest = [...line];
  while (widthOf(rest.join('')) > width) {
    let n = 0;
    let used = 0;
    while (n < rest.length && used + widthOf(rest[n]) <= width) used += widthOf(rest[n++]);
    const space = rest[n] === ' ' ? n : rest.lastIndexOf(' ', n - 1);
    const at = space > 0 && rest.slice(0, space).some((c) => c !== ' ') ? space : Math.max(1, n);
    out.push(rest.slice(0, at).join('').trimEnd());
    rest = rest.slice(rest[at] === ' ' ? at + 1 : at);
  }
  out.push(rest.join(''));
  return out;
}

// By columns, not at a space: a path or a command may have none for long.
function cut(line, width) {
  if (widthOf(line) <= width) return line;
  let out = '';
  for (const c of line) {
    if (widthOf(out + c) >= width) break;
    out += c;
  }
  return `${out.trimEnd()}…`;
}

// Times in the clock the window reads (lib/clock.mjs), with the day where it
// is not today's.
export function timeWords(clock, now) {
  return (t) => {
    const time = new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: clock ?? 'h23' });
    const day = new Date(t).toDateString() === new Date(now).toDateString() ? '' : `${new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} `;
    return `${day}${time}`;
  };
}

const ROWS = { 'message to Claude': 'asked', Claude: 'Claude' };
// One event's lines, none for a tool's output or a turn's end.
function eventLines(e, width, at) {
  const body = e.text.split('\n').map((l) => seen(l));
  const who = ROWS[e.who];
  if (who) {
    const end = e.cut ? [`${DIM}(cut here; the rest is on claude.ai)${OFF}`] : [];
    return [`${who === 'Claude' ? BOLD : ''}${who}${OFF}${DIM} · ${at(e.at)}${OFF}`, ...body.flatMap((l) => wrap(l, width)), ...end, ''];
  }
  if (e.who === 'tool output' || e.who === 'turn ended') return [];
  const first = body.find((l) => l.trim())?.trim() ?? '';
  const tool = /^Claude calls (.+)$/.exec(e.who)?.[1];
  const what = tool ? `${tool}: ${first}` : e.cut ? `cut, a message or a tool's output: ${first}` : `${e.who}: ${first}`;
  return [`${DIM}${cut(`· ${what}`, width)}${OFF}`];
}

// What the history reads as at `width` columns. `record` as the file has it.
export function view(record, id, width, now, from = -1) {
  const at = timeWords(record?.clock, now);
  const older = from < 0 && record?.older ? [...wrap('Earlier messages are on claude.ai.', width).map((l) => `${DIM}${l}${OFF}`), ''] : [];
  return [...older, ...(record?.events ?? []).filter((e) => e.n > from).flatMap((e) => eventLines(e, width, at))];
}

// The lines at the bottom. Not wrapped, so the link stays whole.
export function footer(record, id, now) {
  const words = stateWords(record, now, timeWords(record?.clock, now));
  const failed = record?.failedAt != null ? ` · the last read failed: ${bare(record.why)}` : '';
  return [
    `${words[0].toUpperCase()}${words.slice(1)}${failed}`,
    `${DIM}Read only here: write to it on claude.ai: ${OFF}${linkOf(id)}`,
  ];
}

const rowsOf = (line, cols) => Math.max(1, Math.ceil(widthOf(line.replace(/\x1b\[[0-9;]*m/g, '')) / cols));

function main() {
  const opt = {};
  for (let i = 2; i < process.argv.length; i += 2) opt[process.argv[i].slice(2)] = process.argv[i + 1];
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(opt.file, 'utf8'));
    } catch {
      return undefined;
    }
  };
  const stamp = () => {
    const st = fs.statSync(opt.file, { throwIfNoEntry: false });
    return st ? `${st.ino}:${st.mtimeMs}:${st.size}` : '';
  };
  // What is on screen: the width and day it was drawn for, the history's
  // generation, its newest event, and the footer with the rows it takes.
  let shown = null;
  let record;
  let stamped = null;
  function draw() {
    const cols = process.stdout.columns || 80;
    const now = Date.now();
    const foot = footer(record, opt.id, now);
    const footRows = foot.reduce((n, l) => n + rowsOf(l, cols), 0);
    const gen = record?.gen ?? 0;
    const last = record?.events?.at(-1)?.n ?? -1;
    const day = new Date(now).toDateString();
    // Added to where only the end changed, so that what was scrolled to and
    // selected stays. Another width wraps it all anew, and another day puts
    // dates on the times.
    const same = shown && shown.cols === cols && shown.day === day && shown.gen === gen && shown.older === !!record?.older;
    if (same && last === shown.last && foot.join() === shown.foot) return;
    const append = same && shown.footRows < (process.stdout.rows || 24);
    const body = view(record, opt.id, cols, now, append ? shown.last : -1);
    // All of it anew goes on a reset terminal (which shows the cursor again):
    // erasing the screen and scrollback instead leaves xterm.js at the start
    // of one whose width just changed.
    const clear = append ? `${shown.footRows > 1 ? `\x1b[${shown.footRows - 1}A` : ''}\r\x1b[0J` : `\x1bc${HIDE}`;
    process.stdout.write(clear + [...body, ...foot].join('\r\n'));
    shown = { cols, day, gen, last, older: !!record?.older, foot: foot.join(), footRows };
  }
  function look() {
    const s = stamp();
    if (s !== stamped) {
      stamped = s;
      record = read() ?? record;
    }
    draw();
  }
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  // Read, so that what is typed is not echoed, and left there.
  process.stdin.on('data', () => {});
  process.stdin.on('end', () => process.exit(0));
  let resized = null;
  process.stdout.on('resize', () => {
    clearTimeout(resized);
    resized = setTimeout(draw, 80);
  });
  look();
  setInterval(look, 1000);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
