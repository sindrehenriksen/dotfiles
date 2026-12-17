// The page: one xterm.js terminal per hosted terminal, fed by the server's
// view of its pty, the staged one shown; and a card per terminal, in its
// numbered place. It
// decides nothing: the desk (places, stage, open cards, the card typed into)
// comes from the main process, and keys the window binds never reach this
// page. Typing goes to the page terminal it is for, the staged one or the
// one whose card was clicked, which encodes it for what runs there.
'use strict';

const $ = (id) => document.getElementById(id);
const terms = new Map();
let d = { slots: [], stage: null, moving: false, open: [] };
// Place N's number for position i in d.slots (lib/desk.mjs, placeAt).
const placeAt = (i) => (i === 9 ? 0 : i + 1);
const idAt = (place) => d.slots[place === 0 ? 9 : place - 1] ?? null;
let cards = new Map();
// The stage's size, and each terminal's own where the main process gave it
// one (a card's, lib/stage.mjs, ptySize): what the page's terminal for it
// takes, as its pty does.
let grid = null;
let sizes = {};
const sizeOf = (id) => sizes[id] ?? grid;
const seenNow = new Map();
const FRESH_MS = 2400;

// The look comes from the Ghostty config (lib/ghostty.mjs), sent by the main
// process as the page loads; until then, nothing is drawn with it.
let look = null;
const fontCss = () => [...(look?.fontFamily ?? ['Fira Code']).map((f) => `"${f.replace(/"/g, '')}"`), 'Menlo', 'monospace'].join(', ');
const termOptions = () => ({
  linkHandler,
  fontFamily: fontCss(),
  fontSize: look?.fontSize ?? 13,
  theme: look?.theme,
  cursorStyle: look?.cursorStyle ?? 'block',
  cursorBlink: !!look?.cursorBlink,
});

// Links, as in Ghostty: Cmd + click opens one (the main process opens it in
// the default browser, http, https and mailto only), without xterm.js's own
// confirm. A plain click opens one too in Claude Code with the mouse on (its
// fullscreen mode): in Ghostty, Claude Code takes that click itself and opens
// the link, but only in a terminal it knows ($TERM_PROGRAM), which a desk
// terminal is not, so the page does it. Elsewhere a plain click stays the
// terminal's. OSC 8 links come through linkHandler, URLs in plain text
// through the web-links add-on. The pointer shows over a link while Cmd is
// held, and always where a plain click opens it (style.css, .cmd, .claude).
const plainOpens = (e) => {
  const el = e.target?.closest?.('.term');
  for (const [id, t] of terms) if (t.el === el) return cards.get(id)?.kind === 'claude' && t.term.modes.mouseTrackingMode !== 'none';
  return false;
};
const openLink = (e, uri, kind) => (e.metaKey || (!e.ctrlKey && !e.altKey && !e.shiftKey && plainOpens(e))) && window.desk.openLink(uri, kind);
const linkHandler = { allowNonHttpProtocols: true, activate: (e, uri) => openLink(e, uri, 'osc8') };
const setCmd = (on) => document.body.classList.toggle('cmd', on);
for (const type of ['keydown', 'keyup', 'mousemove']) addEventListener(type, (e) => setCmd(e.metaKey), true);
addEventListener('blur', () => setCmd(false));

// The ligatures add-on, an ES module, loaded once when the config keeps
// ligatures on. It joins the cells a ligature spans (a character joiner,
// which xterm.js counts as proposed API), so a ligature stays whole beside
// the cursor or a colour change; the font features decide which glyph is
// drawn, and apply with or without it.
let ligatures = null;
function withLigatures(term) {
  if (look?.fontFeatureSettings) term.element.style.fontFeatureSettings = look.fontFeatureSettings;
  if (!look?.ligatures) return;
  ligatures ??= import('../node_modules/@xterm/addon-ligatures/lib/addon-ligatures.mjs');
  ligatures
    .then(({ LigaturesAddon }) => term.loadAddon(new LigaturesAddon(look.fontFeatureSettings ? { fontFeatureSettings: look.fontFeatureSettings } : {})))
    .catch((e) => $('status').textContent = `ligatures: ${e.message}`);
}

// What this page must agree on with the server to draw a terminal right
// (lib/compat.mjs), told to the window, which passes it on and says so when
// the server's differs.
import('../lib/compat.mjs')
  .then((m) => window.desk.hello({ compat: m.COMPAT }))
  .catch((e) => ($('status').textContent = `compat: ${e.message}`));

// Where xterm.js, left to itself, does not do what Ghostty does: Shift +
// Return in Claude Code, and how far the wheel scrolls (lib/input.mjs).
// Until it has loaded, xterm.js's own handling stands.
let input = null;
import('../lib/input.mjs')
  .then((m) => (input = m))
  .catch((e) => ($('status').textContent = `input: ${e.message}`));

window.desk.on('look', (l) => {
  look = l;
  const root = document.documentElement.style;
  root.setProperty('--term', l.theme.background);
  root.setProperty('--term-fg', l.theme.foreground);
  root.setProperty('--sel-bg', l.theme.selectionBackground ?? '#504945');
  shades = null;
  root.setProperty('--font', fontCss());
  // Ghostty draws glyphs without the font smoothing that thickens them,
  // unless font-thicken asks for it; Chromium thickens unless told not to.
  root.setProperty('--smoothing', l.fontThicken ? 'auto' : 'antialiased');
  for (const [k, v] of Object.entries(l.padding)) root.setProperty(`--pad-${k}`, `${v}px`);
  for (const { term } of terms.values()) Object.assign(term.options, termOptions());
  cardCell = null;
  measure();
  measureCardsSoon();
});

function termFor(id) {
  let t = terms.get(id);
  if (t) return t;
  const el = document.createElement('div');
  el.className = 'term';
  $('stage').appendChild(el);
  const term = new Terminal({ ...termOptions(), scrollback: 5000, macOptionIsMeta: false, allowProposedApi: true });
  term.open(el);
  // Character widths as Claude Code counts them (README, Decisions), before
  // anything is written: xterm.js's own Unicode 6 widths put a VS16 emoji,
  // a skin tone or a ZWJ family in fewer cells than Claude Code moves past.
  if (window.UnicodeGraphemesAddon) term.loadAddon(new UnicodeGraphemesAddon.UnicodeGraphemesAddon());
  withLigatures(term);
  if (window.WebLinksAddon) term.loadAddon(new WebLinksAddon.WebLinksAddon((e, uri) => openLink(e, uri, 'text')));
  // What the wheel sends a card's terminal goes its own way (cardWheel).
  term.onData((data) => (wheeling === id ? window.desk.wheelInput(id, data) : window.desk.input(id, data)));
  term.attachCustomKeyEventHandler((e) => {
    const data = input?.keyData(e, cards.get(id)?.kind);
    if (data == null) return true;
    if (e.type === 'keydown') window.desk.input(id, data);
    return false;
  });
  // Taken before xterm.js's own wheel handling, which never sees it.
  el.addEventListener('wheel', (e) => wheel(id, term, e), { capture: true, passive: false });
  term.onWriteParsed(() => {
    // What a program writes after a resize is its redraw at the new size;
    // the frame after it is the one to show.
    if (settling.has(id)) requestAnimationFrame(() => settled(id));
    if (live.has(id)) fillLiveSoon();
  });
  // Copy-on-select, as Ghostty's copy-on-select says.
  // Not a find's match, which is selected to be shown.
  term.onSelectionChange(() => look?.copyOnSelect && finding?.id !== id && term.hasSelection() && window.desk.copy(term.getSelection()));
  let search = null;
  if (window.SearchAddon) {
    search = new SearchAddon.SearchAddon();
    term.loadAddon(search);
    search.onDidChangeResults((r) => finding?.id === id && found(r));
  }
  t = { term, el, search };
  terms.set(id, t);
  if (id === d.stage || id === d.typing) show();
  measure();
  return t;
}

