import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromInput, current, valid, step, place, isUnread, isReady, endedRows, source, parseSource, rewrite, baseOf, changes, changeWords, html, problems, titleWords, openWords, endWords, bySession, rowsFor, nextId, refusal, placingState } from '../lib/messages.mjs';

const slack = (more = {}) => ({ via: 'slack', title: 'Tell the crew about Monday', topic: 'Lifting out', by: 'harbour', channel: { id: 'C1', name: 'pontoon' }, text: 'The crane comes at nine.', ...more });
const mail = (more = {}) => ({ via: 'mail', title: 'Answer the yard', by: 'hull', to: [{ name: 'Nora Lind', address: 'nora@example.com' }], cc: [{ address: 'yard@example.com' }], subject: 'Re: Slings', reply_to: 'm-1', text: 'Hi Nora,\n\nMonday is fine.', ...more });
const make = (raw) => fromInput(raw, { id: 'm1', now: 1000, session: 'sid-1' }).message;
const own = (m, text, now = 3000) => rewrite(m, { own: true, base: current(m).n, source: text, now }).message;
const other = (m, text, now = 4000) => rewrite(m, { by: 'ledger', base: current(m).n, source: text, now }).message;

test('what a session puts: checked field by field, with what is wrong said', () => {
  const m = make(slack());
  assert.equal(m.via, 'slack');
  assert.deepEqual(m.versions, [{ n: 1, at: 1000, by: 'harbour', text: 'The crane comes at nine.' }]);
  assert.equal(m.session, 'sid-1');
  const bad = (raw, re) => assert.match(fromInput(raw, { id: 'm1', now: 1 }).error, re);
  bad(null, /not an object/);
  bad(slack({ via: 'pigeon' }), /"via"/);
  bad(slack({ title: '' }), /"title"/);
  bad(slack({ by: undefined }), /"by"/);
  bad(slack({ text: '  \n' }), /"text"/);
  bad(slack({ channel: undefined }), /"channel" or "person"/);
  bad(slack({ channel: { name: 'x' } }), /"id"/);
  bad(slack({ colour: 'red' }), /no field "colour"/);
  bad(slack({ link: 'file:///etc/passwd' }), /"link"/);
  bad(slack({ above: [{ name: 'Nora' }] }), /"above"/);
  bad(slack({ people: { U1: 3 } }), /"people"/);
  bad(slack({ text: 'x'.repeat(5001) }), /5,000/);
  bad(mail({ to: [] }), /"to"/);
  bad(mail({ to: [{ name: 'Nora', address: 'nora' }] }), /address/);
  bad(mail({ subject: undefined }), /"subject"/);
});

test('a mail is edited with its recipients and subject as lines on top, and read back', () => {
  const m = make(mail());
  const s = source(m);
  assert.equal(s, 'To: Nora Lind <nora@example.com>\nCc: yard@example.com\nSubject: Re: Slings\n\nHi Nora,\n\nMonday is fine.\n');
  assert.deepEqual(parseSource('mail', s), { text: 'Hi Nora,\n\nMonday is fine.', to: [{ name: 'Nora Lind', address: 'nora@example.com' }], cc: [{ name: '', address: 'yard@example.com' }], subject: 'Re: Slings' });
  const two = parseSource('mail', 'To: "Lind, Nora" <nora@example.com>, yard@example.com\nSubject: A: b\n\nHi');
  assert.deepEqual(two.to.map((x) => x.address), ['nora@example.com', 'yard@example.com']);
  assert.equal(two.to[0].name, 'Lind, Nora');
  assert.equal(two.subject, 'A: b');
  assert.deepEqual(two.cc, []);
});

test('head lines taken away in the editor lose neither recipients nor text', () => {
  const was = current(make(mail()));
  assert.deepEqual(parseSource('mail', 'Hi Nora,\n\nTuesday.', was), { text: 'Hi Nora,\n\nTuesday.', to: was.to, cc: was.cc, subject: was.subject });
  const typo = parseSource('mail', 'To: Nora\nSubject: x\n\nHi', was);
  assert.deepEqual(typo.to, [{ name: 'Nora', address: '' }]);
});

