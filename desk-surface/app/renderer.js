// The page: one xterm.js terminal per session, fed by the server's view of
// its pty, the staged one shown; and a card per numbered place. It decides
// nothing: the desk (places, stage, open cards) comes from the main process,
// and keys the window binds never reach this page.
'use strict';

const THEME = {
  background: '#1d2021', foreground: '#ebdbb2', cursor: '#ebdbb2', selectionBackground: '#504945',
  black: '#1d2021', red: '#cc241d', green: '#98971a', yellow: '#d79921', blue: '#458588', magenta: '#b16286', cyan: '#689d6a', white: '#a89984',
  brightBlack: '#928374', brightRed: '#fb4934', brightGreen: '#b8bb26', brightYellow: '#fabd2f', brightBlue: '#83a598', brightMagenta: '#d3869b', brightCyan: '#8ec07c', brightWhite: '#ebdbb2',
};

const $ = (id) => document.getElementById(id);
const terms = new Map();
let d = { slots: [], stage: null, armed: null, open: [] };
let cards = new Map();
let grid = null;
const seenNow = new Map();

function termFor(id) {
  let t = terms.get(id);
  if (t) return t;
  const el = document.createElement('div');
  el.className = 'term';
  $('stage').appendChild(el);
  const term = new Terminal({ fontFamily: '"Fira Code", Menlo, monospace', fontSize: 13, theme: THEME, scrollback: 5000, cursorBlink: false, macOptionIsMeta: false });
  term.open(el);
  term.onData((data) => window.desk.input(id, data));
  t = { term, el };
  terms.set(id, t);
  if (id === d.stage) show();
  measure();
  return t;
}

// The size the stage offers, and the cell size xterm.js drew with. The cell
// size is not public API; a measured glyph stands in when it is missing.
function cellSize(term) {
  const c = term._core?._renderService?.dimensions?.css?.cell;
  if (c && c.width && c.height) return { width: c.width, height: c.height };
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;font:13px "Fira Code",Menlo,monospace;white-space:pre';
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
  draw();
});

window.desk.on('status', (s) => ($('status').textContent = s));

// The slot keys as they sit on the number row, left to right.
const ROW = ['Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus'];
const keyNames = { notes: '#', strip: '&' };
window.desk.on('legend', ({ slots, notes, strip }) => {
  keyNames.notes = notes.symbol;
  keyNames.strip = strip.symbol;
  const by = new Map(slots.map((s) => [s.code, s]));
  const keys = ROW.map((c) => by.get(c)).filter(Boolean).map((s) => `<span class="kc"><span class="sym">${esc(s.symbol)}</span><span class="sl">${s.slot}</span></span>`);
  const kbd = (k) => `<span class="kc"><span class="sym">${esc(k)}</span></span>`;
  $('strip').innerHTML = [
    `<span>Ctrl +</span>${keys.join('')}<span>on the stage</span>`,
    `<span>Ctrl + ${kbd(notes.symbol)} notes</span>`,
    `<span>Ctrl+Tab next, Ctrl+Shift+Tab previous</span>`,
    `<span>Ctrl+Opt + slot key, then another: swap places</span>`,
    `<span>Opt + slot key: open a card</span>`,
    `<span>Ctrl + ${kbd(strip.symbol)} hides this</span>`,
  ].join('<span class="sep">·</span>');
  $('strip-off').innerHTML = `Ctrl + ${kbd(strip.symbol)} shows the keys`;
  draw();
});

const keyLog = [];
window.desk.on('key', (k) => {
  $('keys').hidden = false;
  if (!k) return ($('keys').textContent = 'key log on');
  keyLog.push(`${k.chord}${k.action ? ' → ' + (k.action.type === 'none' ? 'held' : `${k.action.type}${k.action.slot ? ' ' + k.action.slot : ''}${k.action.dir ? ' ' + k.action.dir : ''}`) : ''}`);
  $('keys').textContent = keyLog.slice(-5).join('   ');
});

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const LABEL = { idle: 'done', working: 'working', permission: 'asking you', choice: 'asking you', other: 'other', exited: 'stopped', gone: 'gone, restorable', editing: 'editing', asking: 'asking you', starting: 'starting again' };