// The wheel and the trackpad scroll as far as they do in Ghostty, in each of
// its three ways (lib/input.mjs). A wheel report goes through xterm.js's own
// encoder, for the encoding the program asked for; that and the pointer's
// cell are internal API, as cellSize's cell is, and without them the event
// stays xterm.js's. Sideways and Shift scrolling stay xterm.js's too.
// A card drawn as its terminal's screen (a shell's, an editor's, a Claude
// Code session's typed into) scrolls the same way (`card`: its live view),
// the pointer's cell read off the view; what that sends its program goes by
// `wheeling`, which the main process takes for any terminal running, held
// to wheel reports and arrow keys (lib/input.mjs, isWheelData). Typing and
// the stage stay where they were.
const wheelLeft = new Map();
let wheeling = null;
const scrolledBack = new Set();
function wheel(id, term, e, card = null) {
  if (!input || e.shiftKey || !e.deltaY) return;
  const core = term._core;
  const mouse = term.modes.mouseTrackingMode !== 'none';
  if (mouse && !(core?.coreMouseService?.triggerMouseEvent && (card || core._mouseService?.getMouseReportCoords))) return;
  const cell = card ? cardCell?.height : cellSize(term).height;
  if (!(cell > 0)) return;
  e.preventDefault();
  e.stopPropagation();
  const rows = card ? Math.min(term.rows, cardFits.get(id)?.rows ?? term.rows) : term.rows;
  const r = input.wheelRows(wheelLeft.get(id) ?? 0, e, { cell, dpr: window.devicePixelRatio || 1, scroll: look?.scroll, rows });
  wheelLeft.set(id, r.pending);
  const a = input.wheelAction(r.rows, { mouse, alternate: term.buffer.active.type === 'alternate', appCursor: term.modes.applicationCursorKeysMode });
  gesture(e, r.rows, mouse ? 'reports' : a?.keys ? 'keys' : 'scrollback', cell, card ? 'card' : 'stage');
  if (!a) return;
  wheeling = card ? id : null;
  try {
    if (a.scroll) {
      term.scrollLines(a.scroll);
      scrolling(id);
      if (card) scrolledBack.add(id);
    } else if (a.keys) term.input(a.keys, true);
    else {
      const at = card ? cardCellAt(id, term, card, e) : core._mouseService.getMouseReportCoords(e, core.screenElement);
      if (!at) return;
      for (let i = 0; i < a.reports; i++) core.coreMouseService.triggerMouseEvent({ col: at.col, row: at.row, x: at.x, y: at.y, button: 4, action: a.up ? 0 : 1, ctrl: e.ctrlKey, alt: e.altKey, shift: false });
    }
  } finally {
    wheeling = null;
  }
  if (card) fillLiveSoon();
}

// The terminal cell under the pointer in a card's live view, as
// getMouseReportCoords gives it on the stage: 0-based, with its px.
function cardCellAt(id, term, el, e) {
  if (!cardCell) return null;
  const box = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const x = Math.max(0, e.clientX - box.left - parseFloat(cs.paddingLeft));
  const y = Math.max(0, e.clientY - box.top - parseFloat(cs.paddingTop));
  const col = Math.min(term.cols - 1, Math.floor(x / cardCell.width));
  const row = Math.min(term.rows - 1, Math.floor(y / cardCell.height) + (liveStart.get(id) ?? 0));
  return { col, row, x, y };
}

// The wheel over a card. A Claude Code session's summary card, not typed
// into, shows no screen to scroll: the wheel does nothing there (click it,
// or stage it, for its screen).
$('places').addEventListener(
  'wheel',
  (e) => {
    const live = e.target.closest?.('[data-live]');
    const t = live && terms.get(live.dataset.live);
    if (t) wheel(live.dataset.live, t.term, e, live);
  },
  { capture: true, passive: false },
);

// The scrollbar shows while the wheel scrolls the scrollback, and fades a
// second after (style.css, .scrolling).
const scrollTimers = new Map();
function scrolling(id) {
  const t = terms.get(id);
  if (!t) return;
  t.el.classList.add('scrolling');
  clearTimeout(scrollTimers.get(id));
  scrollTimers.set(id, setTimeout(() => t.el.classList.remove('scrolling'), 1000));
}

// One log line per scroll gesture (events less than half a second apart):
// what the device sent and the rows it made, so a scroll that feels wrong
// can be checked against the numbers.
let scrolled = null;
function gesture(e, rows, as, cell, on) {
  const g = (scrolled ??= { events: 0, ticks: 0, deltaY: 0, rows: 0, maxDeltaY: 0, wheelDeltaY: e.wheelDeltaY, deltaMode: e.deltaMode, as, cell, on, dpr: window.devicePixelRatio || 1 });
  g.events++;
  if (input.isTick(e)) g.ticks++;
  g.deltaY += e.deltaY;
  g.rows += rows;
  g.maxDeltaY = Math.max(g.maxDeltaY, Math.abs(e.deltaY));
  clearTimeout(g.timer);
  g.timer = setTimeout(() => {
    const { timer, ...fields } = g;
    scrolled = null;
    window.desk.note('wheel', { ...fields, deltaY: Math.round(fields.deltaY * 10) / 10 });
  }, 500);
}

