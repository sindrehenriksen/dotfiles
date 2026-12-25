// A real server and holder on a scratch state dir: a message's editor, which
// holds no place, and placing. nvim runs without anyone's config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { client, startServer } from '../lib/client.mjs';
import { store } from '../lib/messages-file.mjs';
import { callFor } from '../lib/placing.mjs';
import { current } from '../lib/messages.mjs';

const skip = spawnSync('nvim', ['--version']).error && 'nvim is not installed';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 10000) {
  for (const t0 = Date.now(); ; await sleep(50)) {
    const r = await fn();
    if (r) return r;
    if (Date.now() - t0 > ms) throw new Error(`never: ${what}`);
  }
}
const slack = { via: 'slack', title: 'Tell the crew', by: 'harbour', channel: { id: 'C1', name: 'pontoon' }, text: 'The crane comes at nine.' };
const mail = { via: 'mail', title: 'Answer the yard', by: 'hull', to: [{ name: 'Nora Lind', address: 'nora@example.com' }], subject: 'Slings', text: 'Monday is fine.' };

async function desk(t, answer = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-ms-'));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, `#!/bin/sh\nat="$DESK_DRAFT_DIR/\${2#/desk-draft }"\n: > "$at/started"\nsleep ${answer.sleep ?? 0}\ncp "${dir}/answer" "$at/result.json"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'answer'), JSON.stringify({ isError: false, text: 'https://app.slack.com/client/T1/C1', ...answer.result }));
  const queue = path.join(dir, 'queue');
  fs.writeFileSync(queue, `echo "$@" > "${dir}/queued"; cat >> "${dir}/queued"\n`);
  fs.writeFileSync(path.join(dir, 'launch.json'), JSON.stringify({ env: { XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_STATE_HOME: path.join(dir, 'state'), XDG_DATA_HOME: path.join(dir, 'data') } }));
  const was = { ...process.env };
  Object.assign(process.env, { HOME: dir, DESK_SURFACE_CLAUDE_BIN: answer.bin ?? bin, DESK_SURFACE_QUEUE_BIN: queue, XDG_STATE_HOME: path.join(dir, 'state') });
  fs.mkdirSync(path.join(dir, 'state', 'claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'state', 'claude', 'usage-.claude.json'), '{}');
  fs.mkdirSync(path.join(dir, '.claude'));
  await startServer(dir);
  process.env = was;
  let c = await client(dir);
  t.after(async () => {
    await c.call({ op: 'holder-shutdown' }).catch(() => {});
    c.close();
    await sleep(200);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    dir,
    store: store(dir),
    call: async (m) => c.call(m),
    screen: async (id) => (await c.call({ op: 'screen', id })).screen.lines.join('\n'),
    async restart() {
      const { pid } = await c.call({ op: 'ping' });
      await c.call({ op: 'exit', why: 'test' }).catch(() => {});
      c.close();
      await until('the server gone', () => spawnSync('kill', ['-0', String(pid)]).status !== 0);
      await startServer(dir);
      c = await client(dir);
    },
  };
}

test('a message is edited in nvim without a place, saved as typed, across a server restart', { skip }, async (t) => {
  const d = await desk(t);
  const { id } = d.store.put(mail).message;
  const { result } = await d.call({ op: 'message-edit', id, cols: 70, rows: 20 });
  const { pty } = result;
  assert.deepEqual((await d.call({ op: 'message-edit', id, cols: 70, rows: 20 })).result, { pty }, 'a second ask is the same editor');
  await until('the text on screen', async () => /To: Nora Lind/.test(await d.screen(pty)));
  const without = async () => {
    assert.deepEqual((await d.call({ op: 'list' })).sessions, []);
    const cards = await d.call({ op: 'cards' });
    assert.deepEqual([cards.cards, cards.gone], [[], null]);
    assert.ok(!fs.existsSync(path.join(d.dir, 'restore.json')) || !fs.readFileSync(path.join(d.dir, 'restore.json'), 'utf8').includes(id));
  };
  await without();
  for (const op of ['kill', 'act', 'restart']) await assert.rejects(d.call({ op, id: pty, kind: 'reply' }), /no such session/, op);
  await d.call({ op: 'keys', id: pty, data: '\x1b0iOn ' });
  const { file } = d.store.startEdit(id);
  await until('the typing saved', () => /\n\nOn Monday is fine/.test(fs.readFileSync(file, 'utf8')));
  await d.restart();
  await without();
  await d.call({ op: 'keys', id: pty, data: 'Yes, ' });
  await until('typing after the restart saved', () => /On Yes, Monday/.test(fs.readFileSync(file, 'utf8')));
  await d.call({ op: 'message-done', id });
  assert.deepEqual((await d.call({ op: 'holder-list' })).sessions, []);
  assert.equal(current(d.store.foldEdit(id).message).text, 'On Yes, Monday is fine.');
  assert.ok(!fs.readFileSync(path.join(d.dir, 'events.log'), 'utf8').includes('Monday'));
});

test('quitting the editor ends it, and one that dies loses nothing', { skip }, async (t) => {
  const d = await desk(t);
  const { id } = d.store.put(slack).message;
  const { pty } = (await d.call({ op: 'message-edit', id, cols: 70, rows: 20 })).result;
  await until('the text on screen', async () => /crane/.test(await d.screen(pty)));
  await d.call({ op: 'keys', id: pty, data: '\x1b0cwOur' });
  await until('saved', () => /^Our crane/.test(fs.readFileSync(d.store.startEdit(id).file, 'utf8')));
  const [{ pid }] = (await d.call({ op: 'holder-list' })).sessions;
  process.kill(pid, 'SIGKILL');
  await until('forgotten', async () => !(await d.call({ op: 'holder-list' })).sessions.length);
  const again = await d.call({ op: 'message-edit', id, cols: 70, rows: 20 });
  await until('the typed text back', async () => /Our crane/.test(await d.screen(again.result.pty)));
  await d.call({ op: 'keys', id: pty, data: '\x1b:q\r' });
  await until('quit', async () => !(await d.call({ op: 'holder-list' })).sessions.length);
});

test('showing it finished takes in the last keys, and at once', { skip }, async (t) => {
  const d = await desk(t);
  const { id } = d.store.put(slack).message;
  const { pty } = (await d.call({ op: 'message-edit', id, cols: 70, rows: 20 })).result;
  await until('the text on screen', async () => /crane/.test(await d.screen(pty)));
  await d.call({ op: 'keys', id: pty, data: '\x1b0cwOur' });
  await until('typed', async () => /Our crane/.test(await d.screen(pty)));
  const t0 = Date.now();
  await d.call({ op: 'message-done', id });
  assert.ok(Date.now() - t0 < 700, `${Date.now() - t0} ms`);
  assert.equal(d.store.foldEdit(id).message.versions.at(-1).text, 'Our crane comes at nine.');
  await until('gone', async () => !(await d.call({ op: 'holder-list' })).sessions.length);
});

// Opens one and waits until it shows and takes typing.
async function editor(d, m) {
  const { id } = d.store.put(m).message;
  const { pty } = (await d.call({ op: 'message-edit', id, cols: 70, rows: 24 })).result;
  assert.deepEqual((await d.call({ op: 'message-ready', id })).result, { ready: true, pastes: 0, gone: false });
  return {
    id,
    // The process that edits, a child of the one in the terminal.
    pid: async () => Number(spawnSync('pgrep', ['-P', String((await d.call({ op: 'holder-list' })).sessions[0].pid)], { encoding: 'utf8' }).stdout),
    keys: (data) => d.call({ op: 'keys', id: pty, data }),
    screen: () => d.screen(pty),
    ended: () => until('ended', async () => !(await d.call({ op: 'holder-list' })).sessions.length),
    file: d.store.startEdit(id).file,
    text: () => current(d.store.foldEdit(id).message).text,
  };
}

test('a long paste is whole when it is finished right after', { skip }, async (t) => {
  const d = await desk(t);
  for (let i = 0; i < 4; i++) {
    const e = await editor(d, { ...slack, text: 'Start.' });
    const paste = Array.from({ length: 80 }, (_, n) => `line ${n} `.padEnd(49, 'x')).join('\n');
    e.keys(`\x1b[200~${paste}\x1b[201~`);
    await d.call({ op: 'message-done', id: e.id });
    const text = e.text();
    assert.ok(text === `Start.${paste}`, `${text.length} of ${paste.length + 6}`);
  }
});

test('one line of 5,000 characters is whole, pasted as soon as the editor takes typing', { skip }, async (t) => {
  const d = await desk(t);
  for (let i = 0; i < 4; i++) {
    const e = await editor(d, { ...slack, text: 'Start.' });
    const paste = 'word '.repeat(1000).trim();
    e.keys(`\x1b[200~${paste}\x1b[201~`);
    await d.call({ op: 'message-done', id: e.id });
    const text = e.text();
    assert.ok(text === `Start.${paste}`, `${text.length} of ${paste.length + 6}`);
  }
});

test('an editor says when a paste is in its text, so what follows it is not put before', { skip }, async (t) => {
  const d = await desk(t);
  const e = await editor(d, { ...slack, text: 'Start.' });
  const paste = Array.from({ length: 300 }, (_, n) => `line ${n} `.padEnd(49, 'x')).join('\n');
  for (const n of [1, 2, 3]) {
    e.keys(`\x1b[200~${paste}\x1b[201~`);
    assert.deepEqual((await d.call({ op: 'message-ready', id: e.id, pastes: n })).result, { ready: true, pastes: n, gone: false });
    e.keys('zq');
  }
  await d.call({ op: 'message-done', id: e.id });
  assert.ok(e.text() === `Start.${`${paste}zq`.repeat(3)}`);
});

test('an editor held up for a while still takes in all that was typed before it ends', { skip }, async (t) => {
  const d = await desk(t);
  const e = await editor(d, { ...slack, text: 'Start.' });
  const pid = await e.pid();
  process.kill(pid, 'SIGSTOP');
  const paste = Array.from({ length: 400 }, (_, n) => `line ${n} `.padEnd(49, 'x')).join('\n');
  e.keys(`\x1b[200~${paste}\x1b[201~`);
  const done = d.call({ op: 'message-done', id: e.id });
  await sleep(2200);
  process.kill(pid, 'SIGCONT');
  await done;
  const text = e.text();
  assert.ok(text === `Start.${paste}`, `${text.length} of ${paste.length + 6}`);
});

test('typing starts where the text goes on, before a mail\'s sign-off', { skip }, async (t) => {
  const d = await desk(t);
  const typed = async (m) => {
    const e = await editor(d, m);
    await e.keys('@@');
    await d.call({ op: 'message-done', id: e.id });
    return e.text();
  };
  assert.equal(await typed({ ...slack, text: 'One.\n\nTwo.' }), 'One.\n\nTwo.@@');
  assert.equal(await typed({ ...mail, text: 'Hi Nora,\n\nMonday is fine.\n\nKind regards\nKari' }), 'Hi Nora,\n\nMonday is fine.@@\n\nKind regards\nKari');
  assert.equal(await typed({ ...mail, text: 'Hi Nora,\n\nMonday is fine.' }), 'Hi Nora,\n\nMonday is fine.@@');
  assert.equal(await typed({ ...mail, text: 'Yes' }), 'Yes@@');
});

test('a line that reads as an editor\'s settings is only text', { skip }, async (t) => {
  const d = await desk(t);
  const e = await editor(d, { ...slack, text: 'See below.\n\nvim: set noma tw=9 :' });
  await e.keys(' More');
  await d.call({ op: 'message-done', id: e.id });
  assert.match(e.text(), /:\s?More$/);
});

test(':q! and ZQ drop the edit; :q, :wq and ZZ keep it', { skip }, async (t) => {
  const d = await desk(t);
  for (const [keys, kept] of [[':q!\r', false], ['ZQ', false], [':q\r', true], [':wq\r', true], ['ZZ', true], [':x\r', true]]) {
    const e = await editor(d, slack);
    await e.keys(' Bring gloves.');
    await e.keys(`\x1b${keys}`);
    await e.ended();
    assert.equal(e.text(), kept ? `${slack.text} Bring gloves.` : slack.text, keys);
    if (!kept) assert.equal(current(d.store.step(e.id, 1).message).text, `${slack.text} Bring gloves.`, keys);
  }
});

test('a :q! that closed something else drops nothing', { skip }, async (t) => {
  const d = await desk(t);
  const e = await editor(d, slack);
  await e.keys(' Bring gloves.\x1b:lua vim.api.nvim_open_win(vim.api.nvim_create_buf(false, true), true, { relative = "editor", row = 1, col = 1, width = 9, height = 2 })\r');
  await sleep(150);
  await e.keys(':q!\r');
  await sleep(150);
  await d.call({ op: 'message-done', id: e.id });
  assert.equal(e.text(), `${slack.text} Bring gloves.`);
});

test('the editor holds this text and nothing else', { skip }, async (t) => {
  const d = await desk(t);
  const other = path.join(d.dir, 'other.txt');
  fs.writeFileSync(other, 'other file\n');
  const e = await editor(d, slack);
  for (const cmd of [`e ${other}`, `sp ${other}`, `vs ${other}`, `tabe ${other}`, 'enew', 'new', 'tabnew', 'terminal', `drop ${other}`, 'bnext', `w! ${other}`, `saveas! ${other}`, `file ${other}`]) {
    await e.keys(`\x1b:${cmd}\r`);
    await sleep(80);
    await e.keys('\r\x1b');
  }
  await until('the message again', async () => /crane/.test(await e.screen()));
  assert.ok(!/other file/.test(await e.screen()), await e.screen());
  await e.keys('\x1bGA Bring gloves.');
  await d.call({ op: 'message-done', id: e.id });
  assert.equal(e.text(), `${slack.text} Bring gloves.`);
  assert.equal(fs.readFileSync(other, 'utf8'), 'other file\n');
  assert.deepEqual(fs.readdirSync(path.dirname(e.file)), [`${e.id}.json`]);
});

test('an editor left on a text that was taken in since gives way to a new one', { skip }, async (t) => {
  const d = await desk(t);
  const e = await editor(d, slack);
  await e.keys(' Old.');
  await until('saved', () => /Old/.test(fs.readFileSync(e.file, 'utf8')));
  d.store.foldEdit(e.id);
  d.store.rewrite(e.id, { by: 'ledger', base: 2, source: 'All new.' });
  const { pty } = (await d.call({ op: 'message-edit', id: e.id, cols: 70, rows: 20 })).result;
  await until('the new text', async () => /All new\./.test(await d.screen(pty)));
  await d.call({ op: 'message-done', id: e.id });
  assert.equal(e.text(), 'All new.');
});

test('only a window places, only what it showed, and how it went is on the message', async (t) => {
  const d = await desk(t);
  const m = d.store.put(slack).message;
  await assert.rejects(d.call({ op: 'message-place', id: m.id, shown: callFor(m) }), /only the window/);
  await d.call({ op: 'window-hello', pid: 1, code: null, shot: true });
  const off = await d.call({ op: 'message-place', id: m.id, shown: callFor({ ...m, channel: { id: 'C2' } }) });
  assert.match(off.result.refused, /changed since/);
  assert.deepEqual((await d.call({ op: 'message-place', id: m.id, shown: callFor(m) })).result, {});
  const end = (await until('placed', () => (d.store.get(m.id).end ? d.store.get(m.id) : null))).end;
  assert.deepEqual([end.state, end.link], ['placed', 'https://app.slack.com/client/T1/C1']);
});

test('a screenshot run is told by its own connection, whichever said hello last', async (t) => {
  const d = await desk(t, { bin: '' });
  await d.call({ op: 'window-hello', pid: 1, code: null, shot: true });
  const window = await client(d.dir);
  t.after(() => window.close());
  await window.call({ op: 'window-hello', pid: 2, code: null });
  // An id no message has, so nothing could be placed either way.
  d.store.put(slack);
  await assert.rejects(d.call({ op: 'message-place', id: 'nosuchmessage', shown: {} }), /only the window/);
  await assert.rejects(window.call({ op: 'message-place', id: 'nosuchmessage', shown: {} }), /no such message/);
});

test('one that another account placed says so', async (t) => {
  const d = await desk(t);
  const m = d.store.put(slack, { seat: path.join(d.dir, 'elsewhere') }).message;
  await d.call({ op: 'window-hello', pid: 1, code: null });
  await d.call({ op: 'message-place', id: m.id, shown: callFor(m) });
  assert.equal((await until('placed', () => d.store.get(m.id).end)).account, '.claude');
});

test('a placing under way holds the message, and outlives a server restart', async (t) => {
  const d = await desk(t, { sleep: 3 });
  const m = d.store.put(slack).message;
  await d.call({ op: 'window-hello', pid: 1, code: null });
  await d.call({ op: 'message-place', id: m.id, shown: callFor(m) });
  assert.match((await d.call({ op: 'message-place', id: m.id, shown: callFor(m) })).result.refused, /being placed/);
  assert.match(d.store.startEdit(m.id).refused, /being placed/);
  assert.ok(d.store.rewrite(m.id, { by: 'x', base: 1, source: 'y' }).refused);
  await d.restart();
  await until('placed', () => d.store.get(m.id).end?.state === 'placed', 15000);
});

test('a failure stays on the message with its reason; the writer hears of a discard once', async (t) => {
  const d = await desk(t, { result: { isError: true, text: 'attached_draft_exists' } });
  const m = d.store.put(slack, { session: 'sid-9' }).message;
  await d.call({ op: 'window-hello', pid: 1, code: null });
  await d.call({ op: 'message-place', id: m.id, shown: callFor(m) });
  const p = await until('failed', () => (d.store.get(m.id).placing?.state === 'failed' ? d.store.get(m.id).placing : null));
  assert.match(p.why, /one draft per channel/);
  await d.call({ op: 'message-tell', id: m.id });
  assert.ok(!fs.existsSync(path.join(d.dir, 'queued')), 'nothing to tell while it waits');
  d.store.end(m.id, 'discarded');
  await d.call({ op: 'message-tell', id: m.id });
  assert.match(fs.readFileSync(path.join(d.dir, 'queued'), 'utf8'), /^put sid-9 - --from desk --anyway\nThe owner discarded the Slack message/);
  assert.equal(d.store.get(m.id).end.told, true);
  d.store.undiscard(m.id);
  await d.call({ op: 'message-tell', id: m.id });
  assert.match(fs.readFileSync(path.join(d.dir, 'queued'), 'utf8'), /The owner brought back the Slack message/);
  assert.equal(d.store.get(m.id).back, undefined);
});
