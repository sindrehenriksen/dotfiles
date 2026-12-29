// The page: one xterm.js terminal per hosted terminal, fed by the server's
// view of its pty, shown on the stage or in its open card, the same
// terminal either way; and a card per terminal, in its numbered place, or in
// the topics view (topics.js) the cards that view shows. It
// decides nothing: the desk (places, stage, open cards, the card typed into)
// comes from the main process, and keys the window binds never reach this
// page. Typing goes to the page terminal it is for, the staged one or the
// card typed into, which encodes it for what runs there.
'use strict';

const $ = (id) => document.getElementById(id);
const linux = window.desk.platform === 'linux';
// As lib/mods.mjs has them, which a script that is no module can't wait for.
const CMD = linux ? 'Super' : 'Cmd';
const OPT = linux ? 'Alt' : 'Opt';
const terms = new Map();
let d = { slots: [], stage: null, moving: false, open: [] };
// Place N's number for position i in d.slots (lib/desk.mjs, placeAt).
const placeAt = (i) => (i === 9 ? 0 : i + 1);
const idAt = (place) => d.slots[place === 0 ? 9 : place - 1] ?? null;
let cards = new Map();
// The names as drawn (lib/names.mjs, shownNames), made anew as the terminals
// or the setting change; whole until both are in.
let namesLib = null;
let hidePrefix = null;
let names = { of: (name) => name, card: (c, id = c?.id) => c?.name || id };
// What every name reads as follows from this.
let namedAs = '';
function nameThem() {
  if (!namesLib) return;
  names = namesLib.shownNames([...cards.values()], hidePrefix);
  const as = JSON.stringify([hidePrefix, [...cards.values()].map((c) => [c.name, names.card(c)])]);
  if (as === namedAs) return;
  namedAs = as;
  // An open message is otherwise drawn only as the messages change.
  openMessage?.renamed();
}
// The open message, once messages.js has loaded.
let openMessage = null;
// The stage's size, and each terminal's own where the main process gave it
// one (a card's, lib/stage.mjs, ptySizes): what the page's terminal for it
// takes, as its pty does.
let grid = null;
let sizes = {};
// The topics view, else the cards view.
const inTopics = () => d.view === 'topics';
// One not shown in the topics view keeps the size its pty has, which the
// stage's is not.
const sizeOf = (id) => openMessage?.size(id) ?? sizes[id] ?? (inTopics() && id !== d.stage ? null : grid);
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
// terminal is not, so the page does it. The desk does not set that variable
// to pass for Ghostty, which would change more than links. Elsewhere a plain
// click stays the terminal's. OSC 8 links come through linkHandler, URLs in
// plain text through the web-links add-on. The pointer shows over a link
// while Cmd is held, and always where a plain click opens it (style.css,
// .cmd, .claude).
const plainOpens = (e) => {
  const el = e.target?.closest?.('.term');
  for (const [id, t] of terms) if (t.el === el) return (id === d.stage || id === d.typing) && cards.get(id)?.kind === 'claude' && t.term.modes.mouseTrackingMode !== 'none';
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

// Pasted pictures (lib/images.mjs), read off each terminal's output and
// drawn over the cells Claude Code keeps for them. Always read, whatever the
// setting says: it decides whether a session sends them, and one started
// while it was on goes on doing so.
let images = null;
const imagesLoaded = import('../lib/images.mjs')
  .then((m) => (images = m))
  .catch((e) => ($('status').textContent = `images: ${e.message}`));
const oddSaid = new Set();
function write(id, data, done) {
  const t = terms.get(id);
  if (!t) return;
  if (images) {
    t.pictures ??= images.reader();
    // Applied once xterm.js has parsed the chunk, with the cells it names.
    t.term.write(data, () => {
      t.pictures.feed(data);
      if (!t.hasPictures && (t.pictures.pictures.size || data.includes(images.PLACEHOLDER))) t.hasPictures = true;
      for (const k in t.pictures.odd) odd(id, k);
      done?.();
    });
  } else t.term.write(data, done);
}
// Said once each: what a new Claude Code sends that is not understood.
function odd(id, kind) {
  if (oddSaid.has(kind)) return;
  oddSaid.add(kind);
  window.desk.note('picture-odd', { id, why: kind });
}
// The cells' own glyphs, a box from a fallback font wider than its cell,
// would show past the picture. xterm.js makes a row's elements anew on each
// render, for a find's matches without a render event, hence an observer:
// it runs before the frame is painted.
function hideCells(term) {
  const rows = term.element.querySelector('.xterm-rows');
  if (!rows) return;
  const hide = (el) => el.textContent.includes(images.PLACEHOLDER) && (el.style.visibility = 'hidden');
  for (const el of rows.querySelectorAll('span')) hide(el);
  new MutationObserver((list) => {
    for (const m of list) for (const el of m.addedNodes) if (el.nodeName === 'SPAN') hide(el);
  }).observe(rows, { childList: true, subtree: true });
}
// After each render, so a picture moves in the same frame as its cells.
function drawImages(id) {
  const t = terms.get(id);
  if (!t?.hasPictures || !images) return;
  const { term } = t;
  const buf = term.buffer.active;
  const cell = cellSize(term);
  const null_ = buf.getNullCell();
  const lineAt = (y) => buf.getLine(buf.viewportY + y);
  const found = images.placements(
    term.cols,
    term.rows,
    (y) => !!lineAt(y)?.translateToString().includes(images.PLACEHOLDER),
    (x, y) => {
      const c = lineAt(y).getCell(x, null_);
      return { chars: c.getChars(), color: c.isFgDefault() ? 0 : c.getFgColor() };
    },
  );
  if (!t.layer) hideCells(term);
  t.layer ??= term.element.querySelector('.xterm-screen').appendChild(Object.assign(document.createElement('div'), { className: 'pictures' }));
  while (t.layer.children.length > found.length) t.layer.lastChild.remove();
  found.forEach((p, i) => {
    const pic = t.pictures?.pictures.get(p.id);
    let box = t.layer.children[i];
    if (!box) {
      box = document.createElement('div');
      box.appendChild(new Image());
      t.layer.appendChild(box);
    }
    // A replay passes through screens whose pictures have been deleted since.
    const lost = !pic && !t.replaying;
    box.classList.toggle('missing', lost);
    if (lost) odd(id, 'cells-alone');
    const px = (n) => `${n}px`;
    Object.assign(box.style, { left: px(p.x * cell.width), top: px(p.y * cell.height), width: px(p.w * cell.width), height: px(p.h * cell.height) });
    const img = box.firstChild;
    if (!pic) return img.removeAttribute('src');
    if (img.src !== pic.url) img.src = pic.url;
    Object.assign(img.style, { left: px(-p.col * cell.width), top: px(-p.row * cell.height), width: px(pic.cols * cell.width), height: px(pic.rows * cell.height) });
  });
}

window.desk.on('look', (l) => {
  look = l;
  const root = document.documentElement.style;
  root.setProperty('--term', l.theme.background);
  root.setProperty('--term-fg', l.theme.foreground);
  root.setProperty('--sel-bg', l.theme.selectionBackground ?? '#504945');
  root.setProperty('--font', fontCss());
  // Ghostty draws glyphs without the font smoothing that thickens them,
  // unless font-thicken asks for it; Chromium thickens unless told not to.
  root.setProperty('--smoothing', l.fontThicken ? 'auto' : 'antialiased');
  for (const [k, v] of Object.entries(l.padding)) root.setProperty(`--pad-${k}`, `${v}px`);
  for (const { term } of terms.values()) Object.assign(term.options, termOptions());
  measure();
  measureCardsSoon();
  // Times drawn before the clock was known.
  draw();
});

// OSC 52, a program putting text on the clipboard, as Ghostty lets it. On
// Linux it spares the program wl-copy, which takes the focus from the window
// for a moment; nvim's marked text comes this way (nvim/lua/desk/surface.lua).
// A program asking what the clipboard holds gets no answer, and what a
// replay repeats was copied long ago.
function programCopies(id, data) {
  const m = /^([a-z0-7]*);([A-Za-z0-9+/=]+)$/.exec(data);
  const t = terms.get(id);
  if (!m || (m[1] && !m[1].includes('c')) || t?.replaying) return;
  try {
    window.desk.copy(new TextDecoder().decode(Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0))));
  } catch {
    return;
  }
  // What was selected before is no longer what Cmd + c means.
  t?.term.clearSelection();
  selectedTerm = null;
}

function termFor(id) {
  let t = terms.get(id);
  if (t) return t;
  const el = document.createElement('div');
  el.className = 'term';
  $('stage').appendChild(el);
  // Drawn by xterm.js's DOM renderer, with no WebGL add-on: Chromium keeps
  // about 16 WebGL contexts, and a desk can have more terminals. Ten open
  // cards streaming output stay smooth (measure/cards-smooth.mjs).
  const term = new Terminal({ ...termOptions(), cursorInactiveStyle: 'none', scrollback: 5000, macOptionIsMeta: false, allowProposedApi: true });
  term.open(el);
  // Character widths as Claude Code counts them (README, Decisions), before
  // anything is written: xterm.js's own Unicode 6 widths put a VS16 emoji,
  // a skin tone or a ZWJ family in fewer cells than Claude Code moves past.
  if (window.UnicodeGraphemesAddon) term.loadAddon(new UnicodeGraphemesAddon.UnicodeGraphemesAddon());
  withLigatures(term);
  if (window.WebLinksAddon) term.loadAddon(new WebLinksAddon.WebLinksAddon((e, uri) => openLink(e, uri, 'text')));
  // What the wheel sends goes its own way (wheel). A click in a card's
  // terminal while it is not typed into only types into it: its mouse
  // reports go nowhere.
  term.onData((data) => {
    if (wheeling === id) return window.desk.wheelInput(id, data);
    if (id !== d.stage && id !== d.typing && !openMessage?.view(id) && input?.isMouseReport(data)) return;
    window.desk.input(id, data);
  });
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
    if (finding?.id === id) refreshFind();
  });
  // Copy-on-select, as Ghostty's copy-on-select says.
  // Not a find's match, which is selected to be shown.
  let told = false;
  const selected = () => {
    if (!term.hasSelection()) return;
    told = true;
    selectedTerm = id;
    if (look?.copyOnSelect && finding?.id !== id) window.desk.copy(plain(term.getSelection()));
  };
  term.onSelectionChange(selected);
  // xterm.js says nothing when the same cells are marked again, though the
  // clipboard or the text in them can have changed since. Where a program
  // takes the mouse, marking is Shift's.
  if (linux)
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || (term.modes.mouseTrackingMode !== 'none' && !e.shiftKey)) return;
      told = false;
      addEventListener('mouseup', () => told || selected(), { once: true });
    }, true);
  if (linux) term.parser.registerOscHandler(52, (data) => (programCopies(id, data), true));
  let search = null;
  if (window.SearchAddon) {
    search = new SearchAddon.SearchAddon();
    term.loadAddon(search);
    search.onDidChangeResults((r) => finding?.id === id && found(r));
  }
  term.onRender(() => drawImages(id));
  t = { term, el, search, fresh: false };
  terms.set(id, t);
  if (id === d.stage || id === d.typing) show();
  placeTerms();
  measure();
  return t;
}