// The size the stage offers, and the cell size xterm.js drew with. The cell
// size is not public API; a measured glyph stands in when it is missing.
function cellSize(term) {
  const c = term._core?._renderService?.dimensions?.css?.cell;
  if (c && c.width && c.height) return { width: c.width, height: c.height };
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;font:${look?.fontSize ?? 13}px ${fontCss()};white-space:pre`;
  probe.textContent = 'W'.repeat(100);
  document.body.appendChild(probe);
  const r = probe.getBoundingClientRect();
  probe.remove();
  return { width: r.width / 100, height: Math.ceil(r.height) };
}

function measure() {
  const t = terms.get(d.stage) ?? terms.values().next().value;
  if (!t) return;
  const box = t.el.getBoundingClientRect();
  if (!box.width || !box.height) return;
  window.desk.size({ width: box.width, height: box.height }, cellSize(t.term));
}
new ResizeObserver(measure).observe($('stage'));

// The stage, the cards and the tile area share the window by
// lib/layout.mjs, against the screen the window is on, which the window says
// (the page's own window.screen until it does). Until it has loaded, the
// style sheet's shares stand.
let screenWidth = null;
let shares = null;
import('../lib/layout.mjs')
  .then((m) => ((shares = m.layout), layout()))
  .catch((e) => ($('status').textContent = `layout: ${e.message}`));
function layout() {
  if (!shares) return;
  const main = document.querySelector('main');
  const l = shares({ width: window.innerWidth, height: window.innerHeight, screen: screenWidth ?? window.screen.availWidth, split: d.split ?? 0 });
  main.style.setProperty('--stage-w', `${l.stage}px`);
  main.style.setProperty('--cards-w', 'minmax(0, 1fr)');
  main.style.setProperty('--tiles-h', `${l.tiles}px`);
  main.classList.toggle('no-cards', !l.cards);
  main.classList.toggle('no-tiles', !l.tiles);
}
window.addEventListener('resize', layout);

// The tile area (lib/tiles.mjs, from the server's reads): the dashboard's
// health with its newest alerts, its usage per hour, and the seats' line.
// A link opens on a plain click.
const tileTime = (t) => {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return (today ? '' : `${d.getDate()}.${d.getMonth() + 1} `) + hhmm(t);
};
const dashLink = (url) => (url ? ` <a class="out" data-href="${esc(url)}">open dashboard ↗</a>` : '');
function healthTile(h) {
  const alerts = h.newest
    .map((a) => {
      // What is done about it first, the title last, where a narrow tile cuts.
      // Unmarked says there is no reaction, so no "unclaimed" beside it.
      const bits = [esc(a.status), a.claimedBy ? esc(a.claimedBy) : a.status === 'unmarked' ? null : 'unclaimed'].filter(Boolean).join(' · ');
      const hurt = a.endUsersAffected ? ' <b class="hurt">end users affected</b>' : '';
      const title = a.url ? `<a data-href="${esc(a.url)}">${esc(a.title)}</a>` : esc(a.title);
      // A bot's judgement of what it does, in its words and marked as its.
      const impact = a.impact ? `<div class="alert impact dim">bot's read: ${esc(a.impact)}</div>` : '';
      return `<div class="alert ${a.status.replace(' ', '-')}"><span class="dim">${a.at ? tileTime(a.at) : ''} ${bits}</span>${hurt} ${title}</div>${impact}`;
    })
    .join('');
  const status = h.status ? `<span class="health ${h.status}">${h.status}</span>` : '';
  const count = `${h.open} ${esc(h.openLabel ?? 'open')}${h.open && h.oldest ? ` · oldest ${esc(h.oldest)}` : ''}`;
  const advisories = h.advisories ? `<span class="dim">${h.advisories} ${h.advisories === 1 ? 'advisory' : 'advisories'} to read</span>` : '';
  return `<div class="tile"><div class="h"><b>${esc(h.title)}</b>${status}<span>${count}</span>${advisories}<span class="st">${dashLink(h.url)}</span></div>${h.summary ? `<div class="dim one">${esc(h.summary)}</div>` : ''}${alerts || '<div class="dim">no alerts</div>'}</div>`;
}
function usageTile(u) {
  const max = Math.max(1, ...u.hours.map((x) => x.count));
  const last = u.hours.at(-1);
  const hour = (t) => new Date(t).toTimeString().slice(0, 2);
  const bars = u.hours.map((x) => `<i style="height:${Math.max(2, Math.round((x.count / max) * 100))}%" title="${hour(x.hour)}:00 ${x.count}"></i>`).join('');
  const lastLine = last ? `${hour(last.hour)}–${hour(last.hour + 3600000)}: <b>${last.count.toLocaleString()}</b>` : 'no full hour yet';
  return `<div class="tile"><div class="h"><b>${esc(u.title)} per hour</b><span class="dim">${lastLine}</span><span class="st">${dashLink(u.url)}</span></div><div class="bars">${bars}</div>${u.hours.length ? `<div class="axis dim"><span>${hour(u.hours[0].hour)}:00</span><span>${hour(last.hour)}:00</span></div>` : ''}</div>`;
}
window.desk.on('tiles', (t) => {
  const parts = [];
  if (!t.source) parts.push('<div class="tile quiet dim">no dashboard source set · dashboardSource in settings.json</div>');
  if (t.data?.health) parts.push(healthTile(t.data.health));
  if (t.data?.usage) parts.push(usageTile(t.data.usage));
  if (t.error) parts.push(`<div class="tile quiet"><span class="bad">dashboard: ${esc(t.error)}</span> <span class="dim">${esc(t.source)}</span></div>`);
  const seats = t.seats?.length ? `<div class="seats"><span class="dim">Claude</span> ${t.seats.map(esc).join('<span class="sep"> · </span>')}</div>` : '';
  $('tiles').innerHTML = `<div class="row">${parts.join('')}</div>${seats}`;
});
$('tiles').addEventListener('click', (e) => {
  const a = e.target.closest('[data-href]');
  if (a) window.desk.openLink(a.dataset.href, 'tile');
});
window.desk.on('screen', (s) => {
  screenWidth = s.width;
  layout();
});
layout();

// The staged terminal is shown. The one whose card is typed into is laid
// out unseen beneath it, since a terminal that is not laid out cannot take
// focus, and takes the typing.
// A terminal staged at another size (its card's) is laid out unseen as
// well, taking the typing, while the one staged before stays shown until
// the new one has drawn at the stage's size (holding, above), or
// STAGE_WAIT_MS has passed.
const STAGE_WAIT_MS = 600;
let onStage = null;
let stageWait = null;
function stageReady(id) {
  const t = terms.get(id)?.term;
  const c = cards.get(id);
  if (!t || !grid || !terms.has(onStage) || c?.state === 'exited' || c?.state === 'gone') return true;
  return t.cols === grid.cols && t.rows === grid.rows && !settling.has(id);
}
function show() {
  if (finding && finding.id !== (d.typing ?? d.stage)) closeFind(false);
  if (d.stage === onStage || stageReady(d.stage)) onStage = d.stage;
  else if (stageWait?.id !== d.stage) {
    clearTimeout(stageWait?.timer);
    const id = d.stage;
    stageWait = { id, timer: setTimeout(() => d.stage === id && ((onStage = id), show()), STAGE_WAIT_MS) };
  }
  for (const [id, t] of terms) {
    t.el.classList.toggle('on', id === onStage);
    t.el.classList.toggle('typing', id === d.typing || (id === d.stage && id !== onStage));
  }
  // Shown after being hidden: draw what was written meanwhile.
  const t = terms.get(onStage);
  if (t) t.term.refresh(0, t.term.rows - 1);
  focusTyping();
}

const focusTyping = () => (finding ? $('find-q').focus() : terms.get(d.typing ?? d.stage)?.term.focus());

// Cmd + F: find in the terminal typed into, the staged one or a card's.
// Enter finds the next match up the screen and the scrollback, Shift +
// Enter the one before; Esc closes and the typing goes back. A card's
// terminal is not seen, so the bar shows the match's line. A program on the
// alternate screen (Claude Code, an editor) has no scrollback there: only
// its screen is searched.
let finding = null;
const MATCH = { matchBackground: '#5a4a1f', matchOverviewRuler: '#e0b050', activeMatchBackground: '#e0b050', activeMatchColorOverviewRuler: '#e0b050' };
function openFind() {
  const id = d.typing ?? d.stage;
  if (!terms.get(id)?.search) return;
  if (finding && finding.id !== id) closeFind(false);
  finding = { id };
  const box = $('stage-wrap').getBoundingClientRect();
  $('find').style.right = `${window.innerWidth - box.right + 12}px`;
  $('find').style.top = `${box.top + 34}px`;
  $('find').hidden = false;
  $('find-q').select();
  $('find-q').focus();
  if ($('find-q').value) find(1, true);
  else found(null);
}
function find(dir, incremental = false) {
  const t = terms.get(finding?.id);
  if (!t) return;
  const q = $('find-q').value;
  if (!q) {
    t.search.clearDecorations();
    t.term.clearSelection();
    return found(null);
  }
  const opts = { decorations: MATCH, incremental };
  const hit = dir > 0 ? t.search.findNext(q, opts) : t.search.findPrevious(q, opts);
  const at = hit && finding.id !== d.stage ? t.term.getSelectionPosition() : null;
  $('find-line').textContent = at ? (t.term.buffer.active.getLine(at.start.y)?.translateToString(true).trim() ?? '') : '';
  $('find-line').hidden = !at;
  if (!hit) found({ resultIndex: -1, resultCount: 0 });
}
function found(r) {
  $('find-n').textContent = !r ? '' : !r.resultCount ? 'no match' : r.resultIndex < 0 ? `${r.resultCount}+ matches` : `${r.resultIndex + 1} of ${r.resultCount}`;
}
function closeFind(refocus = true) {
  const t = terms.get(finding?.id);
  finding = null;
  $('find').hidden = true;
  if (t) {
    t.search.clearDecorations();
    t.term.clearSelection();
  }
  if (refocus) focusTyping();
}
// Taken before the terminal's own key handling, in the capture phase.
document.addEventListener(
  'keydown',
  (e) => {
    if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f') return;
    e.preventDefault();
    e.stopPropagation();
    openFind();
  },
  true,
);
$('find-q').addEventListener('input', () => find(1, true));
$('find-q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') find(e.shiftKey ? -1 : 1);
  else if (e.key === 'Escape') closeFind();
  else return;
  e.preventDefault();
});

window.desk.on('pty', (m) => {
  if (m.ev === 'ring') {
    const { term } = termFor(m.id);
    term.reset();
    // Replayed at the sizes it was written at, each stretch at its own,
    // where the server knows them (lib/stage.mjs, ringSizes), else at the
    // pty's size now; then brought to the size it is shown at.
    const parts = m.sizes?.length ? m.sizes : [{ at: 0, cols: m.cols, rows: m.rows }];
    const next = (i) => {
      if (i >= parts.length) {
        const z = sizeOf(m.id);
        if (z) term.resize(z.cols, z.rows);
        if (m.id === d.stage && m.id !== onStage) show();
        return;
      }
      term.resize(parts[i].cols, parts[i].rows);
      term.write(m.data.slice(i ? parts[i].at : 0, parts[i + 1]?.at ?? m.data.length), () => next(i + 1));
    };
    next(0);
  } else if (m.ev === 'data') {
    terms.get(m.id)?.term.write(m.data);
  }
});

