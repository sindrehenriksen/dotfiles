// The page: one xterm.js terminal per session, fed by the server's view of
// its pty, the staged one shown; and a card per numbered place. It decides
// nothing: the desk (places, stage, open cards, the card typed into) comes
// from the main process, and keys the window binds never reach this page.
// Typing goes to the terminal of the session it is for, the staged one or
// the one whose card was clicked, which encodes it for that session's modes.
'use strict';

const $ = (id) => document.getElementById(id);
const terms = new Map();
let d = { slots: [], stage: null, moving: false, open: [] };
let cards = new Map();
let grid = null;
const seenNow = new Map();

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
// confirm; a plain click stays the session's or the card's. OSC 8 links come
// through linkHandler, URLs in plain text through the web-links add-on. The
// pointer shows over a link only while Cmd is held (style.css, .cmd).
const openLink = (e, uri, kind) => e.metaKey && window.desk.openLink(uri, kind);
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
  root.setProperty('--font', fontCss());
  // Ghostty draws glyphs without the font smoothing that thickens them,
  // unless font-thicken asks for it; Chromium thickens unless told not to.
  root.setProperty('--smoothing', l.fontThicken ? 'auto' : 'antialiased');
  for (const [k, v] of Object.entries(l.padding)) root.setProperty(`--pad-${k}`, `${v}px`);
  for (const { term } of terms.values()) Object.assign(term.options, termOptions());
  measure();
});