test('Slack text is its own source', () => {
  const m = make(slack());
  assert.equal(source(m), 'The crane comes at nine.\n');
  assert.deepEqual(parseSource('slack', 'To: nobody\n\nx\n\n'), { text: 'To: nobody\n\nx' });
});

test('a rewrite starts from the text as it stands, or is refused', () => {
  const m = own(make(slack()), 'The crane comes at ten.');
  assert.equal(current(m).n, 2);
  assert.match(rewrite(m, { by: 'ledger', base: 1, source: 'x', now: 5 }).refused, /version 2/);
  const next = other(m, 'The crane comes at ten sharp.');
  assert.deepEqual([current(next).n, current(next).by, current(next).own], [3, 'ledger', undefined]);
  assert.equal(rewrite(next, { own: true, base: 3, source: 'The crane comes at ten sharp.\n', now: 6 }).message, next, 'nothing changed, no version');
  assert.match(rewrite(m, { by: 'ledger', base: 2, source: ' \n', now: 5 }).refused, /empty/);
  assert.equal(own({ ...m, placing: { state: 'failed', at: 1 } }, 'x').placing, undefined);
  assert.equal(own({ ...m, placing: { state: 'unknown', at: 1 } }, 'x').placing.state, 'unknown');
});

test('nothing changes a message that is being edited, placed or gone', () => {
  const m = make(slack());
  assert.equal(refusal(m, { editing: false, now: 10 }), null);
  assert.match(refusal(m, { editing: true, now: 10 }), /editing/);
  const placing = { ...m, placing: { state: 'placing', at: 5 } };
  assert.match(refusal(placing, { own: true, now: 10 }), /being placed/);
  assert.equal(placingState(placing, 10e6), 'unknown', 'its server is gone');
  assert.match(refusal(placing, { now: 10e6 }), /may already be a draft/);
  assert.equal(refusal(placing, { own: true, now: 10e6 }), null);
  assert.equal(refusal({ ...m, placing: { state: 'failed', at: 5 } }, { now: 10 }), null);
  assert.match(refusal({ ...m, end: { state: 'sent', at: 5 } }, { now: 10 }), /sent/);
});

test('a session\'s change is held against the owner\'s own text, else the first they saw', () => {
  let m = make(slack());
  assert.equal(baseOf(m), null);
  assert.equal(baseOf(other(m, 'New.')), null, 'never seen, so nothing to compare');
  m.versions[0].shownAt = 1500;
  assert.equal(baseOf(other(other(m, 'New.'), 'Newer.')).n, 1);
  m = own(m, 'Mine.');
  assert.equal(baseOf(m), null);
  assert.equal(baseOf(other(other(m, 'New.'), 'Newer.')).n, 2);
});

test('new words are marked, and what went out is kept', () => {
  const from = 'Not lost. It happens when many fetch at once. Tell us if we should look. In January it says so.';
  const to = 'Not lost. The store answers too slowly then. In January it says so.';
  const c = changes(from, to);
  assert.deepEqual(c.added.map(([a, b]) => to.slice(a, b)), ['The store answers too slowly then.']);
  assert.deepEqual(c.gone.map((g) => g.text), ['It happens when many fetch at once. Tell us if we should look.']);
  assert.deepEqual(changes('a b', 'a b'), { added: [], gone: [] });
  assert.deepEqual(changes('one two three', 'one three').gone.map((g) => g.text), ['two']);
  assert.deepEqual(changes('', 'x y').added, [[0, 3]]);
});

test('the words for a change: shorter, longer or changed, and how much went out', () => {
  const m = other(own(make(slack()), 'One is here. Two is here. Three is here too.'), 'One is here.');
  assert.deepEqual(changeWords(m), { by: 'ledger', did: 'made it shorter', from: 'your text', added: false, gone: '2 sentences', head: false });
  const n = other(own(make(slack()), 'One and two'), 'One and three');
  assert.deepEqual(changeWords(n), { by: 'ledger', did: 'changed it', from: 'your text', added: true, gone: '1 word', head: false });
  const h = other(own(make(mail()), 'To: nora@example.com\nSubject: Slings\n\nHi'), 'To: nora@example.com\nSubject: Straps\n\nHi');
  assert.equal(changeWords(h).head, true);
});

