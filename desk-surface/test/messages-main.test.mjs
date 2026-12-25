import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { messagesMain } from '../app/messages-main.mjs';
import { store } from '../lib/messages-file.mjs';
import { current } from '../lib/messages.mjs';

const slack = { via: 'slack', title: 'Tell the crew', by: 'harbour', channel: { id: 'C1', name: 'pontoon' }, text: 'The crane comes at nine.' };
const mail = { via: 'mail', title: 'Answer the yard', by: 'hull', to: [{ name: 'Nora Lind', address: 'nora@example.com' }], subject: 'Slings', text: 'Monday is fine.' };
const tick = () => new Promise((r) => setTimeout(r, 10));

function desk(t, answers = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-mm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let at = Date.now();
  const s = store(dir, { now: () => ++at });
  const x = { dir, s, asked: [], said: [], page: null, untyped: 0, backs: 0, inList: false, answers: true };
  x.ids = [slack, mail].map((m) => s.put(m).message.id);
  x.w = messagesMain({
    dir,
    toPage(_c, m) {
      x.page = m;
      if (x.answers) queueMicrotask(() => x.w.page({ what: 'has', rev: m.rev }));
    },
    request: async (m) => {
      x.asked.push(m);
      if (answers[m.op]) return answers[m.op](m);
      if (m.op === 'message-edit') return { ok: true, result: s.startEdit(m.id).refused ? s.startEdit(m.id) : { pty: `message-${m.id}` } };
      return { ok: true, result: m.op === 'message-ready' ? { ready: true } : {} };
    },
    say: (text) => x.said.push(text),
    untype: () => x.untyped++,
    back: () => x.backs++,
    inList: () => x.inList,
    openLink: (to) => x.said.push(to),
    now: () => at,
  });
  x.ops = () => x.asked.map((m) => m.op);
  // The page has drawn what it was sent last.
  x.draw = () => x.w.page({ what: 'drawn', id: x.page.open.message.id, rev: x.page.rev });
  x.typeInto = async (id, text) => {
    await x.w.act('edit');
    x.w.page({ what: 'size', cols: 70, rows: 20 });
    await tick();
    fs.writeFileSync(x.s.editFile(x.s.get(id)), `${text}\n`);
  };
  x.at = () => at;
  x.pass = (ms) => (at += ms);
  x.w.page({ what: 'ready' });
  return x;
}

test('a click opens one and leaves the typing; the key goes to the next, in the list\'s order', async (t) => {
  const x = desk(t);
  const [a, b] = x.ids;
  assert.equal(x.page.open, null);
  assert.equal(x.page.waiting.length, 2);
  x.w.page({ what: 'order', ids: [b, a] });
  x.w.page({ what: 'open', id: a });
  await tick();
  assert.deepEqual([x.page.open.message.id, x.w.mode(), x.untyped], [a, null, 0]);
  await x.w.act('next');
  assert.deepEqual([x.page.open.message.id, x.w.mode(), x.untyped], [b, 'read', 1]);
  await x.w.act('next');
  assert.equal(x.page.open.message.id, a);
  await x.w.act('close');
  assert.deepEqual([x.page.open, x.w.mode()], [null, null]);
});

test('editing: typed before the editor is there is held, Cmd + s takes it in, leaving does too', async (t) => {
  const x = desk(t);
  const [a] = x.ids;
  await x.w.act('next');
  await x.w.act('edit');
  assert.equal(x.w.mode(), 'edit');
  x.w.input(`message-${a}`, 'ab');
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  assert.deepEqual(x.asked.find((m) => m.op === 'keys'), { op: 'keys', id: `message-${a}`, data: 'ab' });
  fs.writeFileSync(x.s.startEdit(a).file, 'At ten.\n');
  await x.w.act('done');
  assert.deepEqual([x.w.mode(), current(x.page.open.message).text, current(x.page.open.message).own], ['read', 'At ten.', true]);
  await x.w.act('edit');
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  fs.writeFileSync(x.s.startEdit(a).file, 'At eleven.\n');
  await x.w.leave();
  assert.deepEqual([x.w.mode(), x.page.open.editing, current(x.s.get(a)).text], [null, false, 'At eleven.']);
});

