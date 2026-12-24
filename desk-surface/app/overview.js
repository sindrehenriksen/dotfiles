// The overview: the work under way, from one file, over the stage and the
// cards while it is up (lib/overview-file.mjs says when, and reads the file;
// lib/overview.mjs groups, orders and words it). The terminals run on under
// it. Loaded after renderer.js, whose helpers it uses.
'use strict';

{
  const root = $('overview');
  let lib = null;
  let view = { up: false };
  let html = null;

  import('../lib/overview.mjs')
    .then((m) => ((lib = m), drawOverview()))
    .catch((e) => ($('status').textContent = `overview: ${e.message}`));

  window.desk.on('overview', (m) => {
    const was = view.up;
    view = m;
    root.hidden = !m.up;
    $('overview-key').hidden = !m.offered;
    $('overview-key').classList.toggle('on', m.up);
    $('overview-key').setAttribute('aria-pressed', String(m.up));
    if (!m.up) {
      html = null;
      root.innerHTML = '';
      tip(null);
      if (was) focusTyping();
      return;
    }
    drawOverview();
    if (!was) root.scrollTop = 0;
    window.overviewFocus();
    window.desk.overview({ do: 'focused' });
  });
  // The sessions' states, and with them every time said from now.
  window.desk.on('cards', drawOverview);

  // Keeps the focus in the view while it is up, so nothing typed or pasted
  // finds a terminal; false when it is not.
  window.overviewFocus = () => {
    if (!view.up) return false;
    if (!root.contains(document.activeElement)) root.focus({ preventScroll: true });
    return true;
  };

  function drawOverview() {
    if (!view.up || !lib) return;
    const next = page([...cards.values()]);
    if (next === html) return;
    html = next;
    const held = document.activeElement?.dataset?.key;
    root.innerHTML = html;
    if (held) root.querySelector(`[data-key="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    window.overviewFocus();
    if (tipFor && !tipFor.isConnected) {
      tip((pointer && document.elementFromPoint(pointer.x, pointer.y)?.closest('[data-tip]')) ?? null);
      beside(tipFor);
    }
  }

  const note = (text, full) => `<div class="ov-note"${full ? ` tabindex="0" data-key="note" data-tip="${esc(full)}"` : ''}>${text}</div>`;

  function page(list) {
    const now = Date.now();
    const { unset, error, data, settings, file } = view.source;
    const notes = [];
    if (unset) return `${top(list)}<div class="ov-empty"><b>No overview file is set</b><p>Add <code>"overview": "/path/to/the/file.json"</code> to</p><p><code>${esc(settings)}</code></p><p class="dim">The README's "The overview" has the format.</p></div>`;
    if (error && !data) return `${top(list)}<div class="ov-empty"><b>The overview can't be shown</b><p>${esc(error[0].toUpperCase() + error.slice(1))}</p>${file ? `<p><code>${esc(file)}</code></p>` : ''}</div>`;
    const age = lib.freshness(data, now);
    const when = `${lib.dayWords(age.at, now)} ${hhmm(age.at)}`;
    if (error) notes.push(note(`The file can't be read now: ${esc(error)}. These rows are from ${esc(when)}.`, file));
    if (data.problems.length) notes.push(note(`<b>${lib.cantUse(data.problems.length)}</b>`, data.problems.join('\n')));
    const written = `<span class="ov-when ${age.old ? 'old' : 'dim'}"${age.said === 'file' ? '' : ` data-tip="${age.said === 'none' ? 'The file does not say when it was written: this is when it last changed' : 'The file gives a time later than its own last change: this is when it last changed'}"`}>${age.said === 'file' ? 'Written' : 'File changed'} ${esc(when)}, ${esc(lib.agoWords(now - age.at))}</span>`;
    const head = top(list, written) + notes.join('');
    if (!data.rows.length) return `${head}<div class="ov-empty"><b>The file has no rows</b><p><code>${esc(file)}</code></p></div>`;
    const c = lib.counts(data.rows, list);
    const col = (cls, count, words, more = '') => `<div class="${cls}"><b>${count}</b> ${esc(words)}${more}</div>`;
    const heads =
      col('you', c.you, 'for you') +
      col('', c.waiting, 'waiting for something else') +
      col('', c.moving, age.old ? 'moving then' : 'moving', c.still ? `<span class="still">, ${c.still} stopped</span>` : '') +
      col('', c.live, lib.liveLabel(age.at, now));
    const groups = lib.arrange(data.rows, view.by).map((g) => group(g, list, now));
    return `${head}<div class="ov-grid ov-heads"><div></div>${heads}</div>${groups.join('')}`;
  }

  // The grouping, any session asking now, whether or not a row names it, and
  // when the file was written.
  function top(list, written = '') {
    const by = lib.GROUPINGS.map((g) => `<button data-by="${g.by}" data-key="by ${g.by}" aria-pressed="${g.by === view.by}">${g.label}</button>`).join('');
    const asking = list.filter((c) => c.needsYou);
    const names = asking.length ? `<span class="ov-asking">Asking you now: ${asking.map((c) => `<button class="ov-session asks" data-stage="${esc(c.id)}" data-key="asks ${esc(c.id)}" data-tip="${esc(stageTip(c.id))}">${esc(c.name || c.id)}</button>`).join(' ')}</span>` : '';
    return `<div class="ov-top"><span class="ov-by" role="group" aria-label="Group by">${by}</span>${names}${written}</div>`;
  }

  function stageTip(id) {
    const place = placeAt(d.slots.indexOf(id));
    return `Click puts it on the stage${place >= 0 && place <= 9 ? `, as Ctrl + ${place} does` : ''}`;
  }

  // A session by its name: a click stages it where the desk has it. Only a
  // group of its own (`heads`) says that it asks or is not running: beside
  // other groups' names, one session would say so many times over.
  function session(name, list, heads = false) {
    const s = lib.runs(name, list);
    const asks = heads && s.asking;
    const off = heads && s.running === false;
    const words = `${asks ? '<i class="you"></i>' : ''}${esc(name)}${off ? ' <span class="ov-state">not running</span>' : ''}`;
    const says = s.asking ? 'Asking you now. ' : '';
    const look = `${heads ? 'ov-name' : 'ov-session'}${asks ? ' asks' : ''}${off ? ' off' : ''}`;
    if (!s.id) return `<span class="${look}"${s.running === false ? ' data-tip="No session of this name runs in the desk"' : ''}>${words}</span>`;
    return `<button class="${look}" data-stage="${esc(s.id)}" data-key="session ${esc(name)}" data-tip="${esc(says + stageTip(s.id))}">${words}</button>`;
  }

  function group(g, list, now) {
    const bySession = view.by === 'session' && !g.other;
    const name = bySession ? session(g.name, list, true) : `<span class="ov-name">${esc(g.name)}</span>`;
    const sessions = bySession ? '' : g.sessions.map((s) => session(s, list)).join('');
    const cells = lib.STATES.map((s) => `<div class="ov-cell ${s}">${g.cells[s].map((r) => row(r, list, now)).join('')}</div>`).join('');
    return `<div class="ov-grid ov-group"><div class="ov-side">${name}${sessions}</div>${cells}</div>`;
  }

  // A row: its title, its deadline, where it came from, what it waits for,
  // and for the owner the advice. The rest is in its tip. A click opens its
  // link, or stages its session where there is none.
  function row(r, list, now) {
    const link = lib.href(r.link);
    const s = r.session ? lib.runs(r.session, list) : null;
    const still = lib.isStill(r, list);
    const due = r.due ? lib.dueWords(r.due, now, hhmm) : null;
    const bits = [
      `<span class="ov-title">${esc(r.title)}</span>`,
      due ? `<b class="ov-due${due.over ? ' over' : ''}">${due.over ? 'was due' : 'by'} ${esc(due.words)}</b>` : '',
      r.state === 'waiting' ? `<span class="dim">waits for ${esc(r.waitsFor ?? 'something not named')}</span>` : '',
      still ? '<span class="dim">stopped</span>' : '',
      r.from ? `<span class="ov-from">${esc(r.from)}</span>` : '',
    ];
    const under = [r.state === 'you' && r.advice ? `<span class="ov-under">${esc(r.advice)}</span>` : '', r.link && !link ? `<span class="ov-under path">${esc(r.link)}</span>` : ''];
    const does = link ? `Click opens ${new URL(link).hostname}` : s?.id ? `Click puts ${r.session} on the stage` : '';
    const tipLines = [
      r.ifNothing && `If you do nothing: ${r.ifNothing}`,
      r.advice && `Advice: ${r.advice}`,
      r.state !== 'waiting' && r.waitsFor && `Waits for ${r.waitsFor}`,
      [view.by !== 'product' && r.product, view.by !== 'kind' && r.kind, view.by !== 'session' && r.session].filter(Boolean).join(' · '),
      does,
    ].filter(Boolean);
    const act = link ? ` data-link="${esc(link)}"` : s?.id ? ` data-stage="${esc(s.id)}"` : '';
    const tag = act ? 'button' : 'div';
    return `<${tag} class="ov-row"${act} data-key="row ${r.n}"${tipLines.length ? ` data-tip="${esc(tipLines.join('\n'))}"` : ''}><i class="${still ? 'still' : r.state}"></i><span>${bits.filter(Boolean).join(' ')}${under.join('')}</span></${tag}>`;
  }

  root.addEventListener('click', (e) => {
    // A drag that selected text is no click.
    if (!getSelection().isCollapsed) return;
    const el = e.target.closest('button');
    if (!el) return;
    if (el.dataset.by) window.desk.overview({ do: 'group', by: el.dataset.by });
    else if (el.dataset.stage) {
      // The view goes: a double click's second press is stray (renderer.js).
      acted = { id: el.dataset.stage, kind: 'view' };
      window.desk.overview({ do: 'stage', id: el.dataset.stage });
    }
    else if (el.dataset.link) window.desk.openLink(el.dataset.link, 'overview');
  });
  // A row's tip goes beside it, over the next column: under it, it would hide
  // the rows read next.
  function beside(el) {
    if (!el?.classList.contains('ov-row') || tipFor !== el) return;
    const box = el.getBoundingClientRect();
    const t = $('tip');
    const right = box.right + 8 + t.offsetWidth <= innerWidth - 6;
    t.style.left = `${Math.max(6, right ? box.right + 8 : box.left - 8 - t.offsetWidth)}px`;
    t.style.top = `${Math.max(6, Math.min(innerHeight - t.offsetHeight - 6, box.top))}px`;
  }
  document.addEventListener('mouseover', () => beside(tipFor));
  // Reached by Tab, a row says on focus what it says on hover.
  root.addEventListener('focusin', (e) => {
    if (!e.target.matches(':focus-visible') || !e.target.dataset.tip) return;
    tip(e.target);
    beside(e.target);
  });

  // The press leaves the focus where it is: with the typing, or in the view.
  $('overview-key').addEventListener('mousedown', (e) => e.preventDefault());
  $('overview-key').addEventListener('click', () => window.desk.overview({ do: 'toggle' }));

  // What the rest of the page does with a paste, a copy, a drop and the find
  // keys is for the terminals (renderer.js): taken here first while the view
  // is up. The find keys show the terminals again and then find.
  const first = (type, fn) => addEventListener(type, (e) => view.up && fn(e), true);
  first('copy', (e) => e.stopPropagation());
  for (const type of ['paste', 'dragover', 'drop']) {
    first(type, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
  }
  first('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (!e.metaKey || e.ctrlKey || e.altKey || !(e.shiftKey ? k === 's' : k === 'f')) return;
    view = { up: false };
    root.hidden = true;
    window.desk.overview({ do: 'close' });
  });
}