test('both kinds of marks at once, a code block in tildes, and a mail\'s tabs', () => {
  assert.equal(drawn('a ***both*** b'), '<p>a <b><i>both</i></b> b</p>');
  assert.equal(drawn('~~~\n**a**\n```\n~~~\nb'), '<pre>**a**\n```</pre><p>b</p>');
  assert.equal(drawn('~~gone~~'), '<p><s>gone</s></p>');
  assert.equal(html('a\tb', { markdown: false }), 'a    b');
});

test('Slack\'s markdown as Slack draws it', () => {
  const people = { U1: 'Nora Lind' };
  const h = (t, o = {}) => html(t, { markdown: true, people, ...o });
  assert.equal(h('a **b** _c_ ~~d~~ `e*f*`'), '<p>a <b>b</b> <i>c</i> <s>d</s> <code>e*f*</code></p>');
  assert.equal(h('one\ntwo\n\nthree'), '<p>one<br>two</p><p>three</p>');
  assert.equal(h('- a\n- b\n  - c\n1. d'), '<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul><ol><li>d</li></ol>');
  assert.equal(h('3. c\n4. d'), '<ol start="3"><li>c</li><li>d</li></ol>');
  assert.equal(h('<@U1> and <@U2>'), '<p><span class="at-name">@Nora Lind</span> and <span class="at-name">@U2</span></p>');
  assert.equal(h('<#C1|pontoon> <!here>'), '<p><span class="at-name">#pontoon</span> <span class="at-name">@here</span></p>');
  assert.equal(h('[the plan](https://example.org/a?b=1&c=2)'), '<p><a data-link="https://example.org/a?b=1&amp;c=2">the plan</a></p>');
  assert.equal(h('see https://example.org/x.'), '<p>see <a data-link="https://example.org/x">https://example.org/x</a>.</p>');
  assert.equal(h('```\na < b\n\nc\n```'), '<pre>a &lt; b\n\nc</pre>');
  assert.equal(h('> said\n> so'), '<blockquote>said<br>so</blockquote>');
  assert.equal(h('# Head'), '<p><b>Head</b></p>');
  assert.equal(h('snake_case_name and 2*3*4 \\*x\\*'), '<p>snake_case_name and 2*3*4 *x*</p>');
});

test('text from outside is text: no tag and no other scheme gets through', () => {
  const nasty = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) "><script>';
  for (const markdown of [true, false]) {
    const out = html(nasty, { markdown, people: {} });
    assert.ok(!/<(img|script)/.test(out), out);
    assert.ok(!/data-link/.test(out), out);
  }
  assert.ok(!html('<@U1>', { markdown: true, people: { U1: '<b>x' } }).includes('<b>'));
  assert.ok(!html('[a](https://e.org/"onclick="x)', { markdown: true }).includes('"onclick'));
});

test('a mail is plain text: its marks stay as they are', () => {
  assert.equal(html('**a**\n- b https://example.org', { markdown: false }), '**a**\n- b <a data-link="https://example.org">https://example.org</a>');
});

test('marks run across the drawing, and what went out shows where it was', () => {
  const to = 'Keep **this new thing** here.';
  const c = { added: [[5, 23]], gone: [{ at: 23, text: 'old <b>' }] };
  assert.equal(html(to, { markdown: true, marks: c }), '<p>Keep <b><span class="changed">this new thing</span></b> here.</p>');
  assert.equal(html(to, { markdown: true, marks: c, gone: true }), '<p>Keep <b><span class="changed">this new thing</span></b> <span class="gone">old &lt;b&gt;</span> here.</p>');
});

test('what stops a message from being placed', () => {
  assert.deepEqual(problems(make(slack())), []);
  assert.match(problems(own(make(slack()), 'x'.repeat(5001)))[0], /5,000/);
  assert.match(problems(own(make(mail()), 'To: Nora\nSubject: x\n\nHi'))[0], /Nora has no address/);
  assert.match(problems(own(make(mail()), 'To:\nSubject: x\n\nHi'))[0], /nobody/);
  assert.deepEqual(problems(own(make(mail()), 'To: a@example.com\nSubject:\n\nHi')), ['It has no subject']);
});