// The wheel and the trackpad scroll as far as they do in Ghostty, in each of
// its three ways (lib/input.mjs), on the stage and in an open card alike. A
// wheel report goes through xterm.js's own encoder, for the encoding the
// program asked for; that and the pointer's cell are internal API, as
// cellSize's cell is, and without them the event stays xterm.js's.
// Sideways and Shift scrolling stay xterm.js's too. What it sends goes by
// `wheeling`, which the main process takes for any terminal running, held
// to wheel reports and arrow keys (lib/input.mjs, isWheelData), so a card
// not typed into scrolls too. Typing and the stage stay where they were.
const wheelLeft = new Map();
let wheeling = null;
function wheel(id, term, e) {
  if (!input || e.shiftKey || !e.deltaY) return;
  const core = term._core;
  const mouse = term.modes.mouseTrackingMode !== 'none';
  if (mouse && !(core?.coreMouseService?.triggerMouseEvent && core._mouseService?.getMouseReportCoords)) return;
  const cell = cellSize(term).height;
  if (!(cell > 0)) return;
  e.preventDefault();
  e.stopPropagation();
  const r = input.wheelRows(wheelLeft.get(id) ?? 0, e, { cell, dpr: window.devicePixelRatio || 1, scroll: look?.scroll, rows: term.rows });
  wheelLeft.set(id, r.pending);
  const a = input.wheelAction(r.rows, { mouse, alternate: term.buffer.active.type === 'alternate', appCursor: term.modes.applicationCursorKeysMode });
  gesture(e, r.rows, mouse ? 'reports' : a?.keys ? 'keys' : 'scrollback', cell, id === onStage ? 'stage' : 'card');
  if (!a) return;
  wheeling = id;
  try {
    if (a.scroll) {
      term.scrollLines(a.scroll);
      scrolling(id);
    } else if (a.keys) term.input(a.keys, true);
    else {
      const at = core._mouseService.getMouseReportCoords(e, core.screenElement);
      if (!at) return;
      for (let i = 0; i < a.reports; i++) core.coreMouseService.triggerMouseEvent({ col: at.col, row: at.row, x: at.x, y: at.y, button: 4, action: a.up ? 0 : 1, ctrl: e.ctrlKey, alt: e.altKey, shift: false });
    }
  } finally {
    wheeling = null;
  }
}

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

// The room is the stage's own: a terminal just staged can still be in its
// card. The cell is any terminal's that is laid out, all being alike.
function measure() {
  const t = [terms.get(d.stage), ...terms.values()].find((x) => x?.el.offsetWidth);
  if (!t) return;
  const cell = cellSize(t.term);
  // The stage is so many columns at most.
  if (cell.width !== cellWidth) {
    cellWidth = cell.width;
    layout();
  }
  const { width, height } = $('stage-room').getBoundingClientRect();
  if (width && height) window.desk.size({ width, height }, cell, d.view ?? 'cards');
}
new ResizeObserver(measure).observe($('stage'));

// The stage and the column beside it share the window by lib/layout.mjs, with
// the tiles under the stage as high as they need (style.css). Until it has loaded, the style sheet's shares stand.
let cellWidth = null;
let shares = null;
import('../lib/layout.mjs')
  .then((m) => ((shares = m.layout), layout()))
  .catch((e) => ($('status').textContent = `layout: ${e.message}`));
function layout() {
  if (!shares) return;
  const main = document.querySelector('main');
  const l = shares({ width: window.innerWidth, height: window.innerHeight, cell: cellWidth ?? undefined, split: d.split ?? 0 });
  main.classList.toggle('topics', inTopics());
  main.classList.toggle('wide', !!l.wide);
  main.style.setProperty('--stage-w', `${l.stage}px`);
  main.style.setProperty('--cards-w', 'minmax(0, 1fr)');
  main.classList.toggle('no-cards', !l.cards);
  main.classList.toggle('no-tiles', !l.tiles);
}
window.addEventListener('resize', layout);

// The tile area (lib/tiles.mjs, from the server's reads): the dashboard's
// usage per hour, a box per series, over a line for its health and one for the
// alerts, the seats' line, and under it what stays wrong until it is put
// right, a row each. A link opens on a plain click. One alert is shown, with
// how many more there are, and what is cut is whole on hover (topics.js,
// tipTiles). A window with no room for the tiles shows the warnings alone
// (style.css).
const tileTime = (t) => {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return (today ? '' : `${d.getDate()}.${d.getMonth() + 1} `) + hhmm(t);
};
const outLink = (url, words) => (url ? `<a class="out" data-href="${esc(url)}">${words} ↗</a>` : '');
const hour = (t) => new Date(t).toTimeString().slice(0, 2);
const span = (t) => `${hour(t)}–${hour(t + 3600000)}`;
// A mark in each service's colour beside its words, so colour is never the
// only sign; a level read too long ago to hold now, or not read, has no
// colour and says when or that it is not known.
const mark = (kind) => `<span class="mark ${kind}"></span>`;
function healthLine(h) {
  const badge = (status, words, old) => (status && status !== 'ok' && !old ? `<span class="health ${status}">${esc(words)}</span>` : `<span class="dim">${esc(words)}</span>`);
  const said = (p) => (p.status || p.old || p.level === 'unknown' ? p.level : `${p.level}, status unknown`);
  const parts = h.parts.map((p) => `<span class="part">${mark(chart.healthMark(p.status, p.old))}${esc(p.name)} ${badge(p.status, said(p), p.old)}${p.old ? ` <span class="dim">at ${tileTime(p.at)}</span>` : ''}</span>`);
  const whole = `${h.status ? `<span class="part">${mark(chart.healthMark(h.status, h.old))}${badge(h.status, h.status, h.old)}${h.old ? ` <span class="dim">at ${tileTime(h.at)}</span>` : ''}</span>` : ''}${h.summary ? `<span class="dim">${esc(h.summary)}</span>` : ''}`;
  return `<div class="line"><b>${esc(h.title)}</b>${whole}${parts.join('')}<span class="st">${outLink(h.url, 'dashboard')}</span></div>`;
}
function alertLines(a) {
  const rows = a.newest.map((x, i) => {
    // Unmarked says there is no reaction, and the line above says unmarked.
    const bits = [x.at ? tileTime(x.at) : null, x.status === a.openLabel ? null : esc(x.status), x.claimedBy ? esc(x.claimedBy) : null].filter(Boolean).join(' · ');
    const hurt = x.endUsersAffected ? '<b class="hurt">end users affected</b> ' : '';
    const title = x.url ? `<a data-href="${esc(x.url)}">${esc(x.title)}</a>` : esc(x.title);
    // A bot's judgement of what it does, marked as its, on hover.
    const rest = i === 0 && a.open > 1 ? `<span class="rest dim">+${a.open - 1} more</span>` : '';
    return `<div class="alert"${x.impact ? ` title="bot's read: ${esc(x.impact)}"` : ''}><span class="what"><span class="dim">${bits}</span> ${hurt}${title}</span>${rest}</div>`;
  });
  const count = `${a.open} ${esc(a.openLabel)}${a.open && a.oldest ? ` · oldest ${esc(a.oldest)}` : ''}${a.known ? '' : ' · reading unknown'}`;
  const advisories = a.advisories ? `<span class="dim">${a.advisories} ${a.advisories === 1 ? 'advisory' : 'advisories'} to read</span>` : '';
  const summary = a.summary && !a.open ? `<span class="dim">${esc(a.summary)}</span>` : '';
  return `<div class="line"><b>${esc(a.title ?? 'alerts')}</b><span class="${a.open ? 'some' : 'dim'}">${mark(chart.alertsMark(a))}${count}</span>${advisories}${summary}<span class="st">${outLink(a.url, 'open')}</span></div>${rows.join('')}`;
}
// A bar per hour, over the hour it is compared with where the source gives
// one, both on the one scale. Over them the latest full hour and the sum, each
// with what it was before; one there is no room for is not shown (style.css).
function usageChart(s, url) {
  const top = chart.scaleTop(Math.max(0, ...s.hours.flatMap((x) => [x.count ?? 0, x.earlier ?? 0])));
  const height = (v) => `height:${v ? Math.max(3, Math.round((v / top) * 100)) : 0}%`;
  const n = (v, none = '?') => (v == null ? none : v.toLocaleString());
  const was = s.earlier;
  const compared = s.hours.some((x) => x.earlier);
  const bars = s.hours
    .map((x) => {
      const said = `${hour(x.hour)}:00 ${n(x.count, 'not known')}${was ? ` · ${was.label} ${n(x.earlier, 'not known')}` : ''}`;
      const before = x.earlier ? `<u style="${height(x.earlier)}"></u>` : x.earlier === null && x.count !== null ? '<u class="unknown"></u>' : '';
      return `<i class="${x.count === null ? 'unknown' : ''}" title="${esc(said)}">${before}${x.count ? `<b style="${height(x.count)}"></b>` : ''}</i>`;
    })
    .join('');
  const name = url ? `<a data-href="${esc(url)}">${esc(s.name)}</a>` : esc(s.name);
  const head = `<div class="name">${name} <span class="dim">per hour</span></div>`;
  const last = s.last;
  if (!last) return `<div class="tile chart">${head}<div class="dim">no full hour yet</div></div>`;
  const day = s.old && new Date(last.hour).toDateString() !== new Date().toDateString() ? `${new Date(last.hour).getDate()}.${new Date(last.hour).getMonth() + 1} ` : '';
  const figure = (label, value, before, tip = '') => `<div class="fig"${tip ? ` title="${esc(tip)}"` : ''}><div class="of">${label}</div><div class="val"><b>${n(value)}</b>${before ? `<span class="dim">${before}</span>` : ''}</div></div>`;
  // "last week 64", in a narrow box "vs 64".
  const then = compared ? `<span class="when">${esc(was.label)}</span><span class="vs">vs</span> ${n(last.earlier)}` : '';
  // What the change is from; a narrow box has it in the label instead
  // (style.css).
  const from = (where, lead) => `<span class="${where} dim">${lead}vs ${esc(was.label)}</span>`;
  const change = !was ? '' : was.change == null ? 'no comparison' : `${chart.percent(was.change)}${from('long', ' ')}`;
  const figures =
    figure(`<span class="${s.old ? 'some' : 'dim'}">${day}${span(last.hour)}</span>`, last.count, then, compared ? `${was.label}: ${n(last.earlier, 'not known')}` : '') +
    figure(`<span class="dim">last ${s.hours.length} h${s.unknown && s.total !== null ? `, ${s.unknown} not known` : ''}</span>${was && was.change != null ? from('short', ', ') : ''}`, s.total, change, was ? `${was.label}: ${n(was.total, 'not known')}` : '');
  const key = compared ? `<span><u></u> ${esc(was.label)}</span>` : '';
  return `<div class="tile chart">${head}<div class="figs">${figures}</div><div class="plot"><div class="scale dim"><span>${n(top)}</span><span>${n(top / 2)}</span></div><div class="bars${compared ? ' two' : ''}">${bars}</div><div class="axis dim"><span>${hour(s.hours[0].hour)}:00</span>${key}<span>${hour(last.hour)}:00</span></div></div></div>`;
}
let chart = null;
let tilesNow = null;
import('../lib/chart.mjs')
  .then((m) => ((chart = m), drawTiles()))
  .catch((e) => ($('status').textContent = `chart: ${e.message}`));