test('one opened from the list takes the typing, and gives it back when it is closed', async (t) => {
  const x = desk(t);
  const [a, b] = x.ids;
  x.inList = true;
  x.answers = false;
  x.w.page({ what: 'open', id: a });
  assert.deepEqual([x.w.mode(), x.untyped], ['read', 1], 'at once');
  assert.equal(x.w.behind(), true, 'until the page has drawn it');
  x.w.page({ what: 'has', rev: x.page.rev });
  assert.equal(x.w.behind(), false);
  x.inList = false;
  // The row of another, clicked: the typing goes along, and back only once.
  x.w.page({ what: 'open', id: b });
  await tick();
  assert.deepEqual([x.page.open.message.id, x.w.mode(), x.untyped, x.backs], [b, 'read', 1, 0]);
  await x.w.act('close');
  assert.equal(x.backs, 1);
  // Left for the stage, it gives back nothing.
  await x.w.act('next');
  await x.w.leave();
  await x.w.act('close');
  assert.equal(x.backs, 1);
});

// Its editor's readiness as `answers` have it, one after another.
const readiness = (...answers) => {
  const waits = [];
  return { op: { 'message-ready': () => new Promise((r) => waits.push(r)) }, next: async (result) => (waits.shift()({ ok: true, result }), await tick()), waits };
};
const keysOf = (x) => x.asked.filter((m) => m.op === 'keys').map((m) => m.data);

test('what is typed or pasted before the editor takes typing is held, in order, and said when it takes long', async (t) => {
  const r = readiness();
  const x = desk(t, r.op);
  const [a] = x.ids;
  await x.w.act('next');
  await x.w.act('edit');
  x.w.type('a');
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  x.w.page({ what: 'paste', text: 'one\ntwo\x1b[201~' });
  x.w.input(`message-${a}`, 'b');
  assert.deepEqual([keysOf(x), x.page.open.note], [[], null]);
  await r.next({ ready: false, gone: false });
  assert.match(x.page.open.note, /takes no typing yet. What you type is kept/);
  x.w.input(`message-${a}`, 'c');
  assert.deepEqual(keysOf(x), [], 'nothing overtakes what is held');
  await r.next({ ready: true, pastes: 0 });
  const paste = '\x1b[200~one\rtwo[201~\x1b[201~';
  assert.deepEqual(keysOf(x), ['a', paste]);
  assert.equal(x.page.open.note, null);
  await r.next({ ready: true, pastes: 1 });
  assert.deepEqual(keysOf(x), ['a', paste, 'b', 'c']);
});

test('what is typed after a paste goes in once the editor has the paste', async (t) => {
  const r = readiness();
  const x = desk(t, r.op);
  const [a] = x.ids;
  await x.w.act('next');
  await x.w.act('edit');
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  await r.next({ ready: true, pastes: 4 });
  x.w.input(`message-${a}`, '\x1b[200~one\x1b[201~');
  x.w.input(`message-${a}`, 'b');
  x.w.page({ what: 'paste', text: 'two' });
  x.w.input(`message-${a}`, 'c');
  await tick();
  assert.deepEqual([keysOf(x).length, x.asked.at(-1)], [1, { op: 'message-ready', id: a, pastes: 5 }]);
  await r.next({ ready: true, pastes: 5 });
  assert.deepEqual([keysOf(x).slice(1), x.asked.at(-1).pastes], [['b', '\x1b[200~two\x1b[201~'], 6]);
  await r.next({ ready: true, pastes: 6 });
  x.w.input(`message-${a}`, 'd');
  assert.deepEqual(keysOf(x).slice(3), ['c', 'd']);
});

test('an editor that takes long and has nothing held gets the keys, since it may be asking; a paste it does not', async (t) => {
  const r = readiness();
  const x = desk(t, r.op);
  const [a] = x.ids;
  await x.w.act('next');
  await x.w.act('edit');
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  await r.next({ ready: false, gone: false });
  assert.match(x.page.open.note, /What you press goes to it as it is/);
  x.w.input(`message-${a}`, '\r');
  x.w.page({ what: 'paste', text: 'one' });
  x.w.input(`message-${a}`, 'b');
  assert.deepEqual(keysOf(x), ['\r']);
  assert.match(x.page.open.note, /What you type is kept/);
});

test('finished before the editor took what was typed, it waits for that', async (t) => {
  const r = readiness();
  const x = desk(t, r.op);
  await x.w.act('next');
  await x.w.act('edit');
  x.w.type('a');
  const done = x.w.act('done');
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  assert.ok(!x.ops().includes('message-done'));
  await r.next({ ready: true });
  await done;
  assert.deepEqual(x.ops().slice(-2), ['keys', 'message-done']);
});