test('what each kind is called, and what its link opens', () => {
  const t = (raw) => [titleWords(make(raw)), openWords(make(raw))];
  assert.deepEqual(t(slack()), ['Message in #pontoon', 'Open the channel']);
  assert.deepEqual(t(slack({ thread: '1.2' })), ['Reply in a thread in #pontoon', 'Open the thread']);
  assert.deepEqual(t(slack({ channel: undefined, person: { id: 'U1', name: 'Nora Lind' } })), ['Message to Nora Lind', 'Open the chat']);
  assert.deepEqual(t(mail()), ['Reply to Nora Lind and 1 more', 'Open the thread'], 'the one on Cc gets it too');
  assert.deepEqual(t(mail({ reply_to: undefined, cc: undefined })), ['Mail to Nora Lind', null]);
});

test('how a message ended, in words', () => {
  const m = { ...make(slack({ thread: '1.2' })), end: { state: 'placed', at: 1, by: 'harbour' } };
  assert.deepEqual(endWords(m, () => '09:14'), { lead: 'It is in the thread\'s reply box in Slack, not sent.', rest: 'Change and send it there.' });
  assert.match(endWords({ ...m, end: { state: 'placed', at: 1, account: '.claude-two' } }, () => '').rest, /harbour runs on could not place it, so \.claude-two did: check that it is your Slack/);
  assert.equal(endWords({ ...m, end: { state: 'sent', at: 1, by: 'ledger' } }, () => '09:14').lead, 'ledger sent it 09:14.');
  assert.match(endWords({ ...make(mail()), end: { state: 'placed', at: 1 } }, () => '').lead, /draft in Gmail/);
  assert.match(endWords({ ...m, end: { state: 'discarded', at: 1 } }, () => '').rest, /harbour is told/);
  assert.equal(endWords({ ...m, session: null, end: { state: 'discarded', at: 1 } }, () => '').rest, '');
  assert.match(endWords({ ...m, end: { state: 'withdrawn', at: 1, by: 'harbour' } }, () => '09:14').lead, /harbour took it back 09:14/);
});

test('who wrote it, and whether the owner has changed it', () => {
  const m = make(slack({ left_out: 'It leaves out the price.' }));
  assert.equal(bySession(m, true), 'harbour wrote it. It leaves out the price.');
  assert.equal(bySession(own(m, 'x'), true), 'harbour wrote it, and you changed it. It leaves out the price.');
  assert.equal(bySession({ ...own(m, 'x'), left_out: null }, false), 'harbour wrote it, and you changed it. harbour is closed. Any open session can change it.');
  assert.equal(bySession(m, false), 'harbour wrote it and is closed. Any open session can change it. It leaves out the price.');
});

test('a waiting message is a row for the owner under its topic; an ended one is none', () => {
  const [a, b] = [make(slack()), { ...make(mail()), id: 'm2' }];
  assert.deepEqual(rowsFor([a, { ...b, end: { state: 'sent', at: 1 } }]), [{ n: 1000000, state: 'you', title: a.title, topic: 'Lifting out', from: 'Slack', by: a.by, message: 'm1', mark: 'ready to send', ready: true }]);
  assert.equal(rowsFor([b])[0].topic, undefined);
  const mark = (state, m = a) => rowsFor([{ ...m, placing: { state, at: 0 } }], 1)[0].mark;
  assert.deepEqual([mark('placing'), mark('failed'), mark('unknown'), mark('unknown', b)], ['being placed', 'not placed', 'look in Slack', 'look in Gmail']);
});

test('the key opens the first, then the next in the list\'s order, then the first again', () => {
  const list = ['b', 'a', 'c'];
  assert.equal(nextId(list, null), 'b');
  assert.equal(nextId(list, 'b'), 'a');
  assert.equal(nextId(list, 'c'), 'b');
  assert.equal(nextId(list, 'gone'), 'b');
  assert.equal(nextId([], null), null);
});

