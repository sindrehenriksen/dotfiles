// An open message (lib/messages.mjs) in the topics' place, drawn as Slack or
// Gmail will show it, and its rows' words. What it shows and does is
// messages-main.mjs's, in the main process; this draws that, says what it
// drew, and holds the terminal it is edited in. Loaded after renderer.js,
// whose helpers it uses, and topics.js, which lists the rows.
//
// Everything a message holds comes from outside: it goes into the page as
// text (lib/messages.mjs, html), and a link opens on the owner's click, http
// and https alone.
'use strict';

{
  let lib = null;
  let overview = null;
  let v = { waiting: [], ended: [], damaged: 0, open: null };
  const ready = () => (lib ? v.waiting.filter((m) => lib.isReady(m, Date.now())) : []);
  Promise.all([import('../lib/messages.mjs'), import('../lib/overview.mjs')])
    .then(([a, b]) => ((lib = a), (overview = b), tell('ready')))
    .catch((e) => ($('status').textContent = `messages: ${e.message}`));

  const tell = (what, more = {}) => window.desk.message?.({ what, ...more });
  const el = $('message');

  // What the rest of the page asks (renderer.js, topics.js).
  let editor = null;
  openMessage = {
    // Whether the typing is in it, and its editor's terminal, if any.
    typing: () => !!v.open?.typing,
    shown: () => !!v.open,
    editor: () => editor?.id ?? null,
    view: (id) => (editor?.id === id ? $('m-editor') : null),
    size: (id) => (editor?.id === id ? editor.size : null),
    focus() {
      if (!v.open?.typing) return false;
      // One of its buttons or links reached with Tab keeps it.
      if (el.contains(document.activeElement) && document.activeElement.matches('button, a')) return true;
      if (editor) terms.get(editor.id)?.term.focus();
      else el.focus({ preventScroll: true });
      return true;
    },
    leave: () => tell('leave'),
    rows: () => (lib ? lib.rowsFor(v.waiting, Date.now()) : []),
    ended: () => v.ended,
    damaged: () => v.damaged,
    // How many a press would place.
    toSend: () => ready().length,
    open: () => v.open?.message.id ?? null,
    // What names a session, drawn again as the names change.
    renamed() {
      const o = v.open;
      if (!o || !lib) return;
      drawHead(o.message);
      drawStrip(o, o.message);
      drawActs(o, o.message);
    },
    order(ids) {
      order = ids;
      tell('order', { ids });
      if (v.open) drawTop();
    },
  };
  let order = [];

  window.desk.on('messages', (next) => {
    // A search left open would keep the letters typed at the message.
    if (next.open?.typing && !v.open?.typing) {
      if (everywhere) closeAll(false);
      if (finding) closeFind(false);
      document.activeElement?.closest?.('#all, #find') && document.activeElement.blur();
    }
    v = next;
    changed();
  });
  function changed() {
    if (!deskLib) return void setTimeout(changed, 50);
    drawMessage();
    window.drawTopics?.();
    window.orderMessages?.();
    draw();
    show();
    // What had the focus may have been a button drawn anew.
    if (document.activeElement === document.body && !finding && !everywhere) openMessage.focus();
    tell('has', { rev: v.rev });
  }
  const key = (k) => ` <span class="k">${esc(k)}</span>`;
  const button = (act, words, k = null, cls = '') => `<button class="btn${cls && ` ${cls}`}" data-act="${act}">${esc(words)}${k ? key(k) : ''}</button>`;
  const NAME = { slack: 'Slack', mail: 'Gmail' };

  function drawMessage() {
    const o = v.open;
    el.hidden = !o;
    const main = document.querySelector('main');
    main.classList.toggle('message', !!o);
    if (!o) {
      shownId = null;
      return endEditor();
    }
    const m = o.message;
    el.classList.toggle('typing', o.typing);
    el.classList.toggle('editing', o.editing);
    el.setAttribute('aria-label', lib.titleWords(m));
    if (shownId !== m.id) {
      $('m-look').scrollTop = 0;
      $('m-target').hidden = true;
    }
    shownId = m.id;
    drawTop();
    drawHead(m);
    drawStrip(o, m);
    put('m-look', m.versions.length ? look(o, m) : '');
    $('m-look').hidden = !$('m-look').firstChild;
    for (const a of $('m-look').querySelectorAll('a[data-link]')) Object.assign(a, { tabIndex: 0, role: 'link' });
    drawActs(o, m);
    if (o.editing) startEditor(o.pty);
    else {
      endEditor();
      if (m.versions.length && !o.kept) tell('drawn', { id: m.id, rev: v.rev });
    }
    drawMore();
  }
  let shownId = null;

  function drawTop() {
    const o = v.open;
    const now = ready().map((m) => m.id);
    const ids = order.filter((id) => now.includes(id));
    const at = ids.indexOf(o.message.id);
    const n = ids.length;
    const where = at < 0 ? (n ? `${n} to send` : '') : n > 1 ? `${at + 1} of ${n} to send` : '';
    const others = v.waiting.some((m) => m.id !== o.message.id);
    const next = !o.editing && others ? key(`${CMD} + n next`) : '';
    put('m-top', `<button data-act="close">Close${o.editing ? '' : key('Esc')}</button><span>${o.stray ? esc(o.stray) : `${where}${next}`}</span>`);
  }

  function drawHead(m) {
    const run = overview.runs(m.by, [...cards.values()]);
    const i = run.id == null ? -1 : d.slots.indexOf(run.id);
    const words = lib.openWords(m);
    const link = lib.webLink(m.link);
    const by = m.versions.length ? `<div class="m-by">${i < 0 ? '' : `<span class="sl">${placeAt(i)}</span>`}<span>${esc(lib.bySession(m, run.running !== false, names.of(m.by)))}</span></div>` : '';
    put('m-head', `<div class="m-title">${window.placeIcon(m.via)}<span>${esc(lib.titleWords(m))}</span>${link && words ? `<button class="out" data-link="${esc(link)}">${words}</button>` : ''}</div>${by}`);
  }

  const marksOf = (m) => {
    const base = lib.baseOf(m);
    return base ? lib.changes(base.text, lib.current(m).text) : null;
  };
  function drawStrip(o, m) {
    const w = m.end || o.editing || o.kept ? null : lib.changeWords(m);
    $('m-strip').hidden = !w;
    if (!w) return;
    const said = [`${names.of(w.by)} ${w.did}, from ${w.from}.`, w.head && 'It changed who gets it or the subject.', w.added && 'New words are green.'].filter(Boolean).join(' ');
    const gone = w.gone ? `<button class="gone-key" data-act="gone" aria-expanded="${o.gone}"><u>${o.gone ? 'Hide what it took out' : `Show the ${esc(w.gone)} it took out`}</u>${key('o')}</button>` : '';
    put('m-strip', `<span class="said">${esc(said)}${gone && ' '}${gone}</span>${o.placing === 'placing' ? '' : button('back', 'Undo', `${CMD} + z`)}`);
  }

  const initials = (name) => name.split(/\s+/).filter(Boolean).map((w) => [...w][0]).filter((_, i, a) => i === 0 || i === a.length - 1).join('').toUpperCase();
  const DAY = 86400000;
  function when(time, mail) {
    const t = Date.parse(time ?? '');
    if (Number.isNaN(t)) return '';
    const day = new Date(t);
    const today = new Date().toDateString();
    const date = `${day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')} `;
    const near = day.toDateString() === today ? '' : new Date(Date.now() - DAY).toDateString() === day.toDateString() ? 'yesterday ' : date;
    return `${mail ? date : near}${hhmm(t)}`;
  }
  const post = (name, time, body, cls) => `<div class="post ${cls}"><div class="av${cls === 'own' ? ' me' : ''}" aria-hidden="true">${esc(initials(name))}</div><div><div class="who"><b>${esc(name)}</b><span>${esc(time)}</span></div>${body}</div></div>`;

  // What Slack or Gmail will show; while it is edited, only what it answers.
  function look(o, m) {
    const text = lib.current(m);
    if (o.kept) return `<div class="m-kept"><b>Your edit is saved, and not taken in yet.</b><br>${esc(o.kept)}. It is tried again every second; until then the message is not shown, since it isn't what you wrote last.</div>`;
    const marks = o.editing ? null : marksOf(m);
    const opts = { markdown: m.via === 'slack', people: { ...(m.person?.name ? { [m.person.id]: m.person.name } : {}), ...m.people } };
    const mine = (o.editing ? '' : lib.html(text.text, { ...opts, marks, gone: o.gone })) || (o.editing ? '' : '<p class="none">No text</p>');
    const above = m.above ?? [];
    if (m.via === 'slack') {
      const theirs = above.map((x) => post(x.name, when(x.time), lib.html(x.text, opts), 'theirs'));
      if (m.thread && theirs.length > 1) theirs.splice(1, 0, `<div class="rule">${theirs.length - 1} ${theirs.length === 2 ? 'reply' : 'replies'}</div>`);
      if (o.editing) return theirs.join('');
      return `${theirs.join('')}<div class="mine">${post(m.me ?? 'You', m.end?.state === 'placed' ? 'a draft' : m.end?.state === 'discarded' ? 'discarded' : 'not sent', `<div class="m-text">${mine}</div>`, 'own')}<div class="using">Slack may add: Sent using @Claude</div></div>`;
    }
    const answered = above.map((x) => `<div class="answered"><div class="who"><b>${esc(x.name)}</b><span>${esc(when(x.time, true))}</span></div>${lib.html(x.text, opts)}</div>`).join('');
    if (o.editing) return answered;
    const people = (list) => list.map((x) => `${esc(x.name || x.address)}${x.name && x.address ? ` <span class="addr">${esc(x.address)}</span>` : ''}${x.address ? '' : ' <span class="bad">no address</span>'}`).join(', ');
    const field = (name, html) => `<div class="f"><span>${name}</span><span>${html}</span></div>`;
    const sig = o.signature ? `<div class="sig">${o.signature}</div>` : '';
    return `${answered}<div class="mine"><div class="m-fields">${field('To', people(text.to) || '<span class="bad">nobody</span>')}${text.cc.length ? field('Cc', people(text.cc)) : ''}${field('Subject', esc(text.subject) || '<span class="bad">none</span>')}</div><div class="mail-body m-text">${mine}</div>${sig}</div>`;
  }

  // What can be done with it, one line, and over it what went wrong.
  function drawActs(o, m) {
    const say = (lead, rest) => `<span class="say"><b>${esc(lead)}</b>${rest ? `<span>${esc(rest)}</span>` : ''}</span>`;
    const link = lib.webLink(m.end?.link ?? m.link);
    const openIt = link ? `<button class="btn" data-link="${esc(link)}">${lib.openWords(m) ?? `Open ${NAME[m.via]}`}${key('l')}</button>` : '';
    const acts = (html, cls = '') => `<div class="acts${cls && ` ${cls}`}">${html}</div>`;
    const name = NAME[m.via];
    const rest = [];
    const noted = o.note && acts(say(o.note), o.calm ? 'calm' : 'bad');
    if (o.editing) {
      if (noted) rest.push(noted);
      rest.push(acts(`${button('done', 'Done', `${CMD} + s`)}<span class="say-send">shows the finished ${m.via === 'mail' ? 'mail' : 'message'}</span>`));
    } else if (m.end) {
      const w = lib.endWords(m, hhmm, names.of);
      rest.push(acts(say(w.lead, w.rest), 'calm'));
      rest.push(acts(`${m.end.state === 'discarded' ? button('back', 'Undo', `${CMD} + z`) : openIt}<span class="end"></span>${lib.isKept(m) ? button('discard', 'Take it off the list', `${CMD} + ⌫`, 'plain') : ''}`));
    } else if (o.placing === 'placing') {
      if (noted) rest.push(noted);
      rest.push(acts(say(`Placing it in ${name} as a draft…`, o.slow ? `${name} takes longer than usual. Nothing is sent, and you can go on with something else.` : 'It takes about five seconds. Nothing is sent.'), 'calm'));
    } else if (o.sure) {
      rest.push(acts(`${say('Place it again?', `If it is in ${name} already, that may make two drafts of it.`)}${button('again', 'Yes, place it again', 'Return')}${button('close', 'No', 'Esc', 'plain')}`, 'bad'));
    } else if (!o.kept) {
      const problem = lib.problems(m)[0];
      if (noted) rest.push(noted);
      if (o.placing === 'unknown') rest.push(acts(say(`${name} gave no answer, so it may be there already.`, `Look among your drafts in ${name} before you place it again.`), 'bad'), acts(`${openIt}${button('there', 'It is there', 't')}`));
      else if (noted) {
      } else if (o.placing === 'failed') rest.push(acts(say('Not placed.', m.placing.why), 'bad'));
      else if (problem) rest.push(acts(say(`${problem}.`, 'It can\'t be placed before that is put right.'), 'bad'));
      else if (o.signatureError) rest.push(acts(say('Your signature can\'t be read, so the mail can\'t be placed.', o.signatureError), 'bad'));
      const place = { unknown: 'Place it again', failed: 'Try again' }[o.placing] ?? 'Place as draft';
      rest.push(acts(`${button('edit', 'Edit', 'i')}<span class="say-send">To send it, tell a session</span><span class="end"></span>${button('place', place, `${CMD} + d`, 'plain').replace(' as draft', '<span class="as"> as draft</span>')}${button('discard', 'Discard', `${CMD} + ⌫`, 'plain')}`));
      const p = lib.place(m);
      const ways = [p.at > 1 && `${CMD} + z goes back`, p.at < p.of && `${CMD} + Shift + z forward`].filter(Boolean).join(', ');
      const left = !o.typing ? 'Click here, or Caps + s from the stage, for the keys' : p.of > 1 ? `Version ${p.at} of ${p.of}: ${ways}` : '';
      const right = m.via === 'slack' ? 'A draft placed in Slack can only be changed there.' : '';
      if (left || right) rest.push(`<div class="under"><span>${left}</span><span>${right}</span></div>`);
    }
    put('m-acts', rest.join(''));
  }

  // Its editor's terminal, one like any other on the page (renderer.js,
  // termFor), in the message's place at the size that fits there.
  function startEditor(id) {
    $('m-editor').hidden = false;
    if (editor?.id === id) return;
    endEditor(false);
    editor = { id, size: null };
    termFor(id);
    fitEditor();
  }
  function endEditor(hide = true) {
    if (hide) $('m-editor').hidden = true;
    if (!editor) return;
    const t = terms.get(editor.id);
    terms.delete(editor.id);
    editor = null;
    t?.term.dispose();
    t?.el.remove();
  }
  function fitEditor() {
    const t = editor && terms.get(editor.id);
    if (!t) return;
    const cell = cellSize(t.term);
    const box = t.el.getBoundingClientRect();
    if (!(cell.width > 0) || !box.width) return void requestAnimationFrame(fitEditor);
    const size = { cols: Math.max(20, Math.floor(box.width / cell.width)), rows: Math.max(4, Math.floor(box.height / cell.height)) };
    if (editor.size?.cols === size.cols && editor.size?.rows === size.rows) return;
    editor.size = size;
    t.term.resize(size.cols, size.rows);
    tell('size', size);
  }
  new ResizeObserver(fitEditor).observe($('m-editor'));

  // A sign that the message goes on below, and a link's target while it is
  // pointed at or reached with Tab: a mail or message can call it anything.
  function drawMore() {
    const box = $('m-look');
    $('m-more').hidden = box.hidden || box.scrollHeight - box.scrollTop - box.clientHeight <= 2;
  }
  $('m-look').addEventListener('scroll', drawMore);
  new ResizeObserver(drawMore).observe($('m-look'));
  $('m-more').addEventListener('click', () => scroll('page', 1));
  for (const [on, off] of [['mouseover', 'mouseout'], ['focusin', 'focusout']]) {
    el.addEventListener(on, (e) => {
      const to = e.target.closest?.('[data-link]')?.dataset.link;
      $('m-target').hidden = !to;
      if (to) $('m-target').textContent = to;
    });
    el.addEventListener(off, () => ($('m-target').hidden = true));
  }

  // The finished message is read with a pager's keys. The keys that change it
  // are the window's (lib/keys.mjs).
  const LINE = 44;
  function scroll(by, way) {
    const box = $('m-look');
    if (by === 'end') box.scrollTop = way < 0 ? 0 : box.scrollHeight;
    else box.scrollTop += way * { line: LINE, half: box.clientHeight / 2, page: box.clientHeight - LINE }[by];
  }
  const SCROLLS = { j: ['line', 1], ArrowDown: ['line', 1], k: ['line', -1], ArrowUp: ['line', -1], ' ': ['page', 1], PageDown: ['page', 1], PageUp: ['page', -1], g: ['end', -1], Home: ['end', -1], G: ['end', 1], End: ['end', 1] };
  el.addEventListener('keydown', (e) => {
    const o = v.open;
    if (!o || o.editing || e.metaKey || e.altKey) return;
    const onButton = e.target.closest('button, a');
    if (e.key === 'Tab' && !e.ctrlKey) {
      // Round its own, while the typing is in it.
      const all = [...el.querySelectorAll('button:not([tabindex="-1"]), a[data-link]')].filter((x) => x.offsetParent);
      const to = all.indexOf(onButton) + (e.shiftKey ? -1 : 1);
      all.at(to >= all.length || to < -1 ? (e.shiftKey ? -1 : 0) : to)?.focus();
      return e.preventDefault();
    }
    const does = e.ctrlKey ? { d: ['half', 1], u: ['half', -1] }[e.key] : onButton && e.key === ' ' ? null : e.key === ' ' && e.shiftKey ? ['page', -1] : SCROLLS[e.key];
    if (does) scroll(...does);
    else if (e.ctrlKey || e.repeat) return;
    else if (e.key === 'Enter' && onButton?.matches('a')) onButton.click();
    else if (e.key === 'Enter' && !onButton && o.sure) tell('again');
    else if (e.key === 'l' && !o.kept) tell('link');
    else if (e.key === 't' && o.placing === 'unknown') tell('there');
    else return;
    e.preventDefault();
  });

  // A paste as the editor takes one, also before that has turned it on in the
  // terminal, where each line would be read as keys.
  addEventListener(
    'paste',
    (e) => {
      if (!v.open?.typing || e.target.closest?.('input')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const text = e.clipboardData?.getData('text/plain');
      if (text) tell('paste', { text });
    },
    true,
  );

  // A press keeps the focus where it is, as in the topics; text is selected as
  // a card's is.
  el.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (e.target.closest('#m-editor')) return tell('enter');
    if (e.target.closest('button, a')) return e.preventDefault();
    startSelect(e);
  });
  el.addEventListener('click', (e) => {
    if (e.detail > 1 || e.target.closest('#m-editor')) return;
    const to = e.target.closest('[data-link]');
    const what = e.target.closest('[data-act]')?.dataset.act;
    if (to) window.desk.openLink(to.dataset.link, 'message');
    else if (what) tell(what);
    else if (!e.target.closest('button, a') && getSelection().isCollapsed && v.open) tell(e.target.closest('.m-text') && !v.open.message.end ? 'edit' : 'enter');
    focusTyping();
  });
}