test('a letter the page still had when the edit was finished goes in', async (t) => {
  const x = desk(t);
  const [a] = x.ids;
  await x.w.act('next');
  await x.typeInto(a, 'At ten.');
  x.answers = false;
  const done = x.w.act('done');
  await tick();
  x.w.input(`message-${a}`, 'q');
  assert.ok(!x.ops().includes('message-done'));
  x.answers = true;
  x.w.page({ what: 'has', rev: x.page.rev });
  await done;
  assert.deepEqual(x.ops().slice(-2), ['keys', 'message-done']);
});

test('typing held for an editor that ends, or can\'t start, is said to be lost', async (t) => {
  const r = readiness();
  const x = desk(t, r.op);
  const [a] = x.ids;
  await x.w.act('next');
  await x.w.act('edit');
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  x.w.type('abc');
  x.w.event({ ev: 'exit', id: `message-${a}`, exitCode: 0 });
  assert.match(x.page.open.note, /ended before it took all you typed: the 3 characters you typed are not in the text/);
  const y = desk(t, { 'message-edit': () => ({ ok: false, error: 'no nvim' }) });
  await y.w.act('next');
  await y.w.act('edit');
  y.w.type('ab');
  y.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  assert.match(y.page.open.note, /no nvim, and the 2 characters/);
});

test('an edit asked for while the last one is taken in gets what is typed at once', async (t) => {
  let end;
  const x = desk(t, { 'message-done': () => new Promise((r) => (end = () => r({ ok: true, result: {} }))) });
  await x.w.act('next');
  await x.typeInto(x.ids[0], 'At ten.');
  x.w.act('done');
  x.w.act('edit');
  assert.deepEqual([x.w.mode(), x.w.behind()], ['edit', true]);
  x.w.type('hi');
  await tick();
  end();
  await tick();
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  assert.deepEqual([keysOf(x), current(x.page.open.message).text], [['hi'], 'At ten.']);
});

test('with no server, or an old one, nothing is lost and it is said', async (t) => {
  const x = desk(t, { 'message-edit': () => ({ ok: false, error: 'unknown op: message-edit' }), 'message-place': () => ({ ok: false, error: 'unknown op: message-place' }) });
  const [a] = x.ids;
  await x.w.act('next');
  await x.w.act('edit');
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  assert.equal(x.w.mode(), 'read');
  assert.match(x.page.open.note, /new server/);
  x.draw();
  await x.w.act('place');
  assert.match(x.page.open.note, /new server/);
});

test('an edit left by a window that went is opened again, and one whose editor ends is taken in', async (t) => {
  const x = desk(t);
  const [, b] = x.ids;
  const { file } = x.s.startEdit(b);
  fs.writeFileSync(file, 'To: nora@example.com\nSubject: Slings\n\nTuesday.\n');
  const w = messagesMain({ dir: x.dir, toPage: (_c, m) => (x.page = m), request: async () => ({ ok: true, result: { pty: `message-${b}`, ready: true } }), say() {}, untype() {} });
  w.page({ what: 'ready' });
  assert.deepEqual([x.page.open.message.id, x.page.open.editing, x.page.open.typing], [b, true, false]);
  w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  w.event({ ev: 'exit', id: `message-${b}`, exitCode: 0 });
  assert.deepEqual([x.page.open.editing, current(x.page.open.message).text], [false, 'Tuesday.']);
});

test('placing hands over what was drawn, and nothing before it is', async (t) => {
  const x = desk(t);
  const [a] = x.ids;
  await x.w.act('next');
  await x.w.act('place');
  assert.ok(!x.ops().includes('message-place'));
  x.draw();
  await x.w.act('place');
  assert.deepEqual(x.asked.find((m) => m.op === 'message-place'), { op: 'message-place', id: a, shown: { server: 'claude.ai Slack', tool: 'slack_send_message_draft', input: { channel_id: 'C1', message: slack.text } } });
  x.s.rewrite(a, { by: 'ledger', base: 1, source: 'New.' });
  x.w.check();
  x.asked.length = 0;
  await x.w.act('place');
  assert.deepEqual(x.ops(), [], 'a text not drawn yet is not placed');
  assert.match(x.page.open.note, /changed just now/);
  x.draw();
  await x.w.act('place');
  assert.deepEqual(x.ops(), [], 'nor one drawn as the key went down');
  assert.match(x.page.open.note, /changed just now/);
  x.pass(1001);
  await x.w.act('place');
  assert.deepEqual(x.ops(), ['message-place']);
});