const drawn = (t, o = {}) => html(t, { markdown: true, ...o });
const unesc = (s) => s.replace(/&(amp|lt|gt|quot);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[n]);
// What a reader can see or point at: the text, each link's target around it.
const visible = (h) => unesc(h.replace(/<a data-link="([^"]*)">([\s\S]*?)<\/a>/g, '$1 $2 $1').replace(/<[^>]*>/g, ''));
// Its first character that is missing, in order, but for spaces and what
// may be a mark; a list's own numbers are the list's.
function missing(source, h) {
  const seen = [...visible(h)];
  let i = 0;
  const text = [...source.replace(/^\s*\d{1,9}[.)]\s+(?=\S)/gm, '')];
  for (const [at, c] of text.entries()) {
    if (/[\s*_~`>#\-+[\]()<\\|.!]/.test(c)) continue;
    while (i < seen.length && seen[i] !== c) i++;
    if (i++ >= seen.length) return `"${text.slice(Math.max(0, at - 10), at + 10).join('')}" at ${at}`;
  }
  return null;
}

test('nothing of the text is ever missing from the drawing, whatever the marks', () => {
  const parts = ['```secret words here', '```', '``` and this trails', '```npm install x```', '````', '``a ` b``', '`code`', '> quoted', '>> twice', '> ```in quote', '- item', '  - inner', '  going on', '3. three', '7) seven', '# Head', '####### seven', '**bold', 'bold**', '_it_', '~gone~', '~~gone~~', '[a](https://e.example/x)', '[https://good.example](https://evil.example/y)', '[t](https://e.example "title")', '[x](javascript:run)', '![alt](https://e.example/p.png)', '<https://e.example/z|label>', 'https://e.example/q?a=1&b=2', '| a | b |', '|---|---|', '<!-- hidden -->', '<b onclick=x>hi</b>', '&amp; &#39;', ':nosuchname:', '10:30:45', '\\*kept\\*', '', '    set in', '\tx'];
  for (const s of parts) assert.equal(missing(s, drawn(s)), null, s);
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let k = 0; k < 4000; k++) {
    const s = Array.from({ length: 2 + next(5) }, () => parts[next(parts.length)]).join(next(3) ? '\n' : ' ');
    assert.equal(missing(s, drawn(s)), null, JSON.stringify(s));
  }
});

test('a fence shows the words on its opening line, and one on a single line is code', () => {
  assert.equal(drawn('```js\na < b\n\nc\n```'), '<pre><span class="info">js</span>\na &lt; b\n\nc</pre>');
  assert.equal(drawn('Run ```npm install``` now'), '<p>Run <code>npm install</code> now</p>');
  assert.equal(drawn('```\na\n``` and more\nb\n```\nc'), '<pre>a\n``` and more\nb</pre><p>c</p>');
  // The parser drops a line break right after <pre>.
  assert.equal(drawn('```\n\na\n```'), '<pre>\n\na</pre>');
});

test('a link whose text is another address says where it goes, and no link is inside a link', () => {
  assert.equal(drawn('[https://good.example](https://evil.example/x)'), '<p><a data-link="https://evil.example/x">https://good.example</a><span class="goes-to"> (goes to https://evil.example/x)</span></p>');
  for (const text of ['good.example', '**www.good.example/a**', 'see good.example now', 'gоod.example']) assert.match(drawn(`[${text}](https://evil.example/x)`), /goes to https:\/\/evil\.example\/x/, text);
  assert.match(drawn('<https://evil.example/x|https://good.example>'), /goes to https:\/\/evil/);
  for (const text of ['**good**.example', 'good\\.example', '_good_.`example`', 'https:\\/\\/**good**.example']) assert.match(drawn(`[${text}](https://evil.example/x)`), /goes to https:\/\/evil/, text);
  assert.doesNotMatch(drawn('[**good**.example](https://good.example)'), /goes to/);
  for (const s of ['[https://good.example/](https://good.example)', '[good.example/a](https://good.example/a)', '[the plan](https://good.example/a)', '<https://good.example>']) assert.ok(!drawn(s).includes('goes-to'), s);
  // As the address really reads: punycode and escapes.
  assert.match(drawn('[good.example](https://gооd.example/\u202ex)'), /goes to https:\/\/xn--[^\s]*%E2%80%AEx\)/);
});

