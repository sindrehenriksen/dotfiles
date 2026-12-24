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
  // The topics opened to show their parts whole, by their keys, until the
  // view goes.
  const opened = new Set();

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
      opened.clear();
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
    fit();
    if (held) root.querySelector(`[data-key="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    window.overviewFocus();
    if (tipFor && !tipFor.isConnected) {
      tip((pointer && document.elementFromPoint(pointer.x, pointer.y)?.closest('[data-tip]')) ?? null);
      beside(tipFor);
    }
  }

  const MANY = 22; // topics, past which the lines stand closer
  const MORE = 78; // the width of a line's "+3 more", with the gap before it

  // As many of a topic's quieter parts as its line has room for, whole, and
  // the count of the rest.
  function fit() {
    const room = [...root.querySelectorAll('.ov-short')].map((line) => {
      const more = line.lastElementChild;
      const parts = [...line.children].slice(0, -1);
      for (const x of line.children) x.hidden = false;
      return { line, more, parts };
    });
    // Every line is measured before any is changed, for one layout in all.
    const cut = room.map(({ line, parts }) => {
      const end = line.getBoundingClientRect().right;
      const ends = parts.map((x) => x.getBoundingClientRect().right);
      if (ends.at(-1) <= end + 1) return parts.length;
      return Math.max(1, ends.findIndex((x) => x > end - MORE));
    });
    room.forEach(({ more, parts }, i) => {
      parts.forEach((x, k) => (x.hidden = k >= cut[i]));
      more.hidden = cut[i] === parts.length;
      more.textContent = `+${parts.length - cut[i]} more`;
      more.dataset.tip = [...parts.slice(cut[i]).map((x) => x.dataset.line), '', 'Click opens the topic'].join('\n');
    });
  }
  addEventListener('resize', () => view.up && fit());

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
    if (!data.rows.length) return `${top(list, '', written)}${notes.join('')}<div class="ov-empty"><b>The file has no rows</b><p><code>${esc(file)}</code></p></div>`;
    const all = lib.topics(data.rows, list);
    const c = lib.counts(all);
    // The counts are also the key to the marks.
    const count = (state, n, words, more = '') => `<span class="${state}"><i class="${state}"></i>${n == null ? '' : `<b>${n}</b> `}${esc(words)}${more}</span>`;
    // Most of what is live is part of a topic with more to do: "0 live"
    // would say that nothing is.
    const live = data.rows.some((r) => r.state === 'live') ? count('live', c.live || null, lib.liveLabel(age.at, now)) : '';
    const counts =
      count('you', c.you, 'for you') +
      count('moving', c.moving, age.old ? 'moving then' : 'moving', c.stopped ? `<span class="still">, ${lib.stoppedWords(c.stopped)}</span>` : '') +
      count('waiting', c.waiting, 'waiting for something else') +
      live;
    const groups = lib.arrange(all, view.by).map(({ name, topics }) => {
      const side = name == null ? '' : `<div class="ov-product">${esc(name)}</div>`;
      return `<div class="ov-group${name == null ? ' whole' : ''}">${side}<div>${topics.map((t) => topic(t, name == null, list, now)).join('')}</div></div>`;
    });
    return `${top(list, `<span class="ov-counts">${counts}</span>`, written)}${notes.join('')}<div${all.length > MANY ? ' class="dense"' : ''}>${groups.join('')}</div>`;
  }

  // The counts, any session asking now, whether or not a row names it, when
  // the file was written, and the grouping.
  function top(list, counts = '', written = '') {
    const by = lib.GROUPINGS.map((g) => `<button data-by="${g.by}" data-key="by ${g.by}" aria-pressed="${g.by === view.by}">${g.label}</button>`).join('');
    const asking = list.filter((c) => c.needsYou);
    const names = asking.length ? `<span class="ov-asking"><span class="ov-asks">?</span> Asking you now: ${asking.map((c) => `<button data-stage="${esc(c.id)}" data-key="asks ${esc(c.id)}" data-tip="${esc(stageTip(c.id))}">${esc(c.name || c.id)}</button>`).join(' ')}</span>` : '';
    return `<div class="ov-top">${counts}${names}${written}<span class="ov-by" role="group" aria-label="Order">${by}</span></div>`;
  }

  function stageTip(id) {
    const place = placeAt(d.slots.indexOf(id));
    return `Click puts it on the stage${place >= 0 && place <= 9 ? `, as Ctrl + ${place} does` : ''}`;
  }

  const svg = (body) => `<svg viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;
  const stroke = (path, width = 1.4) => svg(`<path d="${path}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`);
  const MARKS = {
    slack: stroke('M6.2 2.2v4M13.8 6.2h-4M9.8 13.8v-4M2.2 9.8h4M2.4 6.2h.1M9.8 2.4v.1M13.6 9.8h-.1M6.2 13.6v-.1', 2.4),
    mail: stroke('M1.7 3.5h12.6v9H1.7zM2 4l6 5 6-5'),
    // GitHub's own mark, from Octicons (MIT).
    github: svg('<path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/>'),
    // A ticked box: Jira's own mark is a diamond, as what waits has.
    jira: stroke('M2.2 2.2h11.6v11.6H2.2zM5 8.2l2.2 2.2L11 5.8'),
    session: stroke('M1.7 2.7h12.6v10.6H1.7zM4.5 6l2 2-2 2M8.5 10.3h3'),
    link: stroke('M6.5 3.5h-4v10h10v-4M9 2.5h4.5V7M13.2 2.8 7.5 8.5'),
  };
  // Where a part lives, as a small mark, with the name where the part has
  // the room for it.
  function mark(r, named) {
    const at = lib.source(r);
    if (!at) return '';
    const name = named || !MARKS[at.kind] ? esc(at.name) : '';
    return `<span class="ov-at"${name ? '' : ` role="img" aria-label="${esc(at.name)}"`}>${MARKS[at.kind] ?? ''}${name}</span>`;
  }

  // The attributes and the tag of a part a click acts on: it opens its link,
  // or stages its session where there is none.
  function pressing(r, list) {
    const link = lib.href(r.link);
    const id = !link && r.session ? lib.runs(r.session, list).id : null;
    const does = link ? `Click opens ${new URL(link).hostname}` : id ? `Click puts ${r.session} on the stage` : '';
    return { tag: does ? 'button' : 'div', act: link ? ` data-link="${esc(link)}"` : id ? ` data-stage="${esc(id)}"` : '', does };
  }

  function deadline(r, now) {
    if (!r.due || r.state === 'live') return '';
    const due = lib.dueWords(r.due, now, hhmm);
    return `<b class="ov-due${due.over ? ' over' : ''}">${due.over ? 'was due' : 'by'} ${esc(due.words)}</b>`;
  }

  // A part on a line of its own, whole: for the owner always, the others in
  // a topic that is opened. `lead`: its title is the topic's name. After a
  // question the advice is named as advice: a bare "Yes" there would read as
  // the owner's own answer.
  function whole(r, t, list, now, lead = false) {
    const { tag, act, does } = pressing(r, list);
    const mine = r.state === 'you';
    const still = lib.isStill(r, list);
    const at = lib.source(r);
    const bits = [
      `<span class="ov-title">${esc(r.title)}</span>`,
      deadline(r, now),
      r.state === 'waiting' ? `<span class="dim">waits for ${esc(r.waitsFor ?? 'something not named')}</span>` : '',
      still ? '<span class="ov-stopped">stopped</span>' : '',
      mine && r.advice ? `<span class="ov-advice">${r.title.endsWith('?') ? 'Advice: ' : ''}${esc(r.advice)}</span>` : '',
      r.link && !lib.href(r.link) ? `<span class="ov-path">${esc(r.link)}</span>` : '',
      mark(r, true),
    ];
    const says = [
      r.ifNothing && `If you do nothing: ${r.ifNothing}`,
      !mine && r.advice && `Advice: ${r.advice}`,
      r.state !== 'waiting' && r.waitsFor && `Waits for ${r.waitsFor}`,
      [r.product !== t.product && r.product, at?.name !== r.session && r.session].filter(Boolean).join(' · '),
      does,
    ].filter(Boolean);
    const glyph = mine || lead ? '' : `<i class="${still ? 'still' : r.state}"></i>`;
    return `<${tag} class="ov-part whole${mine ? ' mine' : ''}${lead ? ' lead' : ''}"${act} data-key="part ${esc(r.key)}"${says.length ? ` data-tip="${esc(says.join('\n'))}"` : ''}>${glyph}<span>${bits.filter(Boolean).join(' ')}</span></${tag}>`;
  }

  // A part in the topic's one line of them.
  const WORDS = { moving: 'Moving', waiting: 'Waiting', live: 'Live' };
  function short(r, t, list, now) {
    const { tag, act, does } = pressing(r, list);
    const still = lib.isStill(r, list);
    const at = lib.source(r);
    const says = [
      `${r.title}${still ? ' (stopped: its session is not running)' : ''}`,
      r.waitsFor && `Waits for ${r.waitsFor}`,
      r.advice && `Advice: ${r.advice}`,
      r.ifNothing && `If you do nothing: ${r.ifNothing}`,
      [r.product !== t.product && r.product, at?.name, at?.name !== r.session && r.session].filter(Boolean).join(' · '),
      does,
    ].filter(Boolean);
    // What a topic waits for is its news; in one that moves it is detail.
    const waits = t.state === 'waiting' && r.state === 'waiting' && r.waitsFor ? `<span class="ov-waits">waits for ${esc(r.waitsFor)}</span>` : '';
    return `<${tag} class="ov-part"${act} data-key="part ${esc(r.key)}" data-line="${esc(`${still ? 'Stopped' : WORDS[r.state]}: ${r.title}`)}" data-tip="${esc(says.join('\n'))}"><i class="${still ? 'still' : r.state}"></i><span class="ov-title">${esc(r.title)}</span>${deadline(r, now)}${still && !t.still ? '<span class="ov-stopped">stopped</span>' : ''}${waits}${mark(r)}</${tag}>`;
  }

  // A topic: its state, its name, what is for the owner in it, and under
  // that the other parts in one line, or each whole once it is opened.
  function topic(t, withProduct, list, now) {
    const asks = t.asking.map((name) => {
      const { id } = lib.runs(name, list);
      return ` <button class="ov-asks" data-stage="${esc(id)}" data-key="asking ${esc(t.key)} ${esc(name)}" aria-label="${esc(name)} asks you now" data-tip="${esc(`${name} asks you now\n${stageTip(id)}`)}">?</button>`;
    }).join('');
    const open = opened.has(t.key);
    const toggle = `data-open="${esc(t.key)}" aria-expanded="${open}"`;
    const name = t.alone
      ? ''
      : `<div class="ov-name">${t.rest.length ? `<button ${toggle} data-key="open ${esc(t.key)}">${esc(t.name)}</button>` : esc(t.name)}${t.still ? ' <span class="ov-stopped">stopped</span>' : ''}${asks}</div>`;
    const rest = open
      ? `${t.rest.map((r) => whole(r, t, list, now)).join('')}<button class="ov-more" ${toggle} data-key="more ${esc(t.key)}">Show less</button>`
      : t.rest.length
        ? `<div class="ov-short">${t.rest.map((r) => short(r, t, list, now)).join('')}<button class="ov-more" ${toggle} data-key="more ${esc(t.key)}"></button></div>`
        : '';
    const parts = t.alone ? `${whole([...t.yours, ...t.rest][0], t, list, now, true)}${asks}` : t.yours.map((r) => whole(r, t, list, now)).join('') + rest;
    return `<div class="ov-topic ${t.state}${t.alone ? ' alone' : ''}"><i class="${t.still ? 'still' : t.state}"></i>${name}<div class="ov-parts">${parts}</div>${withProduct ? `<div class="ov-of">${esc(t.product ?? '')}</div>` : ''}</div>`;
  }

  root.addEventListener('click', (e) => {
    // A double click's second press is stray: the first may have folded or
    // opened a list, and slid another part under the pointer. A drag that
    // selected text is no click either.
    if (e.detail > 1 || !getSelection().isCollapsed) return;
    const el = e.target.closest('button');
    if (!el) return;
    if (el.dataset.open) {
      const key = el.dataset.open;
      if (!opened.delete(key)) opened.add(key);
      drawOverview();
    }
    else if (el.dataset.by) window.desk.overview({ do: 'group', by: el.dataset.by });
    else if (el.dataset.stage) {
      // The view goes: a double click's second press is stray (renderer.js).
      acted = { id: el.dataset.stage, kind: 'view' };
      window.desk.overview({ do: 'stage', id: el.dataset.stage });
    }
    else if (el.dataset.link) window.desk.openLink(el.dataset.link, 'overview');
  });
  // The tip of a part on its own line goes beside it: under it, it would hide
  // the lines read next. Without the room it stays under.
  function beside(el) {
    if (!el?.classList.contains('whole') || tipFor !== el) return;
    const box = el.getBoundingClientRect();
    const t = $('tip');
    if (box.right + 8 + t.offsetWidth > innerWidth - 6) return;
    t.style.left = `${box.right + 8}px`;
    t.style.top = `${Math.max(6, Math.min(innerHeight - t.offsetHeight - 6, box.top))}px`;
  }
  document.addEventListener('mouseover', () => beside(tipFor));
  // Reached by Tab, a part says on focus what it says on hover.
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