window.desk.on('tiles', (t) => {
  tilesNow = t;
  drawTiles();
});
// The tile area is as high as what is in it, so what a reading lacks keeps its
// room: once shown, or while its source is unread.
const kept = { charts: false, health: false, alerts: false };
const KEPT_AS = { charts: 'charts', health: 'tile', alerts: 'tile alerts' };
const roomFor = (what, html, t, words) => {
  kept[what] = !!t.source && (kept[what] || !!html || !t.data);
  return html || !kept[what] ? html : `<div class="${KEPT_AS[what]} dim">${words}</div>`;
};
function drawTiles() {
  if (!chart || !tilesNow) return;
  const t = tilesNow;
  const { note, health, alerts, usage } = t.data ?? {};
  const warnings = [
    t.keys && `<span class="some">${esc(t.keys)}</span>`,
    t.error && `<span class="bad">dashboard: ${esc(t.error)}</span> <span class="dim">${esc(t.source)}</span>`,
    note && `<span class="some">${esc(note)}</span>`,
  ].filter(Boolean);
  const charts = usage?.series.length ? `<div class="charts">${usage.series.map((s) => usageChart(s, usage.url)).join('')}</div>` : '';
  const boxes = [
    roomFor('health', health ? `<div class="tile">${healthLine(health)}</div>` : '', t, t.data || t.error ? 'health: no reading' : ''),
    roomFor('alerts', alerts ? `<div class="tile alerts">${alertLines(alerts)}</div>` : '', t, t.data || t.error ? 'alerts: no reading' : ''),
  ].filter(Boolean);
  const lines = boxes.length ? `<div class="lines">${boxes.join('')}</div>` : '';
  const box = roomFor('charts', charts, t, t.data || t.error ? 'no usage in the last reading' : 'the dashboard has not been read yet') + lines;
  const seats = t.seats?.length ? `<div class="seats"><span class="dim">Claude</span> ${t.seats.map(esc).join('<span class="sep"> · </span>')}</div>` : '';
  const standing = warnings.length ? `<div class="warnings">${warnings.map((w) => `<div>${w}</div>`).join('')}</div>` : '';
  $('tiles').innerHTML = box + seats + standing;
  window.tipTiles?.();
  keysWarned = t.keys ?? null;
  drawNotice();
}
$('tiles').addEventListener('click', (e) => {
  const a = e.target.closest('[data-href]');
  if (a) window.desk.openLink(a.dataset.href, 'tile');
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
  const typed = typedId();
  if (finding && finding.id !== typed) closeFind(false);
  if (d.stage === onStage || stageReady(d.stage)) onStage = d.stage;
  else if (stageWait?.id !== d.stage) {
    clearTimeout(stageWait?.timer);
    const id = d.stage;
    stageWait = { id, timer: setTimeout(() => d.stage === id && ((onStage = id), show()), STAGE_WAIT_MS) };
  }
  for (const [id, t] of terms) {
    t.el.classList.toggle('on', id === onStage);
    t.el.classList.toggle('typing', id === d.typing || (id === d.stage && id !== onStage));
    // A cursor only where the typing goes, hollow while the focus is
    // elsewhere (another app, the find bar). Set only when it changes: xterm.js
    // draws the whole terminal anew for it.
    const cursor = id === typed && !d.list ? 'outline' : 'none';
    if (t.term.options.cursorInactiveStyle !== cursor) t.term.options.cursorInactiveStyle = cursor;
  }
  placeTerms();
  // Shown after being hidden: draw what was written meanwhile.
  const t = terms.get(onStage);
  if (t) t.term.refresh(0, t.term.rows - 1);
  focusTyping();
}

// Each terminal where it is shown: the one on the stage there, one whose
// card is open in its card, the rest in the stage, unseen (the staged one
// still at its card's size laid out to take the typing, style.css). The
// element moves, the terminal stays: what a card shows, and how it takes
// the mouse, the wheel, a selection and links, is the stage's by
// construction. A terminal coming into a card is hidden until it has
// drawn at the card's size (holdCards).
function placeTerms() {
  let moved = false;
  for (const [id, t] of terms) {
    const view = openMessage?.view(id) ?? (id !== onStage ? cardEls.get(id)?.view : null);
    const to = view ?? $('stage');
    if (t.el.parentElement === to) continue;
    to.appendChild(t.el);
    t.fresh = !!view;
    t.placedAt = Date.now();
    t.el.classList.toggle('carded', !!view);
    moved = true;
  }
  if (!moved) return;
  holdCards();
  // Moving a focused terminal's element takes the focus off it.
  focusTyping();
}

// A message comes before the list: going from one to the other, the page hears
// of the message last.
const focusTyping = () => (!everywhere && !finding && openMessage?.focus()) || (d.list ? window.focusList?.() : everywhere ? $('all-q').focus() : finding ? $('find-q').focus() : terms.get(typedId())?.term.focus());
// The terminal the typing goes to: an open message's editor (messages.js),
// the card typed into, else the stage's; null while a message is only read.
const typedId = () => (openMessage?.typing() ? openMessage.editor() : (d.typing ?? d.stage));

// Cmd + F: find in the terminal typed into, the staged one or a card's,
// the bar over the top right of that terminal. Enter finds the next match,
// Shift + Enter the one before; Esc closes and the typing goes back. A
// program on the alternate screen (Claude Code, an editor) has no
// scrollback there: only its screen is searched.
let finding = null;
const MATCH = { matchBackground: '#5a4a1f', matchOverviewRuler: '#e0b050', activeMatchBackground: '#e0b050', activeMatchColorOverviewRuler: '#e0b050' };
// `at`: a match chosen in the search across terminals (below), { q, nth }.
function openFind(id = d.typing ?? d.stage, at = null) {
  const t = terms.get(id);
  if (!t?.search || (openMessage?.typing() && !at)) return;
  if (everywhere) closeAll(false);
  if (finding && finding.id !== id) closeFind(false);
  finding = { id, timer: null };
  $('find').hidden = false;
  placeFind();
  if (at) $('find-q').value = at.q;
  $('find-q').select();
  $('find-q').focus();
  if (at) findAt(t, at);
  else if ($('find-q').value) find(1, true);
  else found(null);
}
// Over the top right of the terminal it searches: the stage's, or the
// screen in its card.
function placeFind() {
  if (!finding) return;
  const view = finding.id !== onStage ? cardEls.get(finding.id)?.view : null;
  const box = (view ?? $('stage')).getBoundingClientRect();
  $('find').style.right = `${Math.max(0, window.innerWidth - box.right) + 8}px`;
  $('find').style.top = `${box.top + 6}px`;
}
addEventListener('resize', placeFind);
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
  if (!hit) found({ resultIndex: -1, resultCount: 0 });
}
// The `nth` match of `q` in the terminal, as the search across terminals
// counted them, found again in its buffer as it is now (taking the card's
// width can have rewrapped it), scrolled to and shown as the find's match.
function findAt(t, { q, nth }) {
  const hits = searchLib ? searchLib.matches(searchLib.logicalLines(rowsOf(t.term)), q) : [];
  t.search.clearDecorations();
  t.term.clearSelection();
  const hit = hits[Math.min(nth, hits.length - 1)];
  if (!hit) return find(1);
  // From the start of its row: the addon finds the first match at or after
  // the selection, then on along the row.
  const rowOf = (h) => h.row + Math.floor(h.at / t.term.cols);
  const row = rowOf(hit);
  const before = hits.slice(0, Math.min(nth, hits.length - 1)).filter((h) => rowOf(h) === row).length;
  t.term.select(0, row, 1);
  for (let i = 0; i <= before; i++) t.search.findNext(q, { decorations: MATCH });
}
// A program that redraws its screen (Claude Code scrolling its own view, its
// spinner while it works) moves the text under the matches drawn, which
// stay on their cells: on the alternate screen they are found again on the
// next frame after a write, one search of the screen per frame at most. In
// a scrollback the matches move with their lines, and are found again at
// most every FIND_AGAIN_MS for the new ones. Either way the match shown is
// kept where it still is. The addon's own refresh waits for the writes to
// stop, which a working session never does.
const FIND_AGAIN_MS = 250;
function refreshFind() {
  if (!finding || finding.timer) return;
  const f = finding;
  const again = () => {
    f.timer = null;
    const t = terms.get(f.id);
    const q = $('find-q').value;
    if (finding !== f || !t || !q) return;
    t.search.clearDecorations();
    t.search.findNext(q, { decorations: MATCH }, { noScroll: true });
  };
  const alt = terms.get(f.id)?.term.buffer.active.type === 'alternate';
  f.timer = alt ? { frame: requestAnimationFrame(again) } : { wait: setTimeout(again, FIND_AGAIN_MS) };
}
function found(r) {
  $('find-n').textContent = !r ? '' : !r.resultCount ? 'no match' : r.resultIndex < 0 ? `${r.resultCount}+ matches` : `${r.resultIndex + 1} of ${r.resultCount}`;
}
function closeFind(refocus = true) {
  const t = terms.get(finding?.id);
  cancelAnimationFrame(finding?.timer?.frame);
  clearTimeout(finding?.timer?.wait);
  finding = null;
  $('find').hidden = true;
  if (t) {
    t.search.clearDecorations();
    t.term.clearSelection();
  }
  if (refocus) focusTyping();
}

// Cmd + Shift + s: one box that searches every terminal's buffer as the
// page holds it (a shell's scrollback, the screen of a program on the
// alternate screen, as Cmd + F does), the matches grouped by terminal in
// place order. Choosing one types into that terminal where it is (on the
// stage when it is the staged one), and opens Cmd + F there on that match,
// scrolled to it.
let everywhere = null;
let searchLib = null;
import('../lib/search.mjs')
  .then((m) => (searchLib = m))
  .catch((e) => ($('status').textContent = `search: ${e.message}`));