test('~x~ is struck out as the draft tool takes it, a lone ~ is not', () => {
  assert.equal(drawn('~old~ new, ~5 and ~6'), '<p><s>old</s> new, ~5 and ~6</p>');
});

test('a list keeps the numbers it was given', () => {
  assert.equal(drawn('3. a\n7. b\n8. c'), '<ol start="3"><li>a</li><li value="7">b</li><li>c</li></ol>');
  assert.equal(drawn('1. a\n1. b'), '<ol><li>a</li><li>b</li></ol>');
});

test('the common emoji names are drawn, any other stays as it is written', () => {
  assert.equal(drawn('Hi :wave: :+1: :our-own: 10:30:45'), '<p>Hi 👋 👍 :our-own: 10:30:45</p>');
  assert.equal(drawn('`:wave:`'), '<p><code>:wave:</code></p>');
});

test('what was taken out shows where it was: before what took its place, and first in its paragraph', () => {
  const show = (from, to) => html(to, { markdown: true, marks: changes(from, to), gone: true });
  assert.equal(show('We come at nine sharp today.', 'We come at ten sharp today.'), '<p>We come at <span class="gone">nine</span><span class="changed">ten</span> sharp today.</p>'.replace('at <span class="gone">nine</span>', 'at <span class="gone">nine</span> '));
  assert.equal(show('One.\n\nTwo is out. Three.', 'One.\n\nThree.'), '<p>One.</p><p><span class="gone">Two is out.</span> Three.</p>');
  assert.equal(show('One.\n\nTwo.\n\nThree.', 'One.\n\nThree.'), '<p>One.</p><p><span class="gone">Two.</span><br>Three.</p>');
  assert.equal(show('One. Two.', 'One.'), '<p>One. <span class="gone">Two.</span></p>');
});

test('undo goes back through every version, redo forward, and none is lost', () => {
  let m = make(slack());
  const text = () => current(m).text;
  m = own(m, 'Mine.');
  m = other(m, 'Theirs.');
  assert.deepEqual(place(m), { at: 3, of: 3 });
  assert.equal(step(m, 1), null);
  for (const t of ['Mine.', 'The crane comes at nine.']) (m = step(m, -1)), assert.equal(text(), t);
  assert.equal(step(m, -1), null);
  m = step(m, 1);
  assert.equal(text(), 'Mine.');
  // A new text from an earlier version: undo goes to that one, then on.
  m = own(m, 'Mine again.');
  const seen = [text()];
  for (let to; (to = step(m, -1)); ) (m = to), seen.push(text());
  assert.deepEqual(seen, ['Mine again.', 'Mine.', 'Theirs.', 'Mine.', 'The crane comes at nine.']);
  assert.equal(new Set(m.versions.map((v) => v.n)).size, 5);
});

test('an edit the owner dropped does not stand, and redo finds it', () => {
  const m = rewrite(make(slack()), { own: true, dropped: true, base: 1, source: 'Half a tho', now: 5 }).message;
  assert.equal(current(m).text, 'The crane comes at nine.');
  assert.equal(current(step(m, 1)).text, 'Half a tho');
});

test('an edit that comes back empty is undone like any other', () => {
  const m = own(make(slack()), '');
  assert.deepEqual(problems(m), ['It has no text']);
  assert.equal(current(step(m, -1)).text, 'The crane comes at nine.');
});

test('going to another version holds the message as a new text does', () => {
  const m = own(make(slack()), 'x');
  assert.equal(step({ ...m, placing: { state: 'failed', at: 1 } }, -1).placing, undefined);
  assert.equal(step({ ...m, placing: { state: 'unknown', at: 1 } }, -1).placing.state, 'unknown');
  assert.match(rewrite(step(m, -1), { by: 'ledger', base: 2, source: 'y', now: 5 }).refused, /version 1/);
});

