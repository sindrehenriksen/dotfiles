// The page: one xterm.js terminal per session, fed by the server's view of
// its pty, the staged one shown; and a card per numbered place. It decides
// nothing: the desk (places, stage, open cards) comes from the main process,
// and keys the window binds never reach this page.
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
  fontFamily: fontCss(),
  fontSize: look?.fontSize ?? 13,
  theme: look?.theme,
  cursorStyle: look?.cursorStyle ?? 'block',
  cursorBlink: !!look?.cursorBlink,
});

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
  term.onData((data) => window.desk.input(id, data));
  term.attachCustomKeyEventHandler((e) => {
    const data = input?.keyData(e, cards.get(id)?.kind);
    if (data == null) return true;
    if (e.type === 'keydown') window.desk.input(id, data);
    return false;
  });
  // Taken before xterm.js's own wheel handling, which never sees it.
  el.addEventListener('wheel', (e) => wheel(id, term, e), { capture: true, passive: false });
  // Copy-on-select, as Ghostty's copy-on-select says.
  term.onSelectionChange(() => look?.copyOnSelect && term.hasSelection() && window.desk.copy(term.getSelection()));
  t = { term, el };
  terms.set(id, t);
  if (id === d.stage) show();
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

function show() {
  for (const [id, t] of terms) t.el.classList.toggle('on', id === d.stage);
  const t = terms.get(d.stage);
  if (t) {
    t.term.focus();
    // Shown after being hidden: draw what was written meanwhile.
    t.term.refresh(0, t.term.rows - 1);
  }
}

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
  const moved = next.stage !== d.stage;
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
  terms.get(d.stage)?.term.focus();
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
    u.kind === 'done' ? `<span class="k">Updated ${esc(hhmm(u.at))}:</span> ${esc(u.text)} <span class="k">· click to hide</span>` : u.kind === 'updating' ? `<span class="k">Updating:</span> ${esc(u.text)}` : esc(u.text);
  $('update').title = u.title || u.text;
});
$('update').addEventListener('click', () => {
  if (updateShown?.kind === 'done') window.desk.click(null, 'update', updateShown.at);
  terms.get(d.stage)?.term.focus();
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
  const left = d.said ? d.saidAt + 3000 - Date.now() : 0;
  if (left <= 0) return '';
  clearTimeout(saidTimer);
  saidTimer = setTimeout(draw, left + 50);
  return `<span class="say">${esc(d.said)}</span>`;
}

function notesCard() {
  const c = cards.get(d.notes);
  if (!c) return '';
  const cls = ['card', 'notes'];
  if (d.stage === d.notes) cls.push('staged');
  if (c.state === 'exited') cls.push('exited');
  if (c.needsYou && d.stage !== d.notes) cls.push('needs');
  if (d.open.includes(d.notes)) cls.push('open');
  const st = d.stage === d.notes ? 'on the stage' : LABEL[c.state] || c.state;
  const now = c.needsYou && d.stage !== d.notes ? `<div class="t now"><span class="k">now:</span> ${esc(c.now)}</div>` : '';
  const top = d.stage === d.notes ? '' : `<div class="tail top">${(c.top || []).map(esc).join('\n')}</div>`;
  return `<div class="${cls.join(' ')}" data-notes="1"><div class="h"><span class="sl">${esc(notesPlace)}</span><b>${esc(c.name)}</b><span class="st">${esc(st)}</span></div>${now}${top}</div>`;
}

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
    const open = d.open.includes(id);
    if (open) cls.push('open');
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
    const tail = open ? `<div class="tail">${[...c.tail, ...(c.detail || [])].map(esc).join('\n')}</div>` : '';
    if (c.kind === 'shell') {
      return `<div class="${cls.join(' ')}" data-slot="${slot}">
      <div class="h"><span class="sl">${slot}</span><b>${bell}${name}</b><span class="st">${esc(LABEL[c.state] || c.state)}</span></div>
      <div class="t now"><span class="k">in:</span> ${esc(c.now)}</div>${failed}${tail}
    </div>`;
    }
    return `<div class="${cls.join(' ')}" data-slot="${slot}">
      <div class="h"><span class="sl">${slot}</span><b>${bell}${name}</b><span class="st">${esc(LABEL[c.state] || c.state)}${since}</span></div>
      <div class="t"><span class="k">last:</span> ${c.last ? esc(c.last) : '<span class="dim">no message yet</span>'}</div>
      <div class="t now"><span class="k">now:</span> ${esc(c.now)}${unsent}</div>${kept}${failed}${note}${tail}
    </div>`;
  });
  put('slots', html.join('') + notesCard());
}

// A click opens or closes a card's last lines, as Opt + its slot key does,
// and puts the notes on the stage; typing stays with the stage.
$('slots').addEventListener('click', (e) => {
  const el = e.target.closest('.card');
  if (!el) return;
  if (el.dataset.notes) window.desk.click(null, 'notes');
  else window.desk.click(Number(el.dataset.slot), 'open');
  terms.get(d.stage)?.term.focus();
});