window.desk.on('sizes', (m) => {
  grid = m.grid;
  sizes = m.byId ?? {};
  for (const [id, { term }] of terms) {
    const z = sizeOf(id);
    if (!z || (term.cols === z.cols && term.rows === z.rows)) continue;
    term.resize(z.cols, z.rows);
    resizedHere(id);
  }
  fillLiveSoon();
  if (d.stage !== onStage) show();
});

window.desk.on('desk', (next) => {
  const moved = next.stage !== d.stage || next.typing !== d.typing;
  const split = (next.split ?? 0) !== (d.split ?? 0);
  d = next;
  if (split) layout();
  if (moved) show();
  draw();
});

window.desk.on('cards', (list) => {
  cards = new Map(list.map((c) => [c.id, c]));
  for (const [id, t] of terms) t.el.classList.toggle('claude', cards.get(id)?.kind === 'claude');
  // A closed terminal's page terminal goes with it.
  for (const [id, t] of terms) {
    if (cards.has(id)) continue;
    t.term.dispose();
    t.el.remove();
    terms.delete(id);
  }
  draw();
});

window.desk.on('status', (s) => {
  $('status').textContent = s;
  $('status').title = s;
});

let account = null;
let noticeHtml = null;
window.desk.on('account', (a) => {
  account = a?.gone ? null : a;
  $('account').hidden = !a;
  $('account').classList.toggle('gone', !!a?.gone);
  if (!a) return;
  const html = a.gone ? esc(a.gone) : `<span class="k">Restored ${esc(hhmm(a.at))}:</span> ${esc(a.line)} <span class="k">· click to hide</span>`;
  // Polled like the cards: an unchanged line is not drawn again.
  if (html !== noticeHtml) $('account').innerHTML = noticeHtml = html;
  $('account').title = a.gone ?? a.line;
});
$('account').addEventListener('click', () => {
  if (account) window.desk.click(null, 'account', account.at);
  focusTyping();
});

// The update line, in the footer so that showing it moves nothing: what new
// code would cost and its key, the update's progress, then what it did
// until clicked away.
let updateShown = null;
window.desk.on('update', (u) => {
  updateShown = u;
  $('update').hidden = !u;
  $('update').className = u ? u.kind : '';
  if (!u) return;
  $('update').innerHTML =
    u.kind === 'done' ? `<span class="k">Updated ${u.auto ? 'on its own ' : ''}${esc(hhmm(u.at))}:</span> ${esc(u.text)} <span class="k">· click to hide</span>` : u.kind === 'updating' ? `<span class="k">Updating:</span> ${esc(u.text)}` : esc(u.text);
  $('update').title = u.title || u.text;
});
$('update').addEventListener('click', () => {
  if (updateShown?.kind === 'done') window.desk.click(null, 'update', updateShown.at);
  focusTyping();
});

// One line, each kind of key named once: N stands for every place's number
// key. Entries are listed most needed first; where the line has no room for
// them all, the least needed go whole, never cut mid-word. The hide key
// leads and always stays. Shown in the order of the row, by `at`.
// The stage key and the pin by the chords the window gives (lib/keys.mjs),
// for the stage's head and a pin's tip.
let keyLabels = { stage: 'Caps + Shift + Return', pin: 'Caps + Return' };
window.desk.on('legend', ({ strip, move, arm, holder, newKey, closeKey, stageKey, pinKey, capsGo, capsSize }) => {
  keyLabels = { stage: stageKey, pin: pinKey };
  const kbd = (k) => `<span class="kc"><span class="sym">${esc(k)}</span></span>`;
  const N = kbd('N');
  const armed = Object.entries(arm || {}).map(([k, what]) => `Cmd + ${esc(k)}, ${esc(k)}: ${esc(what)}${what === 'update' && holder ? `, ${esc(holder)}: holder` : ''}`);
  const entries = [
    `Ctrl + ${kbd(strip.symbol)}: hide`,
    `Ctrl + ${N}: stage`,
    `click a card: type there`,
    `${esc(stageKey)}: to the stage, again: back`,
    `Ctrl + (Shift +) Tab: next / previous`,
    `${esc(move.label)}, ${N}: move`,
    `Cmd + ${esc(closeKey)} twice: close`,
    `Cmd + ${esc(newKey)}: new terminal`,
    `Opt + ${N}: collapse`,
    `${esc(pinKey)}: pin`,
    // From a window that sends it: the Caps chords come through its socket.
    ...(capsGo ? [`${esc(capsGo)}: type that way`] : []),
    ...(capsSize ? [`${esc(capsSize)}: resize`] : []),
    ...armed,
    `${N}: the key whose Shift gives a place's number`,
  ];
  const at = [0, 1, 4, 5, 6, 2, 8, 7, 3, 5.5, ...(capsGo ? [6.5] : []), ...(capsSize ? [6.6] : []), ...armed.map((_, i) => 10 + i), 10 + armed.length];
  $('strip').innerHTML = entries
    .map((html, need) => ({ html, need }))
    .sort((x, y) => at[x.need] - at[y.need])
    .map(({ html, need }, i) => `<span class="e" data-need="${need}">${i ? '<span class="sep">·</span>' : ''}${html}</span>`)
    .join('');
  $('strip-off').innerHTML = `Ctrl + ${kbd(strip.symbol)} shows the keys`;
  draw();
  fitStrip();
});
function fitStrip() {
  const el = $('strip');
  const all = [...el.querySelectorAll('.e')];
  for (const e of all) e.hidden = false;
  const byNeed = all.sort((a, b) => b.dataset.need - a.dataset.need);
  for (const e of byNeed) {
    if (el.scrollWidth <= el.clientWidth || e.dataset.need === '0') break;
    e.hidden = true;
  }
}
new ResizeObserver(fitStrip).observe($('strip'));

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const LABEL = { idle: 'done', working: 'working', permission: 'asking you', choice: 'asking you', other: 'other', exited: 'stopped', gone: 'gone, restorable', editing: 'editing', asking: 'asking you', starting: 'starting again', shell: 'shell' };

// What was dropped into a card's session while it was not typed into: said
// on its card until it is typed into or staged (lib/desk.mjs, unmark).
function droppedNote(id) {
  const x = d.drops?.[id];
  if (!x) return '';
  const what = [x.files && `${x.files} file${x.files > 1 ? 's' : ''}`, x.texts && 'text'].filter(Boolean).join(' and ');
  return `<div class="t dropped"><span class="k">dropped in:</span> ${esc(what)} · click to type there</div>`;
}

// What a waiting move needs, and what the last step did, in words. Said in
// the stage's head, which keeps its height, so nothing moves.
let saidTimer = null;
function moveLine() {
  // A move and a restart act on the terminal typed in (lib/desk.mjs, focusedId).
  const focused = d.typing ?? d.stage;
  if (d.moving) {
    const c = cards.get(focused);
    return `<span class="say asking">Move <b>${esc(c?.name || focused)}</b> to: press a place's number · Esc cancels</span>`;
  }
  if (d.armed === 'restart') {
    const c = cards.get(focused);
    return `<span class="say asking">Restart <b>${esc(c?.name || focused)}</b> (${esc(d.armedText || '')}): r restarts, text kept · Esc cancels</span>`;
  }
  // The main process words an update and the holder's confirmation whole.
  if (d.armed === 'update' || d.armed === 'holder' || d.armed === 'close') return `<span class="say asking">${esc(d.armedText || '')}</span>`;
  if (d.typing) {
    const c = cards.get(d.typing);
    return `<span class="say typing">Typing into <b>${esc(c?.name || d.typing)}</b><span data-drop="2"> · ${esc(keyLabels.stage)}: stage</span></span>`;
  }
  const left = d.said ? d.saidAt + 3000 - Date.now() : 0;
  if (left <= 0) return '';
  clearTimeout(saidTimer);
  saidTimer = setTimeout(draw, left + 50);
  return `<span class="say">${esc(d.said)}</span>`;
}