test('hidden control and direction characters are refused where they could make one read as another', () => {
  const no = (raw) => assert.match(fromInput(raw, { id: 'm1', now: 1 }).error, /hidden control or direction character/, JSON.stringify(raw));
  const to = (x) => mail({ to: [{ name: 'Nora', address: 'nora@example.com', ...x }] });
  for (const c of ['\u202e', '\u2066', '\u200f', '\u200b', '\ufeff', '\u0007', '\n', '\u2028']) {
    no(to({ name: `No${c}ra` }));
    no(mail({ subject: `Re${c}: x` }));
    no(slack({ channel: { id: 'C1', name: `pon${c}toon` } }));
    no(slack({ title: `a${c}b` }));
    no(slack({ people: { U1: `N${c}` } }));
  }
  no(to({ address: 'nora@example.com\u202e' }));
  no(mail({ cc: [{ address: 'a@b.\u200bc' }] }));
  no(slack({ text: 'a\u001b[2Jb' }));
  assert.match(fromInput(to({ name: 5 }), { id: 'm1', now: 1 }).error, /"name" that is not text/);
  assert.match(fromInput(to({ address: ['a@b.c'] }), { id: 'm1', now: 1 }).error, /whole address/);
  assert.ok(make(slack({ title: 'Åse 👩‍💻 می‌خواهم', text: 'a\tb\r\nc' })).versions[0].text === 'a\tb\nc');
  const m = make(mail());
  assert.match(rewrite(m, { by: 'x', base: 1, source: 'To: N\u202e <a@example.com>\nSubject: x\n\nHi', now: 2 }).refused, /hidden control/);
  assert.match(problems(own(m, 'To: a@example.com\nSubject: x\u200e\n\nHi'))[0], /^The subject has a hidden control/);
});

test('only a whole message under its own id is one', () => {
  const m = make(slack());
  assert.ok(valid(m, 'm1'));
  assert.ok(valid(make(mail({ above: [{ name: 'Nora', text: '' }] })), 'm1'));
  for (const bad of [null, [], {}, { ...m, id: '../../x' }, { ...m, versions: [] }, { ...m, versions: [{}] }, { ...m, versions: 3 }, { ...m, channel: 'C1' }, { ...m, via: 'x' }, { ...m, people: { U1: 2 } }, { ...m, placing: { state: 'placing', at: 'x' } }, { ...m, end: {} }, { ...make(mail()), versions: m.versions }, { ...m, title: { a: 1 } }]) assert.ok(!valid(bad, 'm1'), JSON.stringify(bad));
});

test('only what a press places is ready; a row says what holds it, and what changed since it was read', () => {
  const m = make(slack());
  const row = (x) => rowsFor([x], 1)[0];
  const both = (x) => [row(x).mark, isReady(x, 1)];
  assert.deepEqual(both(m), ['ready to send', true]);
  assert.deepEqual(both({ ...m, placing: { state: 'failed', at: 0 } }), ['not placed', true]);
  assert.deepEqual(both({ ...m, placing: { state: 'placing', at: 0 } }), ['being placed', false]);
  assert.deepEqual(both({ ...m, placing: { state: 'unknown', at: 0 } }), ['look in Slack', false]);
  assert.deepEqual(both(own(m, '')), ['has no text', false]);
  assert.deepEqual(both(own(m, 'x'.repeat(5001))), ['too long', false]);
  const read = { ...m, versions: [{ ...m.versions[0], shownAt: 5 }] };
  assert.equal(isUnread(read), false);
  assert.deepEqual(both(other(read, 'New.')), ['changed since you read it', true]);
  assert.equal(isUnread(other(m, 'New.')), false, 'never read, so nothing changed since');
});

test('a discarded or placed one keeps a row of its own until it is cleared', () => {
  const m = { ...make(slack({ link: 'https://example.org/c1' })), end: { state: 'discarded', at: 1 } };
  assert.deepEqual(rowsFor([m], 1), []);
  assert.deepEqual(endedRows([m]).map((r) => [r.words, r.topic]), [['discarded', 'Lifting out']]);
  assert.deepEqual(endedRows([{ ...m, end: { state: 'placed', at: 1 } }]).map((r) => [r.words, r.link]), [['a draft in Slack, not sent', 'https://example.org/c1']]);
  for (const end of [{ state: 'sent', at: 1 }, { state: 'withdrawn', at: 1 }, { state: 'placed', at: 1, cleared: true }]) assert.deepEqual(endedRows([{ ...m, end }]), []);
});