const ALL_PER_TERMINAL = 40;
const ALL_MAX = 300;
function rowsOf(term) {
  const buf = term.buffer.active;
  const rows = [];
  for (let y = 0; y < buf.length; y++) {
    const line = buf.getLine(y);
    // A blank for each picture cell, which keeps a match's column.
    rows.push({ text: plain(line?.translateToString(true) ?? ''), wrapped: !!line?.isWrapped });
  }
  return rows;
}
function openAll() {
  openMessage?.leave();
  if (!searchLib) return;
  if (finding) closeFind(false);
  everywhere = { results: [], at: 0, timer: null };
  $('all').hidden = false;
  $('all-q').select();
  $('all-q').focus();
  searchAll();
}
function closeAll(refocus = true) {
  clearTimeout(everywhere?.timer);
  everywhere = null;
  $('all').hidden = true;
  if (refocus) focusTyping();
}
function searchAll() {
  if (!everywhere) return;
  const q = $('all-q').value;
  const results = [];
  const groups = [];
  if (q) {
    for (const [i, id] of d.slots.entries()) {
      const t = id != null ? terms.get(id) : null;
      if (!t || results.length >= ALL_MAX) continue;
      const hits = searchLib.matches(searchLib.logicalLines(rowsOf(t.term)), q, Math.min(ALL_PER_TERMINAL, ALL_MAX - results.length));
      if (!hits.length) continue;
      groups.push({ id, place: placeAt(i), from: results.length, n: hits.length });
      hits.forEach((h, nth) => results.push({ id, nth, ...h }));
    }
  }
  everywhere.results = results;
  everywhere.at = 0;
  const c = (id) => cards.get(id) ?? { id };
  $('all-n').textContent = !q ? 'every terminal' : !results.length ? 'no match' : `${results.length}${results.length >= ALL_MAX ? '+' : ''} in ${groups.length} terminal${groups.length > 1 ? 's' : ''}`;
  $('all-list').innerHTML = groups
    .map((g) => {
      const head = `<div class="ag"><span class="sl">${g.place}</span><b>${esc(names.card(c(g.id), g.id))}</b>${folderMark(c(g.id), 0)}<span class="dim">${g.n >= ALL_PER_TERMINAL ? `first ${g.n}` : g.n}</span></div>`;
      const rows = results.slice(g.from, g.from + g.n).map((r, k) => {
        const sn = searchLib.snippet(r.text, r.at, q.length);
        return `<div class="ar" data-i="${g.from + k}">${esc(sn.before)}<mark>${esc(sn.hit)}</mark>${esc(sn.after)}</div>`;
      });
      return head + rows.join('');
    })
    .join('');
  markAll();
}
function markAll() {
  for (const el of $('all-list').querySelectorAll('.ar')) el.classList.toggle('on', Number(el.dataset.i) === everywhere?.at);
  $('all-list').querySelector('.ar.on')?.scrollIntoView({ block: 'nearest' });
}
// Types into the chosen match's terminal where it is (on the stage when it
// is the staged one); its find opens once the typing is there (pendingFind,
// the desk's next word).
let pendingFind = null;
function chooseAll(i) {
  const r = everywhere?.results[i];
  if (!r) return;
  const q = $('all-q').value;
  closeAll(false);
  pendingFind = { id: r.id, q, nth: r.nth, until: Date.now() + 3000 };
  if (r.id === d.stage && d.typing) window.desk.click(null, 'untype');
  // The topics view types into what it shows, and stages the rest.
  else if (r.id !== d.stage && r.id !== d.typing) window.desk.click(placeAt(d.slots.indexOf(r.id)), inTopics() && !isOpen(r.id) ? 'stage' : 'type');
  openPending();
}
// Once the typing is in its terminal and that terminal has drawn at the
// size it is shown at.
function openPending() {
  const p = pendingFind;
  if (!p) return;
  if (Date.now() > p.until) return void (pendingFind = null);
  if ((d.typing ?? d.stage) !== p.id || settling.has(p.id) || terms.get(p.id)?.el.classList.contains('hold')) return void setTimeout(openPending, 50);
  pendingFind = null;
  requestAnimationFrame(() => openFind(p.id, { q: p.q, nth: p.nth }));
}
$('all-q').addEventListener('input', () => {
  if (!everywhere) return;
  clearTimeout(everywhere.timer);
  everywhere.timer = setTimeout(searchAll, 80);
});
$('all-q').addEventListener('keydown', (e) => {
  if (!everywhere) return;
  const n = everywhere.results.length;
  if (e.key === 'Escape') closeAll();
  else if (e.key === 'Enter') chooseAll(everywhere.at);
  else if (e.key === 'ArrowDown' && n) (everywhere.at = (everywhere.at + 1) % n), markAll();
  else if (e.key === 'ArrowUp' && n) (everywhere.at = (everywhere.at - 1 + n) % n), markAll();
  else return;
  e.preventDefault();
});
$('all-list').addEventListener('mousedown', (e) => e.preventDefault());
$('all-list').addEventListener('click', (e) => {
  const row = e.target.closest('.ar');
  if (row) chooseAll(Number(row.dataset.i));
});