// A card's live view of its terminal's screen, from this page's own terminal
// for it. Its pty is drawn for the card (lib/stage.mjs, ptySize), so the
// view is the screen row for row, from the top, as the card's size fits it:
// an editor's lines wrapped where it wrapped them, a shell's last lines, a
// Claude Code session typed into with its prompt box at the bottom. Until
// the pty has taken the card's size, or for one that cannot (it ended), the
// rows shown are those around the cursor, cut at the card's edge. Filled in
// by fillLive, apart from the card's own drawing, so that a keystroke
// redraws only this. The ids of the cards that show one:
const live = new Set();
// The screen row each live view starts at, for the wheel's cell.
const liveStart = new Map();

function liveHtml(id, fits) {
  const term = terms.get(id)?.term;
  if (!term) return '<span class="dim">not running</span>';
  const b = term.buffer.active;
  const cy = b.cursorY;
  const links = d.typing === id && cards.get(id)?.kind === 'claude';
  const shown = Math.max(1, Math.min(term.rows, fits?.rows ?? term.rows));
  // Each row in the colours and attributes the stage draws it with
  // (lib/cells.mjs); until that has loaded, its text.
  const row = (y, cursor = null) => {
    const l = b.getLine(y);
    if (!l) return '<div> </div>';
    if (cells) return `<div>${cells.rowHtml(l, { theme: look?.theme, colours: colours(), cursor, links, cols: term.cols }) || ' '}</div>`;
    const t = l.translateToString(true);
    return `<div>${t ? esc(t) : ' '}</div>`;
  };
  // Scrolled back by the wheel over the card (a shell's scrollback): the
  // viewport's last rows, without the cursor, until it is at the bottom
  // again; typing brings it there.
  if (b.viewportY >= b.baseY) scrolledBack.delete(id);
  else if (scrolledBack.has(id)) {
    liveStart.set(id, term.rows - shown);
    const rows = [];
    for (let k = 0; k < shown; k++) rows.push(row(b.viewportY + term.rows - shown + k));
    return rows.join('');
  }
  // As low on the screen as still shows the cursor: the whole screen when
  // it fits the card.
  let last = term.rows - 1;
  while (last > cy && !b.getLine(b.baseY + last)?.translateToString(true).trim()) last--;
  const start = Math.max(0, Math.min(cy, last - shown + 1));
  liveStart.set(id, start);
  const out = [];
  for (let y = start; y < start + shown; y++) out.push(row(b.baseY + y, y === cy && d.typing === id ? b.cursorX : null));
  return out.join('');
}

// The page's own copy of the theme's 256 colours, made again when the look
// changes.
let cells = null;
let shades = null;
const colours = () => (shades ??= cells.palette(look?.theme));
import('../lib/cells.mjs')
  .then((m) => ((cells = m), fillLiveSoon()))
  .catch((e) => ($('status').textContent = `cells: ${e.message}`));

function fillLive() {
  const sel = selectedIn();
  for (const el of document.querySelectorAll('[data-live]')) {
    // Redrawn, a view would lose a selection in it: it waits until the
    // selection has gone.
    if (holding(el.dataset.live) || sel?.contains(el) || el.contains(sel)) continue;
    const html = liveHtml(el.dataset.live, cardFits.get(el.dataset.live));
    if (el.dataset.html === html) continue;
    el.dataset.html = html;
    el.innerHTML = html;
  }
}

// A terminal changing size shows its last frame until its program has
// drawn at the new size, on the stage and in a card alike: in between, the
// page's terminal holds the old screen cut or padded to the new size, and
// a card coming to show its screen has the stage's size until its pty takes
// the card's. Without this, each step was a frame of its own, a flash on
// every change of typing or staging. A card with no frame yet stays empty
// meanwhile. `settling`: terminals resized here whose program has not
// written since, each until it does or SETTLE_MS has passed. `waiting`:
// cards showing their screen whose terminal is not yet at the card's size,
// since when, given up after WAIT_MS (a pty that cannot take it, ended).
const SETTLE_MS = 400;
const WAIT_MS = 1000;
const settling = new Map();
const waiting = new Map();
function resizedHere(id) {
  clearTimeout(settling.get(id));
  settling.set(id, setTimeout(() => settled(id), SETTLE_MS));
}
function settled(id) {
  if (!settling.has(id)) return;
  clearTimeout(settling.get(id));
  settling.delete(id);
  fillLiveSoon();
  if (id === d.stage && id !== onStage) show();
}
function holding(id) {
  if (settling.has(id)) return true;
  const t = terms.get(id)?.term;
  const f = cardFits.get(id);
  const c = cards.get(id);
  const want = f && cardSize(f);
  if (!t || !want || c?.state === 'exited' || c?.state === 'gone' || (t.cols === want.cols && t.rows === want.rows)) return void waiting.delete(id);
  if (!waiting.has(id)) {
    waiting.set(id, Date.now());
    setTimeout(fillLiveSoon, WAIT_MS + 20);
  }
  return Date.now() - waiting.get(id) < WAIT_MS;
}
let liveFrame = null;
const fillLiveSoon = () => (liveFrame ??= requestAnimationFrame(() => ((liveFrame = null), fillLive())));

// The columns and rows each live view fits, measured once the cards are
// drawn or the column changes size, and sent to the main process, which
// gives the pty that size when its card is where it is shown. A pty is
// given at least 20 columns and 5 rows, as on the stage (lib/stage.mjs,
// fit); a smaller view shows the rows around the cursor.
const cardFits = new Map();
const cardSize = (fits) => ({ cols: Math.max(20, fits.cols), rows: Math.max(5, fits.rows) });
let cardCell = null;
let cardsSent = null;
function liveCell(el) {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
  probe.textContent = 'W'.repeat(100);
  el.appendChild(probe);
  const r = probe.getBoundingClientRect();
  const lh = parseFloat(getComputedStyle(probe).lineHeight);
  probe.remove();
  return { width: r.width / 100, height: Number.isFinite(lh) ? lh : r.height };
}
function measureCards() {
  const next = {};
  cardFits.clear();
  for (const el of document.querySelectorAll('[data-live]')) {
    cardCell ??= liveCell(el);
    const cs = getComputedStyle(el);
    const w = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const h = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (!(w > 0 && h > 0 && cardCell.width > 0 && cardCell.height > 0)) continue;
    const fits = { cols: Math.floor(w / cardCell.width), rows: Math.floor(h / cardCell.height) };
    cardFits.set(el.dataset.live, fits);
    next[el.dataset.live] = cardSize(fits);
  }
  const json = JSON.stringify(next);
  if (json !== cardsSent) {
    cardsSent = json;
    window.desk.cardSizes(next);
  }
  sendLevel();
  fillLive();
}

// The card level with the stage's middle, or the nearest one, where Caps + s
// from the stage goes when no card was typed into before (lib/spatial.mjs).
let levelSent;
function sendLevel() {
  const s = $('stage-wrap').getBoundingClientRect();
  const mid = s.top + s.height / 2;
  let best = null;
  let off = Infinity;
  for (const [id, c] of cardEls) {
    if (id === d.stage) continue;
    const r = c.el.getBoundingClientRect();
    const o = mid < r.top ? r.top - mid : mid > r.bottom ? mid - r.bottom : 0;
    if (o < off) (best = id), (off = o);
  }
  if (best === levelSent) return;
  levelSent = best;
  window.desk.level?.(best);
}
let measureTimer = null;
const measureCardsSoon = () => {
  clearTimeout(measureTimer);
  measureTimer = setTimeout(measureCards, 60);
};
new ResizeObserver(measureCardsSoon).observe($('places'));