// What a half-done swap waits for, and what the last step did, in words.
// Said in the stage's head, which keeps its height, so nothing moves.
let saidUntil = 0;
let saidShown = null;
function swapLine() {
  if (d.armed != null) {
    const c = cards.get(d.slots[d.armed - 1]);
    const what = c ? `${d.armed} <b>${esc(c.name || c.id)}</b>` : `${d.armed} (empty)`;
    return `<span class="say asking">Swap place ${what} with: press another slot key · Esc cancels</span>`;
  }
  if (d.said && d.said !== saidShown) {
    saidShown = d.said;
    saidUntil = Date.now() + 3000;
    setTimeout(draw, 3100);
  }
  if (!d.said) saidShown = null;
  return d.said && Date.now() < saidUntil ? `<span class="say">${esc(d.said)}</span>` : '';
}

function notesCard() {
  const c = cards.get(d.notes);
  if (!c) return '';
  const cls = ['card', 'notes'];
  if (d.stage === d.notes) cls.push('staged');
  if (c.state === 'exited') cls.push('exited');
  if (c.needsYou && d.stage !== d.notes) cls.push('needs');
  const st = d.stage === d.notes ? 'on the stage' : LABEL[c.state] || c.state;
  const now = c.needsYou && d.stage !== d.notes ? `<div class="t now"><span class="k">now:</span> ${esc(c.now)}</div>` : '';
  const top = d.stage === d.notes ? '' : `<div class="tail top">${(c.top || []).map(esc).join('\n')}</div>`;
  return `<div class="${cls.join(' ')}" data-notes="1"><div class="h"><span class="sl">${esc(keyNames.notes)}</span><b>${esc(c.name)}</b><span class="st">${esc(st)}</span></div>${now}${top}</div>`;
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
  const n = d.stage === d.notes ? keyNames.notes : d.slots.indexOf(d.stage) + 1;
  const head = staged ? `<span class="sl">${esc(n)}</span><b>${esc(staged.name || staged.id)}</b><span>${esc(LABEL[staged.state] || staged.state)}</span>` : '<span>nothing on the stage</span>';
  put('stage-head', head + swapLine());
  $('strip').hidden = !d.strip;
  $('strip-off').hidden = !!d.strip;

  const html = d.slots.map((id, i) => {
    const slot = i + 1;
    const cls = ['card'];
    if (d.armed === slot) cls.push('armed');
    if (id == null) return `<div class="${cls.concat('hole').join(' ')}" data-slot="${slot}"><div class="h"><span class="sl">${slot}</span><span class="dim">empty</span></div></div>`;
    const c = cards.get(id);
    if (!c) return `<div class="${cls.join(' ')}" data-slot="${slot}"><div class="h"><span class="sl">${slot}</span><b>${esc(id)}</b></div></div>`;
    const name = esc(c.name || c.id);
    const since = c.since ? ` since ${hhmm(c.since)}` : '';
    if (id === d.stage) {
      cls.push('staged');
      return `<div class="${cls.join(' ')}" data-slot="${slot}"><div class="h"><span class="sl">${slot}</span><b>${name}</b><span class="st">on the stage</span></div></div>`;
    }
    if (c.needsYou) cls.push('needs');
    if (c.state === 'exited' || c.state === 'gone') cls.push('exited');
    const open = d.open.includes(id);
    if (open) cls.push('open');
    // A "now" that changed since the last draw is caught by the eye once.
    const prev = seenNow.get(id);
    if (prev !== undefined && prev !== c.now && c.needsYou) cls.push('fresh');
    seenNow.set(id, c.now);
    const unsent = c.unsent ? ' <span class="dim">· unsent</span>' : '';
    const kept = c.unrestored ? `<div class="t kept"><span class="k">not put back:</span> ${esc(c.unrestored)}</div>` : '';
    const tail = open ? `<div class="tail">${[...c.tail, ...(c.detail || [])].map(esc).join('\n')}</div>` : '';
    return `<div class="${cls.join(' ')}" data-slot="${slot}">
      <div class="h"><span class="sl">${slot}</span><b>${name}</b><span class="st">${esc(LABEL[c.state] || c.state)}${since}</span></div>
      <div class="t"><span class="k">last:</span> ${c.last ? esc(c.last) : '<span class="dim">no message yet</span>'}</div>
      <div class="t now"><span class="k">now:</span> ${esc(c.now)}${unsent}</div>${kept}${tail}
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
