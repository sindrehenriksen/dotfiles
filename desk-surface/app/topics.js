// The topics view: the sessions on one line over the stage; beside it what is
// due or numbered for the owner and then the work by topic, with what the
// sessions off the screen ask over it. The rows come
// from the window (lib/overview-file.mjs); lib/overview.mjs groups and words
// them, and lib/topics.mjs orders them and says the rest. Loaded after renderer.js,
// whose state and helpers it uses; the stage and the cards a second stage or
// a typed-into card takes the topics' place with are drawn there.
'use strict';

{
  let lib = null;
  let says = null;
  let file = null;
  let cloud = null;
  let cloudData = null;
  // What is open, by its key: a topic, showing every part, and a row for the
  // owner, in place. A row of the open topic opens within it.
  let openKey = null;
  let openRow = null;
  const OPEN_TOPIC = '.row.here, .qtopic.here';

  Promise.all([import('../lib/overview.mjs'), import('../lib/topics.mjs'), import('../lib/cloud.mjs')])
    .then(([a, b, c]) => ((lib = a), (says = b), (cloud = c), drawView()))
    .catch((e) => ($('status').textContent = `topics: ${e.message}`));

  window.desk.on('topics', (m) => {
    file = m;
    drawView();
    if (openMessage) window.orderMessages();
  });

  window.desk.on('cloud', (m) => {
    cloudData = m;
    drawView();
  });

  const svg = (body) => `<svg viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;
  const stroke = (path, width = 1.4) => svg(`<path d="${path}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`);
  const ICONS = {
    slack: stroke('M6.2 2.2v4M13.8 6.2h-4M9.8 13.8v-4M2.2 9.8h4M2.4 6.2h.1M9.8 2.4v.1M13.6 9.8h-.1M6.2 13.6v-.1', 2.4),
    mail: stroke('M1.7 3.5h12.6v9H1.7zM2 4l6 5 6-5'),
    // GitHub's own mark, from Octicons (MIT).
    github: svg('<path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/>'),
    // A ticked box: Jira's own mark is a diamond, as what waits has.
    jira: stroke('M2.2 2.2h11.6v11.6H2.2zM5 8.2l2.2 2.2L11 5.8'),
    session: stroke('M1.7 2.7h12.6v10.6H1.7zM4.5 6l2 2-2 2M8.5 10.3h3'),
    link: stroke('M6.5 3.5h-4v10h10v-4M9 2.5h4.5V7M13.2 2.8 7.5 8.5'),
  };

  window.placeIcon = (kind) => ICONS[kind];

  const main = () => document.querySelector('main');
  // The list in its wide form: not beside an open message.
  const wideList = () => main().classList.contains('wide') && !openMessage?.shown();
  const panelCards = () => deskLib?.panelCards(d) ?? [];

  function drawView() {
    if (!inTopics() || !lib) return;
    drawLine();
    drawBars();
    drawPanel(false);
    drawCloud();
    drawList();
  }
  window.drawTopics = drawView;

  // The sessions: each its number and name, a dot filled while it works and
  // hollow at its prompt, a question mark while it asks.
  const STATE_WORDS = { asks: 'asks you', works: 'working', prompt: 'at its prompt', stopped: 'stopped' };
  const DOT = { asks: '<span class="q" aria-hidden="true">?</span>', works: '<i class="dot works" aria-hidden="true"></i>', prompt: '<i class="dot" aria-hidden="true"></i>', stopped: '<i class="dot stopped" aria-hidden="true"></i>' };
  const SHORT_NAME = 5;
  // Places past the tenth have no key.
  const keyOf = (place) => (place <= 9 ? `Ctrl + ${place}` : null);
  function session(id, i, now, panel) {
    const place = placeAt(i);
    const c = cards.get(id);
    const state = says.sessionState(c, now);
    const name = names.card(c, id);
    const cls = ['s', id === d.stage && 'on', state === 'asks' && 'asks', panel.includes(id) && 'beside', c?.state === 'gone' && 'off', name.length <= SHORT_NAME && 'short'].filter(Boolean).join(' ');
    const draft = c?.unsent || c?.unrestored ? '<span class="draft-mark">✎<span class="sr"> draft</span></span>' : '';
    const dropped = d.drops?.[id] ? '<span class="dropped-mark">dropped in</span>' : '';
    const stands = c && standing(c);
    const tip = [c?.folder, c?.seat && `seat ${c.seat}`, c && `${stateLabel(c)}${warmFor(c)}`, c?.unsent && `draft: ${draftStart(c.unsent)}`, keyOf(place)].filter(Boolean).join(' · ') + (stands ? `\n${stands.text}${stands.full ? `: ${stands.full}` : ''}` : '');
    const words = [state && STATE_WORDS[state], id === d.stage && 'on the stage', panel.includes(id) && 'beside the stage'].filter(Boolean).join(', ');
    return `<button class="${cls}" data-place="${place}" data-id="${esc(id)}" data-tip="${esc(tip)}"${id === d.stage ? ' aria-current="true"' : ''}><span class="sl">${place}</span>${state ? DOT[state] : ''}<span class="n">${bellMark(id)}${esc(name)}</span>${draft}${dropped}<span class="sr">${words ? `, ${words}` : ''}</span></button>`;
  }

  // What a terminal's own note says for as long as it holds.
  function standing(c) {
    const hint = restartHint(c);
    if (hint) return { text: hint[0], full: hint[1] ?? '' };
    return c.unrestored ? { text: 'not put back', full: c.unrestored } : null;
  }
  // At the line's end, what was a note in the stage's head: what is said for a
  // moment, else what holds for the staged terminal or for one that failed.
  function noteWords() {
    const s = said();
    if (s && !s.asking && !saysInList()) return { html: s.html, full: '', brief: true };
    const staged = cards.get(d.stage);
    const c = (staged && standing(staged) && staged) ?? [...cards.values()].find((x) => x.restartFailed);
    const x = c && standing(c);
    return x ? { html: `${esc(names.card(c))}: ${esc(x.text)}${c.unrestored && x.text === 'not put back' ? `: ${esc(draftStart(c.unrestored))}` : ''}`, full: x.full } : null;
  }
  const NOTE_ROOM = 90;
  function placeNote() {
    const el = $('line-note');
    el.classList.remove('over', 'none');
    if (!el.firstChild || el.scrollWidth <= el.clientWidth) return;
    if (el.firstChild.classList.contains('brief')) el.classList.add('over');
    else el.classList.toggle('none', el.clientWidth < NOTE_ROOM);
  }

  function drawLine() {
    const now = Date.now();
    const panel = panelCards();
    const items = d.slots.map((id, i) => (id != null ? session(id, i, now, panel) : '')).join('');
    const note = noteWords();
    put('line-note', note ? `<span${note.brief ? ' class="brief"' : ''}${note.full ? ` data-tip="${esc(note.full)}"` : ''}>${note.html}</span>` : '');
    if (put('names', items)) markDrag();
    if (stagedIn !== d.stage) {
      stagedIn = d.stage;
      const [box, el] = [$('names').getBoundingClientRect(), $('names').querySelector('.on')?.getBoundingClientRect()];
      if (el && (el.left < box.left || el.right > box.right)) $('names').scrollLeft += el.left - box.left;
    }
    fitLine();
  }
  // The staged terminal is brought into sight once, so a scroll holds.
  let stagedIn = null;
  // How many names are out of sight, to either side.
  function countNames() {
    const box = $('names');
    const more = $('names-more');
    more.hidden = true;
    more.hidden = box.scrollWidth <= box.clientWidth + 1;
    const { left, right } = box.getBoundingClientRect();
    let n = 0;
    // One cut by the edge would be a number with no name.
    for (const el of box.children) {
      const { left: from, right: to } = el.getBoundingClientRect();
      const out = !more.hidden && (from < left - 2 || to > right + 2);
      el.classList.toggle('out', out);
      n += out;
    }
    more.textContent = `+${n}`;
    more.dataset.tip = `${n} more: click to scroll there`;
  }
  const fitLine = () => (countNames(), placeNote());
  $('names').addEventListener('scroll', countNames);
  new ResizeObserver(fitLine).observe($('line'));
  // On to the first name not whole at the right, and from the end back to the
  // start.
  $('names-more').addEventListener('click', () => {
    const box = $('names');
    const { left, right } = box.getBoundingClientRect();
    const next = [...box.children].find((el) => el.getBoundingClientRect().right > right + 2);
    if (next) box.scrollLeft += next.getBoundingClientRect().left - left;
    else box.scrollLeft = 0;
  });

  // Over the stage's first rows: what a key asks. What the sessions off the
  // screen ask is said over the topics; where a second stage or a card has
  // their place, over the stage, clear of the cursor's row.
  const LOW_STAGE = 500;
  const panelHere = () => $('topics').clientWidth > 0;
  // While the list has the typing what is said is about it, and stands in its
  // keys' place (drawKeys).
  const saysInList = () => !!d.list && panelHere();
  const askers = (limit) => says.askBars({ slots: d.slots, cards, shown: [d.stage, ...panelCards()], limit });
  function drawBars() {
    const s = said();
    put('bar-say', s?.asking ? `<div class="bar"><span class="say asking">${s.html}</span></div>` : '');
    const { bars, more } = panelHere() ? { bars: [], more: [] } : askers($('stage').clientHeight < LOW_STAGE ? 1 : 2);
    const rest = more.length ? `<div class="bar">+${more.length} asking: ${more.map((x) => `<button class="more" data-place="${x.place}" data-tip="${esc(askTip(x))}"><span class="sl">${x.place}</span> ${esc(names.card(x.card, x.id))}</button>`).join('')}</div>` : '';
    if (put('stage-asks', bars.map((x) => bar(x)).join('') + rest)) markCut($('stage-asks'));
    clearCursor();
  }
  function askTip({ card, place }) {
    const a = says.asked(card);
    return `${[a.title, a.words, a.code].filter(Boolean).join('\n')}\n${card.since ? `Since ${hhmm(card.since)}. ` : ''}Click puts it on the stage${keyOf(place) ? `, as ${keyOf(place)} does` : ''}`;
  }
  function bar(x, short = false) {
    const { id, place, card } = x;
    const a = says.asked(card);
    return `<button class="bar ask-bar${short ? ' short' : ''}" data-place="${place}" data-id="${esc(id)}" data-tip="${esc(askTip(x))}"><span class="sl">${place}</span><span class="what"><b>${esc(names.card(card, id))}</b> ${a.title ? `<span class="dim">${esc(a.title)}:</span> ` : ''}${esc(a.words)}${a.code ? ` <code>${esc(a.code)}</code>` : ''}</span><span class="cut" hidden>cut short</span>${card.since ? `<span class="since dim">since ${esc(hhmm(card.since))}</span>` : ''}</button>`;
  }
  // One too long for its room is cut, and the bar says so.
  function markCut(box) {
    for (const el of box.querySelectorAll('.ask-bar')) {
      const what = el.querySelector('.what');
      el.querySelector('.cut').hidden = true;
      el.querySelector('.cut').hidden = what.scrollWidth <= what.clientWidth && what.scrollHeight <= what.clientHeight + 2;
    }
  }
  for (const id of ['stage-asks', 'topics-asks']) new ResizeObserver(() => markCut($(id))).observe($(id));

  // The bars over the stage lie at its top, under what a key asks, and at its
  // bottom while the cursor is in the rows they would cover there.
  let followed = null;
  function clearCursor() {
    const box = $('stage-asks');
    const t = terms.get(d.stage);
    if (t && followed !== t) {
      followed = t;
      t.term.onCursorMove(() => followed === t && box.firstChild && clearCursor());
    }
    if (!box.firstChild) return box.classList.remove('low');
    const over = $('bars').offsetHeight;
    const screen = t?.el.querySelector('.xterm-screen')?.getBoundingClientRect();
    const line = screen && screen.height / t.term.rows;
    const top = $('stage-wrap').getBoundingClientRect();
    const at = screen ? screen.top + t.term.buffer.active.cursorY * line : Infinity;
    const height = box.offsetHeight + line;
    const low = at < top.top + over + height && at + line < top.bottom - height;
    box.classList.toggle('low', low);
    box.style.top = low ? '' : `${over}px`;
  }

  // Where a part lives: its session's number, as in the line on top, and the
  // mark of the place its link opens; with no link, its place's mark where it
  // has no session here. `opened`: the link has a line of its own.
  function where(r, list, opened = false) {
    const run = r.session ? lib.runs(r.session, list) : null;
    const at = run?.id != null ? d.slots.indexOf(run.id) : -1;
    const name = r.session && names.of(r.session);
    const here = at < 0 ? '' : `<button class="at" data-stage="${esc(run.id)}" data-place="${placeAt(at)}" data-tip="${esc(`${name} to the stage`)}"><span class="sl">${placeAt(at)}</span><span class="sr">${esc(name)} to the stage</span></button>`;
    if (r.message) return `<button class="at" data-message="${esc(r.message)}" data-tip="Open it here">${ICONS[lib.source(r).kind]}<span class="sr">${esc(r.from)}, open it here</span></button>`;
    const link = lib.href(r.link);
    if (here && !link) return here;
    const away = !here && link && r.session ? `<span class="at" data-tip="${esc(`${name}, not in the desk`)}">${ICONS.session}<span class="sr">${esc(name)}</span></span>` : '';
    if (opened && link) return here || away;
    const source = lib.source(r);
    if (!source) return '';
    const from = source.kind === 'session' ? name : source.name;
    const icon = ICONS[source.kind] ? `${ICONS[source.kind]}<span class="sr">${esc(from)}</span>` : `<span class="from">${esc(from)}</span>`;
    return link ? `<button class="at" data-link="${esc(link)}" data-tip="${esc(`Open ${new URL(link).hostname}`)}">${icon}</button>${here || away}` : `<span class="at" data-tip="${esc(from)}">${icon}</span>`;
  }

  // The words of a message, or of a part that does not wait on the owner: a
  // click opens its link, or stages its session where there is none, and its
  // tip says what the line leaves out.
  function what(r, list, words) {
    if (r.message) return `<button class="what" data-key="part ${esc(r.key)}" data-message="${esc(r.message)}">${words} <span class="ready${r.ready ? '' : ' held'}">${esc(r.mark)}</span></button>`;
    const link = lib.href(r.link);
    const run = !link && r.session ? lib.runs(r.session, list) : null;
    const id = run?.id != null && d.slots.includes(run.id) ? run.id : null;
    const does = link ? `Click opens ${new URL(link).hostname}` : id ? `Click puts ${names.of(r.session)} on the stage` : '';
    const tip = [r.advice && lib.adviceWords(r), r.ifNothing && lib.ifNothingWords(r), lib.waitsWords(r), does].filter(Boolean).join('\n');
    const attrs = `class="what" data-key="part ${esc(r.key)}"${tip ? ` data-tip="${esc(tip)}"` : ''}`;
    if (link) return `<button ${attrs} data-link="${esc(link)}">${words}</button>`;
    return id ? `<button ${attrs} data-stage="${esc(id)}">${words}</button>` : `<span ${attrs} role="button" aria-disabled="true">${words}</span>`;
  }

  const stopped = (r, list) => (lib.isStill(r, list) ? ' <span class="stopped">stopped</span>' : '');
  const path = (r) => (r.link && !lib.href(r.link) ? ` <span class="path">${esc(r.link)}</span>` : '');
  const title = (words, lead) => `<span class="row-title${lead ? ' lead' : ''}">${esc(words)}</span>`;
  const dueSpan = (due) => (due ? ` <span class="due">${esc(due.words)}</span>` : '');
  // The headline of a row for the owner, with what it blocks at its end: then
  // the two share one line, and the title is cut first.
  function headed(r, due, lead) {
    const tag = lib.blocksTag(r, names.of);
    const words = `${title(lib.headline(r), lead)}${dueSpan(due)}`;
    return tag ? `<span class="headline">${words}<span class="blocks ${r.blocks}">${esc(tag)}</span></span>` : words;
  }

  const linkWords = (link) => {
    const { kind, name } = lib.source({ link });
    return `Open ${kind === 'github' || kind === 'link' ? 'on' : 'in'} ${name} ↗`;
  };
  // A row that waits on the owner opens where it stands: its title and advice
  // whole, what comes of doing nothing, what it blocks, and its link on a line
  // of its own. A message has a view of its own instead. Its mark is its
  // number, where it has one. `lead`: its title is its topic's name. `shown`:
  // its topic is open, so it reads whole without being opened.
  function yourRow(r, list, now, full, { lead = false, shown = false } = {}) {
    if (r.message) return `<div class="ask${r.message === openMessage?.open() ? ' open' : ''}"><i class="you" aria-hidden="true"></i>${what(r, list, title(r.title, lead))}${where(r, list)}</div>`;
    const open = openRow === r.key;
    const whole = open || shown;
    const link = lib.href(r.link);
    const due = lib.deadlineWords(r, now, hhmm);
    const advice = r.advice && ((!whole && !full && says.shortAdvice(r)) || `Advice: ${r.advice}`);
    const number = r.question?.number;
    const fullTitle = r.question?.title ?? r.title;
    const blocks = lib.blocksWords(r, names.of);
    const words = [
      // The number is in the button's name, though it stands outside it.
      number ? `<span class="sr">${esc(number)}. </span>` : '',
      whole ? `${title(fullTitle, lead || open)}${dueSpan(due)}` : headed(r, due, lead),
      advice ? `<span class="said${whole || full ? '' : ' one'}">${esc(advice)}</span>` : '',
      open && r.ifNothing ? `<span class="said">${esc(lib.ifNothingWords(r))}</span>` : '',
      whole && blocks ? `<span class="said blocks ${esc(r.blocks)}">${esc(blocks)}</span>` : '',
      whole || full ? path(r) : '',
    ].join('');
    const tip = [!whole && (r.short || lib.blocksTag(r)) && fullTitle, !whole && advice, !open && r.ifNothing && lib.ifNothingWords(r), lib.waitsWords(r), !whole && blocks, !open && 'Click opens it here'].filter(Boolean).join('\n');
    const out = open && link ? `<div class="p"><button class="what" data-key="link ${esc(r.key)}" data-link="${esc(link)}">${esc(linkWords(link))}</button></div>` : '';
    const mark = number ? `<b class="no" aria-hidden="true">${esc(number)}</b>` : '<i class="you" aria-hidden="true"></i>';
    return `<div class="ask inplace${open ? ' here' : ''}">${mark}<div class="body"><button class="what" data-key="part ${esc(r.key)}" data-inplace="${esc(r.key)}" aria-expanded="${open}"${tip ? ` data-tip="${esc(tip)}"` : ''}>${words}</button>${out}</div>${where(r, list, open)}</div>`;
  }

  // Every part of a topic but those for the owner, under its state's words.
  const GROUPS = { moving: 'moving', waiting: 'waiting for others', live: 'already live' };
  function groups(t, list) {
    return Object.entries(GROUPS)
      .map(([state, words]) => {
        const parts = t.rest.filter((r) => r.state === state);
        if (!parts.length) return '';
        const part = (r) => {
          const waits = state === 'waiting' && r.waitsFor ? ` <span class="dim">· ${esc(r.waitsFor)}</span>` : '';
          return `<div class="p">${what(r, list, `${esc(r.title)}${waits}${stopped(r, list)}${path(r)}`)}${where(r, list)}</div>`;
        };
        return `<div class="grp"><div class="dim">${words}</div><div>${parts.map(part).join('')}</div></div>`;
      })
      .join('');
  }

  // A mark per part that moves or waits.
  function marks(t, list) {
    const kinds = t.rest.filter((r) => r.state !== 'live').map((r) => (lib.isStill(r, list) ? 'still' : r.state));
    const said = [['moving', 'moving'], ['still', 'stopped'], ['waiting', 'waiting for others']]
      .map(([k, words]) => [kinds.filter((x) => x === k).length, words])
      .filter(([n]) => n)
      .map(([n, words]) => `${n} ${words}`)
      .join(', ');
    return `<span class="marks" aria-hidden="true">${kinds.map((k) => `<i class="${k}"></i>`).join('')}</span><span class="sr">, ${said}</span>`;
  }

  const toggle = (t) => `data-open="${esc(t.key)}" aria-expanded="${openKey === t.key}"`;

  function row(t, list, now, full, ended = '') {
    // It has no name to open it by.
    if (t.alone) return `<section class="row alone" data-row data-key="row ${esc(t.key)}">${yourRow(t.yours[0], list, now, full, { lead: true })}${ended}</section>`;
    const open = openKey === t.key;
    return `<section class="row${open ? ' here' : ''}" data-row data-key="row ${esc(t.key)}"><button class="name" data-key="name ${esc(t.key)}" ${toggle(t)}>${esc(t.name)}</button><div>${t.yours.map((r) => yourRow(r, list, now, full, { shown: open })).join('')}${ended}${open ? groups(t, list) : ''}</div></section>`;
  }

  // A message discarded or placed, until it is taken off the list: under its
  // topic, and counted nowhere.
  function endedRow(m) {
    const does = m.state === 'discarded' ? `<button class="does" data-does="undo-row" data-id="${esc(m.id)}">undo</button>` : m.link ? `<button class="does" data-link="${esc(m.link)}">open</button>` : '';
    return `<div class="ask ended${m.id === openMessage?.open() ? ' open' : ''}"><button class="what" data-key="ended ${esc(m.id)}" data-message="${esc(m.id)}">${esc(m.title)} · ${esc(m.words)}</button>${does}<button class="off" data-does="clear-row" data-id="${esc(m.id)}" data-tip="Take it off the list" aria-label="Take it off the list">×</button></div>`;
  }
  // The rows with a part for the owner, each with its topic's ended messages,
  // and then the topics that have only those.
  function mineRows(mine, list, now, full) {
    const ended = Map.groupBy(openMessage?.ended() ?? [], (m) => m.topic.trim().toLowerCase());
    const html = mine.map((t) => {
      const key = t.name.trim().toLowerCase();
      const its = (ended.get(key) ?? []).map(endedRow).join('');
      ended.delete(key);
      return row(t, list, now, full, its);
    });
    for (const [key, all] of ended) html.push(all[0].topic === all[0].title ? `<section class="row alone" data-row data-key="ended ${esc(key)}">${all.map(endedRow).join('')}</section>` : `<section class="row" data-row data-key="ended ${esc(key)}"><span class="name">${esc(all[0].topic)}</span><div>${all.map(endedRow).join('')}</div></section>`);
    return html.join('');
  }

  // What stands by itself over the topics, then the topics with something for
  // the owner (lib/topics.mjs, panel).
  function yourRows({ dueNow, questions, mine }, list, now, full) {
    const alone = [dueNow, questions].filter((g) => g.length).map((g) => `<section class="row top">${g.map((r) => yourRow(r, list, now, full)).join('')}</section>`);
    return `${alone.join('')}${mineRows(mine, list, now, full)}`;
  }

  function quietPart(quiet, list) {
    if (!quiet.length) return '';
    const names = quiet.map((t) => {
      const open = openKey === t.key;
      return `<div class="qtopic${open ? ' here' : ''}"><button class="qt" data-row data-key="q ${esc(t.key)}" ${toggle(t)}><span>${esc(t.name)}</span>${marks(t, list)}</button>${open ? groups(t, list) : ''}</div>`;
    });
    const still = quiet.some((t) => t.stopped) ? '<span><i class="still"></i>stopped</span>' : '';
    return `<div class="quiet"><div class="legend"><span>${quiet.length} other${quiet.length === 1 ? '' : 's'}</span><span><i class="moving"></i>moving</span><span><i class="waiting"></i>waiting for others</span>${still}</div><div class="names">${names.join('')}</div></div>`;
  }

  const empty = (title, ...lines) => `<div class="empty"><b>${title}</b>${lines.filter(Boolean).map((l) => `<p>${l}</p>`).join('')}</div>`;

  // What is over the list, with `asking` sessions counted in, and the list.
  function panelHtml(asking) {
    const list = [...cards.values()];
    const written = openMessage?.rows() ?? [];
    const n = written.length;
    const ready = openMessage?.toSend() ?? 0;
    const toSend = ready && !openMessage.shown() ? `, ${ready} to send<span class="key">Cmd + n</span>` : '';
    const damaged = openMessage?.damaged() ?? 0;
    const unread = damaged ? `<div class="problem">${damaged === 1 ? 'A message\'s file' : `${damaged} messages' files`} can't be read, and ${damaged === 1 ? 'is' : 'are'} left out.</div>` : '';
    const counted = (you, age = '') => `<div class="head"><span class="you"><b>${you + asking}</b> for you${toSend}</span>${age}</div>`;
    // Messages are ready whether or not the file is there to list the rest.
    const alone = lib.topics(written, list);
    const bare = (html) => ({ top: asking || n ? counted(n) : '', list: `${unread}${yourRows(says.panel(alone, Date.now()), list, Date.now(), false)}${html}` });
    if (!file) return bare('');
    const now = Date.now();
    const { unset, error, data, settings, file: at } = file;
    const code = (s) => `<code>${esc(s)}</code>`;
    const sentence = (s) => esc(s[0].toUpperCase() + s.slice(1));
    if (unset) return bare(empty('No topics file is set', `Add ${code('"overview": "/path/to/the/file.json"')} to ${code(settings)}`, 'The README\'s "The topics" has the format.'));
    if (error && !data) return bare(empty('The topics can\'t be shown', sentence(error), at && code(at)));
    const age = lib.freshness(data, now);
    const today = new Date(age.at).toDateString() === new Date(now).toDateString();
    const when = `${today ? '' : `${lib.dateWords(age.at)} `}${hhmm(age.at)}`;
    const asOf = `${age.said === 'file' ? 'as of' : 'file changed'} ${when}`;
    const ageMark = `<span class="asof${age.old ? ' old' : ' dim'}">${esc(age.old ? `Old: ${asOf}, ${lib.agoWords(now - age.at)}` : asOf)}</span>`;
    const notes = [unread];
    if (error) notes.push(`<div class="problem">The file can't be read now: ${esc(error)}. These are from ${esc(when)}.</div>`);
    if (data.problems.length) notes.push(`<div class="problem" data-tip="${esc(data.problems.join('\n'))}">${lib.cantUse(data.problems.length)}</div>`);
    const all = lib.topics([...data.rows, ...written], list);
    topicsNow = { all, listed: [] };
    const top = counted(lib.counts(all).you, ageMark);
    if (!data.rows.length && !n && !openMessage?.ended().length) return { top, list: `${notes.join('')}${empty('The file has no rows', code(at))}` };
    const panel = says.panel(all, now);
    topicsNow.listed = [...panel.mine, ...panel.quiet];
    return { top, list: `${notes.join('')}${yourRows(panel, list, now, wideList())}${quietPart(panel.quiet, list)}` };
  }

  // The messages in the order the list has them, for Cmd + n.
  window.orderMessages = () => {
    if (!lib) return;
    const all = lib.topics([...(file?.data?.rows ?? []), ...openMessage.rows()], [...cards.values()]);
    openMessage.order(says.panel(all, Date.now()).mine.flatMap((t) => t.yours).filter((r) => r.message).map((r) => r.message));
  };

  // Nothing in the panel moves under the pointer, or under the mark while the
  // list has the typing: a change waits until that leaves, the pointer has lain
  // still for POINTER_MS, or no key has come for KEYS_MS. The amber name on the
  // line over the stage comes at once.
  const POINTER_MS = 30000;
  const KEYS_MS = 10000;
  let pointerAt = null;
  let letGo = null;
  const heldUntil = () => Math.max(pointerAt == null ? 0 : pointerAt + POINTER_MS, d.list ? markedAt + KEYS_MS : 0);
  const pointed = () => panelHere() && Date.now() < heldUntil();
  $('topics').addEventListener('mousemove', () => (pointerAt = Date.now()));
  $('topics').addEventListener('mouseleave', () => {
    pointerAt = null;
    drawPanel(false);
  });

  // What is typed, pasted or dictated into a terminal says the hand is done
  // with the list: the pointer left lying there holds nothing until it moves.
  const MODIFIERS = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'];
  for (const type of ['keydown', 'paste', 'input']) {
    addEventListener(
      type,
      (e) => {
        if (pointerAt == null || !e.target.closest?.('.term')) return;
        if (type === 'keydown' && (e.metaKey || MODIFIERS.includes(e.key))) return;
        pointerAt = null;
        drawPanel(false);
      },
      true,
    );
  }

  // Drawn anew when what it says changes. What is being read stays where it is,
  // whether the file or a question changed: the marked row while the list has
  // the typing, so that Return and c act on what is seen, else what was at the
  // list's top. Without the typing, a list within TOP_PX of its top, less than
  // half a row, stays at the top, so that what comes in above is seen.
  // `own`: the owner's own press, in the list, which waits for nothing.
  // `hold`: the key of what was pressed, which stays where it is.
  // `panelShown`: what is drawn, the part over the list and the list apart,
  // since such a press draws the list alone.
  let panelShown = null;
  // The topics the rows drawn are of: `all` the file's, and `listed` those the
  // panel lists, `Other` among them.
  let topicsNow = { all: [], listed: [] };
  let topicsDrawn = topicsNow;
  const WHOLE = 2;
  const TOP_PX = 12;
  // Where holding the marked row has scrolled a list that was at its top, to be
  // put back there when the typing leaves it; null once the owner has scrolled
  // or moved the mark.
  let leftTop = null;
  function drawPanel(own, hold) {
    if (!says || !panelHere()) return;
    const { bars } = askers(Infinity);
    const { top, list } = panelHtml(bars.length);
    const asks = bars.map((x, i) => bar(x, i >= WHOLE)).join('');
    const head = `${top}${asks}`;
    clearTimeout(letGo);
    // One answered meanwhile fades and keeps its room, until it asks again.
    for (const el of $('topics-asks').children) el.classList.toggle('done', !bars.some((x) => x.id === el.dataset.id));
    if (head === panelShown?.head && list === panelShown.list) return;
    const held = panelShown != null && pointed();
    if (held) letGo = setTimeout(() => drawPanel(false), heldUntil() - Date.now() + 50);
    if (held && !own) return;
    const box = $('topics-scroll');
    const edge = box.getBoundingClientRect().top;
    const shows = (el) => el.getBoundingClientRect().bottom > edge + 1;
    const pressed = hold ? box.querySelector(`[data-key="${CSS.escape(hold)}"]`) : null;
    const mine = !pressed && d.list && marked();
    const kept = pressed ?? (mine && box.contains(mine) && shows(mine) ? mine : null);
    const wasTop = box.scrollTop < TOP_PX || box.scrollTop === leftTop;
    const atTop = !kept && wasTop;
    const anchor = kept ?? (atTop ? null : [...box.querySelectorAll('[data-key]')].find(shows));
    const was = anchor && { key: anchor.dataset.key, y: anchor.getBoundingClientRect().top };
    if (!held) {
      put('topics-top', top);
      if (put('topics-asks', asks)) markCut($('topics-asks'));
    }
    panelShown = { head: held ? panelShown.head : head, list };
    box.innerHTML = list;
    const same = was && box.querySelector(`[data-key="${CSS.escape(was.key)}"]`);
    if (same) box.scrollTop += same.getBoundingClientRect().top - was.y;
    else if (atTop) box.scrollTop = 0;
    topicsDrawn = topicsNow;
    putMark();
    leftTop = !pressed && kept && wasTop && box.scrollTop >= TOP_PX ? box.scrollTop : null;
    countMore();
    tell();
  }

  // How many rows lie under the panel's lower edge, said where the list's
  // keys are while it has the typing (drawKeys).
  function countMore() {
    const box = $('topics-scroll');
    $('topics-more').hidden = !!d.list || !(box.scrollHeight - box.scrollTop - box.clientHeight > 2);
    const end = box.getBoundingClientRect().bottom;
    const n = [...box.querySelectorAll('[data-row], .row.top > .ask')].filter((el) => el.getBoundingClientRect().top + 12 > end).length;
    $('topics-more').textContent = n ? `+${n} more below` : 'More below';
  }
  $('topics-scroll').addEventListener('scroll', countMore);
  new ResizeObserver(() => {
    panelShown = null;
    drawView();
  }).observe($('topics'));

  // What may be cut in the tiles under the stage (renderer.js, drawTiles) is
  // whole on hover.
  window.tipTiles = () => {
    const words = (el) => el.textContent.trim().replace(/\s+/g, ' ');
    const { health, alerts } = tilesNow.data ?? {};
    for (const el of $('tiles').querySelectorAll('.chart .name, .seats')) el.dataset.tip = words(el);
    for (const el of $('tiles').querySelectorAll('.figs')) {
      const figs = [...el.children].map((fig) => {
        const of = `${words(fig.querySelector('.of').firstElementChild)}: ${words(fig.querySelector('b'))}`;
        const change = fig.querySelector('.val > .dim:not(:has(.when))');
        const said = [of, fig.title, change && words(change)].filter(Boolean).join(' · ');
        fig.removeAttribute('title');
        return said;
      });
      el.dataset.tip = figs.join('\n');
    }
    const said = { health: health?.at ? [`Read ${tileTime(health.at)}`] : [], alerts: (alerts?.newest ?? []).filter((x) => x.impact).map((x) => `Bot's read of "${x.title}": ${x.impact}`) };
    for (const el of $('tiles').querySelectorAll('.lines .tile')) {
      for (const x of el.querySelectorAll('[title]')) x.removeAttribute('title');
      const parts = [...el.querySelectorAll('.line > :not(.st):not(.newest)')].map(words).filter(Boolean);
      const rows = [...el.querySelectorAll('.alert .what')].map(words);
      const kind = el.classList.contains('alerts') ? 'alerts' : 'health';
      el.dataset.tip = [parts.length > 1 ? `${parts[0]}: ${parts.slice(1).join(' · ')}` : words(el), ...rows, ...said[kind]].join('\n');
    }
  };
  $('tiles').addEventListener('mousedown', (e) => inTopics() && press(e));

  // Clicks leave the typing where it is. Text is selected as a card's is, and
  // any other press ends the selection.
  function press(e) {
    e.preventDefault();
    if (!e.target.closest('button') && $('topics').contains(e.target)) startSelect(e);
    else getSelection().removeAllRanges();
  }
  for (const id of ['topics', 'bars', 'stage-asks']) {
    $(id).addEventListener('mousedown', (e) => {
      // Not the stage's own: a bar lies over it.
      e.stopPropagation();
      press(e);
    });
  }

  // The cloud sessions, a block of one height for their number at the foot of
  // the panel (lib/cloud.mjs says what a row may claim). A row's words stand
  // where they are, so it is drawn anew under the pointer too.
  const CLOUD_WORDS = { working: 'working', idle: 'idle' };
  const CLOUD_WAS = { working: 'was working', idle: 'was idle', quiet: 'had no news' };
  function cloudRow(r, now) {
    const { is, was } = cloud.view(r, now);
    const at = (t) => (new Date(t).toDateString() === new Date(now).toDateString() ? hhmm(t) : `${lib.dateWords(t)} ${hhmm(t)}`);
    const state = {
      unread: () => 'not read yet',
      failed: () => 'could not be read',
      old: () => `not read since ${at(r.readAt)} · ${CLOUD_WAS[was]}`,
      quiet: () => `no news since ${at(r.lastAt)}`,
      unseen: () => (r.readAt ? `not known now · ${CLOUD_WAS[was]} at ${at(r.readAt)}` : 'not known now'),
    }[is]?.() ?? `${CLOUD_WORDS[is]} · ${at(r.lastAt)}`;
    const dot = is === 'working' ? ' works' : is === 'idle' || is === 'quiet' ? '' : ' unknown';
    const said = r.message ?? (is === 'failed' ? r.why : '');
    const tip = [r.message && `${at(r.messageAt)}\n${r.message}`, r.failedAt && `The last read failed at ${at(r.failedAt)}: ${r.why}`, r.unseenAt && `At ${at(r.unseenAt)} the newest events held nothing the desk is shown`, 'Click opens it on claude.ai'].filter(Boolean).join('\n\n');
    const name = names.of(r.name);
    return `<button class="what cloud${is === 'old' || is === 'unseen' || is === 'failed' ? ' unsure' : ''}" data-key="cloud ${esc(r.id)}" data-cloud="${esc(name)}" data-link="${esc(cloud.linkOf(r.id))}" data-tip="${esc(tip)}"><span class="cloud-head"><i class="dot${dot}" aria-hidden="true"></i><span class="cloud-name">${esc(name)}</span><span class="cloud-state">${esc(state)}</span></span><span class="cloud-said">${esc((said ?? '').replace(/\s+/g, ' ')) || '&nbsp;'}</span></button>`;
  }
  function drawCloud() {
    const { rows = [], problems = [] } = cloudData ?? {};
    const now = Date.now();
    const skipped = problems.length ? `<div class="cloud-skipped" data-tip="${esc(problems.join('\n'))}">${problems.length === 1 ? 'A cloud session in settings.json is' : `${problems.length} cloud sessions in settings.json are`} left out</div>` : '';
    const inside = `${rows.map((r) => cloudRow(r, now)).join('')}${skipped}`;
    if (!put('topics-cloud', inside && `<div class="cloud-label">Cloud</div>${inside}`)) return;
    if (d.list) putMark();
    countMore();
  }

  // The list's own keys (main.mjs, listKey), while it has the typing: a mark
  // goes over what it shows, in the order it is read, and Enter does what a
  // click on the marked one does. A new kind of row joins by being a button
  // with `what` as its class and a data-key.
  const words = (el) => el.innerText.replace(/\s+/g, ' ').trim();
  const stops = () => [...$('topics').querySelectorAll('.ask-bar, .row .name[data-open], .qt, .what[data-key]')];
  // What is open as drawn, an open row before the topic it may lie in.
  const openNow = () => (panelHere() ? ['.inplace.here', OPEN_TOPIC].map((s) => $('topics-scroll').querySelector(s)).filter(Boolean) : []);

  // Closes the innermost open thing; with `within`, the innermost that holds
  // it. A mark inside goes to the topic's name, or stays on the row. Whether
  // anything was closed.
  function close(within) {
    const what = openNow().find((x) => !within || x.contains(within));
    if (!what) return false;
    const row = what.matches('.inplace');
    const el = marked();
    const to = what.contains(el) ? what.querySelector(row ? '[data-inplace]' : '[data-open]') : el;
    if (row) openRow = null;
    else openKey = openRow = null;
    if (to !== el) setMark(to);
    drawPanel(true, to && $('topics-scroll').contains(to) ? to.dataset.key : null);
    return true;
  }
  // The same thing whether its topic is among those for the owner or not, and a
  // message whether it waits or was placed.
  const stopKey = (el) => (el.dataset.message ? `message ${el.dataset.message}` : el.dataset.open ? `topic ${el.dataset.open}` : (el.dataset.key ?? `asks ${el.dataset.id}`));

  // The marked one, by its key, and what stood round it, `among`, in order:
  // when it goes, the nearest of those still there takes the mark.
  let mark = null;
  let markedAt = 0;
  function marked() {
    const all = stops();
    const there = new Map(all.map((el) => [stopKey(el), el]));
    if (!mark) return all[0] ?? null;
    const at = mark.among.indexOf(mark.key);
    const near = mark.among.map((key, i) => ({ key, far: Math.abs(i - at) })).sort((a, b) => a.far - b.far);
    return there.get(near.find((x) => there.has(x.key))?.key) ?? all[0] ?? null;
  }
  const markOf = (el) => ({ key: stopKey(el), among: stops().map(stopKey) });
  function setMark(el, inSight = true) {
    if (d.list) mark = markOf(el);
    for (const x of $('topics').querySelectorAll('button, [tabindex]')) x.tabIndex = -1;
    el.tabIndex = 0;
    for (const x of $('topics').querySelectorAll('.marked')) x.classList.remove('marked');
    if (!d.list) return;
    const row = el.closest('.ask, .p') ?? el;
    row.classList.add('marked');
    if (inSight) row.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true });
    drawKeys(el);
  }
  // After a redraw: where the mark is, the row was kept in place.
  function putMark() {
    const el = marked();
    if (el) setMark(el, d.list && stopKey(el) !== mark?.key);
  }
  window.focusList = () => (marked() ?? $('topics')).focus({ preventScroll: true });

  // What the keys act on: { title, link, sessions } of a row, `sessions` the ids
  // of those in the desk it lives in, a part's topic's where it names none; and
  // what a comment says of it besides (lib/topics.mjs, reference).
  function about(el) {
    if (el.dataset.id) return { title: cards.get(el.dataset.id)?.name || el.dataset.id, asks: says.asked(cards.get(el.dataset.id) ?? {}).words, sessions: [el.dataset.id] };
    // Its name alone: what it last said is another session's words.
    if (el.dataset.cloud) return { title: el.dataset.cloud, link: el.dataset.link, sessions: [] };
    const here = (parts) => [...new Set(parts.map((r) => r.session && lib.runs(r.session, [...cards.values()]).id).filter((id) => id && d.slots.includes(id)))];
    const parts = (t) => [...t.yours, ...t.rest];
    // An open row's line for its link is about the row.
    const key = el.dataset.key?.replace(/^link /, 'part ');
    // A part is told with its own topic in the file, a name with what the
    // panel has under it where the file has no such topic.
    const { all, listed } = topicsDrawn;
    const topic = el.dataset.open ? [...all, ...listed].find((t) => t.key === el.dataset.open) : all.find((t) => parts(t).some((r) => `part ${r.key}` === key));
    if (!topic) return { title: words(el), link: el.dataset.link, sessions: el.dataset.stage ? [el.dataset.stage] : [] };
    const list = [...cards.values()];
    const state = (r) => (lib.isStill(r, list) ? 'stopped' : r.state);
    if (el.dataset.open) return { title: topic.name, states: parts(topic).map(state), sessions: here(parts(topic)) };
    const r = parts(topic).find((x) => `part ${x.key}` === key);
    // A message lives in the session that wrote it, and is named by its id.
    const session = r.session ?? r.by;
    const own = here([{ session }]);
    return { title: r.title, topic: topic.alone ? null : topic.name, state: state(r), waitsFor: r.waitsFor, session, from: r.from, link: r.message ? `message ${r.message} in the desk` : r.link, sessions: own.length ? own : here(parts(topic)) };
  }
  const goesTo = (el) => (el.dataset.link || el.dataset.open ? null : (el.dataset.stage ?? el.dataset.id ?? null));
  const nameOf = (id) => names.card(cards.get(id), id);

  // The keys that work on the marked row, in one line; short of room the least
  // needed go, and a long session's name is cut before Esc is. What is said
  // takes their place for its moment.
  function drawKeys(el = d.list ? marked() : null) {
    const box = $('topics-keys');
    const s = saysInList() ? said() : null;
    const brief = s && !s.asking ? s.html : '';
    put('topics-note', [d.stray && saysInList() && esc(d.stray), brief].filter(Boolean).join(' · '));
    box.hidden = !d.list || !!$('topics-note').firstChild;
    countMore();
    if (!d.list) return;
    fillKeys(el ? keysOn(el) : says.keyHints({ empty: true }));
  }
  function keysOn(el) {
    const to = goesTo(el);
    const enter = el.tagName !== 'BUTTON' ? null : el.ariaExpanded ? (el.ariaExpanded === 'true' ? 'close' : 'open') : el.dataset.link ? 'open link' : el.dataset.message ? 'open message' : to ? `go to ${nameOf(to)}` : 'open';
    const session = says.sessionToGo(about(el).sessions, cards);
    return says.keyHints({ enter, session: session != null && session !== to, comment: says.noComment(cards.get(d.stage)) ? null : nameOf(d.stage), open: openNow().length > 0 });
  }
  function fillKeys(keys) {
    const box = $('topics-keys');
    put('topics-keys', keys.map((k) => `<span class="key" data-need="${k.need}">${k.key ? `<b>${k.key}</b> ` : ''}${esc(k.words)}${k.more ? `<span data-need="${k.more.need}"> ${esc(k.more.words)}</span>` : ''}</span>`).join(''));
    const all = [...box.querySelectorAll('[data-need]')].sort((a, b) => b.dataset.need - a.dataset.need);
    for (const x of all) x.hidden = false;
    box.classList.remove('tight');
    for (const x of all) {
      if (box.scrollWidth <= box.clientWidth || x.dataset.need < 2) break;
      x.hidden = true;
    }
    box.classList.toggle('tight', box.scrollWidth > box.clientWidth);
  }

  // Told when it changes: how many rows the keys have to go to, and whether
  // something is open for Esc to close. A `reply` to a key says both.
  let told = {};
  function tell(reply) {
    const now = { rows: panelHere() ? stops().length : 0, open: openNow().length > 0 };
    if (reply || now.rows !== told.rows || now.open !== told.open) window.desk.list?.({ ...now, ...reply });
    told = now;
  }

  let listed = false;
  function drawList() {
    tell();
    if (listed === !!d.list) return drawKeys();
    listed = !!d.list;
    if (!listed && $('topics-scroll').scrollTop === leftTop) $('topics-scroll').scrollTop = 0;
    $('topics').classList.toggle('typing', listed);
    markedAt = Date.now();
    const el = marked();
    if (el) setMark(el);
    drawKeys();
  }

  // Half of what the list shows, on or back from the marked one.
  function half(all, at, dir) {
    const top = (el) => el.getBoundingClientRect().top;
    const from = top(all[at]);
    let i = at;
    while (all[i + dir] && Math.abs(top(all[i]) - from) < $('topics-scroll').clientHeight / 2) i += dir;
    return all[i];
  }
  const LIST_MOVES = {
    down: (all, at) => all[at + 1],
    up: (all, at) => all[at - 1],
    halfdown: (all, at) => half(all, at, 1),
    halfup: (all, at) => half(all, at, -1),
    first: (all) => all[0],
    last: (all) => all.at(-1),
  };
  const LIST_DOES = {
    open: (el) => (el.tagName === 'BUTTON' ? void go(el) : { say: `"${about(el).title}" has no link, and no session in the desk` }),
    // Only what opens in place: no link, message or session.
    right: (el) => void (el.ariaExpanded === 'false' && go(el)),
    left: (el) => void close(el),
    go: (el) => {
      const { title, sessions } = about(el);
      const id = says.sessionToGo(sessions, cards);
      return id == null ? { say: `"${title}" has no session in the desk` } : void toStage(placeAt(d.slots.indexOf(id)));
    },
    comment: (el) => {
      const staged = cards.get(d.stage);
      const no = says.noComment(staged, names.card(staged));
      return no ? { say: `no comment put in: ${no}`, refused: true } : { comment: says.reference(about(el)) };
    },
  };
  window.desk.on('list', ({ key }) => {
    markedAt = Date.now();
    const el = marked();
    if (LIST_MOVES[key]) {
      leftTop = null;
      const all = stops();
      const next = el && LIST_MOVES[key](all, all.indexOf(el));
      if (next) setMark(next);
      if (next === all[0]) $('topics-scroll').scrollTop = 0;
      return;
    }
    // Esc, which leaves the list where nothing is open after all.
    if (key === 'close') return tell({ done: true, leave: !close() });
    const did = el && LIST_DOES[key]?.(el);
    tell({ done: true, ...did });
  });
  // A search's box, clicked into, takes the typing as its keys do.
  for (const id of ['find', 'all']) $(id).addEventListener('mousedown', () => d.list && window.desk.click(null, 'untype'));
  // The focus put on a row by a screen reader gives the list the typing.
  $('topics').addEventListener('focusin', (e) => {
    if (d.list || !stops().includes(e.target)) return;
    mark = markOf(e.target);
    window.desk.list?.({ enter: true });
  });
  // A key pressed once the list had been left, before the page knew: for the
  // terminal, as it was pressed.
  addEventListener(
    'keydown',
    (e) => {
      if (openMessage?.typing() || !$('topics').contains(document.activeElement) || e.metaKey || MODIFIERS.includes(e.key)) return;
      const term = terms.get(d.typing ?? d.stage)?.term;
      if (!term) return;
      term.focus();
      const { key, code, keyCode, location, ctrlKey, altKey, shiftKey, repeat } = e;
      if (!term.textarea.dispatchEvent(new KeyboardEvent('keydown', { key, code, keyCode, location, ctrlKey, altKey, shiftKey, repeat, bubbles: true, cancelable: true }))) e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );

  function toStage(place) {
    acted = { id: idAt(Number(place)), kind: 'stage' };
    window.desk.click(Number(place), 'stage');
    focusTyping();
  }

  function go(el) {
    const { stage, link, message, does, id } = el.dataset;
    const { open, inplace } = el.dataset;
    // The row goes at once, though the pointer is on the list.
    if (does) return (pointerAt = null), window.desk.message({ what: does, id });
    if (message) return window.desk.message({ what: 'open', id: message }), focusTyping();
    if (open || inplace) {
      // One topic or row is open at a time, and a row of the open topic opens
      // within it.
      if (open) {
        openKey = openKey === open ? null : open;
        openRow = null;
      } else {
        openRow = openRow === inplace ? null : inplace;
        if (openRow && !el.closest('.row.here')) openKey = null;
      }
      drawPanel(true, el.dataset.key);
      $('topics-scroll').querySelector(open ? OPEN_TOPIC : '.inplace.here')?.scrollIntoView({ block: 'nearest' });
      if (d.list) setMark(marked());
      return countMore();
    }
    if (link) return window.desk.openLink(link, 'topics');
    // The stage's terminal: asked for by its place, which brings a stopped
    // one back.
    const place = el.dataset.place ?? (stage ? placeAt(d.slots.indexOf(stage)) : null);
    if (place != null) toStage(place);
  }
  for (const id of ['topics', 'stage-asks']) {
    $(id).addEventListener('click', (e) => {
      // A second press is stray.
      if (e.detail > 1) return;
      // The mark of a row that opens in place is a part of it.
      const el = e.target.closest('button') ?? e.target.closest('.inplace > .no, .inplace > i.you')?.parentElement.querySelector('[data-inplace]');
      if (!el) return;
      if (d.list && stops().includes(el)) {
        if (el !== marked()) leftTop = null;
        setMark(el);
      }
      go(el);
    });
  }
  $('topics-more').addEventListener('click', () => $('topics-scroll').scrollBy({ top: $('topics-scroll').clientHeight * 0.8, behavior: 'smooth' }));
  // By keyboard; the pointer's clicks on the line are renderer.js's, which
  // also drags a name to another place.
  $('line').addEventListener('click', (e) => {
    const el = e.target.closest('.s');
    if (el && e.detail === 0) go(el);
  });
}