// The card column is ordered by how warm each session is (lib/heat.mjs),
// under place 1's card, which always leads: running, warm, cold, then
// shells and editors, each group by place. A card
// moves to a new group once that has held for a few seconds, and never
// while a card is typed into, a move waits for its place, or the pointer is
// moving over the column, where a click may be on its way. Until the module
// has loaded, the column is in place order.
let heat = null;
let shownGroups = null;
let pointerAt = 0;
import('../lib/heat.mjs')
  .then((m) => ((heat = m), draw()))
  .catch((e) => ($('status').textContent = `heat: ${e.message}`));
$('places').addEventListener('mousemove', () => (pointerAt = Date.now()));
function columnOrder() {
  if (!heat) return d.slots.filter((id) => id != null);
  const frozen = !!d.typing || !!d.moving || Date.now() - pointerAt < 1500;
  const list = d.slots.filter((id) => id != null).map((id) => cards.get(id) ?? { id });
  shownGroups = heat.settle(shownGroups, list, Date.now(), { frozen });
  const ids = heat.order(d.slots, shownGroups, d.secondary);
  // Ctrl + Tab follows the column as drawn (lib/desk.mjs, step).
  const json = JSON.stringify(ids);
  if (json !== columnSent) window.desk.column(ids);
  columnSent = json;
  return ids;
}
let columnSent = null;

// A session's warmth, marked by a dot (style.css, .heat): with `words`, as
// the stage's head says it, else what its tip says on hover.
function heatMark(c, words = false) {
  if (c?.kind !== 'claude' || !c.heat) return '';
  const until = c.warmUntil ? hhmm(c.warmUntil) : null;
  const say = c.heat === 'running' ? (c.heatWhy ? `running: ${c.heatWhy}` : 'running') : c.heat === 'warm' ? `warm${until ? ` until ${until}` : ''}` : 'cold';
  const title = c.heat === 'running' ? (c.heatWhyLong ?? say) : c.heat === 'warm' ? `warm: its prompt cache lasts until ${until}` : until ? `cold: its prompt cache ran out at ${until}` : 'cold: no model call to tell its cache by';
  const dot = `<span class="heat ${c.heat}" data-tip="${esc(title)}"></span>`;
  return words ? `${dot}<span class="dim heat-say" data-drop="3">${esc(say)}</span>` : dot;
}

// A draft's start, for its card's line: its first line with text, marked
// as going on where more follows; the line's own width cuts the rest.
function draftStart(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines[0] ?? '') + (lines.length > 1 ? ' …' : '');
}

// A card's pin, at the end of its head: shown on the secondary card, and on
// any other while the pointer is over it. A click on it pins or unpins
// (lib/desk.mjs, pin), and types into nothing.
const pinMark = (on) => `<span class="pin${on ? ' on' : ''}" data-pin data-tip="${on ? 'secondary: stays open at the top · click to unpin' : `pin as the secondary card: open at the top · ${esc(keyLabels.pin)}`}">${on ? '◆' : '◇'}</span>`;

// A card's chevron, before its pin: what Opt + N does, by a click
// (lib/desk.mjs, toggleOpen). A card that shows its screen collapses to its
// head line, a session's at rest opens to its last lines, and the chevron
// takes it back. Shown while the pointer is over the card, and always on
// one collapsed or opened, which it marks.
function foldMark(place, { collapsed = false, opened = false, shows = false }) {
  const key = place >= 0 && place <= 9 ? ` · Opt + ${place}` : '';
  const [mark, tipText] = collapsed
    ? ['▸', 'collapsed to its head: click to show it again']
    : opened
      ? ['▾', 'click to close its last lines']
      : shows
        ? ['▾', 'click to collapse to its head']
        : ['▸', 'click to open its last lines'];
  return `<span class="fold${collapsed || opened ? ' on' : ''}" data-fold data-tip="${esc(tipText + key)}">${mark}</span>`;
}

// A tip, shown at once on hover over anything with `data-tip` (a warmth dot,
// a pin), in the window's own style: a native title waits a second or so.
// Under the element, or over it where the window ends; gone on leaving it
// or a press. A redraw that replaces it moves the tip to its successor
// under the pointer.
let tipFor = null;
let pointer = null;
function tip(el) {
  tipFor = el;
  const t = $('tip');
  if (!el) return void (t.hidden = true);
  t.textContent = el.dataset.tip;
  t.hidden = false;
  const box = el.getBoundingClientRect();
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  const below = box.bottom + 6 + h <= window.innerHeight;
  t.style.left = `${Math.max(6, Math.min(window.innerWidth - w - 6, box.left + box.width / 2 - w / 2))}px`;
  t.style.top = `${below ? box.bottom + 6 : box.top - 6 - h}px`;
}
document.addEventListener('mouseover', (e) => {
  pointer = { x: e.clientX, y: e.clientY };
  const el = e.target.closest?.('[data-tip]') ?? null;
  if (el !== tipFor) tip(el);
});
document.addEventListener('mousedown', () => tip(null), true);
const tipMoved = new MutationObserver(() => {
  if (!tipFor || tipFor.isConnected) return;
  tip((pointer && document.elementFromPoint(pointer.x, pointer.y)?.closest('[data-tip]')) ?? null);
});
for (const id of ['places', 'stage-head']) tipMoved.observe($(id), { childList: true, subtree: true });

// The cards are polled every 700 ms; a draw that changes nothing leaves the
// page alone, so nothing repaints and no animation restarts.
const drawn = new Map();
function put(id, html) {
  if (drawn.get(id) === html) return false;
  drawn.set(id, html);
  $(id).innerHTML = html;
  return true;
}

// Why a restart is worth it, or what one was for, short: the version it
// brings in, or the kind of reason; the whole reason goes in its title.
// An automatic restart's reason is its reasons joined by "; ": the first
// names it.
function staleShort(reason) {
  const first = String(reason ?? '').split('; ')[0];
  const v = /^version: \S+ running, (\S+) installed$/.exec(first);
  if (v) return `for ${v[1]}`;
  const kind = first.split(':')[0];
  return kind === 'account' ? 'for another account' : kind === 'shell' ? 'for a changed shell' : `for ${kind}`;
}

// The stage's head is one line. Where it has no room, its parts go whole,
// the least needed first (data-drop: what a restart would bring, the key
// that stages the card typed into, the warmth in words, the state), never
// cut mid-word; the place, the name and what is being done stay.
function fitHead() {
  const el = $('stage-head');
  const parts = [...el.querySelectorAll('[data-drop]')].sort((a, b) => a.dataset.drop - b.dataset.drop);
  for (const p of parts) p.hidden = false;
  el.classList.add('fitting');
  for (const p of parts) {
    if (el.scrollWidth <= el.clientWidth) break;
    p.hidden = true;
  }
  el.classList.remove('fitting');
}
new ResizeObserver(fitHead).observe($('stage-head'));