test('a change of the owner\'s own is placed at once; a signature\'s is held as a session\'s is', async (t) => {
  const x = desk(t);
  const [a, b] = x.ids;
  await x.w.act('next');
  x.draw();
  await x.typeInto(a, 'At ten.');
  await x.w.act('done');
  x.draw();
  await x.w.act('place');
  assert.equal(x.asked.find((m) => m.op === 'message-place').shown.input.message, 'At ten.');
  x.asked.length = 0;
  fs.writeFileSync(path.join(x.dir, 'settings.json'), '{"signature":"sig.html"}');
  fs.writeFileSync(path.join(x.dir, 'sig.html'), '<p style="color:#111">Kari</p>');
  x.w.check();
  x.w.page({ what: 'open', id: b });
  await tick();
  x.draw();
  fs.writeFileSync(path.join(x.dir, 'sig.html'), '<p style="color:#222">Kari</p>');
  x.w.check();
  await x.w.act('place');
  assert.deepEqual(x.ops(), []);
  x.draw();
  x.pass(1001);
  await x.w.act('place');
  assert.match(x.asked[0].shown.input.htmlBody, /#222/);
});

test('Cmd + z goes back before the owner\'s own edit, and Cmd + Shift + z forward', async (t) => {
  const x = desk(t);
  const [a] = x.ids;
  await x.w.act('next');
  x.draw();
  await x.typeInto(a, 'At ten.');
  await x.w.act('done');
  const text = () => current(x.page.open.message).text;
  x.s.rewrite(a, { by: 'ledger', base: 2, source: 'Ten.' });
  x.w.check();
  const seen = [text()];
  for (const what of ['back', 'back', 'back', 'forward', 'forward', 'forward']) {
    await x.w.act(what);
    seen.push(text());
  }
  assert.deepEqual(seen, ['Ten.', 'At ten.', slack.text, slack.text, 'At ten.', 'Ten.', 'Ten.']);
  assert.match(x.page.open.note, /last version/);
});

test('a dropped edit does not stand, is said, and comes forward again', async (t) => {
  const x = desk(t);
  const [a] = x.ids;
  await x.w.act('next');
  await x.typeInto(a, 'Half a tho');
  fs.writeFileSync(`${x.s.editFile(x.s.get(a))}.dropped`, '');
  x.w.event({ ev: 'exit', id: `message-${a}`, exitCode: 0 });
  assert.equal(current(x.page.open.message).text, slack.text);
  assert.match(x.page.open.note, /dropped/);
  await x.w.act('forward');
  assert.equal(current(x.page.open.message).text, 'Half a tho');
});

test('an edit that can\'t be taken in is said, holds the message, and is tried again', async (t) => {
  const x = desk(t);
  const [a] = x.ids;
  await x.w.act('next');
  x.draw();
  await x.typeInto(a, 'My own long text.');
  const f = x.s.editFile(x.s.get(a));
  fs.chmodSync(f, 0);
  await x.w.act('done');
  assert.ok(x.page.open.kept);
  await x.w.act('place');
  assert.ok(!x.ops().includes('message-place'));
  assert.match(x.page.open.note, /not taken in/);
  x.w.check();
  assert.ok(x.page.open.kept);
  fs.chmodSync(f, 0o600);
  x.w.check();
  assert.deepEqual([x.page.open.kept, current(x.page.open.message).text], [null, 'My own long text.']);
});

test('until the editor has ended the old text is not shown as what stands', async (t) => {
  let end;
  const x = desk(t, { 'message-done': () => new Promise((r) => (end = () => r({ ok: true, result: {} }))) });
  const [a] = x.ids;
  await x.w.act('next');
  await x.typeInto(a, 'At ten.');
  const done = x.w.act('done');
  await tick();
  assert.deepEqual([x.page.open.editing, x.w.mode()], [true, 'read']);
  end();
  await done;
  assert.deepEqual([x.page.open.editing, current(x.page.open.message).text], [false, 'At ten.']);
});

test('an Esc right after an edit is the editor\'s, later or by a click it closes', async (t) => {
  const x = desk(t);
  await x.w.act('next');
  await x.typeInto(x.ids[0], 'At ten.');
  await x.w.act('done');
  await x.w.act('close', { key: true });
  assert.ok(x.page.open);
  x.pass(1001);
  await x.w.act('close', { key: true });
  assert.equal(x.page.open, null);
});

test('typing with no server is said not to be taken', async (t) => {
  const x = desk(t, { keys: () => Promise.reject(new Error('gone')) });
  const [a] = x.ids;
  await x.w.act('next');
  await x.typeInto(a, 'At ten.');
  x.w.input(`message-${a}`, 'x');
  await tick();
  assert.match(x.page.open.note, /server is down/);
  await x.w.attached();
  assert.equal(x.page.open.note, null);
});

test('an editor that started but can\'t be shown is ended', async (t) => {
  const x = desk(t, { watch: () => ({ ok: false, error: 'no such session' }) });
  await x.w.act('next');
  await x.w.act('edit');
  x.w.page({ what: 'size', cols: 70, rows: 20 });
  await tick();
  assert.ok(x.ops().includes('message-done'));
  assert.match(x.page.open.note, /can't be edited now/);
  assert.equal(x.page.open.editing, false);
});

test('after no answer it is placed again only on a second, other press', async (t) => {
  const x = desk(t);
  const [a] = x.ids;
  await x.w.act('next');
  x.s.placing(a, { state: 'unknown', at: 1 });
  x.w.check();
  x.draw();
  for (let i = 0; i < 3; i++) await x.w.act('place');
  assert.deepEqual([x.page.open.sure, x.ops().includes('message-place')], [true, false]);
  await x.w.act('close', { key: true });
  assert.deepEqual([x.page.open.sure, !!x.page.open], [false, true]);
  await x.w.act('again');
  assert.ok(!x.ops().includes('message-place'));
  await x.w.act('place');
  await x.w.act('again');
  assert.ok(x.ops().includes('message-place'));
});

test('a slow placing is said to be', async (t) => {
  const x = desk(t);
  await x.w.act('next');
  x.s.placing(x.ids[0], { state: 'placing', at: x.at(), run: 'abcdef12' });
  x.w.check();
  assert.equal(x.page.open.slow, false);
  x.pass(10500);
  x.w.check();
  assert.deepEqual([x.page.open.placing, x.page.open.slow], ['placing', true]);
});

test('what was discarded or placed keeps its row after it is closed, until it is cleared or swept', async (t) => {
  const x = desk(t);
  const [a, b] = x.ids;
  await x.w.act('next');
  await x.w.act('discard');
  await x.w.act('close');
  assert.deepEqual([x.page.ended.map((r) => [r.id, r.words]), x.page.waiting.length], [[[a, 'discarded']], 1]);
  x.w.page({ what: 'undo-row', id: a });
  assert.deepEqual([x.page.ended, x.page.waiting.length], [[], 2]);
  x.s.end(a, 'placed', { link: 'https://example.org/c1' });
  x.w.check();
  assert.equal(x.page.ended[0].link, 'https://example.org/c1');
  x.w.page({ what: 'clear-row', id: a });
  await tick();
  assert.deepEqual(x.page.ended, []);
  x.w.page({ what: 'clear-row', id: b });
  await tick();
  assert.equal(x.page.waiting.length, 1, 'one that waits is no row to clear');
  x.s.end(b, 'discarded');
  x.pass(25 * 3600000);
  x.w.check();
  assert.deepEqual([x.page.ended, x.s.get(b)], [[], null], 'swept with the window open');
});

test('a bad file is counted, and hides no other', async (t) => {
  const x = desk(t);
  fs.writeFileSync(path.join(x.dir, 'messages', 'aaaaaaaaaa.json'), '{}');
  x.w.check();
  assert.deepEqual([x.page.damaged, x.page.waiting.length], [1, 2]);
});

test('discarding is undone while it shows; its writer is told when it is closed', async (t) => {
  const x = desk(t);
  const [a] = x.ids;
  await x.w.act('next');
  await x.w.act('discard');
  assert.equal(x.page.open.message.end.state, 'discarded');
  assert.equal(x.page.waiting.length, 1);
  assert.ok(!x.ops().includes('message-tell'));
  await x.w.act('back');
  assert.equal(x.page.open.message.end, undefined);
  await x.w.act('discard');
  await x.w.act('close');
  assert.deepEqual(x.asked.filter((m) => m.op === 'message-tell'), [{ op: 'message-tell', id: a }]);
});

test('a session\'s change is shown, opened and taken back', async (t) => {
  const x = desk(t);
  const [a] = x.ids;
  await x.w.act('next');
  x.draw();
  x.s.rewrite(a, { by: 'ledger', base: 1, source: 'The crane comes.' });
  x.w.check();
  await x.w.act('gone');
  assert.equal(x.page.open.gone, true);
  await x.w.act('back');
  assert.deepEqual([current(x.page.open.message).text, x.page.open.gone], [slack.text, false]);
});

test('a page that cannot draw messages gets no keys of theirs', async (t) => {
  const said = [];
  const w = messagesMain({ dir: desk(t).dir, toPage() {}, request: async () => ({ ok: true }), say: (text) => said.push(text), untype() {} });
  await w.act('next');
  assert.equal(w.mode(), null);
  assert.match(said.at(-1), /started again/);
});