// Taken before the terminal's own key handling, in the capture phase.
document.addEventListener(
  'keydown',
  (e) => {
    if (!e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (!e.shiftKey && k === 'f') openFind();
    else if (e.shiftKey && k === 's') openAll();
    else return;
    e.preventDefault();
    e.stopPropagation();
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

// Typing with a stopped terminal in focus has nowhere to go: the main
// process says so. The window's own keys never get here.
addEventListener(
  'keydown',
  (e) => {
    if (finding || everywhere || openMessage?.typing() || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key.length !== 1 && e.key !== 'Enter' && e.key !== 'Backspace') return;
    if (cards.get(d.typing ?? d.stage)?.state === 'gone') window.desk.click(null, 'nowhere');
  },
  true,
);

window.desk.on('pty', async (m) => {
  await imagesLoaded;
  if (m.ev === 'ring') {
    const t = termFor(m.id);
    const { term } = t;
    term.reset();
    if (images) {
      t.pictures ??= images.reader();
      t.pictures.reset();
      // What a trimmed ring no longer holds, from the server, before the
      // cells the replay draws.
      t.pictures.add(m.pictures ?? []);
    }
    // Replayed at the sizes it was written at, each stretch at its own,
    // where the server knows them (lib/stage.mjs, ringSizes), else at the
    // pty's size now; then brought to the size it is shown at.
    const parts = m.sizes?.length ? m.sizes : [{ at: 0, cols: m.cols, rows: m.rows }];
    t.replaying = true;
    const next = (i) => {
      if (i >= parts.length) {
        t.replaying = false;
        drawImages(m.id);
        const z = sizeOf(m.id);
        if (z) term.resize(z.cols, z.rows);
        if (m.id === d.stage && m.id !== onStage) show();
        return;
      }
      term.resize(parts[i].cols, parts[i].rows);
      write(m.id, m.data.slice(i ? parts[i].at : 0, parts[i + 1]?.at ?? m.data.length), () => next(i + 1));
    };
    next(0);
  } else if (m.ev === 'data') {
    write(m.id, m.data);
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
  holdCards();
  if (d.stage !== onStage) show();
});

window.desk.on('desk', (next) => {
  const moved = next.stage !== d.stage || next.typing !== d.typing || !next.list !== !d.list;
  const split = (next.split ?? 0) !== (d.split ?? 0);
  const changed = next.view !== d.view;
  d = next;
  if (changed) changeView();
  else if (split) layout();
  if (moved) show();
  draw();
  if (!moved) return;
  // The first terminal laid out may be one that arrived before it was known to
  // be the stage's, and nothing else says to measure then.
  measure();
  openPending();
});

// The other view: the stage takes its size there, measured and said before
// the cards are, so no pty is sized for a view half drawn.
function changeView() {
  document.body.classList.toggle('topics', inTopics());
  // The stopped terminals' line lies over the stage in the topics view.
  if (inTopics()) $('bar-account').appendChild($('account'));
  else document.body.insertBefore($('account'), $('tip'));
  $('view-key').innerHTML = `${inTopics() ? 'Cards' : 'Topics'} <span class="k">${CMD} + o</span>`;
  layout();
  measure();
  fitStrip();
}
// The press leaves the focus where it is, with the typing.
$('view-key').addEventListener('mousedown', (e) => e.preventDefault());
$('view-key').addEventListener('click', () => window.desk.view());

window.desk.on('cards', (list) => {
  cards = new Map(list.map((c) => [c.id, c]));
  nameThem();
  for (const [id, t] of terms) t.el.classList.toggle('claude', cards.get(id)?.kind === 'claude');
  // A closed terminal's page terminal goes with it.
  for (const [id, t] of terms) {
    if (cards.has(id) || openMessage?.view(id)) continue;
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

function renamed() {
  nameThem();
  draw();
}
window.desk.on('names', (prefix) => {
  hidePrefix = prefix;
  renamed();
});
import('../lib/names.mjs')
  .then((m) => ((namesLib = m), renamed()))
  .catch((e) => ($('status').textContent = `names: ${e.message}`));

// The restore's account, or what is stopped (`gone`).
let account = null;
let notice = null;
let noticeHtml = null;
// The Hammerspoon line, once the tiles show it as a warning.
let keysWarned = null;
window.desk.on('account', (a) => {
  notice = a;
  drawNotice();
});
function drawNotice() {
  // `gone` carries the Hammerspoon line too, for a page without warnings.
  const gone = notice?.gone?.split(' · ').filter((part) => part !== keysWarned).join(' · ');
  const a = notice?.gone ? (gone ? { gone } : null) : notice;
  account = a?.gone ? null : a;
  $('account').hidden = !a;
  if (!a) return;
  const html = a.gone ? esc(a.gone) : `<span class="k">Restored ${esc(hhmm(a.at))}:</span> ${esc(a.line)} <span class="k">· click to hide</span>`;
  // Polled like the cards: an unchanged line is not drawn again.
  if (html !== noticeHtml) $('account').innerHTML = noticeHtml = html;
  $('account').title = a.gone ?? a.line;
}
$('account').addEventListener('click', () => {
  if (account) window.desk.click(null, 'account', account.at);
  else window.desk.click(null, 'bring-back');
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
window.desk.on('legend', ({ strip, move, arm, holder, newKey, closeKey, messageKey, stageKey, secondKey, pinKey, markKey, reviewKey, capsGo, capsSize }) => {
  const kbd = (k) => `<span class="kc"><span class="sym">${esc(k)}</span></span>`;
  const N = kbd('N');
  const armed = Object.entries(arm || {}).map(([k, what]) => `${CMD} + ${esc(k)}, ${esc(k)}: ${esc(what)}${what === 'update' && holder ? `, ${esc(holder)}: holder` : ''}`);
  // Each with its place in the row.
  const entries = [
    [0, `Ctrl + ${kbd(strip.symbol)}: hide`],
    [1, `Ctrl + ${N}: stage`],
    [4, `<span class="cards-only">click a card: to the stage</span><span class="topics-only">click a name: to the stage</span>`],
    // From a window that sends it: the Caps chords come through its socket.
    capsGo && [6.5, `<span class="cards-only">${esc(capsGo)}: type that way</span><span class="topics-only">Caps + s: into the topics</span>`],
    [5, `${esc(stageKey)}: to the stage, again: back`],
    [6, `Ctrl + (Shift +) Tab: next / previous`],
    [5.2, `${esc(secondKey)}: second stage on / off`],
    [2, `${esc(move.label)}, ${N} or drag a <span class="cards-only">head</span><span class="topics-only">name</span>: move`],
    [8, `${CMD} + ${esc(closeKey)} twice: close`],
    [7, `${CMD} + ${esc(newKey)}: new terminal`],
    messageKey && [7.5, `${CMD} + ${esc(messageKey)}: message to send`],
    [3, `<span class="cards-only">${OPT} + ${N}: type there</span><span class="topics-only">${OPT} + ${N}: stage</span>`],
    [5.5, `<span class="cards-only">${esc(pinKey)}: pin / unpin</span>`],
    capsSize && [6.6, `<span class="cards-only">${esc(capsSize)}: resize</span><span class="topics-only">Caps + Shift + h/s: width</span>`],
    markKey && [6.7, `${esc(markKey)}: 🔔 on / off`],
    reviewKey && [6.8, `${esc(reviewKey)}: suggestions`],
    ...armed.map((html) => [10, html]),
    [11, `${N}: the key whose Shift gives a place's number`],
  ].filter(Boolean);
  $('strip').innerHTML = entries
    .map(([at, html], need) => ({ html, at, need }))
    .sort((x, y) => x.at - y.at)
    .map(({ html, need }, i) => `<span class="e" data-need="${need}">${i ? '<span class="sep">·</span>' : ''}${html}</span>`)
    .join('');
  $('strip-off').innerHTML = `Ctrl + ${kbd(strip.symbol)} shows the keys`;
  draw();
  fitStrip();
});
function fitStrip() {
  const el = $('strip');
  const all = [...el.querySelectorAll('.e')];
  // One with nothing to say in this view goes, its separator with it.
  for (const e of all) e.hidden = [...e.children].some((x) => x.classList.contains('cards-only')) && e.querySelector('.topics-only') == null && inTopics();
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

// In the device's 12- or 24-hour clock, as the main process reads it (lib/clock.mjs).
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: look?.hourCycle });
const LABEL = { unknown: 'not known', idle: 'done', working: 'working', permission: 'asking you', choice: 'asking you', other: 'other', exited: 'stopped', editing: 'editing', asking: 'asking you', starting: 'starting again', shell: 'shell' };
// A stopped terminal says instead where it is on its way back (server.mjs,
// goneState); one spawned and not yet ready says that it is coming.
const BACK = { waiting: 'waiting to come back', coming: 'coming back', stopped: 'stopped', failed: 'not back' };
const onItsWay = (c) => c?.back === 'waiting' || c?.back === 'coming';
const stateLabel = (c) => (c.back === 'elsewhere' ? `running ${c.host ? `in ${c.host}` : 'outside the desk'}` : (BACK[c.back] ?? (c.cloud && cloudWords(c.cloud)) ?? LABEL[c.state] ?? c.state));

// A cloud session's state in words, with when (lib/cloud.mjs, stateWords).
let cloudLib = null;
import('../lib/cloud.mjs')
  .then((m) => ((cloudLib = m), draw()))
  .catch((e) => ($('status').textContent = `cloud: ${e.message}`));
function cloudWords(r) {
  const now = Date.now();
  const at = (t) => (new Date(t).toDateString() === new Date(now).toDateString() ? hhmm(t) : `${new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${hhmm(t)}`);
  return cloudLib?.stateWords(r, now, at);
}

// What was dropped into a card's session while it was not typed into: said
// on its card until it is typed into or staged (lib/desk.mjs, unmark).
function droppedNote(id) {
  const x = d.drops?.[id];
  if (!x) return '';
  const what = [x.files && `${x.files} file${x.files > 1 ? 's' : ''}`, x.texts && 'text'].filter(Boolean).join(' and ');
  return `<div class="t dropped"><span class="k">dropped in:</span> ${esc(what)} · click to go there</div>`;
}

// What a waiting move needs, and what the last step did, in words:
// { asking, html }, `asking` what waits for a key, or null. Said in the
// stage's head, which keeps its height, so nothing moves; in the topics view
// a question lies over the stage and the rest ends the sessions' line.
let saidTimer = null;
function said() {
  // A move acts on the terminal typed in (lib/desk.mjs, focusedId).
  const focused = d.typing ?? d.stage;
  if (d.moving) {
    const c = cards.get(focused);
    return { asking: true, html: `Move <b>${esc(names.card(c, focused))}</b> to: press a place's number · Esc cancels` };
  }
  // The main process words these whole.
  if (d.armed === 'restart' || d.armed === 'update' || d.armed === 'holder' || d.armed === 'close') return { asking: true, html: esc(d.armedText || '') };
  const left = d.said ? d.saidAt + 3000 - Date.now() : 0;
  // Typing still reaches the terminal while the restart looks it over.
  if (left <= 0) return d.restarting ? { asking: false, html: `restarting ${esc(d.restarting.name)}…${cards.get(d.restarting.id)?.held ? ' type once it is back' : ''}` } : null;
  clearTimeout(saidTimer);
  saidTimer = setTimeout(draw, left + 50);
  return { asking: false, html: esc(d.said) };
}
function moveLine() {
  const s = said();
  return s ? `<span class="say${s.asking ? ' asking' : ''}">${s.html}</span>` : '';
}

// Why a restart would be worth it, or that one just happened or failed:
// [short, whole], or null.
function restartHint(c) {
  if (c.restartFailed) return [`restart failed at ${hhmm(c.restartFailed.at)}`, c.restartFailed.why];
  if (c.restarted) return [`restarted ${staleShort(c.restarted.reason)} at ${hhmm(c.restarted.at)}`, c.restarted.reason];
  if (c.stale) return [`restart ${staleShort(c.stale[0])}`, c.stale.join('\n')];
  return c.configChanged ? ['config changed', configTip(c)] : null;
}

// The ids of the open cards that show their terminal's screen (putCards).
const live = new Set();

// A terminal changing size shows its last frame until its program has
// drawn at the new size, on the stage: in between, the page's terminal
// holds the old screen cut or padded to the new size. Without this, each
// step was a frame of its own, a flash on every change of typing or
// staging. A terminal coming into a card has the stage's size until its pty
// takes the card's, and is hidden until it has drawn at it (holdCards);
// one already in its card shows its resize as a terminal does. `settling`: terminals resized here whose program has not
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
  holdCards();
  if (id === d.stage && id !== onStage) show();
}
// A boolean always: the class `hold` is toggled by it, and
// classList.toggle takes undefined for no force at all, which would switch
// the class on for a terminal already at its card's size.
function holding(id) {
  if (settling.has(id)) return true;
  const t = terms.get(id)?.term;
  const f = cardFits.get(id);
  const c = cards.get(id);
  const want = f && cardSize(f);
  if (!t || !want || c?.state === 'exited' || c?.state === 'gone' || (t.cols === want.cols && t.rows === want.rows)) {
    waiting.delete(id);
    return false;
  }
  if (!waiting.has(id)) {
    waiting.set(id, Date.now());
    setTimeout(holdCards, WAIT_MS + 20);
  }
  return Date.now() - waiting.get(id) < WAIT_MS;
}
// A terminal new to its card stays hidden while it holds, or until its card
// has been measured, at most WAIT_MS; from then on it shows as it changes.
function holdCards() {
  for (const [id, t] of terms) {
    if (!t.fresh) continue;
    const wait = (!cardFits.has(id) || holding(id)) && Date.now() - t.placedAt < WAIT_MS;
    t.el.classList.toggle('hold', wait);
    if (wait) setTimeout(holdCards, 60);
    else {
      t.fresh = false;
      // Drawn anew once shown, as the stage's is (show): what it wrote
      // while hidden or moving is on its rows.
      t.term.refresh(0, t.term.rows - 1);
    }
  }
}

// Every open card's screen is checked while the window shows: one that has
// text and shows none of it is put right (repairCard) and noted
// (card-blank in events.log) with what tells the causes apart, once until
// it shows again (card-shown). A blank must last from one check to the
// next, so a frame still to come is none; a terminal with no text at all,
// which its program may have cleared, must for longer, and is only noted.
const CARD_CHECK_MS = 1500;
const EMPTY_CHECKS = 4;
const blankFor = new Map();
// Why the card of `id` shows none of its terminal's screen, or null:
//   unplaced  the terminal is not in its card
//   hidden    it is there, laid out unseen (the class `hold`, or a style)
//   outside   less than half of what the card has room for is within it
//   covered   another terminal lies over it
//   empty     its own buffer holds no text (its program's output lost, or
//             a cleared screen)
//   undrawn   most rows with text are not drawn, or the renderer is paused,
//             its rows left as they were
function blankWhy(id, view, m) {
  const t = terms.get(id);
  if (t.el.parentElement !== view) return id === onStage ? null : 'unplaced';
  if (t.fresh && Date.now() - t.placedAt < 2 * WAIT_MS) return null;
  if (!t.el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return 'hidden';
  if (m.shown < Math.min(m.termH, m.viewH) / 2) return 'outside';
  const box = view.getBoundingClientRect();
  const over = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('.term');
  if (over && over !== t.el) return 'covered';
  if (!m.text) return 'empty';
  return m.paused || m.drawn < m.text / 2 ? 'undrawn' : null;
}
function cardLook(id, view) {
  const t = terms.get(id);
  const b = t.term.buffer.active;
  let text = 0;
  for (let y = 0; y < t.term.rows; y++) if (b.getLine(b.viewportY + y)?.translateToString(true).trim()) text++;
  const rowEls = [...(t.el.querySelector('.xterm-rows')?.children ?? [])];
  const box = t.el.getBoundingClientRect();
  const at = view.getBoundingClientRect();
  return {
    size: `${t.term.cols}x${t.term.rows}`,
    want: sizes[id] ? `${sizes[id].cols}x${sizes[id].rows}` : null,
    buffer: b.type,
    baseY: b.baseY,
    viewportY: b.viewportY,
    cursorY: b.cursorY,
    text,
    drawn: rowEls.filter((r) => r.textContent.trim()).length,
    rowEls: rowEls.length,
    paused: t.term._core?._renderService?._isPaused,
    sync: t.term.modes.synchronizedOutputMode,
    hold: t.el.classList.contains('hold'),
    fresh: t.fresh,
    termH: Math.round(box.height),
    viewH: Math.round(at.height),
    shown: Math.round(Math.max(0, Math.min(box.bottom, at.bottom) - Math.max(box.top, at.top))),
  };
}
function checkCard(id, view) {
  const look = cardLook(id, view);
  const why = blankWhy(id, view, look);
  const was = blankFor.get(id);
  if (!why) {
    blankFor.delete(id);
    if (was?.noted) window.desk.note('card-shown', { id, why: was.why });
    return;
  }
  const b = was ?? { checks: 0, noted: false };
  blankFor.set(id, b);
  b.why = why;
  b.checks++;
  if (b.checks < (why === 'empty' ? EMPTY_CHECKS : 2)) return;
  if (!b.noted) window.desk.note('card-blank', { id, why, ...look });
  b.noted = true;
  if (why !== 'empty') repairCard(id);
}
// Put in its card, shown, and every row drawn anew. A paused renderer draws
// only once its element comes into view, so that one is taken out of the
// layout for a frame.
function repairCard(id) {
  const t = terms.get(id);
  placeTerms();
  t.fresh = false;
  t.el.classList.remove('hold');
  t.el.parentElement.scrollTop = 0;
  const draw = () => t.term.refresh(0, t.term.rows - 1);
  draw();
  if (!t.term._core?._renderService?._isPaused) return;
  t.el.style.display = 'none';
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      t.el.style.display = '';
      draw();
      if (id === d.typing) focusTyping();
    }),
  );
}
setInterval(() => {
  if (document.hidden) return;
  for (const id of blankFor.keys()) if (!cardEls.get(id)?.view) blankFor.delete(id);
  for (const [id, { view }] of cardEls) if (view && terms.has(id)) checkCard(id, view);
}, CARD_CHECK_MS);

// The columns and rows each open card's terminal fits, at the terminal's
// own cell, measured once the cards are drawn or the column changes size,
// and sent to the main process, which gives the pty that size while its
// card is where it is shown. A pty is given at least 20 columns and 5 rows,
// as on the stage (lib/stage.mjs, fit); a smaller card shows its bottom
// rows, where a shell's prompt and Claude Code's prompt box are.
const cardFits = new Map();
// The room around a card's terminal (style.css, .live > .term).
const CARD_PAD = { x: 6, y: 4 };
const cardSize = (fits) => ({ cols: Math.max(20, fits.cols), rows: Math.max(5, fits.rows) });
// What a card needs of the column (lib/desk.mjs, crowded). Open: its head
// and edges, and twelve rows, since Claude Code's prompt box, what stands
// over and under it and a list of agents take up to ten. Closed: its head
// and one line under it (style.css, .card).
const OPEN_ROWS = 12;
const OPEN_EDGES = 37 + 2 * CARD_PAD.y;
const CLOSED_HEIGHT = 53;
const CARD_GAP = 6;
let roomSent = null;
function sendRoom(cell) {
  const height = $('places').clientHeight;
  if (!(cell?.height > 0 && height > 0)) return;
  const room = { height, open: Math.ceil(OPEN_ROWS * cell.height) + OPEN_EDGES, closed: CLOSED_HEIGHT, gap: CARD_GAP };
  const json = JSON.stringify(room);
  if (json === roomSent) return;
  roomSent = json;
  window.desk.room?.(room);
}
let cardsSent = null;
function measureCards() {
  const next = {};
  cardFits.clear();
  const any = terms.get(d.stage) ?? terms.values().next().value;
  const cell = any && cellSize(any.term);
  sendRoom(cell);
  for (const el of document.querySelectorAll('[data-live]')) {
    const w = el.clientWidth - 2 * CARD_PAD.x;
    const h = el.clientHeight - 2 * CARD_PAD.y;
    if (!(cell && w > 0 && h > 0 && cell.width > 0 && cell.height > 0)) continue;
    const fits = { cols: Math.floor(w / cell.width), rows: Math.floor(h / cell.height) };
    cardFits.set(el.dataset.live, fits);
    next[el.dataset.live] = cardSize(fits);
  }
  const json = JSON.stringify(next);
  if (json !== cardsSent) {
    cardsSent = json;
    window.desk.cardSizes(next);
  }
  sendLevel();
  holdCards();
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

// Which cards are open (lib/desk.mjs, isOpen); until it has loaded, the
// ones typed into or kept open.
let deskLib = null;
import('../lib/desk.mjs')
  .then((m) => ((deskLib = m), draw(), shareColumn()))
  .catch((e) => ($('status').textContent = `desk: ${e.message}`));
const isOpen = (id) => (deskLib ? deskLib.isOpen(d, id) : id === d.typing || d.open.includes(id));

// A session's warmth, marked by a dot (style.css, .heat): with `words`, as
// the stage's head says it, else what its tip says on hover. A cloud
// session, which has none, has its state's dot instead (topics.css, .dot).
function heatMark(c, words = false) {
  if (c?.kind === 'cloud') return `<i class="dot${{ working: ' works', idle: '' }[c.state] ?? ' unknown'}" data-tip="${esc(stateLabel(c))}"></i>`;
  if (c?.kind !== 'claude' || !c.heat) return '';
  const until = c.warmUntil ? hhmm(c.warmUntil) : null;
  const say = c.heat === 'running' ? (c.heatWhy ? `running: ${c.heatWhy}` : 'running') : c.heat === 'warm' ? `warm${until ? ` until ${until}` : ''}` : 'cold';
  const title = c.heat === 'running' ? (c.heatWhyLong ?? say) : c.heat === 'warm' ? `warm: its prompt cache lasts until ${until}` : until ? `cold: its prompt cache ran out at ${until}` : 'cold: no model call to tell its cache by';
  const dot = `<span class="heat ${c.heat}" data-tip="${esc(title)}"></span>`;
  return words ? `${dot}<span class="dim heat-say" data-drop="4">${esc(say)}</span>` : dot;
}

// A draft's start, for its card's line: its first line with text, marked
// as going on where more follows; the line's own width cuts the rest.
function draftStart(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines[0] ?? '') + (lines.length > 1 ? ' …' : '');
}

// A card's pin, at the end of its head (lib/desk.mjs, toggleOpen): a click
// pins the card, which opens it, or unpins it, which closes it unless the
// typing is in it. Filled is pinned, an outline not. Shown while the pointer
// is over the card, and always on a pinned card and the card typed into. A
// pinned card shows its head alone while another takes the column
// (lib/desk.mjs, taking), still marked pinned. The second stage's is pinned
// by being it, and a click ends it.
const PIN_SVG = '<svg viewBox="0 0 16 16"><path d="M4.5 1.5h7v1.4l-1.2.9v3.4l2.2 2.1v1.5h-9V9.3l2.2-2.1V3.8l-1.2-.9z"/><path d="M8 10.8v4.4"/></svg>';
function foldMark(place, open, chosen, typing, second) {
  const key = typing && place >= 0 && place <= 9 ? ` · ${OPT} + ${place}` : '';
  const folded = chosen && !open && !typing;
  const tipText = second ? 'the second stage: click to end it and unpin the card' : typing ? (chosen ? 'pinned: stays open; click to unpin' : 'closes when you leave it; click to pin') : folded ? 'pinned, folded while another card needs the room: click to unpin' : chosen ? 'pinned: click to unpin and close' : open ? 'open: click to close' : 'closed: click to pin it open';
  return `<span class="fold${chosen || typing ? ' on' : ''}${chosen ? ' pinned' : ''}" data-fold data-tip="${esc(tipText + key)}">${PIN_SVG}</span>`;
}

// A pin, an unpin or a close by its key (lib/desk.mjs, pinNote), said in
// the middle of its card for a moment, in the look and timing of the
// notice Cmd + Opt + r shows over a Ghostty tab (Hammerspoon's hs.alert in
// its default style, hammerspoon/init.lua): white on 75% black in a white
// outline, two seconds, fading in and out over 0.15 s. Its text is sized
// for a card rather than a screen. It sits over the card rather than in
// it, so a closed card's head-sized box shows it whole, and takes no
// pointer and never the focus.
const PIN_WORDS = { 'pinned-cards': 'Pinned: shows in the cards view', pinned: 'Pinned: stays open', 'pinned-folded': 'Pinned: opens when the column is free', 'pinned-crowded': 'Pinned: stays open where there is room', unpinned: 'Unpinned: closes when you leave it', closed: 'Unpinned: closed', 'no-suggestions': 'No suggestions waiting' };
const PIN_NOTE_MS = 2000;
let pinShown = null;
let pinTimer = null;
function pinNote() {
  const el = $('pin-note');
  const n = d.pinNote;
  // The review key's word on a staged editor goes over the stage.
  const card = n && (n.id === d.stage && n.what === 'no-suggestions' ? $('stage-wrap') : cardEls.get(n.id)?.el);
  const left = n ? d.pinNoteAt + PIN_NOTE_MS - Date.now() : 0;
  if (!card || !PIN_WORDS[n.what] || left <= 0) return void el.classList.remove('on');
  if (pinShown !== d.pinNoteAt) {
    pinShown = d.pinNoteAt;
    el.textContent = PIN_WORDS[n.what];
    clearTimeout(pinTimer);
    pinTimer = setTimeout(() => el.classList.remove('on'), left);
  }
  const box = card.getBoundingClientRect();
  el.style.maxWidth = `${Math.max(160, box.width - 24)}px`;
  el.style.left = `${box.left + box.width / 2}px`;
  el.style.top = `${box.top + box.height / 2}px`;
  el.classList.add('on');
}

// A tip, shown at once on hover over anything with `data-tip` (a warmth dot,
// a pin), in the window's own style: a native title waits a second or so. A
// message's, which covers the cards beside it, waits until the pointer rests.
// Under the element, or over it where the window ends; gone on leaving it
// or a press. A redraw that replaces it moves the tip to its successor
// under the pointer.
const SAID_AFTER_MS = 400;
let tipFor = null;
let tipTimer = null;
let pointer = null;
// A card's message has one only where the card cuts it.
const tipAt = (el) => {
  const at = el?.closest?.('[data-tip]') ?? null;
  return at?.matches('.last') && at.scrollHeight <= at.clientHeight + 1 ? null : at;
};
function tip(el, { wait = !!el?.matches('.last') } = {}) {
  clearTimeout(tipTimer);
  tipFor = el;
  $('tip').hidden = true;
  if (!el) return;
  if (wait) tipTimer = setTimeout(() => showTip(el), SAID_AFTER_MS);
  else showTip(el);
}
function showTip(el) {
  const t = $('tip');
  t.textContent = el.dataset.tip;
  const box = el.getBoundingClientRect();
  // A message's is as wide as its card.
  const said = el.matches('.last');
  t.classList.toggle('said', said);
  t.style.width = said ? `${el.closest('.card').offsetWidth}px` : '';
  const fits = said && deskLib?.tipLines({ top: box.top, bottom: box.bottom, height: window.innerHeight, line: lineOf(t), shown: Math.round(box.height / lineOf(el)) });
  if (said && !fits) return;
  if (said) t.style.setProperty('--lines', fits.lines);
  t.hidden = false;
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  const below = said ? fits.below : box.bottom + 6 + h <= window.innerHeight;
  t.style.left = `${Math.max(6, Math.min(window.innerWidth - w - 6, box.left + box.width / 2 - w / 2))}px`;
  t.style.top = `${below ? box.bottom + 6 : box.top - 6 - h}px`;
}
document.addEventListener('mouseover', (e) => {
  pointer = { x: e.clientX, y: e.clientY };
  const el = drag ? null : tipAt(e.target);
  if (el !== tipFor) tip(el);
});
document.addEventListener('mousedown', () => tip(null), true);
const tipMoved = new MutationObserver(() => {
  if (!tipFor || tipFor.isConnected) return;
  tip(pointer && tipAt(document.elementFromPoint(pointer.x, pointer.y)), $('tip').hidden ? {} : { wait: false });
});
for (const id of ['places', 'stage-head', 'line', 'tiles']) tipMoved.observe($(id), { childList: true, subtree: true });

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
  return kind === 'account' ? 'for another account' : kind === 'shell' ? 'for a changed shell' : kind === 'config' ? 'for a changed config' : `for ${kind}`;
}

// A shell's or an editor's config changed since it started (lib/configs.mjs):
// what changed, and what takes it in, for the tip on its mark. An editor
// restarts on its own once left alone, and says what it waits for.
function configTip(c) {
  const files = c.configChanged.files;
  const what = `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''} changed since it started.`;
  if (c.kind !== 'editor') return `${what} A new terminal, or exec $SHELL -l in this one, takes it in.`;
  const waits = c.configChanged.waits;
  return `${what} It restarts on its own, on the same file and view, once left alone${waits ? `; waiting: ${waits}` : ''}. ${CMD} + r, r restarts it now.`;
}

// In a shell's or an editor's head, dim, the first part to go: its config
// changed, or an editor restarted for that, the why in the tip.
function configMark(c) {
  if (c.restarted) return `<span class="folder" data-drop="0" data-tip="${esc(c.restarted.reason)}">restarted ${esc(hhmm(c.restarted.at))}</span>`;
  if (!c.configChanged) return '';
  return `<span class="folder" data-drop="0" data-tip="${esc(configTip(c))}">config changed</span>`;
}

// The stage's head is one line, and so is a card's. Where one has no room,
// its parts go whole, the least needed first (data-drop: on the stage what a
// restart would bring, the folder, the seat, the warmth in words, the state;
// on a card the folder, then the seat), never cut mid-word; the place, the
// name and what is being done stay.
function fit(el) {
  const parts = [...el.querySelectorAll('[data-drop]')].sort((a, b) => a.dataset.drop - b.dataset.drop);
  for (const p of parts) p.hidden = false;
  el.classList.add('fitting');
  for (const p of parts) {
    if (el.scrollWidth <= el.clientWidth) break;
    p.hidden = true;
  }
  el.classList.remove('fitting');
}
// What an armed key asks is never cut either: too long for the head, it
// hangs under it, over the stage's first rows, on as many lines as it needs.
function fitHead() {
  const el = $('stage-head');
  const asking = el.querySelector('.say.asking');
  asking?.classList.remove('under');
  fit(el);
  if (!asking || asking.scrollWidth <= asking.clientWidth) return;
  asking.classList.add('under');
  fit(el);
}
const fitCardHeads = () => {
  for (const h of $('places').querySelectorAll('.card .h')) fit(h);
};
new ResizeObserver(fitHead).observe($('stage-head'));
new ResizeObserver(fitCardHeads).observe($('places'));

const lineOf = (el) => parseFloat(getComputedStyle(el).lineHeight);

// The closed cards' heights while no card is open (lib/desk.mjs, shareLines),
// set when they are due (heightsDue) and once as the window loses the focus.
// In between, a new message is shown in the height its card has.
let sharedFor = null;
// Since when the window has been out of focus and unused, or null in focus.
let quietSince = document.hasFocus() ? null : Date.now();
const heightsWait = (changed = false) => !deskLib?.heightsDue({ changed, overflows: $('places').scrollHeight > $('places').clientHeight, hidden: document.hidden, quietSince, now: Date.now() });
function shareColumn() {
  const box = $('places');
  const els = [...cardEls].map(([id, c]) => ({ id, el: c.el, open: !!c.view, room: c.el.querySelector('.last-room') }));
  const key = JSON.stringify([box.clientWidth, box.clientHeight, ...d.slots, ...els.map((x) => [x.id, x.open, !!x.room])]);
  if (!heightsWait(key !== sharedFor)) {
    sharedFor = key;
    if (quietSince != null) quietSince = Date.now();
    for (const { el } of els) el.style.minHeight = '';
    const rooms = els.some((x) => x.open) ? [] : els.filter((x) => x.room);
    // Read them all before writing: a write in between lays the page out anew.
    const bottom = Math.max(...els.map((x) => x.el.getBoundingClientRect().bottom));
    const now = rooms.map(({ id, el, room }) => {
      const line = lineOf(room);
      return { line, height: el.getBoundingClientRect().height, want: Math.round(room.firstChild.scrollHeight / line), needsYou: cards.get(id)?.needsYou, since: cards.get(id)?.since };
    });
    const free = rooms.length && Math.floor((box.getBoundingClientRect().bottom - bottom) / now[0].line);
    deskLib.shareLines(now, rooms.length + free).forEach((n, i) => {
      if (n > 1) rooms[i].el.style.minHeight = `${now[i].height + (n - 1) * now[i].line}px`;
    });
  }
  // As many lines as its card has room for, the last one ending in "…" where
  // there is more.
  const rooms = els.map((x) => x.room).filter(Boolean);
  const lines = rooms.map((el) => Math.floor((el.getBoundingClientRect().height + 0.5) / lineOf(el)));
  rooms.forEach((el, i) => el.style.setProperty('--lines', Math.max(1, lines[i])));
}
new ResizeObserver(shareColumn).observe($('places'));
const shareAnew = () => ((sharedFor = null), shareColumn(), measureCardsSoon());
addEventListener('blur', () => ((quietSince = Date.now()), shareAnew()));
addEventListener('focus', () => (quietSince = null));
document.addEventListener('visibilitychange', () => document.hidden && shareAnew());
// A pointer over a window out of focus is use too: its click would hit what
// had moved under it.
for (const ev of ['mousemove', 'mousedown', 'wheel', 'keydown']) addEventListener(ev, () => quietSince != null && (quietSince = Date.now()), { capture: true, passive: true });

// A terminal's folder in short (lib/folder.mjs), dim beside its name, and
// a session's seat (w1, w2) after it.
const folderMark = (c, drop) => (c.folder ? `<span class="folder" data-drop="${drop}">${esc(c.folder)}</span>` : '');
const seatMark = (c, drop) => (c.seat ? `<span class="folder seat" data-drop="${drop}" data-tip="${esc(`on seat ${c.seat}`)}">${esc(c.seat)}</span>` : '');
// How long a warm session stays warm, in its card's state.
const warmFor = (c) => (c.kind === 'claude' && c.heat === 'warm' && c.warmUntil ? ` · warm until ${hhmm(c.warmUntil)}` : '');

// The 🔔 ahead of a terminal's name while it is marked: it rang where the
// owner did not see it, or they put it on by hand (Caps + b).
const bellMark = (id) => (d.rung?.includes(id) ? '<span class="bell">🔔</span> ' : '');

// Over the stage while its terminal is stopped, where there is no screen to
// show: where it is on its way back, or how to bring it.
function stageNote(c) {
  const gone = c?.state === 'gone';
  $('stage-note').hidden = !gone;
  if (!gone) return;
  const hint = onItsWay(c) ? 'What you type here goes nowhere until it is back.' : `${CMD} + r brings every stopped terminal back · ${CMD} + w, ${CMD} + w closes this one.`;
  put('stage-note', `<b>${esc(names.card(c))}</b><div>${esc(c.now)}</div><div class="dim">${hint}</div>`);
}

function draw() {
  const staged = cards.get(d.stage);
  const at = d.slots.indexOf(d.stage);
  const n = at < 0 ? '' : placeAt(at);
  const hint = staged ? restartHint(staged) : null;
  // The cards the topics view shows in its topics' place; null in the cards
  // view, which has one per place.
  const beside = inTopics() ? (deskLib?.panelCards(d) ?? []) : null;
  document.querySelector('main').classList.toggle('beside', !!beside?.length);
  // A cloud session's dot comes before its name, as on the line over the
  // topics; a warmth and its words come after the state.
  const cloudDot = staged?.kind === 'cloud' ? heatMark(staged) : '';
  const head = staged
    ? `<span class="sl">${esc(n)}</span>${cloudDot}<b>${bellMark(d.stage)}${esc(names.card(staged))}</b>${folderMark(staged, 2)}${seatMark(staged, 3)}<span data-drop="5">${esc(stateLabel(staged))}</span>${cloudDot ? '' : heatMark(staged, true)}${hint ? `<span class="dim" data-drop="1" title="${esc(hint[1])}">${esc(hint[0])}</span>` : ''}`
    : '<span>nothing on the stage</span>';
  // The topics count these; the cards have only this.
  const n2 = beside ? 0 : (openMessage?.toSend() ?? 0);
  const toSend = n2 ? `<span class="to-send" data-drop="4" title="Messages to send: ${CMD} + n opens the first">${n2} to send</span>` : '';
  if (put('stage-head', head + toSend + moveLine())) fitHead();
  // Where the typing is shows by the outline alone, on the stage as on a
  // card.
  // With no card beside it there is nowhere else the typing could be.
  $('stage-wrap').classList.toggle('typing', !d.typing && !d.list && !openMessage?.typing() && d.stage != null && staged?.state !== 'gone' && (beside?.length !== 0 || !!openMessage?.shown()));
  stageNote(staged);
  $('strip').hidden = !d.strip;
  $('strip-off').hidden = !!d.strip;

  // A place gets a card when a terminal is in it; an empty one keeps its
  // number and key, and shows nothing. The column is in place order, 0 after
  // 9, whatever runs in the terminals.
  const items = d.slots.filter((id) => id != null && (!beside || beside.includes(id))).map((id) => {
    const place = placeAt(d.slots.indexOf(id));
    const cls = ['card'];
    const c = cards.get(id);
    // A height given with Caps + Shift + t/n, half as much again per step
    // (lib/desk.mjs, height): style.css multiplies a card's share by it. A
    // card with the column to itself has all of it, and the topics view
    // shares evenly.
    const grow = d.heights?.[id] && !beside && !deskLib?.alone(d, id) ? String(1.5 ** d.heights[id]) : '';
    const item = (html, screen = false) => ({ id, place, cls: cls.join(' '), html, screen, grow });
    if (!c) return item(`<div class="h"><span class="sl">${place}</span><b>${esc(id)}</b></div>`);
    const name = esc(names.card(c));
    const kept = c.unrestored ? `<div class="t kept"><span class="k">not put back:</span> ${esc(c.unrestored)}</div>` : '';
    // A cloud session's words say when.
    const since = c.since && c.kind !== 'cloud' ? ` since ${hhmm(c.since)}` : '';
    if (id === d.stage) {
      cls.push('staged');
      // A move takes the terminal typed in: the staged one only when no
      // card is typed into.
      if (d.moving && !d.typing) cls.push('moving');
      return item(`<div class="h"><span class="sl">${place}</span>${heatMark(c)}<b>${bellMark(id)}${name}</b><span class="st">${c.back ? esc(stateLabel(c)) : 'on the stage'}</span></div>${kept}`);
    }
    if (c.needsYou) cls.push('needs');
    // Marked with 🔔 until seen (lib/desk.mjs, unmark).
    const bell = bellMark(id);
    // Red is for what failed or ended; one that waits to be asked for is
    // only quieter.
    if (c.state === 'exited' || c.back === 'failed') cls.push('exited');
    else if (c.state === 'gone' && !onItsWay(c)) cls.push('off');
    const typing = d.typing === id;
    // Open: its terminal's screen, the open cards sharing the room; closed:
    // its head, and a session's last message (lib/desk.mjs, isOpen). One
    // gone with the holder has no screen to show, and shows what it said.
    const open = isOpen(id);
    const screen = open && c.state !== 'gone';
    const folded = !open && !!deskLib?.taking(d);
    const second = d.second === id;
    const chosen = second || d.open.includes(id);
    cls.push(screen ? 'open' : 'closed');
    if (second) cls.push('second');
    if (typing) cls.push('typing');
    if (typing && d.moving) cls.push('moving');
    // A "now" that changed is caught by the eye once, its two flashes
    // (style.css, .fresh) left to run through the draws that follow.
    const prev = seenNow.get(id);
    if (prev && prev.now !== c.now) prev.at = c.needsYou ? Date.now() : 0;
    if (!prev) seenNow.set(id, { now: c.now, at: 0 });
    else prev.now = c.now;
    if (Date.now() - (seenNow.get(id).at || -Infinity) < FRESH_MS) cls.push('fresh');
    // Text left in its prompt box: marked in the head. Never logged.
    const draftMark = c.unsent ? '<span class="draft-mark">✎ draft</span>' : '';
    // Quiet: why a restart would be worth it, or that one just happened. A
    // restart that failed says why, as kept text does.
    const failed = c.restartFailed ? `<div class="t kept"><span class="k">${c.restartFailed.auto ? 'automatic ' : ''}restart failed:</span> ${esc(c.restartFailed.why || 'no reason given')}</div>` : '';
    const note = c.restarted
      ? `<div class="t dim" title="${esc(c.restarted.reason)}">restarted ${esc(staleShort(c.restarted.reason))} at ${esc(hhmm(c.restarted.at))}</div>`
      : c.stale
        ? `<div class="t dim" title="${esc(c.stale.join('\n'))}">restart ${esc(staleShort(c.stale[0]))}${c.stale.length > 1 ? ` (+${c.stale.length - 1})` : ''}</div>`
        : '';
    // Nothing typed into a cloud session's goes anywhere.
    const st = `${second ? 'second stage · ' : ''}${typing && c.kind !== 'cloud' ? 'typing here' : stateLabel(c)}`;
    const fold = foldMark(place, open, chosen, typing, second);
    // A stopped one has no screen, and says why and that a click brings it back.
    const now = c.state === 'gone' ? `<div class="t now"><span class="k">now:</span> ${esc(c.now)}</div>` : '';
    if (c.kind === 'shell' || c.kind === 'editor') {
      const asks = !now && c.needsYou ? `<div class="t now"><span class="k">asks:</span> ${esc(c.now)}</div>` : '';
      const head = `<div class="h"><span class="sl">${place}</span><b>${bell}${name}</b>${folderMark(c, 1)}<span class="st">${esc(st)}</span>${configMark(c)}${fold}</div>`;
      return item(`${head}${now || asks}${droppedNote(id)}${failed}`, screen);
    }
    const head = `<div class="h"><span class="sl">${place}</span>${heatMark(c)}<b>${bell}${name}</b>${folderMark(c, 1)}${seatMark(c, 2)}${draftMark}<span class="st">${esc(st)}${typing ? '' : since}${c.heatWhy && !typing ? ` · ${esc(c.heatWhy)}` : ''}${esc(warmFor(c))}</span>${fold}</div>`;
    // As many lines as the card has room for (shareColumn), and more in a tip
    // on hover where that cuts it. A screen says what its last message was and
    // what it does now, and a card folded by another that has the column
    // leaves it the room.
    const said = c.message ?? c.last;
    const last = screen || folded ? '' : `<div class="last-room"><div class="t last"${said ? ` data-tip="${esc(said)}"` : ''}><span class="k">last:</span> ${said ? esc(said) : '<span class="dim">no message yet</span>'}</div></div>`;
    return item(`${head}${last}${now}${droppedNote(id)}${kept}${failed}${folded ? '' : note}`, screen);
  });
  // A column that changed is measured at once, so a live view shows the
  // rows that fit it from its first frame, and the ptys take their new
  // sizes without waiting.
  if (putCards(items) || !heightsWait()) {
    shareColumn();
    placeTerms();
    measureCards();
    fitCardHeads();
    placeFind();
  }
  window.drawTopics?.();
  markDrag();
  pinNote();
}

// The cards, kept by their terminal's id: each is changed only where its
// drawing changed (its classes, its place, its text), and moved only when
// the order changed, so an unchanged card is left alone and a live view is
// the same element from draw to draw, keeping its last frame and a
// selection in it. A card's text sits in a `display: contents` box, so its
// lines and its live view stay the card's own rows. Returns whether
// anything changed, which can change every card's height.
const cardEls = new Map();
// A card going takes no terminal with it: back to the stage, unseen, until
// placeTerms puts it where it is shown.
function rescue(el) {
  for (const t of el.querySelectorAll('.term')) {
    t.classList.remove('carded', 'hold');
    $('stage').appendChild(t);
  }
}
function putCards(items) {
  const box = $('places');
  const keep = new Set(items.map((x) => x.id));
  let changed = false;
  for (const [id, c] of cardEls) {
    if (keep.has(id)) continue;
    rescue(c.el);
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
      c.view.className = 'live';
      c.view.dataset.live = x.id;
      c.el.appendChild(c.view);
    } else if (!x.screen && c.view) {
      rescue(c.view);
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

// A click on a card puts its terminal on the stage, as Ctrl + its place
// does, but in the terminal an open card shows, where it types
// (lib/input.mjs, cardClick); a click on the stage comes back from a card. A drag (a
// selection, in the card's text or its terminal) is no click.
// It acts on the card the press started on (lib/input.mjs, clickTarget),
// taken at the release rather than from the browser's click: a click
// changes what is staged or typed into and the column's heights with it, so
// another card can slide under the pointer before the next press; and the
// column is drawn anew whenever a card's text changes, which can replace
// the element pressed before it is released.
let pressed = null;
// What the last click sent did: { id, kind }.
let acted = null;
// Ahead of everything a stray press must not reach: the cards, and the
// topics view's line, bars and topics.
addEventListener(
  'mousedown',
  (e) => {
    if (e.button !== 0) return;
    if (e.detail === 1) return void (acted = null);
    const el = e.target.closest?.('.card, #line .s, #stage-asks [data-place], #topics [data-place]');
    if (!input?.strayPress({ detail: e.detail, last: acted, id: el ? idAt(Number(el.dataset.place)) : null })) return;
    e.preventDefault();
    e.stopPropagation();
    pressed = null;
  },
  true,
);
$('places').addEventListener('mousedown', (e) => {
  if (e.button !== 0) return void (pressed = null);
  const el = e.target.closest('.card');
  const id = el ? idAt(Number(el.dataset.place)) : null;
  const head = !!el && e.clientY <= (el.querySelector('.h')?.getBoundingClientRect().bottom ?? 0);
  pressed = el ? { id, head, pin: !!e.target.closest('[data-fold]'), open: !!el.querySelector('.live'), x: e.clientX, y: e.clientY } : null;
  // A press on a head is a click or a move of the card: it selects nothing,
  // and leaves the focus where it is.
  if (head) {
    e.preventDefault();
    selecting = null;
    getSelection().removeAllRanges();
  }
  // A card's terminal takes its own presses, as the stage's does.
  else if (!e.target.closest('.term')) startSelect(e);
}, true);

// A card dragged by its head to another card's place trades places with it,
// as Cmd + m and that place's key do; let go elsewhere, or Esc, leaves it.
// `drag`: the card's terminal and the place it would take now.
let drag = null;
const pointOf = (e) => ({ x: e.clientX, y: e.clientY });
// A card, or its terminal's name in the topics view's line.
const DRAGGED = '#places .card, #line .s';
function landingAt(id, e) {
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest(DRAGGED);
  return input.landing(placeAt(d.slots.indexOf(id)), over ? Number(over.dataset.place) : null);
}
function markDrag() {
  document.body.classList.toggle('dragging', !!drag);
  for (const el of document.querySelectorAll(DRAGGED)) {
    const id = idAt(Number(el.dataset.place));
    el.classList.toggle('dragged', drag?.id === id);
    el.classList.toggle('landing', drag?.to != null && idAt(drag.to) === id);
  }
}
// A press on a name is a click or a move, as on a card's head.
$('line').addEventListener('mousedown', (e) => {
  e.preventDefault();
  const el = e.button === 0 ? e.target.closest('.s') : null;
  pressed = el ? { id: el.dataset.id, head: true, x: e.clientX, y: e.clientY } : null;
}, true);
$('line').addEventListener('mouseup', (e) => {
  if (e.button !== 0) return;
  const was = pressed;
  pressed = null;
  const down = input?.clickTarget({ down: was, detail: e.detail });
  const i = down ? d.slots.indexOf(down.id) : -1;
  if (i < 0 || input.dragged(was, pointOf(e))) return;
  acted = { id: down.id, kind: 'stage' };
  window.desk.click(placeAt(i), 'stage');
  focusTyping();
});
function endDrag() {
  pressed = null;
  drag = null;
  markDrag();
}
document.addEventListener('mousemove', (e) => {
  if (!pressed?.head || pressed.pin || !input) return;
  // Released where no release reached the page.
  if (!(e.buttons & 1)) return endDrag();
  if (!drag && !input.dragged(pressed, pointOf(e))) return;
  if (!d.slots.includes(pressed.id)) return endDrag();
  tip(null);
  drag = { id: pressed.id, to: landingAt(pressed.id, e) };
  markDrag();
});
document.addEventListener(
  'mouseup',
  (e) => {
    if (e.button !== 0 || !drag) return;
    // The place marked, not the one under the pointer now: the column can
    // shift under a still pointer.
    const { id, to } = drag;
    endDrag();
    if (to != null && idAt(to) != null && d.slots.includes(id)) window.desk.click(to, 'move', id);
    focusTyping();
  },
  true,
);
// Ahead of the terminal, which would take Esc to what runs there.
addEventListener(
  'keydown',
  (e) => {
    if (!drag || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    endDrag();
  },
  true,
);
// An Esc the main process took, to cancel what waited, ends a drag too.
window.desk.on('esc', () => drag && endDrag());
addEventListener('blur', endDrag);

// Text in a card's own lines (its head, its last message) is selected by
// hand; its terminal selects as the stage's does. The browser's own selection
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
// text node; a row: a line of a card's text.
function selectAround(at, what) {
  const node = at.startContainer;
  if (what === 'row') {
    const row = (node.nodeType === 1 ? node : node.parentElement)?.closest('.t, .h, .ask, .p, .head, #m-look p, #m-look li, .mail-body, .f');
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
  return $('places').contains(el) || $('topics').contains(el) || $('message').contains(el) ? el : null;
}
// The selection's text as a terminal copies it: rows without their
// trailing blanks.
const selectedText = () => (selectedIn() ? getSelection().toString().split('\n').map((l) => l.replace(/\s+$/, '')).join('\n') : '');
function copyOnSelect() {
  const text = selectedText();
  if (text && look?.copyOnSelect) window.desk.copy(text);
}
// The terminal a selection was last made in. Selected in a card's terminal
// while the typing is elsewhere, it is what Cmd + c copies.
let selectedTerm = null;
function otherSelection() {
  const t = terms.get(selectedTerm);
  // One left in a terminal no longer shown is not what is meant.
  if (linux && !t?.el.offsetWidth) return '';
  if (!t || selectedTerm === typedId() || !t.term.hasSelection()) return '';
  return plain(t.term.getSelection());
}
const plain = (text) => images?.withoutCells(text) ?? text;
// Cmd + c with text selected in a card copies it, ahead of the terminal
// taking the typing, whose own copy would put its own (empty) selection on
// the clipboard, or picture cells as they are.
document.addEventListener(
  'copy',
  (e) => {
    // A search field's own copy, not the match it has selected.
    if (e.target.closest?.('input')) return;
    const own = terms.get(typedId())?.term;
    const text = selectedText() || otherSelection() || (own?.element.contains(e.target) && own.hasSelection() ? plain(own.getSelection()) : '');
    // xterm.js on Linux leaves the last selection's text in its text field,
    // which would be copied when nothing is selected any more.
    if (!text && linux && e.target.closest?.('.xterm')) return e.preventDefault(), e.stopPropagation();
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
    const term = terms.get(typedId())?.term;
    if (!text || !term) return;
    e.preventDefault();
    term.paste(text);
  },
  true,
);
$('places').addEventListener('mouseup', (e) => {
  if (e.button !== 0) return;
  const was = pressed;
  pressed = null;
  if (!input) return;
  if (window.getSelection().toString() || (was && input.dragged(was, pointOf(e)))) return focusTyping();
  const down = input.clickTarget({ down: was, detail: e.detail });
  const i = down ? d.slots.indexOf(down.id) : -1;
  if (i < 0) return;
  const kind = input.cardClick(down);
  acted = { id: down.id, kind };
  window.desk.click(placeAt(i), kind);
  focusTyping();
});
$('stage-wrap').addEventListener('mousedown', () => {
  if (cards.get(d.stage)?.state === 'gone') window.desk.click(null, 'bring-back', d.stage);
  // A selection left in a card would be what Cmd + c copies.
  if (selectedIn()) getSelection().removeAllRanges();
  if (d.typing || d.list || openMessage?.typing()) window.desk.click(null, 'untype');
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
const dropCard = (e) => e.target.closest?.('.card, #line .s') ?? null;
// The topics and a message are no place to drop into.
const offDrop = (e) => (inTopics() || !!e.target.closest?.('#message')) && !dropCard(e) && !e.target.closest?.('#stage-wrap');
document.addEventListener(
  'dragover',
  (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    dropMark(offDrop(e) ? null : (dropCard(e) ?? $('stage-wrap')));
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
    if (offDrop(e)) return window.desk.drop({ off: true });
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