function draw() {
  const staged = cards.get(d.stage);
  const at = d.slots.indexOf(d.stage);
  const n = at < 0 ? '' : placeAt(at);
  const hint = staged?.restartFailed
    ? [`restart failed at ${hhmm(staged.restartFailed.at)}`, staged.restartFailed.why]
    : staged?.restarted
      ? [`restarted ${staleShort(staged.restarted.reason)} at ${hhmm(staged.restarted.at)}`, staged.restarted.reason]
      : staged?.stale
        ? [`restart ${staleShort(staged.stale[0])}`, staged.stale.join('\n')]
        : null;
  const head = staged
    ? `<span class="sl">${esc(n)}</span><b>${esc(staged.name || staged.id)}</b><span data-drop="4">${esc(LABEL[staged.state] || staged.state)}</span>${heatMark(staged, true)}${hint ? `<span class="dim" data-drop="1" title="${esc(hint[1])}">${esc(hint[0])}</span>` : ''}`
    : '<span>nothing on the stage</span>';
  if (put('stage-head', head + moveLine())) fitHead();
  $('strip').hidden = !d.strip;
  $('strip-off').hidden = !!d.strip;

  // A place gets a card when a terminal is in it; an empty one keeps its
  // number and key, and shows nothing.
  let group = null;
  const items = columnOrder().map((id) => {
    const place = placeAt(d.slots.indexOf(id));
    const cls = ['card'];
    const c = cards.get(id);
    // A little more room where a group starts. Place 1's card leads the
    // column, then the secondary card, both outside the groups.
    const secondary = id === d.secondary;
    const g = id === d.slots[0] ? 'lead' : secondary ? 'secondary' : (shownGroups?.[id]?.group ?? null);
    if (group != null && g !== group) cls.push('group-start');
    group = g;
    // A height given with Caps + Shift + t/n, half as much again per step
    // (lib/desk.mjs, height): style.css multiplies a card's share by it.
    const grow = d.heights?.[id] ? String(1.5 ** d.heights[id]) : '';
    const item = (html, screen = false) => ({ id, place, cls: cls.join(' '), html, screen, grow });
    if (!c) return item(`<div class="h"><span class="sl">${place}</span><b>${esc(id)}</b></div>`);
    const name = esc(c.name || c.id);
    const since = c.since ? ` since ${hhmm(c.since)}` : '';
    const pin = pinMark(secondary);
    if (id === d.stage) {
      cls.push('staged');
      if (d.moving) cls.push('moving');
      return item(`<div class="h"><span class="sl">${place}</span>${heatMark(c)}<b>${name}</b><span class="st">on the stage</span>${pin}</div>`);
    }
    if (secondary) cls.push('secondary');
    if (c.needsYou) cls.push('needs');
    // Its terminal rang the bell off the stage: marked until staged.
    const rung = d.rung?.includes(id);
    if (rung) cls.push('rung');
    const bell = rung ? '<span class="bell">🔔</span> ' : '';
    if (c.state === 'exited' || c.state === 'gone') cls.push('exited');
    const typing = d.typing === id;
    const open = d.open.includes(id);
    // Collapsed to its head (Opt + N), but while typed into.
    const collapsed = !typing && !!d.collapsed?.includes(id);
    if (open) cls.push('open');
    if (collapsed) cls.push('collapsed');
    if (typing) cls.push('typing');
    if (typing && d.moving) cls.push('moving');
    // A "now" that changed is caught by the eye once, its two flashes
    // (style.css, .fresh) left to run through the draws that follow.
    const prev = seenNow.get(id);
    if (prev && prev.now !== c.now) prev.at = c.needsYou ? Date.now() : 0;
    if (!prev) seenNow.set(id, { now: c.now, at: 0 });
    else prev.now = c.now;
    if (Date.now() - (seenNow.get(id).at || -Infinity) < FRESH_MS) cls.push('fresh');
    // Text left in its prompt box: marked in the head, and its start in a
    // quiet line where no screen shows the box itself. Never logged.
    const draftMark = c.unsent ? '<span class="draft-mark">✎ draft</span>' : '';
    const draftLine = c.unsent && !typing && !secondary ? `<div class="t draft">${esc(draftStart(c.unsent))}</div>` : '';
    const kept = c.unrestored ? `<div class="t kept"><span class="k">not put back:</span> ${esc(c.unrestored)}</div>` : '';
    // Quiet: why a restart would be worth it, or that one just happened. A
    // restart that failed says why, as kept text does.
    const failed = c.restartFailed ? `<div class="t kept"><span class="k">${c.restartFailed.auto ? 'automatic ' : ''}restart failed:</span> ${esc(c.restartFailed.why || 'no reason given')}</div>` : '';
    const note = c.restarted
      ? `<div class="t dim" title="${esc(c.restarted.reason)}">restarted ${esc(staleShort(c.restarted.reason))} at ${esc(hhmm(c.restarted.at))}</div>`
      : c.stale
        ? `<div class="t dim" title="${esc(c.stale.join('\n'))}">restart ${esc(staleShort(c.stale[0]))}${c.stale.length > 1 ? ` (+${c.stale.length - 1})` : ''}</div>`
        : '';
    const st = typing ? 'typing here' : LABEL[c.state] || c.state;
    // A shell's card shows its last lines and an editor's the lines around
    // its cursor, always: both are what its screen holds. A session's shows
    // its summary, and its screen's last lines when opened or typed into.
    if (c.kind === 'shell' || c.kind === 'editor') {
      const where = c.needsYou ? `<div class="t now"><span class="k">asks:</span> ${esc(c.now)}</div>` : `<div class="t now"><span class="k">in:</span> ${esc(c.now)}</div>`;
      cls.push('plain');
      const head = `<div class="h"><span class="sl">${place}</span><b>${bell}${name}</b><span class="st">${esc(st)}</span>${foldMark(place, { collapsed, shows: true })}${pin}</div>`;
      if (collapsed) return item(head);
      return item(`${head}${where}${droppedNote(id)}${failed}`, c.state !== 'gone');
    }
    // At rest, a session's card is compact: its head and last message, with
    // no room below (lib/heat.mjs, room); opened (Opt + N), its last lines.
    // A running one shows its screen, filling the card, as one typed into
    // does, and the secondary card whether typed into or not (its pty is
    // drawn for the card, lib/stage.mjs, ptySize). A card showing its screen
    // has no "last:" or "now:" line: the screen says both.
    const size = heat?.room(c, { typing, open, secondary, collapsed }) ?? (collapsed ? 'collapsed' : typing || open || secondary ? 'more' : 'some');
    if (size === 'compact') cls.push('compact');
    const screen = !collapsed && (typing || secondary || heat?.room(c) === 'some');
    const head = `<div class="h"><span class="sl">${place}</span>${heatMark(c)}<b>${bell}${name}</b>${draftMark}<span class="st">${esc(st)}${typing ? '' : since}${c.heatWhy && !typing ? ` · ${esc(c.heatWhy)}` : ''}</span>${foldMark(place, { collapsed, opened: open && !screen, shows: screen })}${pin}</div>`;
    if (collapsed) return item(head);
    const tail = !screen && size !== 'compact' ? `<div class="tail">${[...c.tail, ...(c.detail || [])].map(esc).join('\n')}</div>` : '';
    // One line at most, its whole text in a tip on hover.
    const last = screen ? '' : c.last ? `<div class="t last" data-tip="${esc(c.last)}"><span class="k">last:</span> ${esc(c.last)}</div>` : '<div class="t last"><span class="k">last:</span> <span class="dim">no message yet</span></div>';
    const now = screen || (size === 'compact' && c.state === 'idle') ? '' : `<div class="t now"><span class="k">now:</span> ${esc(c.now)}</div>`;
    return item(
      `${head}${last}${now}${draftLine}${droppedNote(id)}${kept}${failed}${note}${tail}`,
      screen,
    );
  });
  // A column that changed is measured at once, so a live view shows the
  // rows that fit it from its first frame, and the ptys take their new
  // sizes without waiting.
  if (putCards(items)) measureCards();
  else fillLive();
}

// The cards, kept by their terminal's id: each is changed only where its
// drawing changed (its classes, its place, its text), and moved only when
// the order changed, so an unchanged card is left alone and a live view is
// the same element from draw to draw, keeping its last frame and a
// selection in it. A card's text sits in a `display: contents` box, so its
// lines and its live view stay the card's own rows. Returns whether
// anything changed, which can change every card's height.
const cardEls = new Map();
function putCards(items) {
  const box = $('places');
  const keep = new Set(items.map((x) => x.id));
  let changed = false;
  for (const [id, c] of cardEls) {
    if (keep.has(id)) continue;
    c.el.remove();
    cardEls.delete(id);
    changed = true;
  }
  live.clear();
  items.forEach((x, i) => {
    let c = cardEls.get(x.id);
    if (!c) {
      const el = document.createElement('div');
      const text = document.createElement('div');
      text.className = 'text';
      el.appendChild(text);
      c = { el, text, view: null };
      cardEls.set(x.id, c);
    }
    if (c.cls !== x.cls || c.html !== x.html || !!c.view !== x.screen || c.grow !== x.grow) changed = true;
    if (c.grow !== x.grow) c.el.style.setProperty('--grow', (c.grow = x.grow) || null);
    if (c.cls !== x.cls) c.el.className = c.cls = x.cls;
    if (c.place !== x.place) c.el.dataset.place = c.place = x.place;
    if (c.html !== x.html) c.text.innerHTML = c.html = x.html;
    if (x.screen && !c.view) {
      c.view = document.createElement('div');
      c.view.className = 'tail live';
      c.view.dataset.live = x.id;
      c.el.appendChild(c.view);
    } else if (!x.screen && c.view) {
      c.view.remove();
      c.view = null;
    }
    if (x.screen) live.add(x.id);
    if (box.children[i] !== c.el) {
      box.insertBefore(c.el, box.children[i] ?? null);
      changed = true;
    }
  });
  return changed;
}