function termFor(id) {
  let t = terms.get(id);
  if (t) return t;
  const el = document.createElement('div');
  el.className = 'term';
  $('stage').appendChild(el);
  const term = new Terminal({ ...termOptions(), scrollback: 5000, macOptionIsMeta: false, allowProposedApi: true });
  term.open(el);
  withLigatures(term);
  if (window.WebLinksAddon) term.loadAddon(new WebLinksAddon.WebLinksAddon((e, uri) => openLink(e, uri, 'text')));
  term.onData((data) => window.desk.input(id, data));
  term.attachCustomKeyEventHandler((e) => {
    const data = input?.keyData(e, cards.get(id)?.kind);
    if (data == null) return true;
    if (e.type === 'keydown') window.desk.input(id, data);
    return false;
  });
  // Taken before xterm.js's own wheel handling, which never sees it.
  el.addEventListener('wheel', (e) => wheel(id, term, e), { capture: true, passive: false });
  term.onWriteParsed(() => live.has(id) && fillLiveSoon());
  // Copy-on-select, as Ghostty's copy-on-select says.
  term.onSelectionChange(() => look?.copyOnSelect && term.hasSelection() && window.desk.copy(term.getSelection()));
  t = { term, el };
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
const wheelLeft = new Map();
function wheel(id, term, e) {
  if (!input || e.shiftKey || !e.deltaY) return;
  const core = term._core;
  const mouse = term.modes.mouseTrackingMode !== 'none';
  if (mouse && !(core?.coreMouseService?.triggerMouseEvent && core._mouseService?.getMouseReportCoords)) return;
  e.preventDefault();
  e.stopPropagation();
  const cell = cellSize(term).height;
  const r = input.wheelRows(wheelLeft.get(id) ?? 0, e, { cell, dpr: window.devicePixelRatio || 1, scroll: look?.scroll, rows: term.rows });
  wheelLeft.set(id, r.pending);
  const a = input.wheelAction(r.rows, { mouse, alternate: term.buffer.active.type === 'alternate', appCursor: term.modes.applicationCursorKeysMode });
  gesture(e, r.rows, mouse ? 'reports' : a?.keys ? 'keys' : 'scrollback', cell);
  if (!a) return;
  if (a.scroll) term.scrollLines(a.scroll);
  else if (a.keys) term.input(a.keys, true);
  else {
    const at = core._mouseService.getMouseReportCoords(e, core.screenElement);
    if (!at) return;
    for (let i = 0; i < a.reports; i++) core.coreMouseService.triggerMouseEvent({ col: at.col, row: at.row, x: at.x, y: at.y, button: 4, action: a.up ? 0 : 1, ctrl: e.ctrlKey, alt: e.altKey, shift: false });
  }
}

// One log line per scroll gesture (events less than half a second apart):
// what the device sent and the rows it made, so a scroll that feels wrong
// can be checked against the numbers.
let scrolled = null;
function gesture(e, rows, as, cell) {
  const g = (scrolled ??= { events: 0, ticks: 0, deltaY: 0, rows: 0, maxDeltaY: 0, wheelDeltaY: e.wheelDeltaY, deltaMode: e.deltaMode, as, cell, dpr: window.devicePixelRatio || 1 });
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

// The staged terminal is shown. The one whose card is typed into is laid
// out unseen beneath it, since a terminal that is not laid out cannot take
// focus, and takes the typing.
function show() {
  for (const [id, t] of terms) {
    t.el.classList.toggle('on', id === d.stage);
    t.el.classList.toggle('typing', id === d.typing);
  }
  // Shown after being hidden: draw what was written meanwhile.
  const t = terms.get(d.stage);
  if (t) t.term.refresh(0, t.term.rows - 1);
  focusTyping();
}

const focusTyping = () => terms.get(d.typing ?? d.stage)?.term.focus();

window.desk.on('pty', (m) => {
  if (m.ev === 'ring') {
    const { term } = termFor(m.id);
    term.reset();
    // Replayed at the size it was written at, then brought to the stage's.
    term.resize(m.cols, m.rows);
    term.write(m.data, () => grid && term.resize(grid.cols, grid.rows));
  } else if (m.ev === 'data') {
    terms.get(m.id)?.term.write(m.data);
  }
});

window.desk.on('grid', (g) => {
  grid = g;
  for (const { term } of terms.values()) term.resize(g.cols, g.rows);
});

window.desk.on('desk', (next) => {
  const moved = next.stage !== d.stage || next.typing !== d.typing;
  d = next;
  if (moved) show();
  draw();
});

window.desk.on('cards', (list) => {
  cards = new Map(list.map((c) => [c.id, c]));
  // A closed slot's terminal goes with it.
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

// The notes' place number, shown where a session shows its slot.
let notesPlace = '0';
// One line, each kind of key named once: N stands for every place's number
// key. The hide key leads, so a window too narrow for the rest still shows it.
window.desk.on('legend', ({ notes, strip, move, arm, holder, newKey, closeKey }) => {
  notesPlace = String(notes.slot);
  const kbd = (k) => `<span class="kc"><span class="sym">${esc(k)}</span></span>`;
  const N = kbd('N');
  $('strip').innerHTML = [
    `<span>Ctrl + ${kbd(strip.symbol)}: hide</span>`,
    `<span>Ctrl + ${N}: stage</span>`,
    `<span>${esc(move.label)}, ${N}: move</span>`,
    `<span>Opt + ${N}: card</span>`,
    `<span>click a card: type there</span>`,
    `<span>Ctrl + Tab: next, with Shift: previous</span>`,
    `<span>Cmd + ${esc(newKey)}: new terminal</span>`,
    `<span>Cmd + ${esc(closeKey)}, Cmd + ${esc(closeKey)}: close</span>`,
    ...Object.entries(arm || {}).map(([k, what]) => `<span>Cmd + ${esc(k)}, ${esc(k)}: ${esc(what)}${what === 'update' && holder ? `, ${esc(holder)}: the holder` : ''}</span>`),
    `<span>${N}: a place's number, ${kbd(notesPlace)} the notes</span>`,
  ].join('<span class="sep">·</span>');
  $('strip-off').innerHTML = `Ctrl + ${kbd(strip.symbol)} shows the keys`;
  draw();
});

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
  if (d.moving) {
    const c = cards.get(d.stage);
    return `<span class="say asking">Move <b>${esc(c?.name || d.stage)}</b> to: press a place's number · Esc cancels</span>`;
  }
  if (d.armed === 'restart') {
    const c = cards.get(d.stage);
    return `<span class="say asking">Restart <b>${esc(c?.name || d.stage)}</b> (${esc(d.armedText || '')}): r restarts, text kept · Esc cancels</span>`;
  }
  // The main process words an update and the holder's confirmation whole.
  if (d.armed === 'update' || d.armed === 'holder' || d.armed === 'close') return `<span class="say asking">${esc(d.armedText || '')}</span>`;
  if (d.typing) {
    const c = cards.get(d.typing);
    return `<span class="say typing">Typing into <b>${esc(c?.name || d.typing)}</b> · click the stage or its card to come back</span>`;
  }
  const left = d.said ? d.saidAt + 3000 - Date.now() : 0;
  if (left <= 0) return '';
  clearTimeout(saidTimer);
  saidTimer = setTimeout(draw, left + 50);
  return `<span class="say">${esc(d.said)}</span>`;
}

// Closed, the notes card shows the top of the file; open or typed into, the
// editor's screen around its cursor.
function notesCard() {
  const c = cards.get(d.notes);
  if (!c) return '';
  const cls = ['card', 'notes'];
  const typing = d.typing === d.notes;
  if (d.stage === d.notes) cls.push('staged');
  if (c.state === 'exited') cls.push('exited');
  if (c.needsYou && d.stage !== d.notes) cls.push('needs');
  if (d.open.includes(d.notes)) cls.push('open');
  if (typing) cls.push('typing');
  const st = d.stage === d.notes ? 'on the stage' : typing ? 'typing here' : LABEL[c.state] || c.state;
  const now = c.needsYou && d.stage !== d.notes ? `<div class="t now"><span class="k">now:</span> ${esc(c.now)}</div>` : '';
  const dropped = d.stage === d.notes ? '' : droppedNote(d.notes);
  const body = d.stage === d.notes ? '' : typing || d.open.includes(d.notes) ? liveTail(d.notes) : `<div class="tail top">${(c.top || []).map(esc).join('\n')}</div>`;
  return `<div class="${cls.join(' ')}" data-notes="1"><div class="h"><span class="sl">${esc(notesPlace)}</span><b>${esc(c.name)}</b><span class="st">${esc(st)}</span></div>${now}${dropped}${body}</div>`;
}

// A card's live view of its session's screen, from this page's own terminal
// for it: the rows around the cursor, as low on the screen as still shows
// the cursor, so a Claude Code session shows its last lines, the prompt box
// and the status line, and the notes the lines being edited. Filled in by
// fillLive, apart from the card's own drawing, so that a keystroke redraws
// only this.
const live = new Set();
const liveTail = (id) => (live.add(id), `<div class="tail live" data-live="${esc(id)}"></div>`);
const LIVE_ROWS = 16;
const RULE = /[─━═╌┄]{4,}/;

function liveHtml(id) {
  const term = terms.get(id)?.term;
  if (!term) return '<span class="dim">not running</span>';
  const b = term.buffer.active;
  const line = (y) => b.getLine(b.baseY + y);
  const text = (y) => line(y)?.translateToString(true) ?? '';
  const cy = b.cursorY;
  let last = term.rows - 1;
  while (last > cy && !text(last).trim()) last--;
  const start = Math.max(0, Math.min(cy - Math.floor(LIVE_ROWS / 2), last - LIVE_ROWS + 1));
  const out = [];
  for (let y = start; y <= Math.min(last, start + LIVE_ROWS - 1); y++) {
    const t = text(y);
    if (y === cy && d.typing === id) {
      const l = line(y);
      const at = (a, z) => l.translateToString(false, a, z);
      out.push(`<div>${esc(at(0, b.cursorX))}<span class="cur">${esc(at(b.cursorX, b.cursorX + 1) || ' ')}</span>${esc(l.translateToString(true, b.cursorX + 1))}</div>`);
    } else if (RULE.test(t)) {
      const label = t.replace(/[─━═╌┄]/g, '').trim();
      out.push(`<div class="rule">${label ? `<span>${esc(label)}</span>` : ''}</div>`);
    } else if (!t.trim()) {
      // A run of blank rows is one.
      if (out.length && out[out.length - 1] !== BLANK) out.push(BLANK);
    } else out.push(`<div>${esc(t)}</div>`);
  }
  return `<div>${out.join('')}</div>`;
}
const BLANK = '<div> </div>';

function fillLive() {
  for (const el of document.querySelectorAll('[data-live]')) {
    const html = liveHtml(el.dataset.live);
    if (el.dataset.html === html) continue;
    el.dataset.html = html;
    el.innerHTML = html;
  }
}
let liveFrame = null;
const fillLiveSoon = () => (liveFrame ??= requestAnimationFrame(() => ((liveFrame = null), fillLive())));

// The cards are polled every 700 ms; a draw that changes nothing leaves the
// page alone, so nothing repaints and no animation restarts.
const drawn = new Map();
function put(id, html) {
  if (drawn.get(id) === html) return;
  drawn.set(id, html);
  $(id).innerHTML = html;
}

function draw() {
  const staged = cards.get(d.stage);
  const n = d.stage === d.notes ? notesPlace : d.slots.indexOf(d.stage) + 1;
  const hint = staged?.restartFailed ? `restart failed at ${hhmm(staged.restartFailed.at)}: ${staged.restartFailed.why}` : staged?.restarted ? `restarted for ${staged.restarted.reason} at ${hhmm(staged.restarted.at)}` : staged?.stale ? `restart: ${staged.stale[0]}` : '';
  const head = staged ? `<span class="sl">${esc(n)}</span><b>${esc(staged.name || staged.id)}</b><span>${esc(LABEL[staged.state] || staged.state)}</span>${hint ? `<span class="dim">${esc(hint)}</span>` : ''}` : '<span>nothing on the stage</span>';
  put('stage-head', head + moveLine());
  live.clear();
  $('strip').hidden = !d.strip;
  $('strip-off').hidden = !!d.strip;

  const html = d.slots.map((id, i) => {
    const slot = i + 1;
    const cls = ['card'];
    if (id == null) return `<div class="${cls.concat('hole').join(' ')}" data-slot="${slot}"><div class="h"><span class="sl">${slot}</span><span class="dim">empty</span></div></div>`;
    const c = cards.get(id);
    if (!c) return `<div class="${cls.join(' ')}" data-slot="${slot}"><div class="h"><span class="sl">${slot}</span><b>${esc(id)}</b></div></div>`;
    const name = esc(c.name || c.id);
    const since = c.since ? ` since ${hhmm(c.since)}` : '';
    if (id === d.stage) {
      cls.push('staged');
      if (d.moving) cls.push('moving');
      return `<div class="${cls.join(' ')}" data-slot="${slot}"><div class="h"><span class="sl">${slot}</span><b>${name}</b><span class="st">on the stage</span></div></div>`;
    }
    if (c.needsYou) cls.push('needs');
    // Its slot rang the bell off the stage: marked until staged.
    const rung = d.rung?.includes(id);
    if (rung) cls.push('rung');
    const bell = rung ? '<span class="bell">🔔</span> ' : '';
    if (c.state === 'exited' || c.state === 'gone') cls.push('exited');
    const typing = d.typing === id;
    const open = d.open.includes(id);
    if (open) cls.push('open');
    if (typing) cls.push('typing');
    // A "now" that changed since the last draw is caught by the eye once.
    const prev = seenNow.get(id);
    if (prev !== undefined && prev !== c.now && c.needsYou) cls.push('fresh');
    seenNow.set(id, c.now);
    const unsent = c.unsent ? ' <span class="dim">· unsent</span>' : '';
    const kept = c.unrestored ? `<div class="t kept"><span class="k">not put back:</span> ${esc(c.unrestored)}</div>` : '';
    // Quiet: why a restart would be worth it, or that one just happened. A
    // restart that failed says why, as kept text does.
    const failed = c.restartFailed ? `<div class="t kept"><span class="k">${c.restartFailed.auto ? 'automatic ' : ''}restart failed:</span> ${esc(c.restartFailed.why || 'no reason given')}</div>` : '';
    const note = c.restarted
      ? `<div class="t dim">restarted for ${esc(c.restarted.reason)} at ${esc(hhmm(c.restarted.at))}</div>`
      : c.stale
        ? `<div class="t dim" title="${esc(c.stale.join('\n'))}">restart: ${esc(c.stale[0])}${c.stale.length > 1 ? ` (+${c.stale.length - 1})` : ''}</div>`
        : '';
    const tail = typing ? liveTail(id) : open ? `<div class="tail">${[...c.tail, ...(c.detail || [])].map(esc).join('\n')}</div>` : '';
    const st = typing ? 'typing here' : LABEL[c.state] || c.state;
    if (c.kind === 'shell') {
      return `<div class="${cls.join(' ')}" data-slot="${slot}">
      <div class="h"><span class="sl">${slot}</span><b>${bell}${name}</b><span class="st">${esc(st)}</span></div>
      <div class="t now"><span class="k">in:</span> ${esc(c.now)}</div>${droppedNote(id)}${failed}${tail}
    </div>`;
    }
    return `<div class="${cls.join(' ')}" data-slot="${slot}">
      <div class="h"><span class="sl">${slot}</span><b>${bell}${name}</b><span class="st">${esc(st)}${typing ? '' : since}</span></div>
      <div class="t"><span class="k">last:</span> ${c.last ? esc(c.last) : '<span class="dim">no message yet</span>'}</div>
      <div class="t now"><span class="k">now:</span> ${esc(c.now)}${unsent}</div>${droppedNote(id)}${kept}${failed}${note}${tail}
    </div>`;
  });
  put('slots', html.join('') + notesCard());
  fillLive();
}

// A click on a card types into its session, and a second click, or one on
// the stage, comes back; a drag that selects text in a card is no click.
$('slots').addEventListener('click', (e) => {
  const el = e.target.closest('.card');
  if (!el || window.getSelection().toString()) return;
  window.desk.click(el.dataset.notes ? 0 : Number(el.dataset.slot), 'type');
  focusTyping();
});
$('stage-wrap').addEventListener('mousedown', () => d.typing && window.desk.click(null, 'untype'));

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
    const slot = !card ? null : card.dataset.notes ? 0 : Number(card.dataset.slot);
    const id = slot == null ? d.stage : slot === 0 ? d.notes : d.slots[slot - 1];
    const files = [...e.dataTransfer.files];
    const paths = files.map((f) => window.desk.pathOf(f)).filter(Boolean);
    const text = files.length ? '' : e.dataTransfer.getData('text/plain');
    const term = terms.get(id)?.term;
    const data = input && term ? input.pasteData(input.dropText({ paths, text }), term.modes.bracketedPasteMode) : '';
    window.desk.drop({ slot, id, data, files: paths.length, unread: files.length - paths.length, chars: paths.length ? 0 : text.length });
  },
  true,
);