// A click on a card types into its terminal, and a click on the stage comes
// back; one on the card typed into keeps the typing there (lib/desk.mjs,
// type). A drag that selects text in a card is no click.
// It acts on the card the press started on (lib/input.mjs, clickTarget),
// taken at the release rather than from the browser's click: a click
// changes which card is typed into and the column's heights with it, so
// another card can slide under the pointer before the next press; and the
// column is drawn anew whenever a card's text changes, which can replace
// the element pressed before it is released.
let pressed = null;
$('places').addEventListener('mousedown', (e) => {
  const el = e.target.closest('.card');
  pressed = el && e.button === 0 ? { id: idAt(Number(el.dataset.place)), pin: !!e.target.closest('[data-pin]'), fold: !!e.target.closest('[data-fold]'), href: e.target.closest('[data-href]')?.dataset.href ?? null } : null;
  if (e.button === 0) startSelect(e);
});

// Text in the card column is selected by hand. The browser's own selection
// starts with a press that takes the focus off the terminal taking the
// typing, so what was typed or pasted next went nowhere; a press here keeps
// the focus where it is, and a selection made while it is there leaves it
// there. A drag selects from the press to the pointer, a double click a
// word, a triple click a row. The selection is copied as it is made when
// Ghostty's copy-on-select says so, and by Cmd + c, as on the stage.
let selecting = null;
const caretAt = (x, y) => document.caretRangeFromPoint?.(x, y) ?? null;
function startSelect(e) {
  e.preventDefault();
  const at = caretAt(e.clientX, e.clientY);
  selecting = null;
  if (e.detail >= 2) {
    if (at) selectAround(at, e.detail === 2 ? 'word' : 'row');
    return copyOnSelect();
  }
  getSelection().removeAllRanges();
  if (at) selecting = { node: at.startContainer, offset: at.startOffset, x: e.clientX, y: e.clientY };
}
document.addEventListener('mousemove', (e) => {
  if (!selecting) return;
  if (!(e.buttons & 1)) return void (selecting = null);
  // A hand's jitter in a click selects nothing.
  if (Math.abs(e.clientX - selecting.x) + Math.abs(e.clientY - selecting.y) < 4 && getSelection().isCollapsed) return;
  const at = caretAt(e.clientX, e.clientY);
  if (at) getSelection().setBaseAndExtent(selecting.node, selecting.offset, at.startContainer, at.startOffset);
});
document.addEventListener(
  'mouseup',
  (e) => {
    if (e.button !== 0 || !selecting) return;
    selecting = null;
    copyOnSelect();
  },
  true,
);
// A word: the run of non-blank characters around the caret, within its
// text node; a row: a live view's row, or a line of a card's text.
function selectAround(at, what) {
  const node = at.startContainer;
  if (what === 'row') {
    const row = (node.nodeType === 1 ? node : node.parentElement)?.closest('.tail.live > div, .t, .h, .tail');
    if (row) getSelection().selectAllChildren(row);
    return;
  }
  if (node.nodeType !== 3) return;
  const text = node.textContent;
  let a = at.startOffset;
  let b = at.startOffset;
  while (a > 0 && /\S/.test(text[a - 1])) a--;
  while (b < text.length && /\S/.test(text[b])) b++;
  if (b > a) getSelection().setBaseAndExtent(node, a, node, b);
}
// The element holding the selection, when it is in the card column.
function selectedIn() {
  const s = getSelection();
  if (!s.rangeCount || s.isCollapsed) return null;
  const n = s.getRangeAt(0).commonAncestorContainer;
  const el = n.nodeType === 1 ? n : n.parentElement;
  return $('places').contains(el) ? el : null;
}
// The selection's text as a terminal copies it: rows without their
// trailing blanks.
const selectedText = () => (selectedIn() ? getSelection().toString().split('\n').map((l) => l.replace(/\s+$/, '')).join('\n') : '');
function copyOnSelect() {
  const text = selectedText();
  if (text && look?.copyOnSelect) window.desk.copy(text);
  fillLiveSoon();
}
// Cmd + c with text selected in a card copies it, ahead of the terminal
// taking the typing, whose own copy would put its own (empty) selection on
// the clipboard.
document.addEventListener(
  'copy',
  (e) => {
    const text = selectedText();
    if (!text) return;
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
    e.stopPropagation();
  },
  true,
);
// A paste with no terminal focused (after a click outside the terminals)
// goes to the one taking the typing, as xterm.js pastes: bracketed when
// its program asked for that.
document.addEventListener(
  'paste',
  (e) => {
    if (document.activeElement !== document.body) return;
    const text = e.clipboardData?.getData('text/plain');
    const term = terms.get(d.typing ?? d.stage)?.term;
    if (!text || !term) return;
    e.preventDefault();
    term.paste(text);
  },
  true,
);
// The selection going (a click elsewhere) lets the views redraw.
document.addEventListener('selectionchange', () => !selectedIn() && fillLiveSoon());
$('places').addEventListener('mouseup', (e) => {
  if (e.button !== 0) return;
  const was = pressed;
  pressed = null;
  if (window.getSelection().toString()) return;
  const at = input ? input.clickTarget({ down: was, detail: e.detail }) : was;
  const i = at ? d.slots.indexOf(at.id) : -1;
  if (i < 0) return;
  const place = placeAt(i);
  if (at.pin || at.fold) {
    window.desk.click(place, at.pin ? 'pin' : 'fold');
    return focusTyping();
  }
  if (at.href && at.id === d.typing) {
    window.desk.openLink(at.href, 'card');
    return focusTyping();
  }
  window.desk.click(place, 'type');
  focusTyping();
});
$('stage-wrap').addEventListener('mousedown', () => {
  // A selection left in a card would be what Cmd + c copies.
  if (selectedIn()) getSelection().removeAllRanges();
  if (d.typing) window.desk.click(null, 'untype');
});

// A drop (from Finder, a screenshot's thumbnail) types what Ghostty types
// (lib/input.mjs, dropText), as a paste into the session dropped on: on the
// stage, the staged one; on a card, its session, the typing staying where it
// was. Nothing dropped is opened: the page never navigates. Where it would
// land is outlined while the drag is over the window.
let dropOver = null;
function dropMark(el) {
  if (el === dropOver) return;
  dropOver?.classList.remove('drop-over');
  dropOver = el;
  el?.classList.add('drop-over');
}
const dropCard = (e) => e.target.closest?.('.card') ?? null;
document.addEventListener(
  'dragover',
  (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    dropMark(dropCard(e) ?? $('stage-wrap'));
  },
  true,
);
document.addEventListener('dragleave', (e) => !e.relatedTarget && dropMark(null), true);
document.addEventListener(
  'drop',
  (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropMark(null);
    const card = dropCard(e);
    const place = card ? Number(card.dataset.place) : null;
    const id = place == null ? d.stage : idAt(place);
    const files = [...e.dataTransfer.files];
    const paths = files.map((f) => window.desk.pathOf(f)).filter(Boolean);
    const text = files.length ? '' : e.dataTransfer.getData('text/plain');
    const term = terms.get(id)?.term;
    const data = input && term ? input.pasteData(input.dropText({ paths, text }), term.modes.bracketedPasteMode) : '';
    window.desk.drop({ place, id, data, files: paths.length, unread: files.length - paths.length, chars: paths.length ? 0 : text.length });
  },
  true,
);
